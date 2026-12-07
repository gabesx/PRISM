import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";

// Project Status digest — epic-level "what happened this week", per project.
//
// Distinct from the KPI digest: that one scores people, this one reports work.
// Everything here is derived from `jira_issues` plus `jira_table_history`
// (for how long something has been in progress).

export type ProjectStatusConfig = {
  /** Statuses treated as active development. */
  inProgress: string[];
  /** Statuses meaning "built, waiting for QA". */
  testing: string[];
  /** Statuses meaning "built and tested, waiting for a human to accept". */
  acceptance: string[];
  /** Statuses meaning shipped/closed. */
  shipped: string[];
  /** Statuses meaning not started. */
  todo: string[];
  /** Statuses meaning abandoned — excluded from every bucket. */
  dropped: string[];
  /** Issue types that represent QA execution work. */
  testIssueTypes: string[];
  /** Container types excluded from the stuck list — an epic or release tracker
   *  sits "In Progress" for as long as its children exist, which is not news. */
  containerIssueTypes: string[];
  /** Measured in-progress hours past which an issue is stuck (needs changelog
   *  duration; see `staleInProgressDays` for the fallback). */
  stuckInProgressHours: number;
  /** Calendar days in progress past which an issue is stuck, used when no
   *  measured duration exists. */
  staleInProgressDays: number;
  /** How far back to look for current state (vs the 7-day change window). */
  lookbackDays: number;
  /** Epics listed per project card before the rest collapse into a count. */
  epicsPerProject: number;
  /** Issues named inside one card's stuck / awaiting-test lists before the
   *  rest collapse into a count. */
  detailCap: number;
  /** Project keys to report. Empty = every project with activity. */
  includeProjects: string[];
  /** Issue types dropped from the digest entirely — counts, epics, every
   *  bucket. Empty = report every type. */
  excludeIssueTypes: string[];
  /** Reporting window: the week that closed, or yesterday. */
  cadence: DigestCadence;
};

export type DigestCadence = "weekly" | "daily";

export const PROJECT_STATUS_DEFAULTS: ProjectStatusConfig = {
  inProgress: ["In Progress", "On Progress", "In review"],
  testing: ["Waiting for test"],
  acceptance: ["Waiting for acceptance"],
  shipped: ["Done", "Waiting for deployment", "Waiting for release"],
  todo: ["To Do", "Committed/To do", "Selected for Development", "Requested", "Approval", "BACKLOG"],
  dropped: ["Canceled", "Cancelled/Dropped", "Dropped", "Declined"],
  testIssueTypes: ["Test Execution", "Sub Test Execution", "Test"],
  containerIssueTypes: ["Epic", "Release Tracker", "Test Plan", "Test Set"],
  stuckInProgressHours: 5,
  staleInProgressDays: 5,
  lookbackDays: 14,
  epicsPerProject: 5,
  detailCap: 5,
  includeProjects: [],
  excludeIssueTypes: [],
  cadence: "weekly",
};

const KEYS: Record<keyof ProjectStatusConfig, string> = {
  inProgress: "performance.digest.project.status_in_progress",
  testing: "performance.digest.project.status_testing",
  acceptance: "performance.digest.project.status_acceptance",
  shipped: "performance.digest.project.status_shipped",
  todo: "performance.digest.project.status_todo",
  dropped: "performance.digest.project.status_dropped",
  testIssueTypes: "performance.digest.project.test_issue_types",
  containerIssueTypes: "performance.digest.project.container_issue_types",
  stuckInProgressHours: "performance.digest.project.stuck_in_progress_hours",
  staleInProgressDays: "performance.digest.project.stale_in_progress_days",
  lookbackDays: "performance.digest.project.lookback_days",
  epicsPerProject: "performance.digest.project.epics_per_project",
  detailCap: "performance.digest.project.detail_cap",
  includeProjects: "performance.digest.project.include_projects",
  excludeIssueTypes: "performance.digest.project.exclude_issue_types",
  cadence: "performance.digest.project.cadence",
};

