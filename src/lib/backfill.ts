import { syncDb } from "@/lib/db";
import { randomUUID } from "node:crypto";
import { bumpCacheVersion, getCacheVersion } from "@/lib/settings";
import { getPerfConfig, type PerfConfig } from "@/lib/performance/config";
import { parseChartTimeInStatus } from "@/lib/performance/issues";
import { Prisma } from "@prisma/client";

// Typed columns only — raw_payload (the full Jira JSON blob) rides along on
// an unfiltered findMany and is never read by anything below.
const HISTORY_SELECT = {
  issuekey: true,
  summary: true,
  createdDate: true,
  updatedDate: true,
  resolvedDate: true,
  issuetype: true,
  status: true,
  priority: true,
  severity: true,
  project: true,
  service: true,
  parent: true,
  parentSummary: true,
  parentType: true,
  labels: true,
  storyPoints: true,
  storyPointEstimate: true,
  assignee: true,
  engineerAssignee: true,
  testerAssignee: true,
  owner: true,
  reporter: true,
  sprint: true,
  sprintCountRaw: true,
  chartTimeInStatus: true,
} satisfies Prisma.JiraTableHistorySelect;

type JiraTableHistory = Prisma.JiraTableHistoryGetPayload<{ select: typeof HISTORY_SELECT }>;

type Person = { accountId: string | null; name: string | null };

// Person fields in raw history are either a plain display name or a JSON blob
// with accountId/displayName (PRD §10.2 "parse accountId out of JSON blobs").
function parsePerson(raw: string | null): Person | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      const obj = Array.isArray(parsed) ? parsed[0] : parsed;
      if (obj && typeof obj === "object") {
        return {
          accountId: obj.accountId ?? obj.account_id ?? null,
          name: obj.displayName ?? obj.display_name ?? obj.name ?? null,
        };
      }
    } catch {
      // not JSON after all — treat as a plain name
    }
  }
  return { accountId: null, name: trimmed };
}

// PRD §10.2 — sprint_count from the raw sprint field; fallback 1 when a sprint name exists.
function sprintCount(row: JiraTableHistory): number {
  if (row.sprintCountRaw) {
    const n = Number(row.sprintCountRaw);
    if (Number.isInteger(n) && n > 0) return n;
    try {
      const parsed = JSON.parse(row.sprintCountRaw);
      if (Array.isArray(parsed)) return parsed.length;
    } catch {
      // fall through
    }
  }
  if (row.sprint) {
    const parts = row.sprint.split(",").map((s) => s.trim()).filter(Boolean);
    return Math.max(parts.length, 1);
  }
  return 0;
}

// Sum in-progress seconds out of a chart_time_in_status payload — shared
// §6.11 parser (JSON shapes + Jira's encoded string via the status-ref map).
function parseInProgressSeconds(
  raw: string | null,
  cfg: PerfConfig,
  statusNameByRefId: Map<string, string>
): bigint | null {
  const seconds = parseChartTimeInStatus(raw, cfg, statusNameByRefId);
  return seconds != null ? BigInt(seconds) : null;
}

async function upsertDimension(
  table: "jiraProject" | "jiraIssueType" | "jiraStatus" | "jiraPriority" | "jiraSeverity" | "jiraService",
  name: string | null,
  extra?: { projectKey?: string }
): Promise<number | null> {
  if (!name) return null;
  const trimmed = name.trim();
  if (!trimmed) return null;

  if (table === "jiraProject") {
    const key = extra?.projectKey ?? trimmed;
    const row = await syncDb().jiraProject.upsert({
      where: { projectKey: key },
      update: { name: trimmed, deletedAt: null },
      create: { projectKey: key, name: trimmed },
    });
    return row.id;
  }
  const args = {
    where: { name: trimmed },
    update: { deletedAt: null },
    create: { name: trimmed },
  };
  const row =
    table === "jiraIssueType"
      ? await syncDb().jiraIssueType.upsert(args)
      : table === "jiraStatus"
        ? await syncDb().jiraStatus.upsert(args)
        : table === "jiraSeverity"
          ? await syncDb().jiraSeverity.upsert(args)
          : table === "jiraService"
            ? await syncDb().jiraService.upsert(args)
            : await syncDb().jiraPriority.upsert(args);
  return row.id;
}

async function upsertJiraUser(person: Person | null): Promise<number | null> {
  if (!person || (!person.accountId && !person.name)) return null;
  if (person.accountId) {
    const row = await syncDb().jiraUser.upsert({
      where: { jiraAccountId: person.accountId },
      update: { name: person.name ?? undefined, deletedAt: null },
      create: { jiraAccountId: person.accountId, name: person.name ?? person.accountId },
    });
    return row.id;
  }
  const existing = await syncDb().jiraUser.findFirst({
    where: { name: person.name!, deletedAt: null },
  });
  if (existing) return existing.id;
  const row = await syncDb().jiraUser.create({ data: { name: person.name! } });
  return row.id;
}

export type BackfillResult = {
  issuesProcessed: number;
  /** issues actually written (differed from the star schema) */
  issuesWritten: number;
  usersUpserted: number;
  /** reset only: live issues soft-deleted because they left raw history */
  issuesArchived?: number;
  /** reset only: dimension rows soft-deleted because no live issue references them */
  dimensionsArchived?: number;
  /**
   * Whole-table runs only (no `issueKeys`). false = the run stopped at its deadline: call again with `resumeAfter: nextCursor` to continue.
   * A scoped run (the routine post-sync call) always completes and leaves these out.
   */
  /** issues skipped because their text exceeded `maxIssueBytes` (their star-schema rows are unchanged). Absent when there were none. */
  issuesOversized?: number;
  /** the first of them, with their sizes in bytes */
  oversized?: OversizedIssue[];
  completed?: boolean;
  nextCursor?: string | null;
  batches?: number;
  runId?: string;
};

