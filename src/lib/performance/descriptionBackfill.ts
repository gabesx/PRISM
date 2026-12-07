import { syncDb } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { getPerfConfig } from "./config";
import { fetchDescriptionsByKeys, getJiraCreds, type JiraCreds } from "./jira";
import { writeDescriptions } from "./descriptionStore";

// Historical description backfill: fills `jira_issues.description` for issues that were synced before the column existed.
//
//   * Description-only: reads keys from jira_issues, asks Jira for the `description` field alone, writes that one column.
//     No history row, no star-schema rebuild, no issue record deleted or recreated.
//   * Resumable + idempotent: by default it targets rows where description IS NULL, so re-running (after a crash, Ctrl-C or a rate
//     limit) simply continues with what is left, and a finished run is a no-op. Each batch is committed on its own.
//   * Gentle: small batches, a pause between them, and jiraFetch already honours Retry-After on 429 / retries 5xx.
//   * Honest: issues Jira does not return (deleted, moved, no permission) are listed and stay NULL ("not synced"), never "empty".

export type DescriptionBackfillOptions = {
  /** issues per Jira request (1..100), default 50 */
  batchSize?: number;
  /** pause between batches in ms, default 300 */
  delayMs?: number;
  /** stop after scanning this many issues (default: all) */
  limit?: number;
  /** read Jira but write nothing */
  dryRun?: boolean;
  /** also re-fetch rows that already have a description (default: only NULL ones) */
  refresh?: boolean;
  /** every issue type, not just the tracker's bug/defect types */
  allTypes?: boolean;
  /** stop starting new batches once this many ms have passed (the cron tick has a request deadline) */
  maxMs?: number;
  /** resume point: only jira_issues.id greater than this (printed in progress lines) */
  afterId?: number;
  /** issue type names counted as bug/defect (the tracker's scope); required unless allTypes */
  trackerTypes?: string[];
  onProgress?: (p: DescriptionBackfillProgress) => void;
  /** seams for tests */
  fetchDescriptions?: (keys: string[]) => Promise<Map<string, string>>;
  sleep?: (ms: number) => Promise<void>;
};

export type DescriptionBackfillProgress = {
  scanned: number;
  remainingAtStart: number;
  updated: number;
  unchanged: number;
  notFound: number;
  failedBatches: number;
  lastId: number;
};

export type DescriptionBackfillSummary = DescriptionBackfillProgress & {
  dryRun: boolean;
  /** true when every candidate was visited (not stopped by --limit) */
  completed: boolean;
  /** issues Jira did not return, capped sample */
  notFoundKeys: string[];
  failures: { firstKey: string; lastKey: string; count: number; error: string }[];
};

const NOT_FOUND_SAMPLE = 50;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

type Candidate = { id: number; issue_key: string };

export async function runDescriptionBackfill(creds: JiraCreds | null, opts: DescriptionBackfillOptions = {}): Promise<DescriptionBackfillSummary> {
  const batchSize = Math.min(100, Math.max(1, Math.floor(opts.batchSize ?? 50)));
  const delayMs = Math.max(0, opts.delayMs ?? 300);
  const limit = opts.limit && opts.limit > 0 ? Math.floor(opts.limit) : Infinity;
  const refresh = opts.refresh ?? false;
  const allTypes = opts.allTypes ?? false;
  const types = opts.trackerTypes ?? [];
  const sleep = opts.sleep ?? defaultSleep;
  const fetchDescriptions =
    opts.fetchDescriptions ??
    ((keys: string[]) => {
      if (!creds) throw new Error("Jira credentials are required");
      return fetchDescriptionsByKeys(creds, keys);
    });
  if (!allTypes && types.length === 0) throw new Error("No bug/defect issue types configured; pass allTypes to backfill every type.");

  const [{ n }] = await syncDb().$queryRaw<{ n: bigint }[]>`
    select count(*) n from jira_issues ji
    where ji.deleted_at is null and ji.id > ${opts.afterId ?? 0}
      and (${refresh} or ji.description is null)
      and (${allTypes} or ji.issue_type_id in (select id from jira_issue_types where name = any(${types}::text[])))`;

  const summary: DescriptionBackfillSummary = {
    scanned: 0, remainingAtStart: Number(n), updated: 0, unchanged: 0, notFound: 0, failedBatches: 0,
    lastId: opts.afterId ?? 0, dryRun: opts.dryRun ?? false, completed: false, notFoundKeys: [], failures: [],
  };

  const startedAt = Date.now();
  for (;;) {
    if (opts.maxMs !== undefined && Date.now() - startedAt >= opts.maxMs) break;
    const take = Math.min(batchSize, limit - summary.scanned);
    if (take <= 0) break;
    const rows = await syncDb().$queryRaw<Candidate[]>`
      select ji.id, ji.issue_key from jira_issues ji
      where ji.deleted_at is null and ji.id > ${summary.lastId}
        and (${refresh} or ji.description is null)
        and (${allTypes} or ji.issue_type_id in (select id from jira_issue_types where name = any(${types}::text[])))
      order by ji.id limit ${take}`;
    if (rows.length === 0) {
      summary.completed = true;
      break;
    }
    const keys = rows.map((r) => r.issue_key);
    summary.lastId = rows[rows.length - 1].id; // advance first: a failing batch must not be retried forever inside one run
    summary.scanned += rows.length;

    try {
      const found = await fetchDescriptions(keys);
      const entries = keys.filter((k) => found.has(k)).map((k) => ({ key: k, description: found.get(k) as string }));
      const missing = keys.filter((k) => !found.has(k));
      summary.notFound += missing.length;
      for (const k of missing) if (summary.notFoundKeys.length < NOT_FOUND_SAMPLE) summary.notFoundKeys.push(k);
      if (opts.dryRun) {
        summary.updated += entries.length; // "would write"
      } else if (entries.length > 0) {
        const res = await writeDescriptions(entries);
        summary.updated += res.updated;
        summary.unchanged += res.unchanged;
      }
    } catch (error) {
      summary.failedBatches++;
      summary.failures.push({ firstKey: keys[0], lastKey: keys[keys.length - 1], count: keys.length, error: String(error).slice(0, 300) });
    }

    opts.onProgress?.({ ...summary });
    if (delayMs > 0) await sleep(delayMs);
  }
  return summary;
}

