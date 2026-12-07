// Phase 4B: workload distribution. Pure and deterministic (no database, settings or clock: `asOf` is an input).
// It EXTENDS the existing Workload module: status classification (done / in_progress / backlog), cancelled-status exclusion and the WIP-excluded
// issue types all come from the same lib/performance code the Workload page uses; the loader (distributionLoad.ts) applies them and hands this file
// already-classified issues. Every issue is counted exactly once, in exactly one squad bucket.
//
// What this is NOT: a utilisation measure. Issue counts and story points describe how much work is ASSIGNED, never how much effort it takes or how
// busy anyone is. A utilisation % needs hour-based demand, which Jira data here does not provide; nothing in this file manufactures one.

import { addDays, eachDay, type Ymd } from "@/lib/capacity/calc";

export type Workflow = "done" | "in_progress" | "backlog";

export type WorkloadIssue = {
  key: string;
  assigneeId: number | null;
  /** The ONE squad this issue is attributed to (the assignee's squad in force on asOf; their largest share when they are in several). null = no squad. */
  squad: string | null;
  project: string | null;
  priority: string | null;
  type: string | null;
  status: string;
  workflow: Workflow;
  /** Cancelled / excluded by the same status patterns the KPIs use. Never counted as work. */
  excluded: boolean;
  /** An issue type the Workload page leaves out of WIP (e.g. Epics). Counts as active but not as WIP. */
  wipExcluded: boolean;
  /** Story points as recorded (the existing effective-SP rule); null = not estimated. */
  points: number | null;
  created: Ymd | null;
  resolved: Ymd | null;
  sprint: string | null;
  /** true / false when the data can say; null = the app has no blocked signal for this issue. */
  blocked: boolean | null;
};

export const UNSPECIFIED = "Unspecified";
export const NO_SQUAD = "No squad";
/** Heuristic WIP ceiling per person used only to flag concentration; a prompt to look, not a verdict. */
export const DEFAULT_WIP_LIMIT = 3;
/** Fewer in-progress issues than this and "concentration" says nothing: it is not reported. */
export const MIN_WIP_FOR_CONCENTRATION = 5;
export const AGING_BUCKETS = [
  { label: "0-7 days", min: 0, max: 7 },
  { label: "8-14 days", min: 8, max: 14 },
  { label: "15-30 days", min: 15, max: 30 },
  { label: "31-60 days", min: 31, max: 60 },
  { label: "61+ days", min: 61, max: Infinity },
] as const;
export const BACKLOG_WEEKS = 4;
export const BACKLOG_MIN_GROWTH = 3;

export type Row = { name: string; issues: number; points: number; missingPoints: number };
export type SquadRow = Row & { wipIssues: number; wipPoints: number; unassignedIssues: number; blockedIssues: number | null; members: number };
export type PersonRow = { assigneeId: number; squad: string | null; activeIssues: number; wipIssues: number; wipPoints: number; activePoints: number; missingPoints: number; blockedIssues: number | null; oldestDays: number | null; overWipLimit: boolean };
export type ConcentrationRow = { squad: string; wipIssues: number; assignees: number; /** Largest single person's share of the squad's in-progress issues, 0-100; null under the minimum sample. */ topSharePct: number | null; personsOverLimit: number; note: string | null };
export type TrendPoint = { weekEnd: Ymd; created: number; resolved: number; openAtEnd: number };

export type DistributionReport = {
  asOf: Ymd;
  scope: { issues: number; cancelledExcluded: number };
  active: {
    issues: number;
    points: { sum: number; estimated: number; missing: number };
    wip: { issues: number; points: number };
    unassigned: { issues: number; points: number };
    /** null = no blocked signal exists in this data, so a count of 0 would be a false all-clear. */
    blocked: { issues: number | null; unknown: number };
  };
  byPriority: Row[];
  byProject: Row[];
  byType: Row[];
  byStatus: Row[];
  bySprint: Row[];
  bySquad: SquadRow[];
  aging: { basis: "created_date"; buckets: { label: string; issues: number; points: number }[]; unknownAge: number; oldestDays: number | null };
  concentration: ConcentrationRow[];
  people: PersonRow[];
  trend: { points: TrendPoint[]; doneWithoutResolution: number };
  backlog: { rising: boolean | null; weeks: number; growth: number | null; note: string };
  warnings: { code: string; message: string; count?: number }[];
};