export type OversizedIssue = { issueKey: string; bytes: number };

export type BackfillBatchInfo = { runId: string; batch: number; processed: number; written: number; cursor: string | null; ms: number };

export type BackfillOptions = {
  reset?: boolean;
  issueKeys?: string[];
  /** whole-table runs: continue after this issue key (the `nextCursor` of an earlier, unfinished run) */
  resumeAfter?: string | null;
  /** whole-table runs: no new batch starts after this time (epoch ms); the run then returns `completed: false` and a cursor */
  deadlineAt?: number;
  /** issues per batch (default 200). One batch is the unit of memory, of the write transaction and of the checkpoint. */
  issueBatchSize?: number;
  /** snapshot rows fetched per query inside a batch (default 500) */
  historyBatchSize?: number;
  /** a batch is cut short once the text it would hold passes this many bytes (default 4 MiB); a single larger issue still goes alone */
  rowByteBudget?: number;
  /**
   * An issue whose latest snapshot (plus the text already on its star-schema row) is bigger than this many bytes is not loaded at all: it is skipped
   * and reported (`oversized`, the audit row, a log line). Its star-schema row is left exactly as it was; nothing is truncated; the run goes on past it.
   * Default 6 MiB. Raise it (e.g. from the CLI, which has its own process and memory) to recover such an issue.
   */
  maxIssueBytes?: number;
  /** whole-table runs: how long the database lease lasts without a heartbeat (default 60 s; it is renewed before every batch) */
  leaseTtlMs?: number;
  /** called after each committed batch and awaited before the next one starts (a hook for progress reporting; tests also use it to interleave) */
  onBatch?: (info: BackfillBatchInfo) => void | Promise<void>;
};

export const DEFAULT_ISSUE_BATCH = 200;
export const DEFAULT_HISTORY_BATCH = 500;
export const DEFAULT_ROW_BYTE_BUDGET = 4 * 1024 * 1024;
/** An issue whose snapshot text is bigger than this is NEVER loaded (that would cost ~35x its size in RSS); it is reported and skipped, see OversizedIssue. */
export const DEFAULT_MAX_ISSUE_BYTES = 6 * 1024 * 1024;
const MAX_OVERSIZED_REPORTED = 50;
export const BACKFILL_LEASE_KEY = "performance.backfill_lease";
export const DEFAULT_LEASE_TTL_MS = 60_000;
const clampInt = (v: number | undefined, def: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Number.isFinite(v) ? Math.floor(v as number) : def));

/** A whole-table run was refused because another one holds the database lease (another request, another replica, or a process that has not yet finished shutting down). */
export class BackfillAlreadyRunningError extends Error {
  constructor() {
    super("A performance backfill is already running.");
    this.name = "BackfillAlreadyRunningError";
  }
}

/** This execution no longer owns the lease (it expired and another execution took over). Never retried; nothing of the failed step was committed. */
export class BackfillLeaseLostError extends Error {
  constructor() {
    super("the backfill lease was lost to another run");
    this.name = "BackfillLeaseLostError";
  }
}

/** A batch kept failing after its retries. Everything before `lastCursor` is committed; call again with `resumeAfter: lastCursor`. */
export class BackfillBatchError extends Error {
  constructor(
    message: string,
    readonly lastCursor: string | null,
    readonly batch: number,
    readonly processed: number,
    readonly runId: string,
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = "BackfillBatchError";
  }
}

/** Errors worth retrying: a dropped connection, a pool timeout, a deadlock or serialization failure. Anything else is a real bug. */
const TRANSIENT_PRISMA = new Set(["P1001", "P1002", "P1008", "P1017", "P2024", "P2028", "P2034"]);
export function isTransientDbError(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === "string" && (TRANSIENT_PRISMA.has(code) || ["40001", "40P01", "57P01", "08006", "08003", "ECONNRESET", "ETIMEDOUT"].includes(code))) return true;
  return /ECONNRESET|ETIMEDOUT|connection (terminated|closed|reset)|deadlock detected|could not serialize|Can't reach database/i.test(String((e as Error | null)?.message ?? ""));
}

// More than the size of the connection pool: after the server drops every connection (a restart, a failover) each retry discards one dead pooled connection.
const TX_TIMEOUT_MS = 30_000; // one batch is well under a second; this only bounds a stuck transaction
const BATCH_ATTEMPTS = 6;
const BATCH_BACKOFF_MS = 250;

/** Runs `fn`, retrying a TRANSIENT database error (see isTransientDbError) with backoff; anything else, or the last failure, is thrown. */
async function withTransientRetry<T>(fn: () => Promise<T>, onRetry?: (attempt: number, error: unknown) => void): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await fn();
    } catch (e) {
      if (n >= BATCH_ATTEMPTS || !isTransientDbError(e)) throw e;
      onRetry?.(n, e);
      await new Promise((r) => setTimeout(r, BATCH_BACKOFF_MS * n));
    }
  }
}

const MEMORY_LOG_EVERY = 10; // batches

