import type { PerfConfig } from "./config";
import {
  NormIssue,
  JiraUserLite,
  LoadMode,
  classifyEstimation,
  classifyStatus,
  effectiveSP,
  isQaUser,
  issueMatchesUser,
  loadIssuesCached,
} from "./issues";
import { round2, round4, expectedPoints, workingDays, todayStr } from "./dates";
import { loadLeaveDatesByUserId } from "./leave";
import { classifyAc } from "./personBugDefects";
import { cached, type CacheOutcome } from "./cache";
import { finiteNumber, signedCmp } from "./rollupSort";

// Full team row (PRD §3.2) — admin-only keys are stripped at the response
// edge for non-admins (§2.3), so build everything here.
export type TeamRow = {
  user_id: number;
  display_id: string | null;
  name: string;
  role: string | null;
  level: string | null;
  tribe: string | null;
  squad: string | null;
  primary_project_key: string | null;
  expected_points: number;
  leave_days: number;
  completion_rate: number;
  kpi_state: "green" | "yellow" | "red";
  utilization_status: "UNDER_UTILIZED" | "AS_EXPECTED" | "OVER_UTILIZED" | "UNKNOWN";
  utilization_ratio: number | null;
  total_task: number;
  total_point: number;
  in_progress_task: number;
  in_progress_point: number;
  completed_task: number;
  completed_point: number;
  backlog_task: number;
  backlog_point: number;
  defect_count: number;
  defect_count_ac: number;
  defect_count_non_ac: number; // non-AC-labelled + unlabelled, folded together
  bug_count: number;
  bug_count_ac: number;
  bug_count_non_ac: number;
  carry_over_rate: number;
  avg_sprint: number;
  velocity: number;
  score: number;
  estimation_classification: string;
  confluence_created: number;
  confluence_updated: number;
  /** Merged GitHub/GitLab PRs in the selected range (author login). */
  github_pr_total: number;
};

// Admin-only row fields — removed from the non-admin payload (not nulled).
// Product decision (diverges from PRD §2.3): the factual self-relevant columns
// — defect/bug counts reported by the person, carry_over_rate, avg_sprint — are
// visible to everyone. Only the evaluative fields stay admin-only: the KPI
// state, utilization, velocity, estimation dominance, and the composite `score`.
export const ADMIN_ONLY_ROW_KEYS: (keyof TeamRow)[] = [
  "kpi_state",
  "utilization_status",
  "utilization_ratio",
  "velocity",
  "estimation_classification",
  "score",
];

// PRD §6.6
export function kpiState(assigned: number, completed: number, cfg: PerfConfig): TeamRow["kpi_state"] {
  if (assigned <= 0) return "red";
  const ratio = completed / assigned;
  if (ratio >= cfg.kpiGreenMinRatio) return "green";
  if (ratio >= cfg.kpiYellowMinRatio) return "yellow";
  return "red";
}

// PRD §6.7
function utilization(assigned: number, expected: number, cfg: PerfConfig) {
  if (expected <= 0) return { status: "UNKNOWN" as const, ratio: null };
  const ratio = round4(assigned / expected);
  if (ratio < cfg.utilizationUnderMaxRatio) return { status: "UNDER_UTILIZED" as const, ratio };
  if (ratio > cfg.utilizationOverMinRatio) return { status: "OVER_UTILIZED" as const, ratio };
  return { status: "AS_EXPECTED" as const, ratio };
}

// PRD §6.8 — quality counts by reporter display name, over ALL period issues
// (exclusion patterns only apply to throughput math).
// One defect/bug reported by a person — the drill-down behind a Def/Bug cell.
export type QualityItem = {
  key: string;
  summary: string | null;
  status: string | null;
  priority: string | null;
  severity: string | null;
  reporter: string | null;
  assignee: string | null;
  date: string | null; // created (fallback updated), Y-m-d
  service: string | null;
  parentKey: string | null;
  parentSummary: string | null;
  labels: string[];
};

// "reporter" — reporter name only (kept for explicit drill/query overrides).
// "qa_union" — QA/TE: their name is on reporter or owner.
// "eng_union" — everyone else: their name is on assignee or owner.
export type BugDefectAttribution = "reporter" | "qa_union" | "eng_union";

