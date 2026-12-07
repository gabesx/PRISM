import { prisma, syncDb } from "@/lib/db";
import { fetchJqlApproximateCount, fetchRawJqlPage, getJiraCreds, getJiraFieldIds, type JiraCreds } from "./jira";
import { fetchChangelogBatch } from "./jiraChangelog";
import { storeIssueHistory } from "./historyStore";
import { buildPagePayload, writePagePayload } from "./jiraMetadata";

// Stage 3B-3: a MANUAL, resumable, bounded backfill of Jira changelog history. It is never started by a deploy, a migration, a schedule
// or a sync; only an admin's request starts it. Every step is idempotent, so a repeat or a resume changes nothing that is already stored.
//
// How it stays safe:
//  - one run at a time (a partial unique index in the database, not just a check here);
//  - a request budget and a time budget per run; reaching either PAUSES the run (resumable), it never fails it;
//  - a checkpoint (the search page token) is written only after that page is completely stored; a crash re-does at most one page;
//  - pause and stop are flags read between issues, so they take effect within one issue's changelog;
//  - nothing is ever deleted; issues whose history is already complete are skipped on a replay.
// Honest limit: discovery asks Jira for issues in the scope's sprints or projects as they are NOW. An issue that was removed from a sprint
// and is no longer in any in-scope project window is not discoverable (Jira cannot search "was in sprint"). Coverage says so.

export const DEFAULT_REQUEST_BUDGET = 500;
export const MAX_REQUEST_BUDGET = 5000;
export const DEFAULT_TIME_BUDGET_SEC = 600;
export const MAX_TIME_BUDGET_SEC = 3600;
export const HEARTBEAT_STALE_MS = 120_000;
const PAGE_SIZE = 50;
const CONCURRENCY = 3;

export type Scope = { sprintIds?: number[]; projectKeys?: string[]; updatedSince?: string };
export type StartInput = { mode: "dry_run" | "execute"; scope: unknown; requestBudget?: number; timeBudgetSec?: number };
export type Counters = {
  searchRequests: number; changelogRequests: number; pages: number; issuesSeen: number; issuesRead: number; issuesSkippedComplete: number;
  complete: number; partial: number; unavailable: number; sprintEventsNew: number; fieldEventsNew: number; storeErrors: number;
  estimatedIssues?: number | null; estimatedRequests?: number | null;
};
const emptyCounters = (): Counters => ({ searchRequests: 0, changelogRequests: 0, pages: 0, issuesSeen: 0, issuesRead: 0, issuesSkippedComplete: 0, complete: 0, partial: 0, unavailable: 0, sprintEventsNew: 0, fieldEventsNew: 0, storeErrors: 0 });

type AuditInput = { userId: number | null; action: string; entityType: string; entityId: string; details: unknown };
/** Audit rows describe the run (scope, budgets, counts), never Jira content. A failed audit write never blocks or fails a run. */
const writeAudit = (a: AuditInput) =>
  prisma.auditLog.create({ data: { userId: a.userId, action: a.action, resourceType: a.entityType, resourceId: a.entityId, details: JSON.stringify(a.details) } });

/** The one-running-run index rejected the write (Postgres 23505, surfaced by Prisma raw queries in the message). */
const isUniqueViolation = (e: unknown) => /23505|already exists|unique/i.test(String((e as Error)?.message ?? e));

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,19}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export class ScopeError extends Error {}

/** Validate an admin-supplied scope and build the JQL from it. Nothing from the request is ever put in JQL unvalidated. */
export function parseScope(raw: unknown): { scope: Scope; jql: string } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const scope: Scope = {};
  if (o.sprintIds !== undefined) {
    if (!Array.isArray(o.sprintIds) || o.sprintIds.length === 0 || o.sprintIds.length > 50 || !o.sprintIds.every((x) => Number.isInteger(x) && (x as number) > 0 && (x as number) < 1_000_000_000)) throw new ScopeError("sprintIds must be 1 to 50 positive integers.");
    scope.sprintIds = [...new Set(o.sprintIds as number[])].sort((a, b) => a - b);
  }
  if (o.projectKeys !== undefined) {
    if (!Array.isArray(o.projectKeys) || o.projectKeys.length === 0 || o.projectKeys.length > 25 || !o.projectKeys.every((x) => typeof x === "string" && PROJECT_KEY.test(x))) throw new ScopeError("projectKeys must be 1 to 25 upper-case Jira project keys.");
    scope.projectKeys = [...new Set(o.projectKeys as string[])].sort();
  }
  if (o.updatedSince !== undefined) {
    if (typeof o.updatedSince !== "string" || !DATE.test(o.updatedSince) || Number.isNaN(Date.parse(o.updatedSince))) throw new ScopeError("updatedSince must be a date, YYYY-MM-DD.");
    scope.updatedSince = o.updatedSince;
  }
  if (!scope.sprintIds && !scope.projectKeys) throw new ScopeError("An explicit scope is required: sprintIds or projectKeys.");
  if (scope.updatedSince && !scope.projectKeys) throw new ScopeError("updatedSince needs projectKeys.");
  const parts: string[] = [];
  if (scope.sprintIds) parts.push(`sprint in (${scope.sprintIds.join(", ")})`);
  if (scope.projectKeys) parts.push(`project in (${scope.projectKeys.join(", ")})`);
  if (scope.updatedSince) parts.push(`updated >= "${scope.updatedSince}"`);
  return { scope, jql: `${parts.join(" AND ")} ORDER BY key ASC` };
}