function memory() {
  const m = process.memoryUsage();
  const mb = (n: number) => Math.round((n / 1024 / 1024) * 10) / 10;
  return { rssMb: mb(m.rss), heapUsedMb: mb(m.heapUsed), heapTotalMb: mb(m.heapTotal) };
}
function log(level: "log" | "warn" | "error", event: string, fields: Record<string, unknown>) {
  console[level](JSON.stringify({ scope: "perf-backfill", event, ...fields }));
}

// ---- the whole-table lease ------------------------------------------------------------------------------------------------------
// A lease row in the settings table (the same pattern as deletionStore.acquireLease), taken with ONE atomic statement and judged on the
// DATABASE's clock, so replicas and overlapping deploys cannot disagree about it. It is renewed (heartbeat) before every batch and
// expires by itself, so a process that is killed blocks the next run for at most `ttl`. Every statement checks the owner token, so a run
// that lost its lease (it stalled past the ttl and another run took over) can neither renew nor delete the new holder's lease.
const NOW_MS = Prisma.sql`(extract(epoch from clock_timestamp()) * 1000)::bigint`;

async function acquireLease(owner: string, ttlMs: number): Promise<boolean> {
  const rows = await syncDb().$queryRaw<{ key: string }[]>`
    insert into settings (key, value, updated_at)
    values (${BACKFILL_LEASE_KEY}, jsonb_build_object('owner', ${owner}::text, 'expiresAt', ${NOW_MS} + ${ttlMs}::bigint)::text, now())
    on conflict (key) do update set value = excluded.value, updated_at = now()
      where case when settings.value ~ '"expiresAt": *[0-9]' then (settings.value::jsonb ->> 'expiresAt')::bigint <= ${NOW_MS} else true end
    returning key`;
  return rows.length > 0;
}

/** false = the lease is no longer ours */
async function renewLease(owner: string, ttlMs: number): Promise<boolean> {
  const n = await syncDb().$executeRaw`
    update settings set value = jsonb_build_object('owner', ${owner}::text, 'expiresAt', ${NOW_MS} + ${ttlMs}::bigint)::text, updated_at = now()
    where key = ${BACKFILL_LEASE_KEY} and value ~ ('"owner": *"' || ${owner} || '"')`;
  return n > 0;
}

/**
 * FENCING. Run as the FIRST statement of every write transaction of a leased run: it renews the lease only if this execution is still the
 * recorded owner, and the UPDATE takes a row lock on the lease row that is held until the transaction ends. So:
 *  - a takeover (another execution's `insert ... on conflict do update` on that row) waits for this transaction to finish, and then finds a freshly
 *    renewed lease and is refused: there can never be a committed write from an execution that no longer owns the lease, nor two valid writers;
 *  - if the takeover already happened, the owner no longer matches, nothing is updated, and the transaction is rolled back before it wrote anything.
 * Ownership is the owner token, not the clock: a lease that merely expired but was not taken over is still ours and is renewed.
 */
async function assertLeaseInTransaction(tx: Prisma.TransactionClient, owner: string, ttlMs: number): Promise<void> {
  const n = await tx.$executeRaw`
    update settings set value = jsonb_build_object('owner', ${owner}::text, 'expiresAt', ${NOW_MS} + ${ttlMs}::bigint)::text, updated_at = now()
    where key = ${BACKFILL_LEASE_KEY} and value ~ ('"owner": *"' || ${owner} || '"')`;
  if (n === 0) throw new BackfillLeaseLostError();
}

async function releaseLease(owner: string): Promise<void> {
  await syncDb().$executeRaw`delete from settings where key = ${BACKFILL_LEASE_KEY} and value ~ ('"owner": *"' || ${owner} || '"')`;
}

const RESET_CHUNK = 400; // keep `issueKey IN (...)` under bind-variable limits

/**
 * `--reset` orphan purge (PRD §10.2). Identity-preserving by design: soft-delete
 * live jira_issue rows that no longer appear in raw history, plus non-identity
 * dimension rows nothing live references. jira_user (its ids anchor the §2.4
 * visibility scopes) and jira_status (its jira_reference_id drives §6.5/§6.11)
 * are deliberately left untouched. Soft-delete, not truncate — reversible, and
 * reads already filter `deletedAt: null`.
 */
async function archiveOrphans(db: Prisma.TransactionClient, orphanKeys: string[]): Promise<{ issuesArchived: number; dimensionsArchived: number }> {
  const now = new Date();

  // 1. Facts: live issues absent from the current raw-history snapshot set (the keys come from the database, see orphanIssueKeys).
  let issuesArchived = 0;
  for (let at = 0; at < orphanKeys.length; at += RESET_CHUNK) {
    const res = await db.jiraIssue.updateMany({
      where: { issueKey: { in: orphanKeys.slice(at, at + RESET_CHUNK) }, deletedAt: null },
      data: { deletedAt: now },
    });
    issuesArchived += res.count;
  }

  // 2. Dimensions: whatever no live issue points at anymore (users/statuses excluded).
  // The ids still in use, taken as DISTINCT values in the database: a handful of ints per column, however many issues there are.
  const distinct = async (col: "project_id" | "issue_type_id" | "priority_id" | "severity_id" | "service_id") =>
    new Set(
      (await db.$queryRawUnsafe<{ v: number }[]>(`SELECT DISTINCT ${col} AS v FROM jira_issues WHERE deleted_at IS NULL AND ${col} IS NOT NULL`)).map((r) => r.v)
    );
  const used = {
    project: await distinct("project_id"),
    issueType: await distinct("issue_type_id"),
    priority: await distinct("priority_id"),
    severity: await distinct("severity_id"),
    service: await distinct("service_id"),
  };
  const [p, t, pr, sev, svc] = await Promise.all([
    db.jiraProject.updateMany({ where: { deletedAt: null, id: { notIn: [...used.project] } }, data: { deletedAt: now } }),
    db.jiraIssueType.updateMany({ where: { deletedAt: null, id: { notIn: [...used.issueType] } }, data: { deletedAt: now } }),
    db.jiraPriority.updateMany({ where: { deletedAt: null, id: { notIn: [...used.priority] } }, data: { deletedAt: now } }),
    db.jiraSeverity.updateMany({ where: { deletedAt: null, id: { notIn: [...used.severity] } }, data: { deletedAt: now } }),
    db.jiraService.updateMany({ where: { deletedAt: null, id: { notIn: [...used.service] } }, data: { deletedAt: now } }),
  ]);
  const dimensionsArchived = p.count + t.count + pr.count + sev.count + svc.count;

  return { issuesArchived, dimensionsArchived };
}

