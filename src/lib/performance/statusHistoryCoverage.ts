import { prisma } from "@/lib/db";
import { loadPendingQueue } from "./statusHistoryCapture";

// Read-only report on how much of the app's issue set has a COMPLETE stored status history, built entirely from existing tables:
// jira_issues (the eligible set), jira_issue_identity + jira_issue_history_coverage (what was captured), jira_sync_runs.summary (what
// recent syncs read, completed and failed) and the retry queue setting. It writes nothing and needs no migration.

export type StatusHistoryCoverageReport = {
  generatedAt: string;
  /** jira_issues that are neither archived nor confirmed deleted in Jira */
  eligible: number;
  complete: number;
  partial: number;
  unavailable: number;
  /** eligible issues with no coverage row at all */
  notCaptured: number;
  /** eligible issues whose history is not complete (notCaptured + partial + unavailable): the work still to do */
  awaiting: number;
  completePct: number | null;
  /** newest capture that ended complete / newest capture attempt of any outcome */
  lastCompleteCaptureAt: string | null;
  lastAttemptAt: string | null;
  /** issues the sync is retrying on later runs (issues it could not finish; not the same as `awaiting`, which also counts never-seen ones) */
  retryQueue: number;
  /** capture outcomes over the most recent successful syncs that ran capture */
  recentSyncs: { runs: number; read: number; complete: number; failed: number; storeErrors: number; deferred: number; successRate: number | null; failureRate: number | null; lastRunAt: string | null };
};

type Num = (v: unknown) => number;
const num: Num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const RECENT_RUNS = 20;

/** Pure: totals over sync-run summaries (JSON text) that carry a statusHistory block. Malformed summaries are skipped. */
export function summarizeRecentSyncs(rows: { finishedAt: Date | null; summary: string | null }[]): StatusHistoryCoverageReport["recentSyncs"] {
  const out = { runs: 0, read: 0, complete: 0, failed: 0, storeErrors: 0, deferred: 0, successRate: null as number | null, failureRate: null as number | null, lastRunAt: null as string | null };
  for (const r of rows) {
    let sh: Record<string, unknown> | undefined;
    try {
      sh = (JSON.parse(r.summary ?? "null") as { statusHistory?: Record<string, unknown> } | null)?.statusHistory;
    } catch {
      continue;
    }
    if (!sh || typeof sh !== "object") continue;
    out.runs++;
    out.read += num(sh.read);
    out.complete += num(sh.complete);
    out.failed += num(sh.partial) + num(sh.unavailable);
    out.storeErrors += num(sh.storeErrors);
    out.deferred += num(sh.deferred);
    const at = r.finishedAt?.toISOString() ?? null;
    if (at && (!out.lastRunAt || at > out.lastRunAt)) out.lastRunAt = at;
  }
  if (out.read > 0) {
    out.successRate = Math.round((out.complete / out.read) * 1000) / 1000;
    out.failureRate = Math.round(((out.failed + out.storeErrors) / out.read) * 1000) / 1000;
  }
  return out;
}

export async function getStatusHistoryCoverage(): Promise<StatusHistoryCoverageReport> {
  const [row] = await prisma.$queryRaw<{ eligible: bigint; complete: bigint; partial: bigint; unavailable: bigint; notCaptured: bigint; lastComplete: Date | null; lastAttempt: Date | null }[]>`
    WITH best AS (
      SELECT ii.issue_key,
             max(CASE c.status WHEN 'complete' THEN 2 WHEN 'partial' THEN 1 ELSE 0 END) AS rank,
             max(c.captured_at) AS captured_at,
             max(c.captured_at) FILTER (WHERE c.status = 'complete') AS complete_at
      FROM jira_issue_identity ii
      JOIN jira_issue_history_coverage c ON c.jira_issue_id = ii.jira_issue_id
      GROUP BY ii.issue_key)
    SELECT count(*) AS eligible,
           count(*) FILTER (WHERE b.rank = 2) AS complete,
           count(*) FILTER (WHERE b.rank = 1) AS partial,
           count(*) FILTER (WHERE b.rank = 0) AS unavailable,
           count(*) FILTER (WHERE b.issue_key IS NULL) AS "notCaptured",
           max(b.complete_at) AS "lastComplete",
           max(b.captured_at) AS "lastAttempt"
    FROM jira_issues ji
    LEFT JOIN best b ON b.issue_key = ji.issue_key
    WHERE ji.jira_deleted_at IS NULL AND ji.deleted_at IS NULL`;
  const runs = await prisma.$queryRaw<{ finishedAt: Date | null; summary: string | null }[]>`
    SELECT finished_at AS "finishedAt", summary FROM jira_sync_runs
    WHERE status = 'success' AND summary LIKE '%"statusHistory"%' ORDER BY id DESC LIMIT ${RECENT_RUNS}`;
  const eligible = Number(row?.eligible ?? 0);
  const complete = Number(row?.complete ?? 0);
  return {
    generatedAt: new Date().toISOString(),
    eligible,
    complete,
    partial: Number(row?.partial ?? 0),
    unavailable: Number(row?.unavailable ?? 0),
    notCaptured: Number(row?.notCaptured ?? 0),
    awaiting: eligible - complete,
    completePct: eligible > 0 ? Math.round((complete / eligible) * 1000) / 10 : null,
    lastCompleteCaptureAt: row?.lastComplete?.toISOString() ?? null,
    lastAttemptAt: row?.lastAttempt?.toISOString() ?? null,
    retryQueue: (await loadPendingQueue()).length,
    recentSyncs: summarizeRecentSyncs(runs),
  };
}
