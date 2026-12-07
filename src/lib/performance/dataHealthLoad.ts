import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { getJiraCreds } from "./jira";
import { getGithubCreds } from "@/lib/scm/github";
import { getAtlassianSiteCreds, isConfluenceEnabled } from "./confluence";
import {
  QUALITY_CHECKS,
  RECENT_DAYS,
  SOURCE_LABELS,
  confluenceExpectedInterval,
  consecutiveFailures,
  durationSeconds,
  evaluateSource,
  githubExpectedInterval,
  githubRecordsProcessed,
  jiraExpectedInterval,
  jiraRecordsProcessed,
  overallState,
  severityFor,
  staleAfterMs,
  stateCounts,
  syncGaps,
  truncateError,
  type Attempt,
  type AttemptStatus,
  type HealthState,
  type Interval,
  type Severity,
  type SourceInput,
  type SourceKey,
} from "./dataHealth";

// Reads what the app already records and hands it to the pure rules in dataHealth.ts. It only reads the local database and
// the settings table: no Jira, GitHub or Confluence request is made here, and nothing is written.

const DAY_MS = 86_400_000;
const HISTORY_RUNS = 30;
const GAP_WINDOW_DAYS = 60;

export type RunView = {
  id: number;
  status: AttemptStatus;
  startedAt: string;
  durationSeconds: number | null;
  records: number | null;
  error: string | null;
};

export type SourceReport = {
  key: SourceKey;
  label: string;
  /** Whether credentials are present and the integration is switched on. */
  configured: boolean;
  integration: string;
  schedule: { label: string | null; reason: string | null; intervalMs: number | null; staleAfterMs: number | null };
  state: HealthState;
  reason: string;
  lastSuccessAt: string | null;
  ageMs: number | null;
  /** Null when the source keeps no record of attempts. */
  lastAttempt: { status: AttemptStatus; startedAt: string; durationSeconds: number | null; error: string | null } | null;
  attemptsTracked: boolean;
  lastRecords: number | null;
  /** What the app stores for this source right now (a stock, not a per-run figure), when it can be counted. */
  stored: { label: string; count: number; latestAt: string | null } | null;
  consecutiveFailures: number | null;
  recentErrors: { at: string; error: string }[];
  runs: RunView[];
  gaps: { from: string; to: string; hours: number }[];
  gapNote: string | null;
  /** What this source cannot tell us, in plain words. */
  limitations: string[];
};

type Settings = {
  jiraSchedule: Parameters<typeof jiraExpectedInterval>[0];
  githubFrequency: string | null;
};

async function readSchedules(): Promise<Settings> {
  const [enabled, frequency, weekdays, customDays, github] = await Promise.all([
    getSetting<boolean>("performance.auto_sync_enabled"),
    getSetting<string>("performance.auto_sync_frequency"),
    getSetting<number[]>("performance.auto_sync_weekdays"),
    getSetting<number>("performance.auto_sync_custom_days"),
    getSetting<string>("scm.auto_sync_frequency"),
  ]);
  return {
    jiraSchedule: {
      enabled: Boolean(enabled),
      frequency: typeof frequency === "string" ? frequency : null,
      weekdays: Array.isArray(weekdays) ? weekdays.map(Number) : [],
      customDays: Number(customDays) || 1,
    },
    githubFrequency: typeof github === "string" ? github : null,
  };
}

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const completed = (status: string) => status === "success" || status === "warning";
const asStatus = (status: string): AttemptStatus => (status === "success" || status === "warning" || status === "failed" ? status : "running");

function intervalView(i: Interval) {
  return i.ms === null
    ? { label: null, reason: i.reason, intervalMs: null, staleAfterMs: null }
    : { label: i.label, reason: null, intervalMs: i.ms, staleAfterMs: staleAfterMs(i.ms, i.slackMs) };
}

type RunRow = { id: number; status: string; startedAt: Date; finishedAt: Date | null; summary: string | null; error: string | null };

