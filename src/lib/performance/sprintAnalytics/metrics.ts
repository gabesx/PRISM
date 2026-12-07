// Stage 3C (pure, no database): sprint metrics from persisted changelog events. Every figure carries an evidence level; nothing is
// reconstructed from CURRENT state unless the issue's history is known to be complete and unchanged.
//
// FORMULAS (documented in the UI as well). "Delivered" = status category Done AND a resolution outside the cancel family, evaluated AT
// the boundary, never from today's status. Cancelled work leaves the denominator; Done-without-resolution ("ambiguous") stays IN it and
// is NOT delivered, and is counted separately.
//   committed            issues that were members at sprint start
//   completedCommitted   committed issues delivered at sprint completion (as of now for a sprint still running)
//   completionRate       completedCommitted / (committed - cancelledCommitted)
//   addedAfterStart      issues not members at start that joined after start and before completion
//   scopeCreep           addedAfterStart / committed
//   removed              issues that were members at some point after start but not at completion
//   carryOver            members at completion that are neither delivered nor cancelled
//   burndown(day)        members at that day's end that are neither delivered nor cancelled (count; points = story_points field only)
//   predictability       1 - stdev(completionRate) over the last 3..6 closed sprints (trend, not per sprint)
// Story points use the story_points field ONLY. The estimate field is never added to it or substituted for it.
import { buildIntervals, classifyForSprint, deliveryState, type Interval, type SprintEvent } from "../sprintHistory";

export type Coverage = "complete" | "partial" | "unavailable" | "none";
export type Evidence = "observed" | "reconstructed" | "inferred" | "incomplete" | "unavailable";
export type ChangeRow = { at: string; from: string | null; to: string | null };

export type SprintInput = { id: number; name: string; state: "future" | "active" | "closed"; boardId: number | null; startAt: string | null; endAt: string | null; completeAt: string | null };
export type IssueInput = {
  jiraIssueId: string; key: string; summary: string | null; projectKey: string | null; createdAt: string | null; assigneeId: number | null;
  coverage: Coverage;
  /** Events for THIS sprint only, oldest first. */
  sprintEvents: SprintEvent[];
  currentInSprint: boolean;
  status: ChangeRow[]; resolution: ChangeRow[]; points: ChangeRow[];
  currentStatus: string | null; currentPoints: number | null;
};
export type Delivery = "delivered" | "cancelled" | "not_done" | "ambiguous" | "unknown" | "unavailable";

export type IssueResult = {
  key: string; summary: string | null; projectKey: string | null;
  coverage: Coverage;
  memberAtStart: boolean; addedAfterStart: boolean; removedBeforeComplete: boolean; memberAtEnd: boolean;
  /** How membership was established: from a Jira event, inferred from creation, or not knowable. */
  basis: "events" | "creation_inferred" | "unknown";
  /** Only for a creation-inferred join: "strong" when the issue was created during the sprint, "weak" when it predates the sprint's start. */
  inferenceStrength: "strong" | "weak" | null;
  delivery: Delivery; status: string | null; resolution: string | null; points: number | null;
};

const ms = (iso: string) => Date.parse(iso);
const lastAtOrBefore = (rows: ChangeRow[], t: number) => {
  let hit: ChangeRow | null = null;
  for (const r of rows) if (ms(r.at) <= t) hit = r;
  return hit;
};

/** Value of a field at time t from its change rows. `null` fallback only when the history is complete and shows no change. */
function valueAt(rows: ChangeRow[], t: number, fallbackCurrent: string | null, complete: boolean): { known: boolean; value: string | null } {
  if (rows.length > 0) {
    const hit = lastAtOrBefore(rows, t);
    if (hit) return { known: true, value: hit.to };
    return { known: true, value: rows[0].from }; // before the first change, the value it changed FROM
  }
  return complete ? { known: true, value: fallbackCurrent } : { known: false, value: null };
}

export type Classifier = { categoryOf: (status: string) => string | null };

function stateAt(issue: IssueInput, t: number, cls: Classifier): { delivery: Delivery; status: string | null; resolution: string | null; points: number | null; unmappedStatus: string | null } {
  const complete = issue.coverage === "complete";
  const st = valueAt(issue.status, t, issue.currentStatus, complete);
  // Resolution is not stored on the issue row: with a complete history and no resolution event, it was never set.
  const rs = valueAt(issue.resolution, t, null, complete);
  const pt = valueAt(issue.points, t, issue.currentPoints === null ? null : String(issue.currentPoints), complete);
  const points = pt.known && pt.value !== null && Number.isFinite(Number(pt.value)) ? Number(pt.value) : null;
  if (!st.known || !rs.known || st.value === null) return { delivery: "unavailable", status: st.value, resolution: rs.value, points, unmappedStatus: null };
  const category = cls.categoryOf(st.value);
  if (category === null) return { delivery: "unknown", status: st.value, resolution: rs.value, points, unmappedStatus: st.value };
  return { delivery: deliveryState({ statusCategory: category, resolution: rs.value }), status: st.value, resolution: rs.value, points, unmappedStatus: null };
}