export async function loadProjectStatusConfig(): Promise<ProjectStatusConfig> {
  const out = { ...PROJECT_STATUS_DEFAULTS };
  for (const [field, key] of Object.entries(KEYS) as [keyof ProjectStatusConfig, string][]) {
    const raw = await getSetting(key);
    // An empty allowlist is a real choice ("all projects"); an empty status
    // list is not, so only this field accepts [].
    if (field === "includeProjects" || field === "excludeIssueTypes") {
      // Empty is a real choice for both lists, so neither falls back to a default.
      out[field] = Array.isArray(raw) ? raw.map(String).filter(Boolean) : [];
    } else if (field === "cadence") {
      out.cadence = raw === "daily" ? "daily" : "weekly";
    } else if (Array.isArray(raw) && raw.length) {
      (out[field] as string[]) = raw.map(String);
    } else if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      (out[field] as number) = raw;
    }
  }
  return out;
}

/**
 * Jira projects with recent activity, busiest first — the options offered by
 * the digest's project picker. Lives here rather than in the page so the
 * "what counts as active" window sits next to the digest that uses it.
 */
export async function loadActiveProjectOptions(
  days = 90
): Promise<{ key: string; name: string; issues: number }[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const [activity, projects] = await Promise.all([
    prisma.jiraIssue.groupBy({
      by: ["projectId"],
      _count: true,
      where: { deletedAt: null, updatedDate: { gte: since }, projectId: { not: null } },
    }),
    prisma.jiraProject.findMany({
      where: { deletedAt: null },
      select: { id: true, projectKey: true, name: true },
    }),
  ]);
  const byId = new Map(projects.map((p) => [p.id, p]));
  return activity
    .flatMap((a) => {
      const project = a.projectId == null ? null : byId.get(a.projectId);
      return project ? [{ key: project.projectKey, name: project.name, issues: a._count }] : [];
    })
    .sort((a, b) => b.issues - a.issues || a.key.localeCompare(b.key));
}

/** Issue types seen recently, busiest first — options for the type pickers. */
export async function loadActiveIssueTypeOptions(
  days = 90
): Promise<{ key: string; name: string; issues: number }[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const [activity, types] = await Promise.all([
    prisma.jiraIssue.groupBy({
      by: ["issueTypeId"],
      _count: true,
      where: { deletedAt: null, updatedDate: { gte: since }, issueTypeId: { not: null } },
    }),
    prisma.jiraIssueType.findMany({ select: { id: true, name: true } }),
  ]);
  const byId = new Map(types.map((t) => [t.id, t.name]));
  return activity
    .flatMap((a) => {
      const name = a.issueTypeId == null ? null : byId.get(a.issueTypeId);
      return name ? [{ key: name, name, issues: a._count }] : [];
    })
    .sort((a, b) => b.issues - a.issues || a.key.localeCompare(b.key));
}

export type IssueBucket =
  | "shipped"
  | "in_progress"
  | "testing"
  | "acceptance"
  | "todo"
  | "dropped"
  | "other";

export function bucketOf(status: string | null, cfg: ProjectStatusConfig): IssueBucket {
  const s = (status ?? "").trim().toLowerCase();
  const has = (list: string[]) => list.some((x) => x.trim().toLowerCase() === s);
  if (has(cfg.dropped)) return "dropped";
  if (has(cfg.shipped)) return "shipped";
  if (has(cfg.testing)) return "testing";
  if (has(cfg.acceptance)) return "acceptance";
  if (has(cfg.inProgress)) return "in_progress";
  if (has(cfg.todo)) return "todo";
  return "other";
}

export type StatusIssue = {
  key: string;
  summary: string | null;
  status: string | null;
  type: string | null;
  assignee: string | null;
  epicKey: string | null;
  epicSummary: string | null;
  projectKey: string;
  updatedAt: Date | null;
  resolvedAt: Date | null;
  /** Measured in-progress seconds when Jira changelog data exists. */
  inProgressSeconds: number | null;
  /** Calendar days in the current in-progress run, from history snapshots. */
  inProgressDays: number | null;
};