function viewRuns(rows: RunRow[], records: (summary: string | null) => number | null): RunView[] {
  return rows.map((r) => ({
    id: r.id,
    status: asStatus(r.status),
    startedAt: r.startedAt.toISOString(),
    durationSeconds: durationSeconds(r),
    records: records(r.summary),
    error: truncateError(r.error),
  }));
}

function reportFromRuns(args: {
  key: "jira" | "github";
  configured: boolean;
  integration: string;
  notConfiguredReason: string;
  interval: Interval;
  rows: RunRow[];
  lastSuccess: RunRow | null;
  successTimes: Date[];
  records: (summary: string | null) => number | null;
  now: Date;
  withHistory: boolean;
}): SourceReport {
  const { rows, lastSuccess, interval, now } = args;
  const newest = rows[0] ?? null;
  const lastAttempt: Attempt | null = newest
    ? { status: asStatus(newest.status), startedAt: newest.startedAt, finishedAt: newest.finishedAt, error: newest.error }
    : null;
  const lastSuccessAt = lastSuccess ? (lastSuccess.finishedAt ?? lastSuccess.startedAt) : null;
  const input: SourceInput = { configured: args.configured, notConfiguredReason: args.notConfiguredReason, interval, lastSuccessAt, lastAttempt, tracksAttempts: true };
  const evaluation = evaluateSource(input, now);
  const gaps =
    interval.ms === null
      ? []
      : syncGaps(args.successTimes, staleAfterMs(interval.ms, interval.slackMs), now, new Date(now.getTime() - GAP_WINDOW_DAYS * DAY_MS));
  return {
    key: args.key,
    label: SOURCE_LABELS[args.key],
    configured: args.configured,
    integration: args.integration,
    schedule: intervalView(interval),
    state: evaluation.state,
    reason: evaluation.reason,
    lastSuccessAt: iso(lastSuccessAt),
    ageMs: evaluation.ageMs,
    lastAttempt: newest
      ? { status: asStatus(newest.status), startedAt: newest.startedAt.toISOString(), durationSeconds: durationSeconds(newest), error: truncateError(newest.error) }
      : null,
    attemptsTracked: true,
    lastRecords: lastSuccess ? args.records(lastSuccess.summary) : null,
    stored: null,
    consecutiveFailures: consecutiveFailures(rows.map((r) => ({ status: asStatus(r.status) }))),
    recentErrors: args.withHistory
      ? rows.filter((r) => r.status === "failed" && r.error).slice(0, 5).map((r) => ({ at: r.startedAt.toISOString(), error: truncateError(r.error)! }))
      : [],
    runs: args.withHistory ? viewRuns(rows, args.records) : [],
    gaps: gaps.map((g) => ({ from: g.from.toISOString(), to: g.to.toISOString(), hours: g.hours })),
    gapNote:
      "Measured against the schedule as it is set now. If the schedule was different earlier, an older gap may be by design. Runs before the first recorded success are not counted.",
    limitations: [],
  };
}

const runSelect = { id: true, status: true, startedAt: true, finishedAt: true, summary: true, error: true } as const;