// ---------------------------------------------------------------------------------------------------------------- cron tick

const STATE_KEY = "performance.description_backfill";
const RECHECK_AFTER_MS = 24 * 60 * 60_000;
export const CRON_BACKFILL_BUDGET_MS = 90_000;

type BackfillState = { afterId: number; doneAt: string | null };

export type DescriptionBackfillTickOutcome = { ran: boolean; reason: string; summary?: DescriptionBackfillSummary };

/**
 * One bounded pass of the description backfill, for the hourly cron. It fills `NULL` descriptions (the ones the normal sync never
 * sees: issues unchanged since before the column existed) a time-budgeted slice at a time, remembering where it stopped, so a
 * cycle finishes over a few ticks. A cycle that finishes cleanly rests for 24 h (it is then a no-op: no query, no Jira call) and
 * the next one retries only what is still NULL, which are issues Jira does not return. A cycle with failed batches does not rest:
 * the next tick restarts from the beginning to retry them. Never throws for a Jira/DB hiccup: the caller reports `reason`.
 */
export async function runDescriptionBackfillTick(
  opts: { now?: Date; maxMs?: number; fetchDescriptions?: DescriptionBackfillOptions["fetchDescriptions"]; delayMs?: number } = {}
): Promise<DescriptionBackfillTickOutcome> {
  const now = opts.now ?? new Date();
  const state = (await getSetting<BackfillState | null>(STATE_KEY)) ?? { afterId: 0, doneAt: null };
  if (state.doneAt && now.getTime() - new Date(state.doneAt).getTime() < RECHECK_AFTER_MS) {
    return { ran: false, reason: "cycle complete, next check within 24h" };
  }
  const creds = await getJiraCreds();
  if (!creds) return { ran: false, reason: "Jira not configured" };

  const cfg = await getPerfConfig();
  const summary = await runDescriptionBackfill(creds, {
    batchSize: 50,
    delayMs: opts.delayMs ?? 300,
    maxMs: opts.maxMs ?? CRON_BACKFILL_BUDGET_MS,
    afterId: state.afterId,
    trackerTypes: [...cfg.bugIssueTypeNames, ...cfg.defectIssueTypeNames],
    fetchDescriptions: opts.fetchDescriptions,
  });

  let next: BackfillState;
  if (!summary.completed) next = { afterId: summary.lastId, doneAt: null }; // out of time: continue from here next tick
  else if (summary.failedBatches > 0) next = { afterId: 0, doneAt: null }; // retry the failures from the start next tick
  else next = { afterId: 0, doneAt: now.toISOString() }; // clean cycle: rest
  await setSetting(STATE_KEY, next);

  const reason = summary.completed
    ? summary.failedBatches > 0 ? "cycle finished with failed batches, will retry" : "cycle complete"
    : "time budget used, continues next tick";
  if (summary.scanned > 0 || summary.failedBatches > 0) {
    console.log(`[cron] description backfill: ${summary.scanned} scanned, ${summary.updated} updated, ${summary.notFound} not in Jira, ${summary.failedBatches} failed batches (${reason})`);
  }
  return { ran: true, reason, summary };
}