type IssueData = {
  summary: string | null;
  createdDate: Date | null;
  updatedDate: Date | null;
  resolutionDate: Date | null;
  projectId: number | null;
  issueTypeId: number | null;
  statusId: number | null;
  priorityId: number | null;
  severityId: number | null;
  serviceId: number | null;
  assigneeId: number | null;
  engineerId: number | null;
  testerId: number | null;
  ownerId: number | null;
  reporterId: number | null;
  storyPoint: number | null;
  estimatedStoryPoint: number | null;
  sprintCount: number;
  inProgressDurationSeconds: bigint | null;
  parentKey: string | null;
  parentSummary: string | null;
  parentType: string | null;
  labels: string | null;
};

const time = (d: Date | null) => d?.getTime() ?? null;

const READ_CHUNK = 400; // keep `issuekey IN (...)` under bind-variable limits

/** The columns the unchanged-check compares: deliberately NOT `description` (never read here, and the biggest text on the row). */
const EXISTING_SELECT = {
  issueKey: true,
  summary: true,
  createdDate: true,
  updatedDate: true,
  resolutionDate: true,
  projectId: true,
  issueTypeId: true,
  statusId: true,
  priorityId: true,
  severityId: true,
  serviceId: true,
  assigneeId: true,
  engineerId: true,
  testerId: true,
  ownerId: true,
  reporterId: true,
  storyPoint: true,
  estimatedStoryPoint: true,
  sprintCount: true,
  inProgressDurationSeconds: true,
  parentKey: true,
  parentSummary: true,
  parentType: true,
  labels: true,
  deletedAt: true,
} satisfies Prisma.JiraIssueSelect;

/** Star-schema rows for the given keys (chunked) — the diff-against set for a batch. */
async function findIssuesForKeys(keys: string[]) {
  const out: Prisma.JiraIssueGetPayload<{ select: typeof EXISTING_SELECT }>[] = [];
  for (let at = 0; at < keys.length; at += READ_CHUNK) {
    const chunk = keys.slice(at, at + READ_CHUNK);
    out.push(...(await syncDb().jiraIssue.findMany({ where: { issueKey: { in: chunk } }, select: EXISTING_SELECT })));
  }
  return out;
}

type SnapshotRef = { id: number; bytes: number };

/**
 * The latest snapshot of each given issue, chosen in the database (latest synced_at, ties to the highest id), with the size of its text
 * columns. One row per issue ever reaches memory however many snapshots the issue has. Same rule as before: the latest synced_at wins.
 */
async function latestSnapshotRefs(keys: string[]): Promise<Map<string, SnapshotRef>> {
  const out = new Map<string, SnapshotRef>();
  if (keys.length === 0) return out;
  // `bytes` = the text of the snapshot we would read + the text already on the star-schema row we would diff against (both are held at once).
  const rows = await syncDb().$queryRaw<{ issuekey: string; id: number; bytes: bigint }[]>`
    SELECT t.issuekey, t.id,
      (t.bytes + coalesce(octet_length(i.summary), 0) + coalesce(octet_length(i.parent_summary), 0) + coalesce(octet_length(i.labels), 0))::bigint AS bytes
    FROM (
      SELECT DISTINCT ON (issuekey) issuekey, id,
        (coalesce(octet_length(summary), 0)::bigint + coalesce(octet_length(chart_time_in_status), 0) + coalesce(octet_length(labels), 0) + coalesce(octet_length(parent_summary), 0)
         + coalesce(octet_length(sprint), 0) + coalesce(octet_length(sprint_count_raw), 0) + coalesce(octet_length(assignee), 0) + coalesce(octet_length(engineer_assignee), 0)
         + coalesce(octet_length(tester_assignee), 0) + coalesce(octet_length(owner), 0) + coalesce(octet_length(reporter), 0)) AS bytes
      FROM jira_table_history WHERE issuekey = ANY(${keys}) ORDER BY issuekey, synced_at DESC, id DESC
    ) t LEFT JOIN jira_issues i ON i.issue_key = t.issuekey`;
  for (const r of rows) out.set(r.issuekey, { id: r.id, bytes: Number(r.bytes) });
  return out;
}

/**
 * How many of `keys` (a prefix, in order) one batch takes: all of them, unless their text would pass `budget` bytes, in which case the batch
 * stops early. It always takes at least one key, so a run always progresses, and the next batch starts right after the last key taken.
 */