/** Every source's state. `withHistory` adds the run list, recent errors and gaps the Data Health page shows. */
export async function loadSourceReports(now: Date, withHistory: boolean): Promise<SourceReport[]> {
  const schedules = await readSchedules();
  const since = new Date(now.getTime() - 90 * DAY_MS);
  const jiraWhere = { mode: { not: "custom" } } as const;
  const [jiraCreds, githubCreds, confluenceOn, atlassian] = await Promise.all([getJiraCreds(), getGithubCreds(), isConfluenceEnabled(), getAtlassianSiteCreds()]);
  const [jiraRows, jiraSuccess, jiraTimes, ghRows, ghSuccess, ghTimes, confluenceLast, confluenceStats] = await Promise.all([
    prisma.jiraSyncRun.findMany({ where: jiraWhere, orderBy: { startedAt: "desc" }, take: withHistory ? HISTORY_RUNS : 1, select: runSelect }),
    prisma.jiraSyncRun.findFirst({ where: { ...jiraWhere, status: "success" }, orderBy: { startedAt: "desc" }, select: runSelect }),
    withHistory
      ? prisma.jiraSyncRun.findMany({ where: { ...jiraWhere, status: "success", startedAt: { gte: since } }, orderBy: { startedAt: "asc" }, select: { startedAt: true } })
      : Promise.resolve([] as { startedAt: Date }[]),
    prisma.scmSyncRun.findMany({ where: { provider: "github" }, orderBy: { startedAt: "desc" }, take: withHistory ? HISTORY_RUNS : 1, select: runSelect }),
    prisma.scmSyncRun.findFirst({ where: { provider: "github", status: { in: ["success", "warning"] } }, orderBy: { startedAt: "desc" }, select: runSelect }),
    withHistory
      ? prisma.scmSyncRun.findMany({ where: { provider: "github", status: { in: ["success", "warning"] }, startedAt: { gte: since } }, orderBy: { startedAt: "asc" }, select: { startedAt: true } })
      : Promise.resolve([] as { startedAt: Date }[]),
    getSetting<string>("confluence.last_sync_at"),
    // The page count is only for the Data Health page; the dashboard indicator does not need it.
    withHistory ? prisma.confluencePageActivity.aggregate({ _count: { _all: true }, _max: { updatedAt: true } }) : Promise.resolve(null),
  ]);

  const jira = reportFromRuns({
    key: "jira",
    configured: jiraCreds !== null,
    integration: jiraCreds !== null ? "Connected" : "Not configured",
    notConfiguredReason: "Jira is not configured or is switched off.",
    interval: jiraExpectedInterval(schedules.jiraSchedule),
    rows: jiraRows,
    lastSuccess: jiraSuccess,
    successTimes: jiraTimes.map((r) => r.startedAt),
    records: jiraRecordsProcessed,
    now,
    withHistory,
  });
  const github = reportFromRuns({
    key: "github",
    configured: githubCreds !== null,
    integration: githubCreds !== null ? "Connected" : "Not configured",
    notConfiguredReason: "GitHub is not configured or is switched off.",
    interval: githubExpectedInterval(schedules.githubFrequency),
    rows: ghRows,
    lastSuccess: ghSuccess && completed(ghSuccess.status) ? ghSuccess : null,
    successTimes: ghTimes.map((r) => r.startedAt),
    records: githubRecordsProcessed,
    now,
    withHistory,
  });
  github.limitations = ["A run that finished with warnings counts as completed; its warnings are in the run summary, not shown here."];

  // Confluence keeps no run history: the scheduler stores only the time of the last successful sync.
  const confluenceConfigured = confluenceOn && atlassian !== null;
  const confluenceInterval = confluenceExpectedInterval();
  const lastConfluence = confluenceLast ? new Date(confluenceLast) : null;
  const lastConfluenceValid = lastConfluence && !Number.isNaN(lastConfluence.getTime()) ? lastConfluence : null;
  const confluenceEval = evaluateSource(
    {
      configured: confluenceConfigured,
      notConfiguredReason: confluenceOn ? "Atlassian credentials are incomplete." : "Confluence is switched off.",
      interval: confluenceInterval,
      lastSuccessAt: lastConfluenceValid,
      lastAttempt: null,
      tracksAttempts: false,
    },
    now
  );
  const confluence: SourceReport = {
    key: "confluence",
    label: SOURCE_LABELS.confluence,
    configured: confluenceConfigured,
    integration: confluenceConfigured ? "Connected" : confluenceOn ? "Credentials incomplete" : "Off",
    schedule: intervalView(confluenceInterval),
    state: confluenceEval.state,
    reason: confluenceEval.reason,
    lastSuccessAt: iso(lastConfluenceValid),
    ageMs: confluenceEval.ageMs,
    lastAttempt: null,
    attemptsTracked: false,
    lastRecords: null,
    stored: confluenceStats ? { label: "Pages stored", count: confluenceStats._count._all, latestAt: iso(confluenceStats._max.updatedAt) } : null,
    consecutiveFailures: null,
    recentErrors: [],
    runs: [],
    gaps: [],
    gapNote: null,
    limitations: [
      "Only the time of the last successful sync is recorded. Failed attempts, run duration and records processed per run are not tracked, so a failing Confluence sync can only show up here as stale.",
    ],
  };
  return [jira, github, confluence];
}