/** Delivery of one issue as of `nowIso`, from its own change history (never from today's status alone). Used by release analytics. */
export function currentDelivery(issue: IssueInput, cls: Classifier, nowIso: string) {
  return stateAt(issue, ms(nowIso), cls);
}

export function analyseIssue(sprint: SprintInput, issue: IssueInput, cls: Classifier, nowIso: string): { result: IssueResult; unmappedStatus: string | null; inferred: boolean } {
  const end = sprint.completeAt ?? nowIso;
  // The creation time is NEVER substituted: with no created date the inference below is not available and membership is unknown.
  const created = issue.createdAt;
  let intervals: Interval[] = [];
  let basis: IssueResult["basis"] = "unknown";
  const mine = issue.sprintEvents.filter((e) => e.sprintId === sprint.id);
  if (mine.length > 0 && (created !== null || mine[0].action === "added")) {
    // A first event of "removed" means the issue was already a member: that start is inferred from creation, so it needs a creation time.
    intervals = buildIntervals(mine, created ?? mine[0].at, issue.currentInSprint ? [sprint.id] : []).filter((i) => i.sprintId === sprint.id);
    basis = intervals.some((i) => i.inferredStart) ? "creation_inferred" : "events";
  } else if (mine.length === 0 && issue.currentInSprint && issue.coverage === "complete" && created !== null) {
    // No event and a complete history: Jira writes none for an issue created inside the sprint. An INFERENCE, labelled as one.
    intervals = buildIntervals([], created, [sprint.id]);
    basis = "creation_inferred";
  } else if (issue.currentInSprint || mine.length > 0) {
    // In the sprint now but we cannot tell whether "no event" means "created there" or "history missing" (or creation time is missing).
    basis = "unknown";
  }
  // How defensible the creation-time inference is. An issue created DURING the sprint with no event is what Jira does (it writes none for
  // an issue created inside a sprint): strong. An issue created BEFORE the sprint started and never given a sprint event is unusual
  // (Jira normally records the move), so the inference is weak and is counted and reported separately.
  const inferenceStrength: IssueResult["inferenceStrength"] = basis !== "creation_inferred" ? null : sprint.startAt && created !== null && ms(created) < ms(sprint.startAt) ? "weak" : "strong";
  const scope = sprint.startAt && basis !== "unknown" ? classifyForSprint(intervals, sprint.startAt, sprint.completeAt) : { committed: false, addedAfterStart: false, removedBeforeComplete: false, memberAtComplete: basis === "unknown" && issue.currentInSprint };
  const at = stateAt(issue, ms(end), cls);
  return {
    result: {
      key: issue.key, summary: issue.summary, projectKey: issue.projectKey, coverage: issue.coverage,
      memberAtStart: scope.committed, addedAfterStart: scope.addedAfterStart, removedBeforeComplete: scope.removedBeforeComplete, memberAtEnd: scope.memberAtComplete,
      basis, inferenceStrength, delivery: at.delivery, status: at.status, resolution: at.resolution, points: at.points,
    },
    unmappedStatus: at.unmappedStatus,
    inferred: basis === "creation_inferred",
  };
}

export type Tally = { count: number; points: number; unestimated: number };
const tally = (rows: IssueResult[]): Tally => ({ count: rows.length, points: rows.reduce((s, r) => s + (r.points ?? 0), 0), unestimated: rows.filter((r) => r.points === null).length });
const ratio = (num: number, den: number): number | null => (den > 0 ? num / den : null);

export type Kpi = { count: number | null; points: number | null; rateCount?: number | null; ratePoints?: number | null; evidence: Evidence; note: string };

export type SprintReport = {
  sprint: SprintInput;
  asOf: string;
  runningSprint: boolean;
  issues: IssueResult[];
  confidence: { issues: number; coverageComplete: number; coveragePartialOrMissing: number; inferredMembership: number; weakInference: number; unknownMembership: number; unmappedStatuses: string[]; resolutionsSeen: Record<string, number> };
  committed: Kpi; completedCommitted: Kpi; completionRate: Kpi; addedAfterStart: Kpi; scopeCreep: Kpi; removed: Kpi; carryOver: Kpi; delivered: Kpi;
  burndown: { evidence: Evidence; note: string; days: Array<{ date: string; remainingCount: number; remainingPoints: number }> };
};

