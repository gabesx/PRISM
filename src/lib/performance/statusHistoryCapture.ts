import { prisma } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { fetchRawJqlPage, getJiraFieldIds, type JiraCreds } from "./jira";
import { fetchChangelogBatch, type BatchItem, type BatchOptions, type BatchResult } from "./jiraChangelog";
import { storeIssueHistory, type IssueHistoryInput } from "./historyStore";
import type { FieldIds } from "./historyEvents";

// Keeps jira_issue_field_events (status changes) and jira_issue_history_coverage up to date as a side effect of the regular Jira sync,
// so the In Progress figures no longer depend on someone running the manual history backfill.
//
// Reuse, not a second pipeline: the changelog is read by the same fetchChangelogBatch (per-issue endpoint, paginated, rate-limit aware
// through jiraFetch) and written by the same storeIssueHistory (INSERT ... ON CONFLICT DO NOTHING on Jira's history id; coverage only
// moves forward) that the backfill uses. Rows therefore have exactly the backfill's shape.
//
// Which issues get a changelog read (Jira's changelog endpoint has no "since" filter, so the unit of saving is the ISSUE, not the page):
//   - no coverage row yet, or coverage that is not 'complete' (a retry after a failure or a partial read), or
//   - the issue changed in Jira after the moment we last captured it (issue.updated > coverage.captured_at).
// An issue that is complete and untouched costs no Jira request. A changelog of up to 100 histories is a single request.
//
// Safety: bounded in requests and time per run; one issue's failure never stops the others; nothing here throws into the sync.

export const SYNC_CAPTURE_MAX_REQUESTS = 300;
export const SYNC_CAPTURE_MAX_MS = 90_000;
const CONCURRENCY = 3;
const CAPTURE_SLICE = 12; // issues per slice (4 per worker); see captureStatusHistory

export type CaptureCandidate = { jiraIssueId: string; issueKey: string; projectKey: string | null; /** Jira's `updated` of the issue, as the search returned it */ updated: string | null };
export type CaptureBudget = { requestsLeft: number; deadlineAt: number };
export type CaptureSummary = {
  candidates: number;
  /** already complete and not changed since: no Jira request made */
  skippedComplete: number;
  /** issues whose changelog was read */
  read: number;
  complete: number;
  partial: number;
  unavailable: number;
  fieldEventsNew: number;
  sprintEventsNew: number;
  storeErrors: number;
  /** needed a read but the request or time budget ran out first; they stay without complete coverage, so the next run retries them */
  deferred: number;
  requests: number;
  /** keys that were read but did not end complete (for logs and the admin summary) */
  incompleteKeys: string[];
  /**
   * Candidates that needed a capture and did not end with a complete, stored history: deferred by the budget, or failed. The sync turns
   * these into its retry queue (see nextPendingQueue). `failed` is true when a read was attempted and did not complete.
   */
  pending: PendingCandidate[];
};
export type PendingCandidate = CaptureCandidate & { failed: boolean };
export const emptyCaptureSummary = (): CaptureSummary => ({ candidates: 0, skippedComplete: 0, read: 0, complete: 0, partial: 0, unavailable: 0, fieldEventsNew: 0, sprintEventsNew: 0, storeErrors: 0, deferred: 0, requests: 0, incompleteKeys: [], pending: [] });

export function mergeCaptureSummary(into: CaptureSummary, add: CaptureSummary): CaptureSummary {
  for (const k of Object.keys(add) as (keyof CaptureSummary)[]) {
    if (k === "incompleteKeys") into.incompleteKeys.push(...add.incompleteKeys.slice(0, Math.max(0, 50 - into.incompleteKeys.length)));
    else if (k === "pending") into.pending.push(...add.pending);
    else (into[k] as number) += add[k] as number;
  }
  return into;
}

export type CaptureDeps = {
  loadCoverage: (ids: string[]) => Promise<Map<string, { status: string; capturedAt: Date }>>;
  fetchBatch: (creds: JiraCreds, items: BatchItem[], opts: BatchOptions) => Promise<BatchResult>;
  store: (input: IssueHistoryInput, ids: FieldIds, now: Date) => Promise<{ sprintEventsNew: number; fieldEventsNew: number }>;
  fieldIds: () => Promise<FieldIds>;
  now: () => Date;
};