const clamp = (v: number | undefined, def: number, max: number) => (Number.isFinite(v) && (v as number) > 0 ? Math.min(Math.floor(v as number), max) : def);

type Row = { id: number; mode: string; status: string; scope: Scope; request_budget: number; time_budget_sec: number; checkpoint: { pageToken: string | null } | null; stop_requested: string | null; counters: Counters };
const loadRow = async (id: number): Promise<Row | null> =>
  (await prisma.$queryRaw<Row[]>`select id, mode, status, scope, request_budget, time_budget_sec, checkpoint, stop_requested, counters from jira_history_backfill_runs where id = ${id}`)[0] ?? null;

/** Create a run. Dry run: one count request, nothing stored but the run row. Execute: claims the single running slot, then works in the background. */
export async function startRun(userId: number | null, input: StartInput): Promise<{ id: number; status: string; counters: Counters; jql: string }> {
  const { scope, jql } = parseScope(input.scope);
  const requestBudget = clamp(input.requestBudget, DEFAULT_REQUEST_BUDGET, MAX_REQUEST_BUDGET);
  const timeBudgetSec = clamp(input.timeBudgetSec, DEFAULT_TIME_BUDGET_SEC, MAX_TIME_BUDGET_SEC);
  const creds = await getJiraCreds();
  if (!creds) throw new ScopeError("Jira is not configured.");

  if (input.mode === "dry_run") {
    const counters = emptyCounters();
    counters.searchRequests = 1;
    counters.estimatedIssues = await fetchJqlApproximateCount(creds, jql.replace(/ ORDER BY.*$/, ""));
    // A floor, not a promise: every issue needs at least one changelog request and long histories need several.
    counters.estimatedRequests = counters.estimatedIssues === null ? null : counters.estimatedIssues + Math.ceil(counters.estimatedIssues / PAGE_SIZE);
    const [row] = await prisma.$queryRaw<{ id: number }[]>`
      insert into jira_history_backfill_runs (mode, status, scope, request_budget, time_budget_sec, counters, created_by_user_id, started_at, finished_at)
      values ('dry_run', 'dry_run_done', ${JSON.stringify(scope)}::jsonb, ${requestBudget}, ${timeBudgetSec}, ${JSON.stringify(counters)}::jsonb, ${userId}, now(), now()) returning id`;
    await writeAudit({ userId, action: "history_backfill.dry_run", entityType: "history_backfill", entityId: String(row.id), details: { scope, ...counters } }).catch(() => undefined);
    return { id: row.id, status: "dry_run_done", counters, jql };
  }

  let id: number;
  try {
    const [row] = await prisma.$queryRaw<{ id: number }[]>`
      insert into jira_history_backfill_runs (mode, status, scope, request_budget, time_budget_sec, checkpoint, counters, created_by_user_id, started_at, heartbeat_at)
      values ('execute', 'running', ${JSON.stringify(scope)}::jsonb, ${requestBudget}, ${timeBudgetSec}, ${JSON.stringify({ pageToken: null })}::jsonb, ${JSON.stringify(emptyCounters())}::jsonb, ${userId}, now(), now()) returning id`;
    id = row.id;
  } catch (e) {
    if (isUniqueViolation(e)) throw new ScopeError("A backfill is already running. Pause or stop it first.");
    throw e;
  }
  await writeAudit({ userId, action: "history_backfill.started", entityType: "history_backfill", entityId: String(id), details: { scope, requestBudget, timeBudgetSec } }).catch(() => undefined);
  void work(id, creds).catch((e) => console.error("[history-backfill] run crashed:", e));
  return { id, status: "running", counters: emptyCounters(), jql };
}

/** Ask a running run to pause (resumable) or stop (final). Takes effect between issues. */
export async function requestStop(userId: number | null, id: number, kind: "pause" | "stop"): Promise<boolean> {
  const n = await prisma.$executeRaw`update jira_history_backfill_runs set stop_requested = ${kind} where id = ${id} and status = 'running'`;
  if (n > 0) await writeAudit({ userId, action: `history_backfill.${kind}`, entityType: "history_backfill", entityId: String(id), details: {} }).catch(() => undefined);
  return n > 0;
}