export function takeWithinBudget(keys: string[], bytesByKey: Map<string, number>, budget: number): number {
  let used = 0;
  for (let i = 0; i < keys.length; i++) {
    const b = bytesByKey.get(keys[i]) ?? 0;
    if (i > 0 && used + b > budget) return i;
    used += b;
  }
  return keys.length;
}

async function historyRowsByIds(ids: number[], historyBatch: number): Promise<JiraTableHistory[]> {
  const out: JiraTableHistory[] = [];
  for (let at = 0; at < ids.length; at += historyBatch) {
    out.push(...(await syncDb().jiraTableHistory.findMany({ where: { id: { in: ids.slice(at, at + historyBatch) } }, select: HISTORY_SELECT })));
  }
  return out.sort((x, y) => (x.issuekey < y.issuekey ? -1 : x.issuekey > y.issuekey ? 1 : 0));
}

/** The next page of distinct issue keys in raw history, in key order, after `after` (keyset pagination: no OFFSET, no table scan per page). */
async function nextKeyPage(after: string | null, size: number): Promise<string[]> {
  const rows =
    after === null
      ? await syncDb().$queryRaw<{ issuekey: string }[]>`SELECT DISTINCT issuekey FROM jira_table_history ORDER BY issuekey LIMIT ${size}`
      : await syncDb().$queryRaw<{ issuekey: string }[]>`SELECT DISTINCT issuekey FROM jira_table_history WHERE issuekey > ${after} ORDER BY issuekey LIMIT ${size}`;
  return rows.map((r) => r.issuekey);
}

/** Live star-schema issues that have no snapshot at all (what `--reset` archives). Computed in the database: no key set is held in memory. */
async function orphanIssueKeys(db: Prisma.TransactionClient): Promise<string[]> {
  const rows = await db.$queryRaw<{ issue_key: string }[]>`
    SELECT i.issue_key FROM jira_issues i WHERE i.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM jira_table_history h WHERE h.issuekey = i.issue_key)`;
  return rows.map((r) => r.issue_key);
}

/**
 * One set-based UPDATE for a batch's changed issues (the rows arrive as a JSON array, so the statement text never varies and there is no bind
 * limit to hit). Same columns the per-issue update wrote: every IssueData field, deleted_at cleared (a re-appearing issue is revived), updated_at
 * set. A row that vanished in the meantime is simply not updated, as it would not be by any other path.
 */
function bulkUpdate(db: Prisma.TransactionClient, rows: { issueKey: string; data: IssueData }[]) {
  const json = JSON.stringify(
    rows.map(({ issueKey, data: d }) => ({
      issue_key: issueKey,
      summary: d.summary,
      created_date: d.createdDate,
      updated_date: d.updatedDate,
      resolution_date: d.resolutionDate,
      project_id: d.projectId,
      issue_type_id: d.issueTypeId,
      status_id: d.statusId,
      priority_id: d.priorityId,
      severity_id: d.severityId,
      service_id: d.serviceId,
      assignee_id: d.assigneeId,
      engineer_id: d.engineerId,
      tester_id: d.testerId,
      owner_id: d.ownerId,
      reporter_id: d.reporterId,
      story_point: d.storyPoint,
      estimated_story_point: d.estimatedStoryPoint,
      sprint_count: d.sprintCount,
      in_progress: d.inProgressDurationSeconds == null ? null : d.inProgressDurationSeconds.toString(),
      parent_key: d.parentKey,
      parent_summary: d.parentSummary,
      parent_type: d.parentType,
      labels: d.labels,
    }))
  );
  return db.$executeRaw`
    update jira_issues t set
      summary = v.summary, created_date = v.created_date, updated_date = v.updated_date, resolution_date = v.resolution_date,
      project_id = v.project_id, issue_type_id = v.issue_type_id, status_id = v.status_id, priority_id = v.priority_id,
      severity_id = v.severity_id, service_id = v.service_id, assignee_id = v.assignee_id, engineer_id = v.engineer_id,
      tester_id = v.tester_id, owner_id = v.owner_id, reporter_id = v.reporter_id, story_point = v.story_point,
      estimated_story_point = v.estimated_story_point, sprint_count = v.sprint_count, in_progress_duration_seconds = v.in_progress,
      parent_key = v.parent_key, parent_summary = v.parent_summary, parent_type = v.parent_type, labels = v.labels,
      deleted_at = null, updated_at = now()
    from jsonb_to_recordset(${json}::jsonb) as v(
      issue_key text, summary text, created_date timestamp, updated_date timestamp, resolution_date timestamp,
      project_id int, issue_type_id int, status_id int, priority_id int, severity_id int, service_id int,
      assignee_id int, engineer_id int, tester_id int, owner_id int, reporter_id int,
      story_point float8, estimated_story_point float8, sprint_count int, in_progress bigint,
      parent_key text, parent_summary text, parent_type text, labels text)
    where t.issue_key = v.issue_key`;
}

function issueUnchanged(
  existing: IssueData & { deletedAt: Date | null },
  next: IssueData
): boolean {
  return (
    existing.deletedAt === null &&
    existing.summary === next.summary &&
    time(existing.createdDate) === time(next.createdDate) &&
    time(existing.updatedDate) === time(next.updatedDate) &&
    time(existing.resolutionDate) === time(next.resolutionDate) &&
    existing.projectId === next.projectId &&
    existing.issueTypeId === next.issueTypeId &&
    existing.statusId === next.statusId &&
    existing.priorityId === next.priorityId &&
    existing.severityId === next.severityId &&
    existing.serviceId === next.serviceId &&
    existing.parentKey === next.parentKey &&
    existing.parentSummary === next.parentSummary &&
    existing.parentType === next.parentType &&
    existing.labels === next.labels &&
    existing.assigneeId === next.assigneeId &&
    existing.engineerId === next.engineerId &&
    existing.testerId === next.testerId &&
    existing.ownerId === next.ownerId &&
    existing.reporterId === next.reporterId &&
    existing.storyPoint === next.storyPoint &&
    existing.estimatedStoryPoint === next.estimatedStoryPoint &&
    existing.sprintCount === next.sprintCount &&
    (existing.inProgressDurationSeconds ?? null) === (next.inProgressDurationSeconds ?? null)
  );
}