const defaultDeps: CaptureDeps = {
  // One query for the whole page, not one per issue.
  loadCoverage: async (ids) => {
    const rows = await prisma.$queryRaw<{ id: bigint; status: string; capturedAt: Date }[]>`
      SELECT jira_issue_id AS id, status, captured_at AS "capturedAt" FROM jira_issue_history_coverage WHERE jira_issue_id = ANY(${ids}::bigint[])`;
    return new Map(rows.map((r) => [String(r.id), { status: r.status, capturedAt: r.capturedAt }]));
  },
  fetchBatch: (creds, items, opts) => fetchChangelogBatch(creds, items, opts),
  store: (input, ids, now) => storeIssueHistory(input, ids, now),
  fieldIds: async () => {
    const F = await getJiraFieldIds();
    return { storyPoints: F.storyPoints, storyPointEstimate: F.storyPointEstimate, sprint: F.sprint };
  },
  now: () => new Date(),
};

/**
 * A capture counts as current only if it is newer than the issue's last change by this much. captured_at is stamped when the history is
 * STORED, after it was read from Jira: a change landing in between, or a small clock difference between Jira and this server, would
 * otherwise make a stale capture look current. The cost of the margin is one extra read for an issue changed within the minutes before
 * its capture.
 */
export const CAPTURE_SAFETY_MARGIN_MS = 5 * 60_000;

/** Pure: does this issue need its changelog read? A complete capture that is clearly newer than the issue's last change does not. */
export function needsCapture(c: CaptureCandidate, cov: { status: string; capturedAt: Date } | undefined): boolean {
  if (!cov || cov.status !== "complete") return true;
  const updated = c.updated ? Date.parse(c.updated) : NaN;
  // An unreadable or missing `updated` cannot prove the capture is current, so it is read again rather than trusted.
  return !Number.isFinite(updated) || updated > cov.capturedAt.getTime() - CAPTURE_SAFETY_MARGIN_MS;
}

/**
 * Read and store the changelog of the candidates that need it, within `budget` (which this call draws down, so several pages of one sync
 * share it). Never throws: a failure is counted and the issue simply stays without complete coverage, which a later run retries.
 */
