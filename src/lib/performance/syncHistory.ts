import { prisma } from "@/lib/db";

export type SyncHistorySource = "jira" | "github";
export type SyncRunTrigger = "cron" | "manual" | "unknown";

export type SyncHistoryRow = {
  id: number;
  source: SyncHistorySource;
  status: string;
  scope: string;
  mode: string | null;
  trigger: SyncRunTrigger;
  startedAt: string;
  finishedAt: string | null;
  summaryLine: string | null;
  error: string | null;
};

const DEFAULT_LIMIT = 12;

/** Cron runs use `auto:…`; manual runs use `manual:…`. Older rows may have neither. */
export function inferSyncTrigger(
  scope: string,
  source?: SyncHistorySource,
  mode?: string | null
): SyncRunTrigger {
  if (scope.startsWith("auto:")) return "cron";
  if (scope.startsWith("manual:")) return "manual";
  // Legacy GitHub rows stored the org name with no prefix; only cron used auto:.
  if (source === "github") return "manual";
  // Legacy Jira: scheduler wrote incremental `updated >= …`; Settings full sync
  // wrote `created >= …`. First-ever cron full pulls also used created — rare.
  const bare = displaySyncScope(scope);
  if (/^updated\b/i.test(bare) || mode === "incremental") return "cron";
  if (/^created\b/i.test(bare) || mode === "full") return "manual";
  return "unknown";
}

export function displaySyncScope(scope: string): string {
  return scope.replace(/^(auto|manual):/, "");
}

function asRecord(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Human-readable one-liner from a Jira sync run summary JSON. */
export function formatJiraSyncSummary(raw: string | null | undefined): string | null {
  const s = asRecord(raw);
  if (!s) return null;
  const parts: string[] = [];
  const issues = num(s.issuesSynced);
  const appended = num(s.rowsAppended);
  const skipped = num(s.rowsSkipped);
  const users = num(s.usersUpserted);
  const statuses = num(s.statusesSynced);
  if (issues != null) parts.push(`${issues} issue${issues === 1 ? "" : "s"}`);
  if (appended != null) parts.push(`${appended} snapshot${appended === 1 ? "" : "s"}`);
  if (skipped != null && skipped > 0) parts.push(`${skipped} unchanged`);
  if (users != null && users > 0) parts.push(`${users} user${users === 1 ? "" : "s"}`);
  if (statuses != null && statuses > 0) parts.push(`${statuses} status${statuses === 1 ? "" : "es"}`);
  if (s.truncated === true) parts.push("truncated");
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Human-readable one-liner from a custom-JQL sync run's running-totals
 * summary JSON (`CustomJqlRunSummary` in sync.ts). */
export function formatCustomJqlSyncSummary(raw: string | null | undefined): string | null {
  const s = asRecord(raw);
  if (!s) return null;
  const parts: string[] = [];
  const processed = num(s.totalProcessed);
  const created = num(s.newIssues);
  const updated = num(s.updatedIssues);
  if (processed != null) parts.push(`${processed} processed`);
  if (created != null) parts.push(`${created} new`);
  if (updated != null) parts.push(`${updated} updated`);
  if (Array.isArray(s.errors) && s.errors.length > 0) parts.push(`${s.errors.length} error${s.errors.length === 1 ? "" : "s"}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Human-readable one-liner from a GitHub/SCM sync run summary JSON. */
export function formatGithubSyncSummary(raw: string | null | undefined): string | null {
  const s = asRecord(raw);
  if (!s) return null;
  const parts: string[] = [];
  const prs = num(s.prs);
  const commits = num(s.commits);
  const issues = num(s.issues);
  const comments = num(s.comments);
  const repos = num(s.repos);
  const persisted = num(s.events_persisted);
  if (prs != null) parts.push(`${prs} PR${prs === 1 ? "" : "s"}`);
  if (commits != null) parts.push(`${commits} commit${commits === 1 ? "" : "s"}`);
  if (issues != null) parts.push(`${issues} issue${issues === 1 ? "" : "s"}`);
  if (comments != null) parts.push(`${comments} comment${comments === 1 ? "" : "s"}`);
  if (repos != null) parts.push(`${repos} repo${repos === 1 ? "" : "s"}`);
  if (persisted != null) parts.push(`${persisted} saved`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export async function loadRecentSyncHistory(limit = DEFAULT_LIMIT): Promise<{
  jira: SyncHistoryRow[];
  github: SyncHistoryRow[];
}> {
  const take = Math.max(1, Math.min(50, limit));
  const [jiraRows, githubRows] = await Promise.all([
    prisma.jiraSyncRun.findMany({
      // Custom-JQL runs (Settings' separate "Custom JQL sync history" panel)
      // are deliberately excluded here so they never mix into this
      // date-scoped-sync-only history list.
      where: { mode: { not: "custom" } },
      orderBy: { startedAt: "desc" },
      take,
      select: {
        id: true,
        mode: true,
        scope: true,
        status: true,
        startedAt: true,
        finishedAt: true,
        summary: true,
        error: true,
      },
    }),
    prisma.scmSyncRun.findMany({
      where: { provider: "github" },
      orderBy: { startedAt: "desc" },
      take,
      select: {
        id: true,
        scope: true,
        status: true,
        startedAt: true,
        finishedAt: true,
        summary: true,
        error: true,
      },
    }),
  ]);

  return {
    jira: jiraRows.map((r) => ({
      id: r.id,
      source: "jira" as const,
      status: r.status,
      scope: displaySyncScope(r.scope),
      mode: r.mode,
      trigger: inferSyncTrigger(r.scope, "jira", r.mode),
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      summaryLine: formatJiraSyncSummary(r.summary),
      error: r.error,
    })),
    github: githubRows.map((r) => ({
      id: r.id,
      source: "github" as const,
      status: r.status,
      scope: displaySyncScope(r.scope),
      mode: null,
      trigger: inferSyncTrigger(r.scope, "github"),
      startedAt: r.startedAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      summaryLine: formatGithubSyncSummary(r.summary),
      error: r.error,
    })),
  };
}

const DEFAULT_CUSTOM_JQL_LIMIT = 5;

/** Recent custom-JQL sync runs (Settings' "Custom JQL sync history" panel) —
 * always manually triggered, so `trigger` is always "manual". */
export async function loadRecentCustomJqlSyncHistory(
  limit = DEFAULT_CUSTOM_JQL_LIMIT
): Promise<SyncHistoryRow[]> {
  const take = Math.max(1, Math.min(50, limit));
  const rows = await prisma.jiraSyncRun.findMany({
    where: { mode: "custom" },
    orderBy: { startedAt: "desc" },
    take,
    select: {
      id: true,
      mode: true,
      scope: true,
      status: true,
      startedAt: true,
      finishedAt: true,
      summary: true,
      error: true,
    },
  });
  return rows.map((r) => ({
    id: r.id,
    source: "jira" as const,
    status: r.status,
    scope: displaySyncScope(r.scope),
    mode: r.mode,
    trigger: "manual" as const,
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt?.toISOString() ?? null,
    summaryLine: formatCustomJqlSyncSummary(r.summary),
    error: r.error,
  }));
}
