import { prismEnabled } from "@/lib/prism/flags";

// The in-process scheduler: PRISM has no external cron, so the server runs its own background work.
//   every minute: apply received webhook deliveries (database only), then refresh the pull requests that webhooks asked for and continue unfinished backfills
//   every hour:   the full pass: reconcile installations and repositories with GitHub, backfill / incremental / nightly sweep, housekeeping
// Both do nothing while PRISM is switched off. Work is idempotent and leased, so a second instance (or a restart) cannot double-apply anything.
// Set PRISM_DISABLE_SCHEDULER=1 to run it from elsewhere.

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;

export type SchedulerDeps = {
  enabled: () => Promise<boolean>;
  sweepInbox: () => Promise<{ claimed: number; done: number; failed: number }>;
  syncMinuteTick: () => Promise<{ queue: { claimed: number; done: number; failed: number; released: number }; passes: { repositoryId: number; status: string; prCount: number; error: string | null }[] } | null>;
  prismTick: () => Promise<{ problems: string[] }>;
  log: (message: string) => void;
  error: (message: string, e: unknown) => void;
};

async function realDeps(): Promise<SchedulerDeps> {
  const [{ sweepInbox, prismTick }, { syncMinuteTick }] = await Promise.all([import("@/lib/prism/process"), import("@/lib/prism/sync/tick")]);
  return { enabled: prismEnabled, sweepInbox, syncMinuteTick, prismTick, log: (m) => console.log(m), error: (m, e) => console.error(m, e) };
}

export async function minutePass(d: SchedulerDeps): Promise<void> {
  try {
    if (!(await d.enabled())) return;
    const swept = await d.sweepInbox();
    if (swept.claimed > 0) d.log(`[prism] inbox: ${swept.done} done, ${swept.failed} failed of ${swept.claimed}`);
    const drained = await d.syncMinuteTick();
    if (drained && drained.queue.claimed > 0) d.log(`[prism] pull requests: ${drained.queue.done} refreshed, ${drained.queue.failed} failed, ${drained.queue.released} deferred`);
    for (const p of drained?.passes ?? []) d.log(`[prism] backfill of repository ${p.repositoryId}: ${p.prCount} pull requests, ${p.status}${p.error ? ` (${p.error})` : ""}`);
  } catch (e) {
    d.error("[prism] minute pass failed:", e);
  }
}

export async function hourPass(d: SchedulerDeps): Promise<void> {
  try {
    if (!(await d.enabled())) return;
    const { problems } = await d.prismTick();
    if (problems.length > 0) d.error("[prism] hourly pass finished with problems:", problems.join("; "));
    else d.log("[prism] hourly pass done");
  } catch (e) {
    d.error("[prism] hourly pass failed:", e);
  }
}

const flag = globalThis as unknown as { __prismSchedulerStarted?: boolean };

/** Start once per process (survives dev-server HMR). The first hourly pass runs a minute after start so a fresh install discovers its repositories. */
export function startPrismScheduler(): void {
  if (flag.__prismSchedulerStarted) return;
  flag.__prismSchedulerStarted = true;
  if (process.env.PRISM_DISABLE_SCHEDULER === "1") return;
  let minuteBusy = false;
  let hourBusy = false;
  const run = (busy: () => boolean, set: (v: boolean) => void, pass: (d: SchedulerDeps) => Promise<void>) => async () => {
    if (busy()) return;
    set(true);
    try {
      await pass(await realDeps());
    } finally {
      set(false);
    }
  };
  const minute = run(() => minuteBusy, (v) => (minuteBusy = v), minutePass);
  const hour = run(() => hourBusy, (v) => (hourBusy = v), hourPass);
  const timers = [setInterval(() => void minute(), MINUTE_MS), setInterval(() => void hour(), HOUR_MS), setTimeout(() => void hour(), MINUTE_MS)];
  for (const t of timers) t.unref?.(); // never keep the process alive just for the scheduler
  console.log("[prism] scheduler started (inbox, queue and backfills every minute, full pass every hour)");
}