export type Freshness = { overall: HealthState; counts: Record<HealthState, number> };

export function summarizeSources(sources: SourceReport[]): Freshness {
  return {
    overall: overallState(sources.map((s) => ({ state: s.state, configured: s.configured, scheduled: s.schedule.intervalMs !== null }))),
    counts: stateCounts(sources.map((s) => s.state)),
  };
}

// ---------- data quality ----------

export type QualityRow = { title: string; detail: string };
export type QualityResult = {
  id: string;
  source: string;
  title: string;
  description: string;
  severity: Severity;
  /** Null when the check does not apply (the integration is off). */
  count: number | null;
  note: string | null;
};

// Effective squad as the roster context resolves it: the matched roster member's squad (Jira account id first, then name),
// falling back to the Jira user's own squad.
const SQUAD_MISSING = Prisma.sql`
  NOT EXISTS (
    SELECT 1 FROM squad_roster_members r
    WHERE (u.jira_account_id IS NOT NULL AND r.jira_account_id = u.jira_account_id OR lower(r.name) = lower(u.name))
      AND NULLIF(btrim(COALESCE(r.squad, '')), '') IS NOT NULL
  ) AND NULLIF(btrim(COALESCE(u.squad, '')), '') IS NULL`;

const ROSTER_MATCH = Prisma.sql`(u.jira_account_id IS NOT NULL AND r.jira_account_id = u.jira_account_id OR lower(r.name) = lower(u.name))`;
const ACTIVE_USER = Prisma.sql`u.deleted_at IS NULL AND u.is_active`;
// RECENT_DAYS is a constant number, so it is written into the SQL rather than sent as a parameter.
const RECENT = Prisma.raw(`now() - interval '${Math.trunc(RECENT_DAYS)} days'`);

type Fragment = { from: Prisma.Sql; where: Prisma.Sql; title: Prisma.Sql; detail: Prisma.Sql; order: Prisma.Sql };