export async function captureStatusHistory(creds: JiraCreds, candidates: CaptureCandidate[], budget: CaptureBudget, deps: Partial<CaptureDeps> = {}): Promise<CaptureSummary> {
  const d = { ...defaultDeps, ...deps };
  const summary = emptyCaptureSummary();
  let todo: CaptureCandidate[] = [];
  const completed = new Set<string>();
  const failed = new Set<string>();
  try {
    const unique = [...new Map(candidates.filter((c) => /^\d+$/.test(c.jiraIssueId)).map((c) => [c.jiraIssueId, c])).values()];
    summary.candidates = unique.length;
    if (unique.length === 0) return summary;
    const coverage = await d.loadCoverage(unique.map((c) => c.jiraIssueId));
    todo = unique.filter((c) => needsCapture(c, coverage.get(c.jiraIssueId)));
    summary.skippedComplete = unique.length - todo.length;
    if (todo.length === 0) return summary;
    if (budget.requestsLeft <= 0 || Date.now() >= budget.deadlineAt) {
      summary.deferred = todo.length;
      return summary;
    }
    const ids = await d.fieldIds();
    const byId = new Map(todo.map((c) => [c.jiraIssueId, c]));
    // Work in small slices, re-checking the budget and the deadline between them and storing each slice as soon as it is read. The batch
    // reader only checks them between issues, and one issue can retry for minutes against a struggling Jira, so a single big batch could
    // overrun the sync's time and lose everything it had read. Now a stall costs at most one slice.
    let next = 0;
    while (next < todo.length) {
      if (budget.requestsLeft <= 0 || Date.now() >= budget.deadlineAt) break;
      const slice = todo.slice(next, next + CAPTURE_SLICE);
      next += slice.length;
      const batch = await d.fetchBatch(creds, slice.map((c) => ({ jiraIssueId: c.jiraIssueId, issueKey: c.issueKey })), {
        concurrency: CONCURRENCY,
        requestBudget: budget.requestsLeft,
        deadlineMs: Math.max(0, budget.deadlineAt - Date.now()),
      });
      summary.requests += batch.requests;
      budget.requestsLeft -= batch.requests;
      for (const r of batch.done) {
        summary.read++;
        summary[r.coverage]++;
        if (r.coverage !== "complete" && summary.incompleteKeys.length < 50) summary.incompleteKeys.push(r.issueKey);
        failed.add(r.jiraIssueId);
        try {
          const out = await d.store({ jiraIssueId: r.jiraIssueId, issueKey: r.issueKey, projectKey: byId.get(r.jiraIssueId)?.projectKey ?? null, histories: r.histories, total: r.total, coverage: r.coverage, error: r.error }, ids, d.now());
          summary.fieldEventsNew += out.fieldEventsNew;
          summary.sprintEventsNew += out.sprintEventsNew;
          if (r.coverage === "complete") {
            completed.add(r.jiraIssueId);
            failed.delete(r.jiraIssueId);
          }
        } catch (e) {
          summary.storeErrors++;
          console.warn(`[status-history] store failed for ${r.issueKey}:`, (e as Error).message);
        }
      }
      if (batch.notStarted.length > 0 || batch.stoppedBy !== "none") {
        // The batch itself ran out of budget or time: what it did not start, and everything after this slice, waits for a later run.
        summary.deferred += batch.notStarted.length;
        summary.deferred += todo.length - next;
        return summary;
      }
    }
    summary.deferred += todo.length - next;
  } catch (e) {
    console.warn("[status-history] capture failed (the sync continues):", (e as Error).message);
  } finally {
    summary.pending = todo.filter((c) => !completed.has(c.jiraIssueId)).map((c) => ({ ...c, failed: failed.has(c.jiraIssueId) }));
  }
  return summary;
}

// ---- Retry queue ---------------------------------------------------------------------------------------------------------------
// The incremental sync only sees issues updated in its window, so an issue that was deferred (budget) or failed (Jira error) and is not
// touched again would never be retried by the sync alone. The sync therefore keeps the issues it could not finish in a small queue in
// the settings table (no migration), drains it with whatever budget is left on the next run, and gives up on an issue after
// MAX_PENDING_ATTEMPTS failed reads (those stay visible as "awaiting" in the coverage report and are recoverable by capture_keys/backfill).
// Only the sync writes the queue, and the sync is single-flight (jira_sync_runs), so there is no concurrent read-modify-write.

export const PENDING_KEY = "performance.status_history_pending";
export const MAX_PENDING_ATTEMPTS = 5;
export const MAX_PENDING_QUEUE = 1000;
export type PendingEntry = PendingCandidate & { attempts: number };

export async function loadPendingQueue(): Promise<PendingEntry[]> {
  try {
    const raw = await getSetting<unknown>(PENDING_KEY);
    if (!Array.isArray(raw)) return [];
    return raw.filter((e): e is PendingEntry => !!e && typeof e === "object" && /^\d+$/.test(String((e as PendingEntry).jiraIssueId)) && typeof (e as PendingEntry).issueKey === "string").map((e) => ({ ...e, attempts: Number.isFinite(e.attempts) ? e.attempts : 0 }));
  } catch {
    return [];
  }
}

export async function savePendingQueue(queue: PendingEntry[]): Promise<void> {
  try {
    await setSetting(PENDING_KEY, queue);
  } catch (e) {
    console.warn("[status-history] could not save the retry queue:", (e as Error).message);
  }
}

/**
 * Pure: the queue after a run. `pending` is what the run could not finish; an entry's attempts go up only when a read was actually
 * attempted and failed (being deferred by the budget is not a failure). Entries over MAX_PENDING_ATTEMPTS are dropped and counted;
 * the queue is capped, keeping the most recently updated.
 */