export type StuckIssue = {
  key: string;
  summary: string | null;
  assignee: string | null;
  status: string | null;
  /** Human label for why it tripped, e.g. `6d in progress`. */
  age: string;
  /** Sort weight — hours in progress. */
  hours: number;
};

export type EpicStatus = {
  key: string;
  summary: string | null;
  changed: number; // issues touched inside the change window
  shipped: number;
  inProgress: number;
  testing: number;
  acceptance: number;
  todo: number;
  stuck: number;
};

export type ProjectStatus = {
  projectKey: string;
  changed: number;
  shipped: number;
  inProgress: number;
  testing: number;
  acceptance: number;
  todo: number;
  epics: EpicStatus[]; // ranked by activity
  stuck: StuckIssue[]; // ranked oldest first
  awaitingTest: StatusIssue[]; // built and waiting for QA
  pendingTestExecutions: number; // To Do Test Execution issues
  pendingTestExecutionIssues: StatusIssue[]; // same issues, for linking
  inProgressTestExecutions: number; // In Progress Test Execution issues
  inProgressTestExecutionIssues: StatusIssue[]; // same issues, for linking
  testingTestExecutions: number; // Test Execution issues in the "testing" status bucket
  testingTestExecutionIssues: StatusIssue[]; // same issues, for linking
  /** Same issues the `inProgress`/`acceptance`/`todo` counts above tally —
   *  kept so the digest card can link each count to the exact issues in it. */
  inProgressIssues: StatusIssue[];
  acceptanceIssues: StatusIssue[];
  todoIssues: StatusIssue[];
};

export type ProjectStatusReport = {
  since: Date;
  until: Date;
  projects: ProjectStatus[];
  /** True when no issue carried a measured in-progress duration, so the stuck
   *  rule fell back to calendar days. */
  usedCalendarFallback: boolean;
};

function isStuck(issue: StatusIssue, cfg: ProjectStatusConfig): boolean {
  const type = (issue.type ?? "").trim().toLowerCase();
  if (cfg.containerIssueTypes.some((t) => t.trim().toLowerCase() === type)) return false;
  if (issue.inProgressSeconds != null && issue.inProgressSeconds > 0) {
    return issue.inProgressSeconds > cfg.stuckInProgressHours * 3600;
  }
  return (issue.inProgressDays ?? 0) > cfg.staleInProgressDays;
}

function ageLabel(issue: StatusIssue): string {
  if (issue.inProgressSeconds != null && issue.inProgressSeconds > 0) {
    const hours = Math.round(issue.inProgressSeconds / 3600);
    return hours >= 24 ? `${Math.round(hours / 24)}d in progress` : `${hours}h in progress`;
  }
  return `${Math.round(issue.inProgressDays ?? 0)}d in progress`;
}

/**
 * Pull every issue touched in the lookback window, attach in-progress age from
 * history, and roll it up per project → epic.
 *
 * `since`/`until` bound "what changed this week"; current-state buckets
 * (in progress, waiting for test, stuck) read the wider lookback so a card
 * never claims work vanished just because nobody touched it this week.
 */