const FRAGMENTS: Record<string, Fragment> = {
  issues_assignee_no_squad: {
    from: Prisma.sql`jira_issues i JOIN jira_users u ON u.id = i.assignee_id`,
    where: Prisma.sql`i.deleted_at IS NULL AND i.updated_date >= ${RECENT} AND ${ACTIVE_USER} AND ${SQUAD_MISSING}`,
    title: Prisma.sql`i.issue_key`,
    detail: Prisma.sql`'assigned to ' || u.name`,
    order: Prisma.sql`i.issue_key`,
  },
  users_not_on_roster: {
    from: Prisma.sql`jira_users u`,
    where: Prisma.sql`${ACTIVE_USER} AND NOT EXISTS (SELECT 1 FROM squad_roster_members r WHERE ${ROSTER_MATCH})
      AND EXISTS (SELECT 1 FROM jira_issues w WHERE w.assignee_id = u.id AND w.deleted_at IS NULL AND w.updated_date >= ${RECENT})`,
    title: Prisma.sql`u.name`,
    detail: Prisma.sql`concat_ws(' · ', NULLIF(u.role, ''), NULLIF(u.tribe, ''), NULLIF(u.squad, ''))`,
    order: Prisma.sql`u.name, u.id`,
  },
  roster_without_jira_user: {
    from: Prisma.sql`squad_roster_members r`,
    where: Prisma.sql`NOT EXISTS (SELECT 1 FROM jira_users u WHERE ${ACTIVE_USER} AND ${ROSTER_MATCH})`,
    title: Prisma.sql`r.name`,
    detail: Prisma.sql`concat_ws(' · ', NULLIF(r.division, ''), NULLIF(r.squad, ''))`,
    order: Prisma.sql`r.name, r.id`,
  },
  issues_missing_created_date: {
    from: Prisma.sql`jira_issues i LEFT JOIN jira_projects p ON p.id = i.project_id`,
    where: Prisma.sql`i.deleted_at IS NULL AND i.created_date IS NULL`,
    title: Prisma.sql`i.issue_key`,
    detail: Prisma.sql`COALESCE(p.project_key, 'no project')`,
    order: Prisma.sql`i.issue_key`,
  },
  issues_resolved_before_created: {
    from: Prisma.sql`jira_issues i`,
    where: Prisma.sql`i.deleted_at IS NULL AND i.resolution_date < i.created_date`,
    title: Prisma.sql`i.issue_key`,
    detail: Prisma.sql`'created ' || to_char(i.created_date, 'YYYY-MM-DD') || ', resolved ' || to_char(i.resolution_date, 'YYYY-MM-DD')`,
    order: Prisma.sql`i.issue_key`,
  },
  issues_missing_project: {
    from: Prisma.sql`jira_issues i`,
    where: Prisma.sql`i.deleted_at IS NULL AND i.project_id IS NULL`,
    title: Prisma.sql`i.issue_key`,
    detail: Prisma.sql`'created ' || COALESCE(to_char(i.created_date, 'YYYY-MM-DD'), 'unknown')`,
    order: Prisma.sql`i.issue_key`,
  },
  issues_project_mismatch: {
    from: Prisma.sql`jira_issues i JOIN jira_projects p ON p.id = i.project_id`,
    where: Prisma.sql`i.deleted_at IS NULL AND (p.deleted_at IS NOT NULL OR split_part(i.issue_key, '-', 1) <> p.project_key)`,
    title: Prisma.sql`i.issue_key`,
    detail: Prisma.sql`'linked to project ' || p.project_key || CASE WHEN p.deleted_at IS NOT NULL THEN ' (removed)' ELSE '' END`,
    order: Prisma.sql`i.issue_key`,
  },
  duplicate_jira_emails: {
    from: Prisma.sql`jira_users u`,
    where: Prisma.sql`${ACTIVE_USER} AND NULLIF(btrim(u.email), '') IS NOT NULL AND lower(btrim(u.email)) IN (
      SELECT lower(btrim(x.email)) FROM jira_users x WHERE x.deleted_at IS NULL AND x.is_active AND NULLIF(btrim(x.email), '') IS NOT NULL
      GROUP BY 1 HAVING count(*) > 1)`,
    title: Prisma.sql`u.name`,
    detail: Prisma.sql`left(btrim(u.email), 1) || '***@' || split_part(btrim(u.email), '@', 2)`,
    order: Prisma.sql`lower(btrim(u.email)), u.id`,
  },
  duplicate_roster_accounts: {
    from: Prisma.sql`squad_roster_members r`,
    where: Prisma.sql`NULLIF(btrim(r.jira_account_id), '') IS NOT NULL AND r.jira_account_id IN (
      SELECT x.jira_account_id FROM squad_roster_members x WHERE NULLIF(btrim(x.jira_account_id), '') IS NOT NULL GROUP BY 1 HAVING count(*) > 1)`,
    title: Prisma.sql`r.name`,
    detail: Prisma.sql`'Jira account ' || r.jira_account_id`,
    order: Prisma.sql`r.jira_account_id, r.id`,
  },
  duplicate_roster_github: {
    from: Prisma.sql`squad_roster_members r`,
    where: Prisma.sql`NULLIF(btrim(r.github_login), '') IS NOT NULL AND lower(btrim(r.github_login)) IN (
      SELECT lower(btrim(x.github_login)) FROM squad_roster_members x WHERE NULLIF(btrim(x.github_login), '') IS NOT NULL GROUP BY 1 HAVING count(*) > 1)`,
    title: Prisma.sql`r.name`,
    detail: Prisma.sql`'GitHub login ' || r.github_login`,
    order: Prisma.sql`lower(btrim(r.github_login)), r.id`,
  },
  github_incomplete_references: {
    from: Prisma.sql`scm_activities a`,
    where: Prisma.sql`a.provider = 'github' AND (NULLIF(btrim(COALESCE(a.external_id, '')), '') IS NULL OR NULLIF(btrim(COALESCE(a.url, '')), '') IS NULL
      OR (NULLIF(btrim(COALESCE(a.author_email, '')), '') IS NULL AND NULLIF(btrim(COALESCE(a.author_handle, '')), '') IS NULL))`,
    title: Prisma.sql`a.kind || ' #' || a.id`,
    detail: Prisma.sql`concat_ws(', ', CASE WHEN NULLIF(btrim(COALESCE(a.external_id, '')), '') IS NULL THEN 'no external id' END,
      CASE WHEN NULLIF(btrim(COALESCE(a.url, '')), '') IS NULL THEN 'no link' END,
      CASE WHEN NULLIF(btrim(COALESCE(a.author_email, '')), '') IS NULL AND NULLIF(btrim(COALESCE(a.author_handle, '')), '') IS NULL THEN 'no author' END)`,
    order: Prisma.sql`a.id`,
  },
  confluence_missing_creator: {
    from: Prisma.sql`confluence_page_activity c`,
    where: Prisma.sql`NULLIF(btrim(COALESCE(c.creator_account_id, '')), '') IS NULL`,
    title: Prisma.sql`COALESCE(NULLIF(c.title, ''), 'Page ' || c.page_id)`,
    detail: Prisma.sql`'page ' || c.page_id`,
    order: Prisma.sql`c.id`,
  },
};