export function nextPendingQueue(previous: PendingEntry[], pending: PendingCandidate[]): { queue: PendingEntry[]; abandoned: number } {
  const before = new Map(previous.map((e) => [e.jiraIssueId, e.attempts]));
  const next = new Map<string, PendingEntry>();
  let abandoned = 0;
  for (const p of pending) {
    const attempts = (before.get(p.jiraIssueId) ?? 0) + (p.failed ? 1 : 0);
    if (attempts >= MAX_PENDING_ATTEMPTS) {
      abandoned++;
      continue;
    }
    next.set(p.jiraIssueId, { jiraIssueId: p.jiraIssueId, issueKey: p.issueKey, projectKey: p.projectKey, updated: p.updated, failed: p.failed, attempts });
  }
  const queue = [...next.values()].sort((a, b) => (Date.parse(b.updated ?? "") || 0) - (Date.parse(a.updated ?? "") || 0)).slice(0, MAX_PENDING_QUEUE);
  return { queue, abandoned };
}

/** Kill switch for the sync-time capture. On unless an admin sets performance.status_history_capture to false. */
export async function isStatusHistoryCaptureEnabled(): Promise<boolean> {
  try {
    return (await getSetting<unknown>("performance.status_history_capture")) !== false;
  } catch {
    return false;
  }
}

/** Off unless an admin sets performance.status_history_catchup to true. Gates only the cron's catch-up of OLD issues (a backfill by another name). */
export async function isStatusHistoryCatchupEnabled(): Promise<boolean> {
  try {
    return (await getSetting<unknown>("performance.status_history_catchup")) === true;
  } catch {
    return false;
  }
}

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;
const LOOKUP_CHUNK = 50;

export type KeyCaptureResult = CaptureSummary & { notFoundKeys: string[]; invalidKeys: string[] };

/**
 * Capture history for specific issue keys (admin by-key request, and the batch the cron catch-up picks). Keys are validated before they are
 * put in JQL; Jira ids come from one search per 50 keys (no N+1). Idempotent: complete, unchanged issues are skipped without a changelog
 * request. Keys Jira does not return (deleted, moved, no access) are reported, never guessed at.
 */
export async function captureStatusHistoryForKeys(creds: JiraCreds, keys: string[], budget: CaptureBudget, deps: Partial<CaptureDeps> & { lookup?: (jql: string) => Promise<CaptureCandidate[]> } = {}): Promise<KeyCaptureResult> {
  const invalidKeys = keys.filter((k) => !ISSUE_KEY.test(k));
  const valid = [...new Set(keys.filter((k) => ISSUE_KEY.test(k)).map((k) => k.toUpperCase()))];
  const lookup =
    deps.lookup ??
    (async (jql: string) => {
      const page = await fetchRawJqlPage(creds, jql, { maxResults: LOOKUP_CHUNK, pageToken: null, extraFields: [] });
      return page.issues.filter((i) => i.jiraIssueId).map((i) => ({ jiraIssueId: i.jiraIssueId as string, issueKey: i.key, projectKey: i.projectKey ?? null, updated: i.updated }));
    });
  const found: CaptureCandidate[] = [];
  for (let i = 0; i < valid.length; i += LOOKUP_CHUNK) {
    const chunk = valid.slice(i, i + LOOKUP_CHUNK);
    found.push(...(await lookup(`issuekey in (${chunk.map((k) => `"${k}"`).join(",")})`)));
  }
  const foundKeys = new Set(found.map((c) => c.issueKey.toUpperCase()));
  const summary = await captureStatusHistory(creds, found, budget, deps);
  return { ...summary, notFoundKeys: valid.filter((k) => !foundKeys.has(k)), invalidKeys };
}

export const NOT_FOUND_SKIP_KEY = "performance.status_history_notfound";
export const NOT_FOUND_SKIP_MS = 7 * 24 * 3_600_000;
export const MAX_NOT_FOUND_SKIP = 5000;