/** Resume a paused run, or a 'running' one whose process died (no heartbeat for HEARTBEAT_STALE_MS). A stopped, completed or failed run cannot resume. */
export async function resumeRun(userId: number | null, id: number, budgets: { requestBudget?: number; timeBudgetSec?: number } = {}): Promise<{ ok: boolean; message?: string }> {
  const creds = await getJiraCreds();
  if (!creds) return { ok: false, message: "Jira is not configured." };
  const rb = budgets.requestBudget ? clamp(budgets.requestBudget, DEFAULT_REQUEST_BUDGET, MAX_REQUEST_BUDGET) : null;
  const tb = budgets.timeBudgetSec ? clamp(budgets.timeBudgetSec, DEFAULT_TIME_BUDGET_SEC, MAX_TIME_BUDGET_SEC) : null;
  const staleBefore = new Date(Date.now() - HEARTBEAT_STALE_MS);
  let n: number;
  try {
    n = await prisma.$executeRaw`
      update jira_history_backfill_runs set status = 'running', pause_reason = null, stop_requested = null, last_error = null, heartbeat_at = now(), finished_at = null,
        request_budget = coalesce(${rb}::int, request_budget), time_budget_sec = coalesce(${tb}::int, time_budget_sec)
      where id = ${id} and mode = 'execute' and (status = 'paused' or (status = 'running' and heartbeat_at < ${staleBefore}))`;
  } catch (e) {
    if (isUniqueViolation(e)) return { ok: false, message: "Another backfill is already running." };
    throw e;
  }
  if (n === 0) return { ok: false, message: "Only a paused run, or a running one that stopped responding, can be resumed." };
  await writeAudit({ userId, action: "history_backfill.resumed", entityType: "history_backfill", entityId: String(id), details: {} }).catch(() => undefined);
  void work(id, creds).catch((e) => console.error("[history-backfill] run crashed:", e));
  return { ok: true };
}

const toCounters = (c: Counters): string => JSON.stringify(c);

async function finish(id: number, status: "paused" | "stopped" | "completed" | "failed", c: Counters, patch: { reason?: string; error?: string | null } = {}) {
  await prisma.$executeRaw`
    update jira_history_backfill_runs set status = ${status}, pause_reason = ${status === "paused" ? (patch.reason ?? null) : null}, stop_requested = null,
      counters = ${toCounters(c)}::jsonb, last_error = ${patch.error ?? null}, heartbeat_at = now(), finished_at = now()
    where id = ${id}`;
}