function evidenceFor(issues: IssueResult[], inferredCount: number, hasStart: boolean): { level: Evidence; note: string } {
  if (!hasStart) return { level: "unavailable", note: "This sprint has no start date in Jira, so commitment at start cannot be established." };
  if (issues.length === 0) return { level: "unavailable", note: "No issue history has been captured for this sprint yet." };
  const missing = issues.filter((i) => i.coverage !== "complete").length;
  const unknown = issues.filter((i) => i.basis === "unknown").length;
  if (unknown > 0 || missing > 0) return { level: "incomplete", note: `${missing} of ${issues.length} issues have incomplete history${unknown ? `, ${unknown} with unknown membership` : ""}. These figures may be understated.` };
  if (inferredCount > 0) {
    const weak = issues.filter((i) => i.inferenceStrength === "weak").length;
    return { level: "inferred", note: `${inferredCount} issues have no sprint event and are treated as joined at creation (Jira records none for issues created in a sprint).${weak ? ` ${weak} of them were created before the sprint started, which makes that inference weak.` : ""}` };
  }
  return { level: "reconstructed", note: "Rebuilt from the complete Jira changelog of every issue." };
}

export function analyseSprint(sprint: SprintInput, issues: IssueInput[], cls: Classifier, nowIso: string): SprintReport {
  const analysed = issues.map((i) => analyseIssue(sprint, i, cls, nowIso));
  const rows = analysed.map((a) => a.result);
  const inferredCount = analysed.filter((a) => a.inferred).length;
  const ev = evidenceFor(rows, inferredCount, !!sprint.startAt);
  const unmapped = [...new Set(analysed.map((a) => a.unmappedStatus).filter((s): s is string => !!s))].sort();
  const resolutionsSeen: Record<string, number> = {};
  for (const r of rows) if (r.resolution) resolutionsSeen[r.resolution] = (resolutionsSeen[r.resolution] ?? 0) + 1;

  const committed = rows.filter((r) => r.memberAtStart);
  const deliveredCommitted = committed.filter((r) => r.delivery === "delivered");
  const cancelledCommitted = committed.filter((r) => r.delivery === "cancelled");
  const added = rows.filter((r) => r.addedAfterStart);
  const removed = rows.filter((r) => r.removedBeforeComplete);
  const members = rows.filter((r) => r.memberAtEnd);
  const carry = members.filter((r) => r.delivery === "not_done" || r.delivery === "ambiguous" || r.delivery === "unknown" || r.delivery === "unavailable");
  const deliveredAll = members.filter((r) => r.delivery === "delivered");

  const kpi = (set: IssueResult[], note: string, level = ev.level): Kpi => {
    const t = tally(set);
    return { count: level === "unavailable" ? null : t.count, points: level === "unavailable" ? null : t.points, evidence: level, note: `${note} ${t.unestimated ? `${t.unestimated} without story points.` : ""} ${level !== "reconstructed" ? ev.note : ""}`.replace(/\s+/g, " ").trim() };
  };
  const tc = tally(committed);
  const denomCount = committed.length - cancelledCommitted.length;
  const denomPoints = tc.points - tally(cancelledCommitted).points;
  const rate: Kpi = {
    count: ev.level === "unavailable" ? null : deliveredCommitted.length, points: ev.level === "unavailable" ? null : tally(deliveredCommitted).points,
    rateCount: ev.level === "unavailable" ? null : ratio(deliveredCommitted.length, denomCount), ratePoints: ev.level === "unavailable" ? null : ratio(tally(deliveredCommitted).points, denomPoints),
    evidence: ev.level, note: `completedCommitted / (committed - cancelled). ${cancelledCommitted.length} cancelled leave the denominator; ${committed.filter((r) => r.delivery === "ambiguous").length} Done without a resolution are not counted as delivered. ${ev.note}`,
  };
  const creepCount = ratio(added.length, committed.length);
  const creepPoints = ratio(tally(added).points, tc.points);

  // Burndown: only with the COMPLETE history of EVERY member issue. Otherwise it is not drawn at all.
  const burn = burndownFor(sprint, issues, rows, cls, nowIso, ev.level);

  return {
    sprint, asOf: nowIso, runningSprint: !sprint.completeAt, issues: rows,
    confidence: { issues: rows.length, coverageComplete: rows.filter((r) => r.coverage === "complete").length, coveragePartialOrMissing: rows.filter((r) => r.coverage !== "complete").length, inferredMembership: inferredCount, weakInference: rows.filter((r) => r.inferenceStrength === "weak").length, unknownMembership: rows.filter((r) => r.basis === "unknown").length, unmappedStatuses: unmapped, resolutionsSeen },
    committed: kpi(committed, "Members at sprint start."),
    completedCommitted: kpi(deliveredCommitted, "Committed issues delivered at completion."),
    completionRate: rate,
    addedAfterStart: kpi(added, "Joined after the sprint started."),
    scopeCreep: { count: creepCount === null ? null : Math.round(creepCount * 1000) / 1000, points: creepPoints === null ? null : Math.round(creepPoints * 1000) / 1000, evidence: ev.level, note: "addedAfterStart / committed (a ratio; count and story-point versions)." },
    removed: kpi(removed, "Members after start that were out by completion."),
    carryOver: kpi(carry, "Members at completion that are neither delivered nor cancelled."),
    delivered: kpi(deliveredAll, "All members delivered at completion, including added work."),
    burndown: burn,
  };
}

