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
} from "./issues";
import { formatDuration, round2 } from "./dates";
import { buildTeamRows } from "./team";

// PRD §3.3 — throughput_scope.date_rule, with the live-JQL variants.
function dateRuleFor(mode: LoadMode, endDate: string | null): string {
  if (mode === "live_jira") {
    return endDate
      ? "created in selected period (live Jira JQL)"
      : "created >= start (live Jira JQL, no end date — matches Jira open range)";
  }
  return "created in selected period (or updated/resolved when created_date is missing)";
}

// PRD §3.4 issue object
export type DetailIssue = {
  id: number | null;
  issue_key: string;
  summary: string | null;
  created_date: string | null;
  type: string | null;
  status: string;
  story_point: number | null;
  estimated_story_point: number | null;
  effective_story_point: number;
  sprint_count: number;
  sprint: string | null;
  actual_start: string | null;
  actual_end: string | null;
  duration: string | null;
  duration_seconds: number | null;
  in_progress_duration: string | null;
  in_progress_duration_seconds: number | null;
  status_log: unknown[];
  classification: string;
  workflow: "done" | "in_progress" | "backlog";
  assignee: string | null;
  engineer: string | null;
  tester: string | null;
  owner: string | null;
  updated_date: string | null;
  resolved_at: string | null;
  resolution_date: string | null;
};

export type UserDetailBuild = {
  user: { id: number; name: string };
  throughput_scope: {
    squad_division: string;
    is_qa: boolean;
    assignee_rule: "assignee" | "assignee_or_tester";
    date_rule: string;
  };
  metrics: {
    total_task: number;
    total_point: number;
    completed_point: number;
    working_days: number;
    expected_points: number;
    classification_breakdown: Record<string, number>;
    in_progress_duration_avg: string | null;
    in_progress_duration_total: string | null;
    in_progress_duration_issue_count: number;
  };
  // Same computation as the Team row (§6.8/§6.9) via buildTeamRows, so this
  // never drifts from the team table's math. `score` is admin-only — the
  // route strips it for non-admins, mirroring TeamRow's ADMIN_ONLY_ROW_KEYS.
  quality: {
    defect_count: number;
    bug_count: number;
    carry_over_rate: number;
    avg_sprint: number;
    score: number;
  };
  issues: DetailIssue[];
};

export function toDetailIssue(issue: NormIssue, cfg: PerfConfig): DetailIssue {
  let durationSeconds: number | null = null;
  if (issue.actualStart && issue.actualEnd) {
    const secs = Math.round(
      (new Date(issue.actualEnd).getTime() - new Date(issue.actualStart).getTime()) / 1000
    );
    durationSeconds = secs > 0 ? secs : null;
  }
  const inProg = issue.inProgressSeconds != null && issue.inProgressSeconds > 0
    ? issue.inProgressSeconds
    : null;
  return {
    id: issue.id,
    issue_key: issue.issueKey,
    summary: issue.summary,
    created_date: issue.createdDate,
    type: issue.typeName,
    status: issue.statusName,
    story_point: issue.storyPoint,
    estimated_story_point: issue.estimatedStoryPoint,
    effective_story_point: effectiveSP(issue),
    sprint_count: issue.sprintCount,
    sprint: issue.sprintName,
    actual_start: issue.actualStart,
    actual_end: issue.actualEnd,
    duration: formatDuration(durationSeconds),
    duration_seconds: durationSeconds,
    in_progress_duration: formatDuration(inProg),
    in_progress_duration_seconds: inProg,
    status_log: [],
    classification: classifyEstimation(issue.storyPoint, issue.estimatedStoryPoint),
    workflow: classifyStatus(issue, cfg),
    assignee: issue.assigneeName,
    engineer: issue.engineerName,
    tester: issue.testerName,
    owner: issue.ownerName,
    updated_date: issue.updatedDate,
    resolved_at: issue.resolvedAt,
    resolution_date: issue.resolutionDate,
  };
}