export function qualityAttributionFor(isQa: boolean): BugDefectAttribution {
  return isQa ? "qa_union" : "eng_union";
}

function nameOn(field: string | null | undefined, name: string): boolean {
  return field != null && field.toLowerCase() === name;
}

export function bugDefectMatchesUser(
  issue: NormIssue,
  target: { id: number; name: string },
  attribution: BugDefectAttribution
): boolean {
  const name = target.name.toLowerCase();
  const byReporter = nameOn(issue.reporterName, name);
  const byOwner = nameOn(issue.ownerName, name);
  const byAssignee = issue.assigneeId === target.id || nameOn(issue.assigneeName, name);
  if (attribution === "reporter") return byReporter;
  if (attribution === "eng_union") return byAssignee || byOwner;
  return byReporter || byOwner; // qa_union
}

// Distinct defect/bug issues of the given types attributed to the person,
// deduped by issue key. Shared by the count and the drill-down list so they
// can't drift. `attribution` defaults to reporter (team score semantics).
/** Whether an issue's type is on the WIP-exclusion list (case-insensitive,
 *  exact name match) — shared with the Workload API route so every "in
 *  progress" count on both pages agrees on what counts as WIP. */
export function isWipExcludedType(issue: Pick<NormIssue, "typeName">, cfg: PerfConfig): boolean {
  if (!issue.typeName || cfg.wipExcludedIssueTypes.length === 0) return false;
  const lower = cfg.wipExcludedIssueTypes.map((t) => t.toLowerCase());
  return lower.includes(issue.typeName.toLowerCase());
}

export function qualityItems(
  userName: string,
  allIssues: NormIssue[],
  typeNames: string[],
  opts: { attribution?: BugDefectAttribution; userId?: number | null } = {}
): QualityItem[] {
  const attribution = opts.attribution ?? "reporter";
  const target = { id: opts.userId ?? -1, name: userName };
  const lowerTypes = typeNames.map((t) => t.toLowerCase());
  const byKey = new Map<string, QualityItem>();
  for (const issue of allIssues) {
    if (!issue.typeName) continue;
    if (!lowerTypes.includes(issue.typeName.toLowerCase())) continue;
    if (!bugDefectMatchesUser(issue, target, attribution)) continue;
    if (byKey.has(issue.issueKey)) continue;
    const date = issue.createdDate ?? issue.updatedDate;
    byKey.set(issue.issueKey, {
      key: issue.issueKey,
      summary: issue.summary,
      status: issue.statusName || null,
      priority: issue.priorityName?.trim() || null,
      severity: issue.severityName?.trim() || null,
      reporter: issue.reporterName?.trim() || null,
      assignee: issue.assigneeName?.trim() || null,
      date: date ? date.slice(0, 10) : null,
      service: issue.serviceName?.trim() || null,
      parentKey: issue.parentKey?.trim() || null,
      parentSummary: issue.parentSummary?.trim() || null,
      labels: issue.labels ?? [],
    });
  }
  return [...byKey.values()];
}

// Total count plus the AC split the team table's expandable Quality columns
// need — non-AC-labelled and unlabelled items are folded into one `nonAc`
// count (mirrors the People page's split, minus its third "unlabelled" bucket,
// which would be a third column here for a distinction this table doesn't need).
type QualityCounts = { total: number; ac: number; nonAc: number };

function qualityCounts(
  userName: string,
  allIssues: NormIssue[],
  typeNames: string[],
  cfg: PerfConfig,
  opts: { attribution: BugDefectAttribution; userId: number }
): QualityCounts {
  const items = qualityItems(userName, allIssues, typeNames, opts);
  let ac = 0;
  for (const it of items) {
    if (classifyAc(it.labels, cfg.acRelatedLabels, cfg.nonAcRelatedLabels) === "ac") ac++;
  }
  return { total: items.length, ac, nonAc: items.length - ac };
}