export async function collectProjectStatus(args: {
  since: Date;
  until: Date;
  cfg: ProjectStatusConfig;
}): Promise<ProjectStatusReport> {
  const { since, until, cfg } = args;
  const lookbackStart = new Date(until.getTime() - cfg.lookbackDays * 86_400_000);
  const windowStart = since < lookbackStart ? since : lookbackStart;

  const rows = await prisma.jiraIssue.findMany({
    where: { deletedAt: null, updatedDate: { gte: windowStart } },
    select: {
      issueKey: true,
      summary: true,
      updatedDate: true,
      resolutionDate: true,
      parentKey: true,
      parentSummary: true,
      parentType: true,
      inProgressDurationSeconds: true,
      project: { select: { projectKey: true } },
      status: { select: { name: true } },
      issueType: { select: { name: true } },
      assignee: { select: { name: true } },
    },
  });

  const excluded = new Set(cfg.excludeIssueTypes.map((t) => t.trim().toLowerCase()).filter(Boolean));
  const issues: StatusIssue[] = rows
    .filter((r) => !excluded.has((r.issueType?.name ?? "").trim().toLowerCase()))
    .map((r) => ({
      key: r.issueKey,
      summary: r.summary,
      status: r.status?.name ?? null,
      type: r.issueType?.name ?? null,
      assignee: r.assignee?.name ?? null,
      epicKey: r.parentType === "Epic" ? r.parentKey : null,
      epicSummary: r.parentType === "Epic" ? r.parentSummary : null,
      projectKey: r.project?.projectKey ?? r.issueKey.split("-")[0],
      updatedAt: r.updatedDate,
      resolvedAt: r.resolutionDate,
      inProgressSeconds:
        r.inProgressDurationSeconds != null ? Number(r.inProgressDurationSeconds) : null,
      inProgressDays: null,
    }));

  // In-progress age: walk each issue's trailing run of in-progress snapshots.
  // The star schema's duration column is empty unless the changelog sync ran,
  // so history is what makes the "stuck" bucket work at all today.
  const wipKeys = issues
    .filter((i) => bucketOf(i.status, cfg) === "in_progress")
    .map((i) => i.key);
  let measured = 0;
  if (wipKeys.length > 0) {
    // Bounded to the same lookback window as the issue query above — an issue
    // in progress longer than that undercounts its age (never overcounts),
    // which still correctly trips isStuck() once the undercounted figure
    // exceeds the threshold.
    const history = await prisma.jiraTableHistory.findMany({
      where: { issuekey: { in: wipKeys }, syncedAt: { gte: windowStart } },
      select: { issuekey: true, status: true, syncedAt: true, updatedDate: true },
      orderBy: { syncedAt: "asc" },
    });
    const trail = new Map<string, { status: string | null; at: Date | null }[]>();
    for (const h of history) {
      const list = trail.get(h.issuekey) ?? [];
      list.push({ status: h.status, at: h.syncedAt ?? h.updatedDate });
      trail.set(h.issuekey, list);
    }
    const byKey = new Map(issues.map((i) => [i.key, i]));
    for (const [key, snapshots] of trail) {
      const issue = byKey.get(key);
      if (!issue) continue;
      let since: Date | null = null;
      for (let i = snapshots.length - 1; i >= 0; i--) {
        if (bucketOf(snapshots[i].status, cfg) !== "in_progress") break;
        since = snapshots[i].at ?? since;
      }
      if (since) issue.inProgressDays = (until.getTime() - since.getTime()) / 86_400_000;
    }
    measured = issues.filter(
      (i) => bucketOf(i.status, cfg) === "in_progress" && (i.inProgressSeconds ?? 0) > 0
    ).length;
  }

  const inWindow = (d: Date | null) => d != null && d >= since && d < until;
  const byProject = new Map<string, StatusIssue[]>();
  for (const issue of issues) {
    const list = byProject.get(issue.projectKey) ?? [];
    list.push(issue);
    byProject.set(issue.projectKey, list);
  }

  const allowed = new Set(cfg.includeProjects.map((k) => k.trim().toUpperCase()).filter(Boolean));
  const projects: ProjectStatus[] = [];
  for (const [projectKey, list] of byProject) {
    if (allowed.size > 0 && !allowed.has(projectKey.toUpperCase())) continue;
    const live = list.filter((i) => bucketOf(i.status, cfg) !== "dropped");
    const changedThisWeek = live.filter((i) => inWindow(i.updatedAt));
    if (changedThisWeek.length === 0) continue;

    const count = (pool: StatusIssue[], bucket: IssueBucket) =>
      pool.filter((i) => bucketOf(i.status, cfg) === bucket).length;
    const bucketed = (pool: StatusIssue[], bucket: IssueBucket) =>
      pool.filter((i) => bucketOf(i.status, cfg) === bucket);

    const inProgressIssues = bucketed(live, "in_progress");
    const acceptanceIssues = bucketed(live, "acceptance");
    const todoIssues = bucketed(live, "todo");

    const stuck: StuckIssue[] = live
      .filter((i) => bucketOf(i.status, cfg) === "in_progress" && isStuck(i, cfg))
      .map((i) => ({
        key: i.key,
        summary: i.summary,
        assignee: i.assignee,
        status: i.status,
        age: ageLabel(i),
        hours: i.inProgressSeconds != null && i.inProgressSeconds > 0
          ? i.inProgressSeconds / 3600
          : (i.inProgressDays ?? 0) * 24,
      }))
      .sort((a, b) => b.hours - a.hours);

    const awaitingTest = live.filter((i) => bucketOf(i.status, cfg) === "testing");
    const isTestType = (i: StatusIssue) =>
      cfg.testIssueTypes.some((t) => t.toLowerCase() === (i.type ?? "").toLowerCase());
    const pendingTestExecutionIssues = live.filter(
      (i) => bucketOf(i.status, cfg) === "todo" && isTestType(i)
    );
    const inProgressTestExecutionIssues = live.filter(
      (i) => bucketOf(i.status, cfg) === "in_progress" && isTestType(i)
    );
    // Subset of awaitingTest above (same "testing" bucket), narrowed to Test
    // Execution-type issues so the card can call out execution work waiting
    // for test/review specifically, not just any issue type in that status.
    const testingTestExecutionIssues = awaitingTest.filter(isTestType);

    // Epics ranked by how much moved in them this week.
    const epicMap = new Map<string, StatusIssue[]>();
    for (const i of live) {
      const key = i.epicKey ?? "(no epic)";
      const bucketList = epicMap.get(key) ?? [];
      bucketList.push(i);
      epicMap.set(key, bucketList);
    }
    const epics: EpicStatus[] = [];
    for (const [key, members] of epicMap) {
      const changed = members.filter((i) => inWindow(i.updatedAt)).length;
      if (changed === 0) continue;
      epics.push({
        key,
        summary: members.find((m) => m.epicSummary)?.epicSummary ?? null,
        changed,
        shipped: members.filter((i) => bucketOf(i.status, cfg) === "shipped" && inWindow(i.updatedAt)).length,
        inProgress: count(members, "in_progress"),
        testing: count(members, "testing"),
        acceptance: count(members, "acceptance"),
        todo: count(members, "todo"),
        stuck: members.filter(
          (i) => bucketOf(i.status, cfg) === "in_progress" && isStuck(i, cfg)
        ).length,
      });
    }
    epics.sort((a, b) => b.changed - a.changed || a.key.localeCompare(b.key));

    projects.push({
      projectKey,
      changed: changedThisWeek.length,
      shipped: changedThisWeek.filter((i) => bucketOf(i.status, cfg) === "shipped").length,
      inProgress: inProgressIssues.length,
      testing: awaitingTest.length,
      acceptance: acceptanceIssues.length,
      todo: todoIssues.length,
      inProgressIssues,
      acceptanceIssues,
      todoIssues,
      epics,
      stuck,
      awaitingTest,
      pendingTestExecutions: pendingTestExecutionIssues.length,
      pendingTestExecutionIssues,
      inProgressTestExecutions: inProgressTestExecutionIssues.length,
      inProgressTestExecutionIssues,
      testingTestExecutions: testingTestExecutionIssues.length,
      testingTestExecutionIssues,
    });
  }

  projects.sort((a, b) => b.changed - a.changed || a.projectKey.localeCompare(b.projectKey));
  return { since, until, projects, usedCalendarFallback: measured === 0 };
}