export const DRILLDOWN_LIMIT = 50;

/**
 * Whose records a check may count. `visibleIds` is the viewer's performance visibility (section 2.4): the Jira user ids they may see,
 * or null for everyone. Only the check about issues whose assignee has no squad uses it: people the viewer cannot see are outside
 * their watch, and counting their issues would report gaps in squads and projects the viewer's own dashboards already leave out.
 * An empty list counts nothing.
 */
export type QualityScope = { visibleIds: number[] | null };

function fragmentFor(id: string, scope?: QualityScope): Fragment | null {
  const f = FRAGMENTS[id];
  if (!f) return null;
  if (id === "issues_assignee_no_squad" && scope?.visibleIds) {
    return { ...f, where: Prisma.sql`${f.where} AND u.id = ANY(${scope.visibleIds}::int[])` };
  }
  return f;
}

/** The SQL behind one check's count, as text: for reviewing it and for running it by hand. */
export function qualityCountSql(id: string, scope?: QualityScope): string | null {
  const f = fragmentFor(id, scope);
  return f ? Prisma.sql`SELECT count(*)::int AS n FROM ${f.from} WHERE ${f.where}`.text : null;
}

/** The SQL behind one check's record list, with the row limit filled in, for reviewing it and running it by hand. */
export function qualityRowsSqlForReview(id: string): string | null {
  const f = FRAGMENTS[id];
  if (!f) return null;
  return Prisma.sql`SELECT ${f.title} AS title, ${f.detail} AS detail FROM ${f.from} WHERE ${f.where} ORDER BY ${f.order} LIMIT ${DRILLDOWN_LIMIT}`.text.replace("$1", String(DRILLDOWN_LIMIT));
}

/** One data-quality count (the same SQL the Data Health page uses), for rules that compare it with a limit. Null for an unknown check. */
export async function loadQualityCount(id: string, scope?: QualityScope): Promise<number | null> {
  const f = fragmentFor(id, scope);
  return f ? countOf(f) : null;
}