/**
 * PRD §10.2 — rebuild the star schema from the latest raw_history snapshot
 * per issue_key, then flush the performance cache.
 *
 * Bounded memory: the work is done in batches of `issueBatchSize` issues (default 200). A batch reads the latest snapshot of just its own
 * issues (chosen in the database), diffs them against the star schema rows of the same issues, and writes the changed ones in ONE transaction,
 * so a batch either lands whole or not at all. Memory therefore depends on the batch size, never on the table size. A whole-table run walks the
 * issue keys with keyset pagination, and `resumeAfter` / `nextCursor` let an interrupted or deadline-cut run continue exactly where it stopped
 * (idempotent: an issue already identical to the star schema is skipped, so re-reading a batch costs no writes).
 *
 * Dimension/person upserts are memoized per distinct value (dozens of queries instead of 8 per issue), and issues identical to the star schema
 * are skipped entirely — so a routine run after an incremental sync touches only the handful of rows that actually changed.
 *
 * `issueKeys` scopes the run to just those issues — the routine post-sync call passes the keys the sync just touched. A whole-table run
 * (no `issueKeys`, the web button / CLI) walks every issue in raw history; `--reset` additionally archives orphans once the walk is complete.
 */
export async function runBackfillFromHistory(actorUserId: number | null, opts: BackfillOptions = {}): Promise<BackfillResult> {
  const cfg = await getPerfConfig();
  const scoped = !opts.reset && opts.issueKeys !== undefined;
  const scopedKeys = scoped ? [...new Set(opts.issueKeys)] : [];

  if (scoped && scopedKeys.length === 0) {
    return { issuesProcessed: 0, issuesWritten: 0, usersUpserted: 0 };
  }

  const exclusive = !scoped;
  const owner = randomUUID(); // this execution's identity: the lease owner token (a full UUID, never reused)
  const runId = owner.slice(0, 8); // the short form for logs and audit rows
  const leaseTtl = clampInt(opts.leaseTtlMs, DEFAULT_LEASE_TTL_MS, 1_000, 600_000);
  // Only one whole-table walk at a time across the whole deployment (every replica, and a deploy's old and new process): a database lease.
  // A scoped run is small and idempotent, so it never takes or waits for it.
  let leased = false;
  if (exclusive) {
    if (!(await withTransientRetry(() => acquireLease(owner, leaseTtl)))) throw new BackfillAlreadyRunningError();
    leased = true;
  }
  const batchSize = clampInt(opts.issueBatchSize, DEFAULT_ISSUE_BATCH, 1, 2000);
  const historyBatch = clampInt(opts.historyBatchSize, DEFAULT_HISTORY_BATCH, 1, 5000);
  const byteBudget = clampInt(opts.rowByteBudget, DEFAULT_ROW_BYTE_BUDGET, 1, 256 * 1024 * 1024);
  const maxIssueBytes = clampInt(opts.maxIssueBytes, DEFAULT_MAX_ISSUE_BYTES, 1, 1024 * 1024 * 1024);
  const startedAt = Date.now();
  const userIds = new Set<number>();
  let processed = 0;
  let written = 0;
  let batches = 0;
  let oversizedCount = 0;
  const oversized: OversizedIssue[] = [];
  let cursor: string | null = scoped ? null : (opts.resumeAfter ?? null);
  let completed = false;

  try {
    const statusRows = await withTransientRetry(() =>
      syncDb().jiraStatus.findMany({ where: { jiraReferenceId: { not: null }, deletedAt: null }, select: { jiraReferenceId: true, name: true } })
    );
    const statusNameByRefId = new Map(statusRows.map((s) => [s.jiraReferenceId!, s.name]));

    // memoized upserts — each distinct dimension value / person hits the DB once. A failed upsert is forgotten, so a retry tries it again.
    const dimCache = new Map<string, Promise<number | null>>();
    const dim = (
      table: "jiraProject" | "jiraIssueType" | "jiraStatus" | "jiraPriority" | "jiraSeverity" | "jiraService",
      name: string | null
    ): Promise<number | null> => {
      const key = `${table}:${name?.trim() ?? ""}`;
      if (!dimCache.has(key)) dimCache.set(key, upsertDimension(table, name).catch((e) => (dimCache.delete(key), Promise.reject(e))));
      return dimCache.get(key)!;
    };
    const personCache = new Map<string, Promise<number | null>>();
    const personId = (raw: string | null): Promise<number | null> => {
      const p = parsePerson(raw);
      if (!p || (!p.accountId && !p.name)) return Promise.resolve(null);
      const key = p.accountId ?? `name:${p.name!.toLowerCase()}`;
      if (!personCache.has(key)) personCache.set(key, upsertJiraUser(p).catch((e) => (personCache.delete(key), Promise.reject(e))));
      return personCache.get(key)!;
    };

    /** One batch: read, diff, write atomically. Returns what it did; touches no shared counter, so a retry can simply run it again. */
    const processBatch = async (keys: string[]) => {
      // Which snapshots; how many of these keys fit the byte budget (a few huge rows cut the batch short, never the run); and which issues are too
      // big to load at all (reported, never truncated or silently dropped: see maxIssueBytes).
      const refs = await latestSnapshotRefs(keys);
      const sizeOf = (k: string) => refs.get(k)?.bytes ?? 0;
      const tooBig = (k: string) => sizeOf(k) > maxIssueBytes;
      const taken = takeWithinBudget(keys, new Map(keys.map((k) => [k, tooBig(k) ? 0 : sizeOf(k)])), byteBudget);
      const takenKeys = keys.slice(0, taken);
      const oversizedHere = takenKeys.filter(tooBig).map((k) => ({ issueKey: k, bytes: sizeOf(k) }));
      const rows = await historyRowsByIds(takenKeys.flatMap((k) => (refs.has(k) && !tooBig(k) ? [refs.get(k)!.id] : [])), historyBatch);
      const existingByKey = new Map((await findIssuesForKeys(rows.map((r) => r.issuekey))).map((i) => [i.issueKey, i]));
      const batchUsers = new Set<number>();
      const pending: { issueKey: string; data: IssueData }[] = [];
      for (const row of rows) {
        const [projectId, issueTypeId, statusId, priorityId, severityId, serviceId, assigneeId, engineerId, testerId, ownerId, reporterId] =
          await Promise.all([
            dim("jiraProject", row.project),
            dim("jiraIssueType", row.issuetype),
            dim("jiraStatus", row.status),
            dim("jiraPriority", row.priority),
            dim("jiraSeverity", row.severity),
            dim("jiraService", row.service),
            personId(row.assignee),
            personId(row.engineerAssignee),
            personId(row.testerAssignee),
            personId(row.owner),
            personId(row.reporter),
          ]);
        for (const id of [assigneeId, engineerId, testerId, ownerId, reporterId]) {
          if (id != null) batchUsers.add(id);
        }
        const data: IssueData = {
          summary: row.summary,
          createdDate: row.createdDate,
          updatedDate: row.updatedDate,
          resolutionDate: row.resolvedDate,
          projectId,
          issueTypeId,
          statusId,
          priorityId,
          severityId,
          serviceId,
          assigneeId,
          engineerId,
          testerId,
          ownerId,
          reporterId,
          storyPoint: row.storyPoints,
          estimatedStoryPoint: row.storyPointEstimate,
          sprintCount: sprintCount(row),
          inProgressDurationSeconds: parseInProgressSeconds(row.chartTimeInStatus, cfg, statusNameByRefId),
          parentKey: row.parent ?? null,
          parentSummary: row.parentSummary ?? null,
          parentType: row.parentType ?? null,
          labels: row.labels ?? null,
        };
        const existing = existingByKey.get(row.issuekey);
        if (existing && issueUnchanged(existing, data)) continue;
        pending.push({ issueKey: row.issuekey, data });
      }
      // Distinct issue keys, written in ONE transaction: the batch lands whole or not at all. The transaction opens by checking, and renewing, this
      // execution's lease (see assertLeaseInTransaction), so a stale execution cannot commit. New issues go in with a single multi-row INSERT
      // (skipDuplicates: one a concurrent writer created a moment ago is already identical), changed ones with a single set-based UPDATE.
      if (pending.length > 0) {
        const fresh = pending.filter((p) => !existingByKey.has(p.issueKey));
        const changed = pending.filter((p) => existingByKey.has(p.issueKey));
        await syncDb().$transaction(
          async (tx) => {
            if (leased) await assertLeaseInTransaction(tx, owner, leaseTtl);
            if (fresh.length > 0) await tx.jiraIssue.createMany({ data: fresh.map(({ issueKey, data }) => ({ issueKey, ...data })), skipDuplicates: true });
            if (changed.length > 0) await bulkUpdate(tx, changed);
          },
          { timeout: TX_TIMEOUT_MS, maxWait: TX_TIMEOUT_MS }
        );
      }
      return { consumed: taken, processed: rows.length, written: pending.length, users: batchUsers, oversized: oversizedHere };
    };

    const retryLog = (what: string) => (attempt: number, error: unknown) =>
      log("warn", "retry", { runId, what, batch: batches + 1, attempt, error: String((error as Error).message).slice(0, 200) });
    const attempt = (keys: string[]) => withTransientRetry(() => processBatch(keys), retryLog("batch"));

    log("log", "start", { runId, scoped, reset: Boolean(opts.reset), resumeAfter: cursor, issueBatchSize: batchSize, historyBatchSize: historyBatch, ...memory() });

    let scopedAt = 0;
    for (;;) {
      // Stop BETWEEN batches, never before the first one (a call always makes progress), and the cursor says where.
      if (!scoped && batches > 0 && opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) break;
      const t0 = Date.now();
      let keys: string[];
      let out;
      try {
        // Every database call of the loop is retried on a transient error, and any failure here is resumable: the cursor is the last batch that committed.
        keys = scoped ? scopedKeys.slice(scopedAt, scopedAt + batchSize) : await withTransientRetry(() => nextKeyPage(cursor, batchSize), retryLog("page"));
        if (keys.length === 0) {
          completed = true;
          break;
        }
        // Heartbeat: keep the lease, or stop at once if it was lost (this run stalled past its ttl and another took over).
        if (leased && !(await withTransientRetry(() => renewLease(owner, leaseTtl), retryLog("lease")))) throw new BackfillLeaseLostError();
        out = await attempt(keys);
      } catch (e) {
        throw new BackfillBatchError(`Batch ${batches + 1} failed: ${String((e as Error).message ?? e).slice(0, 300)}`, cursor, batches + 1, processed, runId, { cause: e });
      }
      batches++;
      processed += out.processed;
      written += out.written;
      for (const id of out.users) userIds.add(id);
      if (out.oversized.length > 0) {
        oversizedCount += out.oversized.length;
        for (const o of out.oversized) if (oversized.length < MAX_OVERSIZED_REPORTED) oversized.push(o);
        log("warn", "oversized_skipped", { runId, batch: batches, count: out.oversized.length, issues: out.oversized.slice(0, 10), maxIssueBytes });
      }
      if (scoped) scopedAt += out.consumed;
      else cursor = keys[out.consumed - 1];
      await opts.onBatch?.({ runId, batch: batches, processed, written, cursor, ms: Date.now() - t0 });
      if (batches % MEMORY_LOG_EVERY === 0) log("log", "progress", { runId, batch: batches, processed, written, cursor, ms: Date.now() - startedAt, ...memory() });
      if (scoped && scopedAt >= scopedKeys.length) {
        completed = true;
        break;
      }
    }

    // --reset: purge orphaned facts/dimensions once the WHOLE table has been walked, so the star
    // schema reflects exactly what raw history still holds. A cut run leaves it for the run that finishes.
    // (idempotent, so a transient error simply runs it again)
    // One fenced transaction: the reset happens whole or not at all, and only while this execution still owns the lease.
    const orphans =
      opts.reset && completed
        ? await withTransientRetry(() =>
            syncDb().$transaction(
              async (tx) => {
                if (leased) await assertLeaseInTransaction(tx, owner, leaseTtl);
                return archiveOrphans(tx, await orphanIssueKeys(tx));
              },
              { timeout: 120_000, maxWait: TX_TIMEOUT_MS }
            )
          )
        : null;

    log("log", "finish", { runId, completed, batches, processed, written, cursor, ms: Date.now() - startedAt, ...memory() });
    return await finishRun(actorUserId, opts, { processed, written, users: userIds.size, orphans, runId, batches, completed, cursor, scoped, oversizedCount, oversized });
  } catch (e) {
    log("error", "failed", { runId, batch: batches + 1, processed, written, lastCursor: cursor, ms: Date.now() - startedAt, error: String((e as Error).message ?? e).slice(0, 300), ...memory() });
    // Batches before the failing one are committed: the caches must reflect them, and the audit row says where to resume.
    await finishRun(actorUserId, opts, { processed, written, users: userIds.size, orphans: null, runId, batches, completed: false, cursor, scoped, failed: true, oversizedCount, oversized }).catch(() => undefined);
    throw e;
  } finally {
    // Retried: a dead connection that just failed the run would otherwise leave the lease to expire on its own (it would, but needlessly late).
    if (leased) await withTransientRetry(() => releaseLease(owner)).catch((e) => log("warn", "lease_release_failed", { runId, error: String((e as Error).message).slice(0, 200) }));
  }
}