// PRD §6.10 dominant classification
function dominantClassification(issues: NormIssue[], cfg: PerfConfig): string {
  const counts = new Map<string, number>();
  for (const i of issues) {
    const c = classifyEstimation(i.storyPoint, i.estimatedStoryPoint);
    if (c !== "UNKNOWN") counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  if (counts.size === 0) return "UNKNOWN";
  let best: string | null = null;
  let bestCount = -1;
  for (const c of cfg.estimationDominanceOrder) {
    const n = counts.get(c) ?? 0;
    if (n > bestCount) {
      best = c;
      bestCount = n;
    }
  }
  return bestCount > 0 && best ? best : "UNKNOWN";
}

/**
 * The issues a person is credited with in Team breakdown: assignee (plus tester for QA), each issue key once.
 * `throughput` is the non-excluded, date-scoped issue set. Shared with the People trendline so both count the same issues.
 */
export function personIssues(throughput: NormIssue[], userId: number, isQa: boolean): NormIssue[] {
  const seen = new Set<string>();
  const mine: NormIssue[] = [];
  for (const issue of throughput) {
    if (!issueMatchesUser(issue, userId, isQa)) continue;
    if (seen.has(issue.issueKey)) continue;
    seen.add(issue.issueKey);
    mine.push(issue);
  }
  return mine;
}

/** The search / tribe / squad filters Team breakdown applies (trimmed, length-capped, search lower-cased). */
export function parseTeamFilters(q: URLSearchParams): { search: string; tribe: string; squad: string } {
  return {
    search: (q.get("search") ?? "").slice(0, 255).trim().toLowerCase(),
    tribe: (q.get("tribe") ?? "").slice(0, 255).trim(),
    squad: (q.get("squad") ?? "").slice(0, 255).trim(),
  };
}

/** The people Team breakdown builds rows for under the search / tribe / squad filters (visibility scope is applied later). */
export function filterTeamCandidates(
  jiraUsers: JiraUserLite[],
  f: { search: string; tribe: string; squad: string }
): JiraUserLite[] {
  return jiraUsers.filter((u) => {
    if (f.tribe && u.tribe !== f.tribe) return false;
    if (f.squad && u.squad !== f.squad) return false;
    if (f.search) {
      const hay = [u.name, u.role, u.tribe, u.squad].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(f.search)) return false;
    }
    return true;
  });
}

export const TEAM_HEALTH_FILTERS = ["all", "attention", "red", "yellow", "green"];

/** The health filter (admin-only; null / "all" keeps everyone). "attention" = anyone not green. */
export function applyHealthFilter(rows: TeamRow[], health: string | null): TeamRow[] {
  if (!health || health === "all") return rows;
  return health === "attention" ? rows.filter((r) => r.kpi_state !== "green") : rows.filter((r) => r.kpi_state === health);
}