/** Build the full (pre-search, pre-pagination) user detail — PRD §3.3. */
export function buildUserDetail(args: {
  cfg: PerfConfig;
  jiraUser: JiraUserLite;
  allIssues: NormIssue[]; // date-scoped
  workingDays: number;
  expectedPoints: number;
  leaveDates?: string[];
  division?: string | null; // squad-roster division (§6.3)
  mode: LoadMode; // read-path mode, for the §3.3 date_rule variant
  startDate: string;
  endDate: string | null;
}): UserDetailBuild | null {
  const { cfg, jiraUser, allIssues, workingDays, expectedPoints, leaveDates, division, mode, startDate, endDate } = args;
  const isQa = isQaUser(division ?? jiraUser.role, jiraUser.role, cfg);

  const seen = new Set<string>();
  const mine: NormIssue[] = [];
  for (const issue of allIssues) {
    if (issue.excluded) continue;
    if (!issueMatchesUser(issue, jiraUser.id, isQa)) continue;
    if (seen.has(issue.issueKey)) continue;
    seen.add(issue.issueKey);
    mine.push(issue);
  }
  if (mine.length === 0) return null; // → 404 upstream (§3.3)

  // sorted by created_date desc, fallback updated_date desc
  mine.sort((a, b) => {
    const ka = a.createdDate ?? a.updatedDate ?? "";
    const kb = b.createdDate ?? b.updatedDate ?? "";
    return kb.localeCompare(ka);
  });

  const issues = mine.map((i) => toDetailIssue(i, cfg));
  const breakdown: Record<string, number> = {};
  for (const i of issues) breakdown[i.classification] = (breakdown[i.classification] ?? 0) + 1;

  const withDuration = issues.filter(
    (i) => i.in_progress_duration_seconds != null && i.in_progress_duration_seconds > 0
  );
  const totalInProg = withDuration.reduce((s, i) => s + (i.in_progress_duration_seconds ?? 0), 0);

  const [teamRow] = buildTeamRows({
    cfg,
    allIssues,
    jiraUsers: [jiraUser],
    startDate,
    endDate,
    leaveDatesByUserId: leaveDates != null ? new Map([[jiraUser.id, leaveDates]]) : undefined,
    divisionOf: division != null ? new Map([[jiraUser.id, division]]) : undefined,
  });

  return {
    user: { id: jiraUser.id, name: jiraUser.name },
    throughput_scope: {
      // §3.3 — mapped squad division, else "Other" (not the stored Jira role)
      squad_division: division ?? "Other",
      is_qa: isQa,
      assignee_rule: isQa ? "assignee_or_tester" : "assignee",
      date_rule: dateRuleFor(mode, endDate),
    },
    metrics: {
      total_task: issues.length,
      total_point: round2(issues.reduce((s, i) => s + i.effective_story_point, 0)),
      completed_point: round2(
        issues.filter((i) => i.workflow === "done").reduce((s, i) => s + i.effective_story_point, 0)
      ),
      working_days: workingDays,
      expected_points: expectedPoints,
      classification_breakdown: breakdown,
      in_progress_duration_avg: withDuration.length
        ? formatDuration(totalInProg / withDuration.length)
        : null,
      in_progress_duration_total: formatDuration(totalInProg),
      in_progress_duration_issue_count: withDuration.length,
    },
    quality: {
      defect_count: teamRow?.defect_count ?? 0,
      bug_count: teamRow?.bug_count ?? 0,
      carry_over_rate: teamRow?.carry_over_rate ?? 0,
      avg_sprint: teamRow?.avg_sprint ?? 0,
      score: teamRow?.score ?? 0,
    },
    issues,
  };
}

/**
 * Overlay changelog-resolved durations (§6.11 priority 2) onto a built user
 * detail: per-issue duration + status_log, then recompute the duration
 * metrics. Issues the resolver didn't cover keep their stored values.
 */
export function applyInProgressResolutions(
  build: UserDetailBuild,
  resolved: Map<string, { inProgressSeconds: number | null; statusLog: unknown[] }>
): void {
  for (const issue of build.issues) {
    const r = resolved.get(issue.issue_key);
    if (!r) continue;
    const seconds =
      r.inProgressSeconds != null && r.inProgressSeconds > 0
        ? Math.round(r.inProgressSeconds)
        : issue.in_progress_duration_seconds;
    issue.in_progress_duration_seconds = seconds;
    issue.in_progress_duration = formatDuration(seconds);
    issue.status_log = r.statusLog;
  }
  const withDuration = build.issues.filter(
    (i) => i.in_progress_duration_seconds != null && i.in_progress_duration_seconds > 0
  );
  const total = withDuration.reduce((s, i) => s + (i.in_progress_duration_seconds ?? 0), 0);
  build.metrics.in_progress_duration_avg = withDuration.length
    ? formatDuration(total / withDuration.length)
    : null;
  build.metrics.in_progress_duration_total = formatDuration(total);
  build.metrics.in_progress_duration_issue_count = withDuration.length;
}