async function finishRun(
  actorUserId: number | null,
  opts: BackfillOptions,
  r: {
    processed: number;
    written: number;
    users: number;
    orphans: { issuesArchived: number; dimensionsArchived: number } | null;
    runId: string;
    batches: number;
    completed: boolean;
    cursor: string | null;
    scoped: boolean;
    failed?: boolean;
    oversizedCount: number;
    oversized: OversizedIssue[];
  }
): Promise<BackfillResult> {
  // A backfill only invalidates the cache if it actually changed the star
  // schema — otherwise every routine post-sync backfill (most of them: a
  // history snapshot appends far more often than it flips a star-schema
  // field) forces every route to rebuild from Postgres for no reason.
  const version = await withTransientRetry(() => (r.written > 0 ? bumpCacheVersion() : getCacheVersion()));
  await withTransientRetry(() => syncDb().auditLog.create({
    data: {
      userId: actorUserId,
      action: opts.reset ? "performance.backfill_reset" : "performance.backfill",
      details: JSON.stringify({
        reset: Boolean(opts.reset),
        issuesProcessed: r.processed,
        issuesWritten: r.written,
        usersUpserted: r.users,
        issuesArchived: r.orphans?.issuesArchived ?? 0,
        dimensionsArchived: r.orphans?.dimensionsArchived ?? 0,
        cacheVersion: version,
        // Only when something was skipped, so every other audit row stays exactly as it was.
        ...(r.oversizedCount > 0 ? { issuesOversized: r.oversizedCount, oversizedKeys: r.oversized.slice(0, 20).map((o) => o.issueKey) } : {}),
        // Only a whole-table run has a cursor to report; a scoped run keeps its audit row exactly as it always was.
        ...(r.scoped ? {} : { runId: r.runId, batches: r.batches, completed: r.completed, ...(r.failed ? { failed: true } : {}), nextCursor: r.completed ? null : r.cursor }),
      }),
    },
  }));
  return {
    issuesProcessed: r.processed,
    issuesWritten: r.written,
    usersUpserted: r.users,
    ...(r.orphans ?? {}),
    ...(r.oversizedCount > 0 ? { issuesOversized: r.oversizedCount, oversized: r.oversized } : {}),
    ...(r.scoped ? {} : { completed: r.completed, nextCursor: r.completed ? null : r.cursor, batches: r.batches, runId: r.runId }),
  };
}