async function countOf(f: Fragment): Promise<number> {
  const rows = await prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM ${f.from} WHERE ${f.where}`);
  return rows[0]?.n ?? 0;
}

export async function loadQualityDrilldown(id: string, scope?: QualityScope): Promise<{ total: number; rows: QualityRow[]; limit: number } | null> {
  const f = fragmentFor(id, scope);
  if (!f) return null;
  const total = await countOf(f);
  const rows = await prisma.$queryRaw<QualityRow[]>(
    Prisma.sql`SELECT ${f.title} AS title, ${f.detail} AS detail FROM ${f.from} WHERE ${f.where} ORDER BY ${f.order} LIMIT ${DRILLDOWN_LIMIT}`
  );
  return { total, rows, limit: DRILLDOWN_LIMIT };
}

export async function loadQuality(sources: SourceReport[], scope?: QualityScope): Promise<QualityResult[]> {
  const on = (key: SourceKey) => sources.find((s) => s.key === key)?.configured ?? false;
  const out: QualityResult[] = [];
  for (const def of QUALITY_CHECKS) {
    const sourceOff = (def.source === "github" || def.source === "confluence") && !on(def.source);
    if (sourceOff) {
      out.push({ id: def.id, source: def.source, title: def.title, description: def.description, severity: "ok", count: null, note: `Not checked: ${SOURCE_LABELS[def.source as SourceKey]} is not configured or is switched off.` });
      continue;
    }
    const count = await countOf(fragmentFor(def.id, scope)!);
    out.push({ id: def.id, source: def.source, title: def.title, description: def.description, severity: severityFor(def, count), count, note: null });
  }
  return out;
}

export type DataHealthReport = {
  generatedAt: string;
  overall: HealthState;
  counts: Record<HealthState, number>;
  latestUpdateAt: string | null;
  sources: SourceReport[];
  quality: QualityResult[];
  limitations: string[];
};

export async function loadDataHealth(now = new Date(), scope?: QualityScope): Promise<DataHealthReport> {
  const sources = await loadSourceReports(now, true);
  const [quality] = await Promise.all([loadQuality(sources, scope)]);
  const summary = summarizeSources(sources);
  const latest = sources.map((s) => s.lastSuccessAt).filter((v): v is string => v !== null).sort().pop() ?? null;
  return {
    generatedAt: now.toISOString(),
    overall: summary.overall,
    counts: summary.counts,
    latestUpdateAt: latest,
    sources,
    quality,
    limitations: [
      "Freshness thresholds are derived from each source's schedule plus an allowance; the app has no configured freshness setting of its own.",
      "Only Jira and GitHub keep a history of sync attempts. Confluence records only its last successful sync.",
      "The app does not record when an integration was switched on or off, so a period with no data cannot be told apart from a period before the integration was set up. Gap checks use sync history only, and only from the first recorded success.",
      "Jira issue counts per month are not used as a gap check: a month with no issues can be genuine.",
    ],
  };
}

const FRESHNESS_TTL_MS = 60_000;
let freshnessCache: { at: number; value: Promise<Freshness> } | null = null;

export function resetFreshnessCache() {
  freshnessCache = null;
}

/**
 * Just the overall state, for the dashboard indicator. It reads the newest run and the last success of each source (a handful
 * of indexed single-row lookups) and is shared for a minute, so opening the dashboard does not add a query per visitor.
 * A failed read is not cached and is never turned into a state.
 */
export function loadOverallFreshness(now?: Date): Promise<Freshness> {
  if (now) return loadSourceReports(now, false).then(summarizeSources);
  const t = Date.now();
  if (freshnessCache && t - freshnessCache.at < FRESHNESS_TTL_MS) return freshnessCache.value;
  const value = loadSourceReports(new Date(t), false).then(summarizeSources);
  freshnessCache = { at: t, value };
  value.catch(() => {
    if (freshnessCache?.value === value) freshnessCache = null;
  });
  return value;
}