/** The run loop. Exported for tests; production code reaches it through startRun / resumeRun. */
export async function work(id: number, creds: JiraCreds, now: () => Date = () => new Date()): Promise<void> {
  const row = await loadRow(id);
  if (!row || row.status !== "running") return;
  const { jql } = parseScope(row.scope);
  const F = await getJiraFieldIds();
  const ids = { storyPoints: F.storyPoints, storyPointEstimate: F.storyPointEstimate, sprint: F.sprint };
  const c: Counters = { ...emptyCounters(), ...row.counters };
  let pageToken = row.checkpoint?.pageToken ?? null;
  // Budgets apply to THIS stretch of work: a resume gets a fresh allowance, while the counters keep the lifetime totals.
  const startedAt = Date.now();
  const baseRequests = c.searchRequests + c.changelogRequests;
  const spent = () => c.searchRequests + c.changelogRequests - baseRequests;
  const flag: { aborted: boolean; kind: string | null } = { aborted: false, kind: null };
  const checkFlag = async () => {
    // Called before every issue: also the heartbeat, so a live run never looks stale to resumeRun however long a page takes under rate limits.
    const r = (await prisma.$queryRaw<{ s: string | null }[]>`update jira_history_backfill_runs set heartbeat_at = now() where id = ${id} returning stop_requested s`)[0];
    if (r?.s) { flag.aborted = true; flag.kind = r.s; }
    return flag.aborted;
  };

  try {
    for (;;) {
      if (await checkFlag()) return finish(id, flag.kind === "stop" ? "stopped" : "paused", c, { reason: "requested" });
      if (spent() >= row.request_budget) return finish(id, "paused", c, { reason: "request_budget" });
      if (Date.now() - startedAt >= row.time_budget_sec * 1000) return finish(id, "paused", c, { reason: "time_budget" });

      let page;
      try {
        c.searchRequests++;
        page = await fetchRawJqlPage(creds, jql, { maxResults: PAGE_SIZE, pageToken, extraFields: ["fixVersions"] });
      } catch (e) {
        return finish(id, "paused", c, { reason: "error", error: `search failed: ${(e as Error).message}`.slice(0, 300) });
      }
      c.pages++;
      c.issuesSeen += page.issues.length;

      // Sprint/version metadata for the page (so every sprint these issues name has a row), in one transaction like Stage 3A.
      const withId = page.issues.filter((i) => i.jiraIssueId);
      await syncDb().$transaction((tx) => writePagePayload(tx, buildPagePayload(withId), now()), { timeout: 60_000 }).catch((e) => console.warn("[history-backfill] metadata write failed:", e));

      // Skip issues whose history is already complete: a replay costs nothing.
      const have = withId.length
        ? await prisma.$queryRaw<{ id: bigint }[]>`select jira_issue_id id from jira_issue_history_coverage where status = 'complete' and jira_issue_id = any(${withId.map((i) => i.jiraIssueId as string)}::bigint[])`
        : [];
      const doneIds = new Set(have.map((h) => String(h.id)));
      const todo = withId.filter((i) => !doneIds.has(i.jiraIssueId as string));
      c.issuesSkippedComplete += withId.length - todo.length;

      const remaining = Math.max(0, row.request_budget - spent());
      const msLeft = Math.max(0, row.time_budget_sec * 1000 - (Date.now() - startedAt));
      const batch = await fetchChangelogBatch(
        creds,
        todo.map((i) => ({ jiraIssueId: i.jiraIssueId as string, issueKey: i.key })),
        { concurrency: CONCURRENCY, requestBudget: remaining, deadlineMs: msLeft, shouldStop: checkFlag },
        flag
      );
      c.changelogRequests += batch.requests;
      for (const r of batch.done) {
        c.issuesRead++;
        c[r.coverage]++;
        try {
          const issue = todo.find((i) => i.jiraIssueId === r.jiraIssueId);
          const out = await storeIssueHistory({ jiraIssueId: r.jiraIssueId, issueKey: r.issueKey, projectKey: issue?.projectKey ?? null, histories: r.histories, total: r.total, coverage: r.coverage, error: r.error }, ids, now());
          c.sprintEventsNew += out.sprintEventsNew;
          c.fieldEventsNew += out.fieldEventsNew;
        } catch (e) {
          c.storeErrors++;
          console.warn(`[history-backfill] store failed for ${r.issueKey}:`, e);
        }
      }

      if (batch.notStarted.length > 0 || batch.stoppedBy !== "none") {
        // The page is NOT fully done: leave the checkpoint where it was, so the resume re-reads this page (idempotent, complete issues skipped).
        const reason = batch.stoppedBy === "stop_flag" ? "requested" : batch.stoppedBy === "request_budget" ? "request_budget" : "time_budget";
        if (batch.stoppedBy === "stop_flag") await checkFlag();
        return finish(id, batch.stoppedBy === "stop_flag" && flag.kind === "stop" ? "stopped" : "paused", c, { reason });
      }

      pageToken = page.nextPageToken;
      await prisma.$executeRaw`update jira_history_backfill_runs set checkpoint = ${JSON.stringify({ pageToken })}::jsonb, counters = ${toCounters(c)}::jsonb, heartbeat_at = now() where id = ${id}`;
      if (!pageToken) return finish(id, "completed", c);
    }
  } catch (e) {
    return finish(id, "failed", c, { error: String((e as Error).message ?? e).slice(0, 300) });
  }
}

export type RunView = { id: number; mode: string; status: string; pauseReason: string | null; scope: Scope; requestBudget: number; timeBudgetSec: number; counters: Counters; lastError: string | null; createdAt: string; startedAt: string | null; finishedAt: string | null; heartbeatAt: string | null };

export async function listRuns(limit = 20): Promise<RunView[]> {
  const rows = await prisma.$queryRaw<Array<{ id: number; mode: string; status: string; pause_reason: string | null; scope: Scope; request_budget: number; time_budget_sec: number; counters: Counters; last_error: string | null; created_at: Date; started_at: Date | null; finished_at: Date | null; heartbeat_at: Date | null }>>`
    select id, mode, status, pause_reason, scope, request_budget, time_budget_sec, counters, last_error, created_at, started_at, finished_at, heartbeat_at from jira_history_backfill_runs order by id desc limit ${Math.min(limit, 100)}`;
  return rows.map((r) => ({ id: r.id, mode: r.mode, status: r.status, pauseReason: r.pause_reason, scope: r.scope, requestBudget: r.request_budget, timeBudgetSec: r.time_budget_sec, counters: { ...emptyCounters(), ...r.counters }, lastError: r.last_error, createdAt: r.created_at.toISOString(), startedAt: r.started_at?.toISOString() ?? null, finishedAt: r.finished_at?.toISOString() ?? null, heartbeatAt: r.heartbeat_at?.toISOString() ?? null }));
}