export function buildTeamRows(args: {
  cfg: PerfConfig;
  allIssues: NormIssue[]; // date-scoped, includes excluded (for quality counts)
  jiraUsers: JiraUserLite[]; // candidate users (already visibility+filter narrowed)
  startDate: string;
  endDate: string | null;
  leaveDatesByUserId?: Map<number, string[]>;
  divisionOf?: Map<number, string>; // squad-roster division map (§6.3)
}): TeamRow[] {
  const { cfg, allIssues, jiraUsers, startDate, endDate, leaveDatesByUserId, divisionOf } = args;
  const throughput = allIssues.filter((i) => !i.excluded);
  const rows: TeamRow[] = [];

  for (const ju of jiraUsers) {
    const division = divisionOf?.get(ju.id) ?? null;
    const isQa = isQaUser(division ?? ju.role, ju.role, cfg);
    const mine = personIssues(throughput, ju.id, isQa);
    if (mine.length === 0) continue; // zero-activity users are omitted (§3.2)

    let totalPoint = 0;
    let inProgressTask = 0;
    let inProgressPoint = 0;
    // Unfiltered in-progress accounting for the backlog formula below — a
    // WIP-excluded issue is still genuinely in progress, not backlog, even
    // though it's excluded from the exposed WIP signal.
    let inProgressTaskAll = 0;
    let inProgressPointAll = 0;
    let completedTask = 0;
    let completedPoint = 0;
    const carryOver: NormIssue[] = [];
    for (const issue of mine) {
      const sp = effectiveSP(issue);
      totalPoint += sp;
      const cls = classifyStatus(issue, cfg);
      if (cls === "done") {
        completedTask++;
        completedPoint += sp;
      } else if (cls === "in_progress") {
        inProgressTaskAll++;
        inProgressPointAll += sp;
        if (!isWipExcludedType(issue, cfg)) {
          inProgressTask++;
          inProgressPoint += sp;
        }
      }
      if (issue.sprintCount > 1) carryOver.push(issue);
    }

    const totalTask = mine.length;
    const leaveDates = leaveDatesByUserId?.get(ju.id) ?? [];
    const personExpected = expectedPoints(startDate, endDate, cfg, leaveDates);
    const orgDays = workingDays(startDate, endDate ?? todayStr(), cfg);
    const personDays = workingDays(startDate, endDate ?? todayStr(), cfg, leaveDates);
    const leaveDays = Math.max(0, orgDays - personDays);
    const util = utilization(totalPoint, personExpected, cfg);
    const qualityOpts = { attribution: qualityAttributionFor(isQa), userId: ju.id };
    const defectCounts = qualityCounts(ju.name, allIssues, cfg.defectIssueTypeNames, cfg, qualityOpts);
    const bugCounts = qualityCounts(ju.name, allIssues, cfg.bugIssueTypeNames, cfg, qualityOpts);
    const defectCount = defectCounts.total;
    const bugCount = bugCounts.total;

    // primary project = most frequent project key among the user's issues
    const projectCounts = new Map<string, number>();
    for (const i of mine) {
      if (i.projectKey) projectCounts.set(i.projectKey, (projectCounts.get(i.projectKey) ?? 0) + 1);
    }
    const primaryProject =
      [...projectCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

    rows.push({
      user_id: ju.id,
      display_id: ju.jiraAccountId,
      name: ju.name,
      // §3.2 — squad division if mapped, else stored Jira role
      role: division ?? ju.role,
      level: ju.level,
      tribe: ju.tribe,
      squad: ju.squad,
      primary_project_key: primaryProject,
      expected_points: personExpected,
      leave_days: leaveDays,
      completion_rate: totalPoint > 0 ? round4(completedPoint / totalPoint) : 0,
      kpi_state: kpiState(totalPoint, completedPoint, cfg),
      utilization_status: util.status,
      utilization_ratio: util.ratio,
      total_task: totalTask,
      total_point: round2(totalPoint),
      in_progress_task: inProgressTask,
      in_progress_point: round2(inProgressPoint),
      completed_task: completedTask,
      completed_point: round2(completedPoint),
      backlog_task: Math.max(0, totalTask - inProgressTaskAll - completedTask),
      backlog_point: round2(Math.max(0, totalPoint - inProgressPointAll - completedPoint)),
      defect_count: defectCount,
      defect_count_ac: defectCounts.ac,
      defect_count_non_ac: defectCounts.nonAc,
      bug_count: bugCount,
      bug_count_ac: bugCounts.ac,
      bug_count_non_ac: bugCounts.nonAc,
      carry_over_rate: totalTask > 0 ? round4(carryOver.length / totalTask) : 0,
      avg_sprint:
        carryOver.length > 0
          ? Math.round(carryOver.reduce((s, i) => s + i.sprintCount, 0) / carryOver.length)
          : 0,
      velocity: completedTask > 0 ? Math.round(completedPoint / completedTask) : 0,
      // PRD §6.9
      score: isQa
        ? round2(completedPoint + defectCount - 2 * bugCount)
        : round2(completedPoint - defectCount - 2 * bugCount),
      estimation_classification: dominantClassification(mine, cfg),
      confluence_created: 0,
      confluence_updated: 0,
      github_pr_total: 0,
    });
  }
  return rows;
}

export type TeamRowsBuild = {
  rows: TeamRow[];
  mode: LoadMode;
  latestCreatedDate: string | null;
  issuesInPeriod: number;
};

/**
 * Shared build behind Team, export, and leaderboard. Same (start, end,
 * search, tribe, squad) now shares one buildTeamRows() pass and one Redis
 * copy — Team used to key its build `team_filtered_rows_v3` (Confluence
 * fields baked in) while export/leaderboard used the unversioned
 * `team_filtered_rows` for the same inputs, so the two families never
 * shared despite computing the same rows. v6 invalidates rows built without
 * per-person `leave_days` (holiday-only expected SP is still the default
 * when callers omit `leaveDatesByUserId`).
 * Confluence-only fields are the caller's job to attach *after* this read
 * (egress audit item 4: "live beside, not instead of, the issue set") —
 * nothing here knows about Confluence at all.
 */
export async function loadTeamRowsCached(
  cfg: PerfConfig,
  args: {
    startDate: string;
    endDate: string | null;
    search?: string;
    tribe?: string;
    squad?: string;
    candidates: JiraUserLite[];
    divisionOf?: Map<number, string>;
    refresh?: boolean;
  }
): Promise<CacheOutcome<TeamRowsBuild>> {
  const {
    startDate,
    endDate,
    search = "",
    tribe = "",
    squad = "",
    candidates,
    divisionOf,
    refresh = false,
  } = args;
  const logicalKey = `performance:team_filtered_rows_v6:${startDate}:${endDate ?? ""}:${search}:${tribe}:${squad}`;
  return cached(logicalKey, cfg.cacheMinutesTeam, refresh, async () => {
    const { issues, mode, latestCreatedDate } = (await loadIssuesCached(cfg, startDate, endDate, refresh)).value;
    const leaveDatesByUserId = await loadLeaveDatesByUserId(candidates.map((u) => u.id));
    const rows = buildTeamRows({
      cfg,
      allIssues: issues,
      jiraUsers: candidates,
      startDate,
      endDate,
      leaveDatesByUserId,
      divisionOf,
    });
    return { rows, mode, latestCreatedDate, issuesInPeriod: issues.length };
  });
}

// "Who do I talk to today?" — the three row-level signals a manager acts on,
// folded into one ranked list so a name that trips several of them is one entry
// instead of three. Nothing new is computed: every input already sits on the row.
export type AttentionReason = "red_kpi" | "over_utilized" | "high_carry_over";

export type AttentionPerson = {
  user_id: number;
  name: string;
  squad: string | null;
  completion_rate: number;
  carry_over_rate: number;
  reasons: AttentionReason[];
};

export type AttentionSummary = {
  counts: Record<AttentionReason, number>; // over every row, not just the named ones
  total: number; // distinct people with ≥ 1 reason
  people: AttentionPerson[]; // ranked, capped — `total - people.length` = "and N more"
  high_carry_over_min_rate: number; // echoed so the UI can label the threshold it used
};

// Same cap as the weekly digest — a strip, not a second table.
export const ATTENTION_NAME_CAP = 10;

export function attentionSummary(
  rows: TeamRow[],
  cfg: PerfConfig,
  cap = ATTENTION_NAME_CAP
): AttentionSummary {
  const counts: Record<AttentionReason, number> = {
    red_kpi: 0,
    over_utilized: 0,
    high_carry_over: 0,
  };
  const people: AttentionPerson[] = [];

  // PMs/EMs aren't tracked against IC throughput — KPI/utilization/carry-over
  // don't mean the same thing for them, so they never appear here regardless
  // of what their row's numbers say.
  const excludedRoles = new Set(cfg.attentionExcludedRoles.map((r) => r.toLowerCase()));
  const eligible = excludedRoles.size
    ? rows.filter((r) => !r.role || !excludedRoles.has(r.role.toLowerCase()))
    : rows;

  for (const r of eligible) {
    const reasons: AttentionReason[] = [];
    if (r.kpi_state === "red") reasons.push("red_kpi");
    if (r.utilization_status === "OVER_UTILIZED") reasons.push("over_utilized");
    if (r.carry_over_rate >= cfg.highCarryOverMinRate) reasons.push("high_carry_over");
    for (const reason of reasons) counts[reason]++;
    if (reasons.length === 0) continue;
    people.push({
      user_id: r.user_id,
      name: r.name,
      squad: r.squad,
      completion_rate: r.completion_rate,
      carry_over_rate: r.carry_over_rate,
      reasons,
    });
  }

  // Most reasons first, then the least-completed, then the heaviest carry-over.
  people.sort(
    (a, b) =>
      b.reasons.length - a.reasons.length ||
      a.completion_rate - b.completion_rate ||
      b.carry_over_rate - a.carry_over_rate ||
      a.name.toLowerCase().localeCompare(b.name.toLowerCase())
  );

  return {
    counts,
    total: people.length,
    people: people.slice(0, Math.max(0, cap)),
    high_carry_over_min_rate: cfg.highCarryOverMinRate,
  };
}

export function summarize(rows: TeamRow[]) {
  const totalCompleted = rows.reduce((s, r) => s + r.completed_point, 0);
  const totalAssigned = rows.reduce((s, r) => s + r.total_point, 0);
  const status = workStatusBreakdown(rows);
  return {
    member_count: rows.length,
    total_completed_point: round2(totalCompleted),
    total_assigned_point: round2(totalAssigned),
    total_expected_points: round2(rows.reduce((s, r) => s + r.expected_points, 0)),
    team_completion_rate: totalAssigned > 0 ? round4(totalCompleted / totalAssigned) : 0,
    avg_score: rows.length ? round2(rows.reduce((s, r) => s + r.score, 0) / rows.length) : 0,
    avg_carry_over_rate: rows.length
      ? round4(rows.reduce((s, r) => s + r.carry_over_rate, 0) / rows.length)
      : 0,
    avg_completion_rate: rows.length
      ? round4(rows.reduce((s, r) => s + r.completion_rate, 0) / rows.length)
      : 0,
    work_status_breakdown: status,
  };
}

// Point/task totals by workflow column — reconciles to `summarize` assigned/completed totals.
export function workStatusBreakdown(rows: TeamRow[]) {
  return {
    backlog_task: rows.reduce((s, r) => s + r.backlog_task, 0),
    in_progress_task: rows.reduce((s, r) => s + r.in_progress_task, 0),
    completed_task: rows.reduce((s, r) => s + r.completed_task, 0),
    backlog_point: round2(rows.reduce((s, r) => s + r.backlog_point, 0)),
    in_progress_point: round2(rows.reduce((s, r) => s + r.in_progress_point, 0)),
    completed_point: round2(rows.reduce((s, r) => s + r.completed_point, 0)),
  };
}

const ESTIMATION_KEYS = ["ON_TIME", "UNDER_ESTIMATE", "OVER_ESTIMATE", "UNKNOWN"] as const;

// Dominant per-member estimation class counts (admin chart).
export function estimationBreakdown(rows: TeamRow[]): Record<(typeof ESTIMATION_KEYS)[number], number> {
  const out: Record<(typeof ESTIMATION_KEYS)[number], number> = {
    ON_TIME: 0,
    UNDER_ESTIMATE: 0,
    OVER_ESTIMATE: 0,
    UNKNOWN: 0,
  };
  for (const r of rows) {
    const k = ESTIMATION_KEYS.includes(r.estimation_classification as (typeof ESTIMATION_KEYS)[number])
      ? (r.estimation_classification as (typeof ESTIMATION_KEYS)[number])
      : "UNKNOWN";
    out[k]++;
  }
  return out;
}

// Squad/tribe rollup — an aggregate row per group, computed over the full
// filtered team-row set (pre-pagination, pre-health-filter, like `summary`).
export type RollupRow = {
  key: string; // squad or tribe name; unmapped members fall under "Unassigned"
  member_count: number;
  total_task: number;
  total_point: number;
  completed_task: number;
  completed_point: number;
  in_progress_task: number;
  in_progress_point: number;
  backlog_task: number;
  backlog_point: number;
  expected_points: number; // group capacity (Σ per-member expected)
  completion_rate: number; // Σ completed ÷ Σ assigned
  defect_count: number;
  bug_count: number;
  confluence_created: number;
  confluence_updated: number;
  github_pr_total: number;
  carry_over_rate: number; // task-weighted mean
  utilization_ratio: number | null; // admin
  avg_score: number; // admin
  health_counts: { red: number; yellow: number; green: number }; // admin
};

// Mirror of §2.3 stripping for rollups: the evaluative aggregates are admin-only.
export const ADMIN_ONLY_ROLLUP_KEYS: (keyof RollupRow)[] = [
  "utilization_ratio",
  "avg_score",
  "health_counts",
];

export function rollupBy(rows: TeamRow[], dimension: "squad" | "tribe"): RollupRow[] {
  const groups = new Map<string, TeamRow[]>();
  for (const r of rows) {
    const key = (r[dimension] ?? "").trim() || "Unassigned";
    let g = groups.get(key);
    if (!g) {
      g = [];
      groups.set(key, g);
    }
    g.push(r);
  }

  const out: RollupRow[] = [];
  for (const [key, members] of groups) {
    const sum = (f: (r: TeamRow) => number) => members.reduce((s, r) => s + f(r), 0);
    const totalPoint = sum((r) => r.total_point);
    const completedPoint = sum((r) => r.completed_point);
    const expected = sum((r) => r.expected_points);
    const totalTask = sum((r) => r.total_task);
    const carryWeighted = sum((r) => r.carry_over_rate * r.total_task);
    out.push({
      key,
      member_count: members.length,
      total_task: totalTask,
      total_point: round2(totalPoint),
      completed_task: sum((r) => r.completed_task),
      completed_point: round2(completedPoint),
      in_progress_task: sum((r) => r.in_progress_task),
      in_progress_point: round2(sum((r) => r.in_progress_point)),
      backlog_task: sum((r) => r.backlog_task),
      backlog_point: round2(sum((r) => r.backlog_point)),
      expected_points: round2(expected),
      completion_rate: totalPoint > 0 ? round4(completedPoint / totalPoint) : 0,
      defect_count: sum((r) => r.defect_count),
      bug_count: sum((r) => r.bug_count),
      confluence_created: sum((r) => r.confluence_created),
      confluence_updated: sum((r) => r.confluence_updated),
      github_pr_total: sum((r) => r.github_pr_total),
      carry_over_rate: totalTask > 0 ? round4(carryWeighted / totalTask) : 0,
      utilization_ratio: expected > 0 ? round4(totalPoint / expected) : null,
      avg_score: members.length ? round2(sum((r) => r.score) / members.length) : 0,
      health_counts: {
        red: members.filter((r) => r.kpi_state === "red").length,
        yellow: members.filter((r) => r.kpi_state === "yellow").length,
        green: members.filter((r) => r.kpi_state === "green").length,
      },
    });
  }
  // most productive groups first
  return out.sort((a, b) => b.completed_point - a.completed_point);
}

export const TEAM_SORT_KEYS = [
  "name",
  "role",
  "tribe",
  "squad",
  "total_task",
  "total_point",
  "backlog_task",
  "backlog_point",
  "in_progress_task",
  "in_progress_point",
  "completed_task",
  "completed_point",
  "completion_rate",
  "kpi_state",
  "utilization_status",
  "defect_count",
  "defect_count_ac",
  "defect_count_non_ac",
  "bug_count",
  "bug_count_ac",
  "bug_count_non_ac",
  "confluence_created",
  "confluence_updated",
  "github_pr_total",
  "carry_over_rate",
  "avg_sprint",
  "score",
  "velocity",
] as const;

export const ADMIN_TEAM_SORT_KEYS = ["score", "velocity"] as const;

const TEAM_STRING_SORTS = new Set(["name", "role", "tribe", "squad"]);
const UTIL_ORDER = { UNDER_UTILIZED: 0, AS_EXPECTED: 1, OVER_UTILIZED: 2, UNKNOWN: 3 } as const;
const KPI_ORDER = { red: 0, yellow: 1, green: 2 } as const;

export function isTeamSortKey(sort: string): sort is (typeof TEAM_SORT_KEYS)[number] {
  return (TEAM_SORT_KEYS as readonly string[]).includes(sort);
}

export function isAdminTeamSortKey(sort: string): boolean {
  return (ADMIN_TEAM_SORT_KEYS as readonly string[]).includes(sort);
}

export function sortRows(rows: TeamRow[], sort: string, dir: "asc" | "desc"): TeamRow[] {
  const key = isTeamSortKey(sort) ? sort : "name";
  return [...rows].sort((a, b) => {
    let cmp: number;
    if (key === "kpi_state") cmp = KPI_ORDER[a.kpi_state] - KPI_ORDER[b.kpi_state];
    else if (key === "utilization_status") cmp = UTIL_ORDER[a.utilization_status] - UTIL_ORDER[b.utilization_status];
    else if (TEAM_STRING_SORTS.has(key)) {
      cmp = String(a[key] ?? "")
        .toLowerCase()
        .localeCompare(String(b[key] ?? "").toLowerCase());
    } else {
      cmp = finiteNumber(a[key]) - finiteNumber(b[key]);
    }
    return signedCmp(cmp, dir);
  });
}

// Lives in rollupSort.ts so the client RollupTable can import it without pulling this module's loaders (and Prisma) into the browser bundle.
export { sortRollupRows } from "./rollupSort";