function burndownFor(sprint: SprintInput, issues: IssueInput[], rows: IssueResult[], cls: Classifier, nowIso: string, level: Evidence): SprintReport["burndown"] {
  if (!sprint.startAt) return { evidence: "unavailable", note: "No sprint start date.", days: [] };
  if (level === "unavailable") return { evidence: "unavailable", note: "No history captured for this sprint.", days: [] };
  if (rows.some((r) => r.coverage !== "complete" || r.basis === "unknown")) return { evidence: "incomplete", note: "Not drawn: some issues lack a complete history, and a burndown from part of the sprint would misstate it.", days: [] };
  const start = ms(sprint.startAt), end = ms(sprint.completeAt ?? nowIso);
  if (!(end > start)) return { evidence: "unavailable", note: "The sprint has no duration yet.", days: [] };
  const DAY = 86_400_000;
  const points: number[] = [];
  for (let t = Math.ceil(start / DAY) * DAY; t <= end; t += DAY) points.push(t);
  points.push(end);
  const days = [...new Set(points)].map((t) => {
    let count = 0, pts = 0;
    for (const issue of issues) {
      const a = analyseIssue({ ...sprint, completeAt: new Date(t).toISOString() }, issue, cls, new Date(t).toISOString());
      const r = a.result;
      if (!r.memberAtEnd) continue;
      if (r.delivery === "delivered" || r.delivery === "cancelled") continue;
      count++;
      pts += r.points ?? 0;
    }
    return { date: new Date(t).toISOString(), remainingCount: count, remainingPoints: pts };
  });
  return { evidence: level === "inferred" ? "inferred" : "reconstructed", note: "Members at each day's end that are neither delivered nor cancelled, rebuilt from changelog events." + (level === "inferred" ? " Membership of some issues is inferred from creation." : ""), days };
}

// ---- Trend ----------------------------------------------------------------------------------------------------------------

export type TrendPoint = { sprintId: number; name: string; completeAt: string | null; committed: number | null; completionRate: number | null; scopeCreep: number | null; carryOver: number | null; evidence: Evidence };
export function trendOf(reports: SprintReport[]): { points: TrendPoint[]; predictability: { value: number | null; sprints: number; note: string } } {
  const points = reports.map((r) => ({ sprintId: r.sprint.id, name: r.sprint.name, completeAt: r.sprint.completeAt, committed: r.committed.count, completionRate: r.completionRate.rateCount ?? null, scopeCreep: r.scopeCreep.count, carryOver: r.carryOver.count, evidence: r.completionRate.evidence }));
  const usable = points.filter((p) => p.completeAt && p.completionRate !== null && p.evidence !== "unavailable" && p.evidence !== "incomplete").slice(-6);
  if (usable.length < 3) return { points, predictability: { value: null, sprints: usable.length, note: "Needs at least 3 closed sprints with a reliable completion rate." } };
  const rates = usable.map((p) => p.completionRate as number);
  const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
  const sd = Math.sqrt(rates.reduce((a, b) => a + (b - mean) ** 2, 0) / rates.length);
  return { points, predictability: { value: Math.max(0, Math.round((1 - sd) * 1000) / 1000), sprints: usable.length, note: `1 - standard deviation of completion rate over the last ${usable.length} closed sprints.` } };
}