const dayNum = (s: Ymd) => Math.floor(Date.parse(`${s}T00:00:00.000Z`) / 86_400_000);
const ageDays = (created: Ymd, asOf: Ymd) => Math.max(0, dayNum(asOf) - dayNum(created));
const round2 = (n: number) => Math.round(n * 100) / 100;

function tally(issues: WorkloadIssue[], keyOf: (i: WorkloadIssue) => string): Row[] {
  const m = new Map<string, Row>();
  for (const i of issues) {
    const k = keyOf(i);
    const r = m.get(k) ?? { name: k, issues: 0, points: 0, missingPoints: 0 };
    r.issues++;
    if (i.points == null) r.missingPoints++;
    else r.points = round2(r.points + i.points);
    m.set(k, r);
  }
  return [...m.values()].sort((a, b) => b.issues - a.issues || a.name.localeCompare(b.name));
}

/** The weekly flow and open-count series: created, resolved and still-open at each week's end, from dates alone. */
export function weeklyTrend(issues: WorkloadIssue[], asOf: Ymd, weeks: number): { points: TrendPoint[]; doneWithoutResolution: number } {
  const considered = issues.filter((i) => !i.excluded);
  const points: TrendPoint[] = [];
  for (let w = weeks - 1; w >= 0; w--) {
    const end = addDays(asOf, -7 * w);
    const start = addDays(end, -6);
    let created = 0, resolved = 0, open = 0;
    for (const i of considered) {
      if (i.created && i.created >= start && i.created <= end) created++;
      if (i.resolved && i.resolved >= start && i.resolved <= end) resolved++;
      if (!i.created || i.created > end) continue;
      if (i.resolved) { if (i.resolved > end) open++; } else if (i.workflow !== "done") open++;
    }
    points.push({ weekEnd: end, created, resolved, openAtEnd: open });
  }
  // A done issue with no resolution date cannot be placed on the timeline, so it is left out of every week rather than guessed at.
  return { points, doneWithoutResolution: considered.filter((i) => i.workflow === "done" && !i.resolved).length };
}

