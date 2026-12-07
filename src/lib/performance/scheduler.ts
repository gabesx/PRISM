import { getSetting } from "@/lib/settings";
import { getJiraCreds } from "./jira";
import { JiraSyncAlreadyRunningError, runIncrementalJiraSync, SyncResult } from "./sync";
import { runScheduledScmSyncIfDue } from "@/lib/scm/scheduler";
import { runScheduledConfluenceSyncIfDue } from "./confluenceScheduler";
import { jiraSyncDue, LOCAL_TICK_MINUTES, type JiraSyncScheduleConfig } from "./syncSchedule";
import { runScheduledProjectDigestIfDue } from "./projectDigest";
import { shouldStartLocalSyncTicker } from "./localDatabase";

// Auto-sync entry points. Two callers share the same "is a sync due?" gate:
//  - the in-process ticker below;
//  - the /api/cron/sync endpoint, called hourly by the `cron` container (docker/docker-compose.yml).
// Both are gated by jiraSyncDue() (which reads the schedule settings:
// frequency, weekdays, custom days, hour, and enabled) plus performance.last_sync_at,
// so overlapping schedulers can't double-sync.

const TICK_MS = LOCAL_TICK_MINUTES * 60_000;
const globalFlags = globalThis as unknown as { __perfSyncSchedulerStarted?: boolean };
let syncInFlight = false;

export type ScheduledSyncOutcome = {
  ran: boolean;
  reason: string;
  result?: SyncResult;
};

/** Run an incremental sync when due per settings; otherwise report why not. */
export async function runScheduledSyncIfDue(): Promise<ScheduledSyncOutcome> {
  const cfg: JiraSyncScheduleConfig = {
    enabled: Boolean(await getSetting<boolean>("performance.auto_sync_enabled")),
    frequency: (await getSetting<string>("performance.auto_sync_frequency")) as JiraSyncScheduleConfig["frequency"],
    weekdays: (await getSetting<number[]>("performance.auto_sync_weekdays")) ?? [],
    customDays: Number(await getSetting("performance.auto_sync_custom_days")) || 1,
    hour: Number(await getSetting("performance.auto_sync_hour")) || 0,
  };
  const lastSyncAt = await getSetting<string>("performance.last_sync_at");

  const result = jiraSyncDue(new Date(), cfg, lastSyncAt);
  if (!result.due) return { ran: false, reason: `not due (${result.reason})` };
  if (!(await getJiraCreds())) return { ran: false, reason: "Jira not configured" };

  try {
    const syncResult = await runIncrementalJiraSync(null);
    return { ran: true, reason: "synced", result: syncResult };
  } catch (error) {
    if (error instanceof JiraSyncAlreadyRunningError) {
      return { ran: false, reason: "a Jira sync is already running" };
    }
    throw error;
  }
}

async function tick(): Promise<void> {
  if (syncInFlight) return;
  syncInFlight = true;
  try {
    const outcome = await runScheduledSyncIfDue();
    if (outcome.ran && outcome.result) {
      const r = outcome.result;
      console.log(
        `[perf-sync] auto ${r.mode} sync: ${r.issuesSynced} issues checked, ` +
          `${r.rowsAppended} snapshots appended, ${r.rowsSkipped} unchanged, ${r.rowsPruned} pruned`
      );
    }
  } catch (error) {
    console.error("[perf-sync] auto sync failed:", error);
  }
  // SCM (GitHub) auto-sync — independent gate/settings from the Jira sync above.
  try {
    const scm = await runScheduledScmSyncIfDue();
    if (scm.ran) console.log(`[perf-sync] auto SCM sync: ${scm.reason} (${scm.persisted ?? 0} events)`);
  } catch (error) {
    console.error("[perf-sync] auto SCM sync failed:", error);
  }
  // Confluence auto-sync — independent gate/settings from Jira/SCM above.
  try {
    const confluence = await runScheduledConfluenceSyncIfDue();
    if (confluence.ran) {
      console.log(
        `[perf-sync] auto Confluence sync: ${confluence.result?.scanned ?? 0} scanned, ` +
          `${confluence.result?.upserted ?? 0} upserted`
      );
    }
  } catch (error) {
    console.error("[perf-sync] auto Confluence sync failed:", error);
  }
  // PRISM webhook inbox: a database-only pass (no GitHub call), so deliveries are applied within a minute and a delivery whose worker died
  // (its lease lapsed) is taken over here. Full reconciliation with GitHub runs from the hourly cron call. Dark while PRISM is off.
  try {
    const { prismEnabled } = await import("@/lib/prism/flags");
    if (await prismEnabled()) {
      const { sweepInbox } = await import("@/lib/prism/process");
      const swept = await sweepInbox();
      if (swept.claimed > 0) console.log(`[perf-sync] PRISM inbox: ${swept.done} done, ${swept.failed} failed of ${swept.claimed}`);
      // Pull request refreshes that webhooks (and the hourly passes) asked for: a few per minute, reading GitHub within a request budget.
      const { syncMinuteTick } = await import("@/lib/prism/sync/tick");
      const drained = await syncMinuteTick();
      if (drained && drained.queue.claimed > 0) console.log(`[perf-sync] PRISM pull requests: ${drained.queue.done} refreshed, ${drained.queue.failed} failed, ${drained.queue.released} deferred`);
    }
  } catch (error) {
    console.error("[perf-sync] PRISM inbox sweep failed:", error);
  }
  try {
    const projectDigest = await runScheduledProjectDigestIfDue();
    if (projectDigest.ran) {
      console.log(`[perf-sync] project status digest: ${projectDigest.reason}`);
    }
  } catch (error) {
    console.error("[perf-sync] project status digest failed:", error);
  } finally {
    syncInFlight = false;
  }
}

export function startSyncScheduler(): void {
  // survives dev-server HMR re-registration
  if (globalFlags.__perfSyncSchedulerStarted) return;
  const decision = shouldStartLocalSyncTicker({
    DATABASE_URL: process.env.DATABASE_URL,
    PERF_ENABLE_LOCAL_SYNC: process.env.PERF_ENABLE_LOCAL_SYNC,
  });
  if (!decision.start) {
    globalFlags.__perfSyncSchedulerStarted = true;
    if (decision.message) console.warn(decision.message);
    return;
  }
  globalFlags.__perfSyncSchedulerStarted = true;
  const timer = setInterval(() => void tick(), TICK_MS);
  timer.unref?.(); // never keep the process alive just for the scheduler
  console.log(`[perf-sync] auto-sync scheduler started (${LOCAL_TICK_MINUTES}-minute tick)`);
}
