import { loadAppCredentials } from "../appConfig";
import { syncEnabled } from "../flags";
import type { FetchLike } from "../github/app";
import { hourlySync, minuteSync, type MinuteSyncResult, type TickResult } from "./engine";
import { pruneDead } from "./queue";
import { pruneSyncRuns, purgeInaccessible, purgeOrphanChecks, type PurgeResult } from "./purge";

// Entry points for the schedulers. Both do nothing at all while pull request sync is switched off or the App credentials are unusable.
//   minute (the in-process ticker): drain the dirty-pull-request queue and continue unfinished backfills, within the requests one minute may use
//   hourly (the cron call):         backfill / incremental / nightly sweep for every repository, then the queue, then housekeeping

export type MinuteResult = MinuteSyncResult | null;
export async function syncMinuteTick(fetchImpl?: FetchLike): Promise<MinuteResult> {
  if (!(await syncEnabled())) return null;
  const c = await loadAppCredentials();
  if (!c.ok) return null;
  return minuteSync({ creds: c.creds, fetch: fetchImpl });
}

export async function syncHourlyTick(fetchImpl?: FetchLike): Promise<TickResult | null> {
  if (!(await syncEnabled())) return null;
  const c = await loadAppCredentials();
  if (!c.ok) return null;
  return hourlySync({ creds: c.creds, fetch: fetchImpl });
}

export type Housekeeping = { purge: PurgeResult; orphanChecks: number; deadLetters: number; syncRuns: number };
/** Retention and tidying: runs while PRISM is on, whether or not sync is (data may exist from before it was switched off). */
export async function housekeeping(now: Date = new Date()): Promise<Housekeeping> {
  const purge = await purgeInaccessible(now);
  const orphanChecks = await purgeOrphanChecks();
  const deadLetters = await pruneDead(now);
  const syncRuns = await pruneSyncRuns(now);
  return { purge, orphanChecks, deadLetters, syncRuns };
}