export function buildDistribution(all: WorkloadIssue[], opts: { asOf: Ymd; wipLimit?: number; trendWeeks?: number }): DistributionReport {
  const wipLimit = opts.wipLimit ?? DEFAULT_WIP_LIMIT;
  const seen = new Set<string>();
  const unique = all.filter((i) => (seen.has(i.key) ? false : (seen.add(i.key), true))); // never count one issue twice
  const cancelled = unique.filter((i) => i.excluded);
  const real = unique.filter((i) => !i.excluded);
  const active = real.filter((i) => i.workflow !== "done");
  const wip = active.filter((i) => i.workflow === "in_progress" && !i.wipExcluded);
  const sum = (xs: WorkloadIssue[]) => round2(xs.reduce((s, i) => s + (i.points ?? 0), 0));
  const unassigned = active.filter((i) => i.assigneeId === null);
  const blockedKnown = active.filter((i) => i.blocked !== null);
  const blockedUnknown = active.length - blockedKnown.length;
  const blockedCount = blockedKnown.length === 0 ? null : blockedKnown.filter((i) => i.blocked).length;

  // Aging: how long an active issue has existed (since creation), NOT how long it has sat in its status: the data holds no per-status clock here.
  const buckets = AGING_BUCKETS.map((b) => ({ label: b.label, issues: 0, points: 0 }));
  let unknownAge = 0, oldest: number | null = null;
  for (const i of active) {
    if (!i.created) { unknownAge++; continue; }
    const d = ageDays(i.created, opts.asOf);
    oldest = oldest === null ? d : Math.max(oldest, d);
    const idx = AGING_BUCKETS.findIndex((b) => d >= b.min && d <= b.max);
    buckets[idx].issues++;
    buckets[idx].points = round2(buckets[idx].points + (i.points ?? 0));
  }

  const squads = [...new Set(active.map((i) => i.squad ?? NO_SQUAD))];
  const bySquad: SquadRow[] = squads.map((name) => {
    const mine = active.filter((i) => (i.squad ?? NO_SQUAD) === name);
    const w = mine.filter((i) => wip.includes(i));
    const bk = mine.filter((i) => i.blocked !== null);
    return {
      name, issues: mine.length, points: sum(mine), missingPoints: mine.filter((i) => i.points == null).length,
      wipIssues: w.length, wipPoints: sum(w), unassignedIssues: mine.filter((i) => i.assigneeId === null).length,
      blockedIssues: bk.length === 0 ? null : bk.filter((i) => i.blocked).length,
      members: new Set(mine.filter((i) => i.assigneeId !== null).map((i) => i.assigneeId)).size,
    };
  }).sort((a, b) => b.issues - a.issues || a.name.localeCompare(b.name));

  const perPerson = new Map<number, WorkloadIssue[]>();
  for (const i of active) if (i.assigneeId !== null) (perPerson.get(i.assigneeId) ?? perPerson.set(i.assigneeId, []).get(i.assigneeId)!).push(i);
  const people: PersonRow[] = [...perPerson.entries()].map(([assigneeId, mine]) => {
    const w = mine.filter((i) => wip.includes(i));
    const bk = mine.filter((i) => i.blocked !== null);
    const ages = mine.filter((i) => i.created).map((i) => ageDays(i.created as Ymd, opts.asOf));
    return {
      assigneeId, squad: mine[0].squad, activeIssues: mine.length, wipIssues: w.length, wipPoints: sum(w), activePoints: sum(mine),
      missingPoints: mine.filter((i) => i.points == null).length, blockedIssues: bk.length === 0 ? null : bk.filter((i) => i.blocked).length,
      oldestDays: ages.length === 0 ? null : Math.max(...ages), overWipLimit: w.length > wipLimit,
    };
  }).sort((a, b) => a.assigneeId - b.assigneeId); // stable and neutral: no ranking by load or by anything else

  const concentration: ConcentrationRow[] = squads.map((name) => {
    const w = wip.filter((i) => (i.squad ?? NO_SQUAD) === name);
    const by = new Map<number, number>();
    for (const i of w) if (i.assigneeId !== null) by.set(i.assigneeId, (by.get(i.assigneeId) ?? 0) + 1);
    const enough = w.length >= MIN_WIP_FOR_CONCENTRATION;
    return {
      squad: name, wipIssues: w.length, assignees: by.size,
      topSharePct: enough && by.size > 0 ? round2((Math.max(...by.values()) / w.length) * 100) : null,
      personsOverLimit: [...by.values()].filter((n) => n > wipLimit).length,
      note: enough ? null : `Fewer than ${MIN_WIP_FOR_CONCENTRATION} issues in progress, too few to describe a concentration.`,
    };
  }).sort((a, b) => a.squad.localeCompare(b.squad));

  const trend = weeklyTrend(unique, opts.asOf, opts.trendWeeks ?? 8);
  const tail = trend.points.slice(-(BACKLOG_WEEKS + 1)).map((p) => p.openAtEnd);
  let backlog: DistributionReport["backlog"];
  if (tail.length < BACKLOG_WEEKS + 1 || trend.points.every((p) => p.openAtEnd === 0)) {
    backlog = { rising: null, weeks: BACKLOG_WEEKS, growth: null, note: "Not enough history to judge whether the backlog is accumulating." };
  } else {
    const rising = tail.every((v, k) => k === 0 || v > tail[k - 1]) && tail[tail.length - 1] - tail[0] >= BACKLOG_MIN_GROWTH;
    backlog = { rising, weeks: BACKLOG_WEEKS, growth: tail[tail.length - 1] - tail[0], note: rising ? `Open work grew in each of the last ${BACKLOG_WEEKS} weeks.` : "Open work did not grow in every one of the last weeks." };
  }

  const warnings: DistributionReport["warnings"] = [];
  const missing = active.filter((i) => i.points == null).length;
  if (missing > 0) warnings.push({ code: "missing_story_points", message: "Some active issues have no story points; their points are not counted, and issue counts are not a substitute for effort.", count: missing });
  if (blockedKnown.length === 0 && active.length > 0) warnings.push({ code: "no_blocked_signal", message: "This data has no blocked signal, so blocked work cannot be reported (it is not zero)." });
  else if (blockedUnknown > 0) warnings.push({ code: "blocked_partly_unknown", message: "Some issues have no blocked signal.", count: blockedUnknown });
  if (unknownAge > 0) warnings.push({ code: "unknown_age", message: "Some active issues have no creation date, so their age is unknown.", count: unknownAge });
  if (trend.doneWithoutResolution > 0) warnings.push({ code: "done_without_resolution", message: "Some finished issues have no resolution date and are left out of the weekly series.", count: trend.doneWithoutResolution });
  if (unassigned.length > 0) warnings.push({ code: "unassigned_work", message: "Some active issues have no assignee.", count: unassigned.length });
  if (active.some((i) => i.squad === null && i.assigneeId !== null)) warnings.push({ code: "assignee_without_squad", message: "Some assigned issues belong to people with no squad.", count: active.filter((i) => i.squad === null && i.assigneeId !== null).length });

  return {
    asOf: opts.asOf,
    scope: { issues: real.length, cancelledExcluded: cancelled.length },
    active: {
      issues: active.length,
      points: { sum: sum(active), estimated: active.filter((i) => i.points != null).length, missing },
      wip: { issues: wip.length, points: sum(wip) },
      unassigned: { issues: unassigned.length, points: sum(unassigned) },
      blocked: { issues: blockedCount, unknown: blockedUnknown },
    },
    byPriority: tally(active, (i) => i.priority ?? UNSPECIFIED),
    byProject: tally(active, (i) => i.project ?? UNSPECIFIED),
    byType: tally(active, (i) => i.type ?? UNSPECIFIED),
    byStatus: tally(active, (i) => i.status || UNSPECIFIED),
    bySprint: tally(active, (i) => i.sprint ?? "No sprint"),
    bySquad,
    aging: { basis: "created_date", buckets, unknownAge, oldestDays: oldest },
    concentration,
    people,
    trend,
    backlog,
    warnings,
  };
}

/** A person's assigned-work picture next to their capacity, with NO derived ratio: story points and hours are different units. */
export function sideBySide(person: PersonRow, capacity: { deliveryHours: number; status: string; allocationPct: number | null } | null) {
  return {
    assigneeId: person.assigneeId,
    assigned: { activeIssues: person.activeIssues, activePoints: person.activePoints, wipIssues: person.wipIssues, missingPoints: person.missingPoints },
    capacity: capacity && capacity.status === "known" ? { deliveryHours: capacity.deliveryHours } : null,
    /** Only a plan recorded in HOURS against known hours gives a percentage; anything else is null, never an inferred figure. */
    allocationPct: capacity && capacity.status === "known" ? capacity.allocationPct : null,
    indicator: ((): "over_allocated" | "under_allocated" | "within" | "unknown" => {
      const p = capacity && capacity.status === "known" ? capacity.allocationPct : null;
      if (p === null) return "unknown";
      return p > OVER_ALLOCATED_PCT ? "over_allocated" : p < UNDER_ALLOCATED_PCT ? "under_allocated" : "within";
    })(),
  };
}
export const OVER_ALLOCATED_PCT = 100;
export const UNDER_ALLOCATED_PCT = 50;

export { eachDay };