/** key -> when Jira last did not return it. Entries older than the skip window are dropped here, so the key is looked at again. Never throws. */
export async function loadNotFoundSkip(now: number): Promise<{ map: Record<string, number>; keys: string[] }> {
  try {
    const raw = await getSetting<unknown>(NOT_FOUND_SKIP_KEY);
    const map: Record<string, number> = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === "number" && Number.isFinite(v) && now - v < NOT_FOUND_SKIP_MS) map[k] = v;
    }
    return { map, keys: Object.keys(map) };
  } catch {
    return { map: {}, keys: [] };
  }
}

/** Pure: the skip map after a run (newest kept, capped). */
export function nextNotFoundSkip(previous: Record<string, number>, notFound: string[], now: number): Record<string, number> {
  const merged: Record<string, number> = { ...previous };
  for (const k of notFound) merged[k.toUpperCase()] = now;
  const entries = Object.entries(merged).sort((a, b) => b[1] - a[1]).slice(0, MAX_NOT_FOUND_SKIP);
  return Object.fromEntries(entries);
}

async function saveNotFoundSkip(previous: Record<string, number>, notFound: string[], now: number): Promise<void> {
  if (notFound.length === 0) return;
  try {
    await setSetting(NOT_FOUND_SKIP_KEY, nextNotFoundSkip(previous, notFound, now));
  } catch (e) {
    console.warn("[status-history] could not save the not-found skip list:", (e as Error).message);
  }
}

/**
 * Cron catch-up: picks the newest synced issues that have no complete history and captures them, within a time budget. Off by default
 * (performance.status_history_catchup): it is the backfill's job done automatically, so it only runs once an admin has said so.
 * Deleted-in-Jira issues are excluded, and so is an issue whose last attempt (partial or unavailable) was under 24 h ago, so neither can hold
 * the head of the queue forever.
 */
export async function runStatusHistoryCatchupTick(opts: { maxMs: number; limit?: number }, deps: { creds?: () => Promise<JiraCreds | null>; enabled?: () => Promise<boolean>; lookup?: (jql: string) => Promise<CaptureCandidate[]> } & Partial<CaptureDeps> = {}): Promise<{ ran: boolean; reason: string; result?: KeyCaptureResult }> {
  if (!(await (deps.enabled ?? isStatusHistoryCatchupEnabled)())) return { ran: false, reason: "off" };
  const creds = await (deps.creds ?? (async () => (await import("./jira")).getJiraCreds()))();
  if (!creds) return { ran: false, reason: "jira not configured" };
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 200);
  // Keys Jira did not return recently (moved, deleted, no access) are skipped for a while. Without this they carry no coverage row, so they are
  // picked again on EVERY tick and, being at the head of a newest-first queue, starve every real issue behind them.
  const skip = await loadNotFoundSkip(Date.now());
  const rows = await prisma.$queryRaw<{ key: string }[]>`
    SELECT ji.issue_key AS key
    FROM jira_issues ji
    WHERE ji.jira_deleted_at IS NULL AND ji.deleted_at IS NULL
      AND NOT (ji.issue_key = ANY(${skip.keys}::text[]))
      AND NOT EXISTS (
        SELECT 1 FROM jira_issue_identity ii JOIN jira_issue_history_coverage c ON c.jira_issue_id = ii.jira_issue_id
        WHERE ii.issue_key = ji.issue_key AND (c.status = 'complete' OR c.captured_at > now() - interval '24 hours'))
    ORDER BY ji.created_date DESC NULLS LAST
    LIMIT ${limit}`;
  if (rows.length === 0) return { ran: false, reason: "nothing missing" };
  const result = await captureStatusHistoryForKeys(creds, rows.map((r) => r.key), { requestsLeft: SYNC_CAPTURE_MAX_REQUESTS, deadlineAt: Date.now() + opts.maxMs }, deps);
  // Only keys from a SUCCESSFUL search that Jira did not return (a failed search throws before this point), so a Jira outage cannot fill the list.
  await saveNotFoundSkip(skip.map, result.notFoundKeys, Date.now());
  return { ran: true, reason: "ok", result };
}
