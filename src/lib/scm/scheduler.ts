import { getSetting, setSetting, bumpCacheVersion } from "@/lib/settings";
import { prisma } from "@/lib/db";
import { fetchGithubActivityEvents, getGithubCreds, summarizeGithubEvents } from "./github";
import { persistScmEvents } from "./store";

// Scheduled SCM auto-sync. Same shape as the Jira scheduler: a shared "is it
// due?" gate, driven by /api/cron/sync and by the in-process
// ticker. Cadence comes from the `scm.auto_sync_frequency` setting; the window
// is incremental (since the last sync, with a small overlap and a hard cap) so
// routine runs stay small.

export type ScmScheduleFrequency = "off" | "weekly" | "monthly";

const DAY_MS = 86_400_000;
const OVERLAP_DAYS = 2; // re-scan the last couple days to catch late merges/reviews
const MAX_LOOKBACK_DAYS = 45; // bound a stale/first run so the window never explodes

export function scmIntervalMs(freq: ScmScheduleFrequency): number {
  if (freq === "weekly") return 7 * DAY_MS;
  if (freq === "monthly") return 30 * DAY_MS;
  return 0; // off
}

export function scmSyncIsDue(
  freq: ScmScheduleFrequency,
  lastSyncIso: string | null | undefined,
  now = Date.now()
): boolean {
  const interval = scmIntervalMs(freq);
  if (interval <= 0) return false;
  const last = lastSyncIso ? new Date(lastSyncIso).getTime() : 0;
  return now - (Number.isFinite(last) ? last : 0) >= interval;
}

/** Window to fetch: since the last sync (minus overlap), floored at the cap. */
export function scmSyncWindow(lastSyncIso: string | null | undefined, now = Date.now()): { startIso: string; endIso: string } {
  const lastMs = lastSyncIso ? new Date(lastSyncIso).getTime() : 0;
  const floor = now - MAX_LOOKBACK_DAYS * DAY_MS;
  const startMs = Math.max(lastMs > 0 ? lastMs - OVERLAP_DAYS * DAY_MS : floor, floor);
  return { startIso: new Date(startMs).toISOString(), endIso: new Date(now).toISOString() };
}

export type ScmScheduledOutcome = { ran: boolean; reason: string; persisted?: number };

// A run should never take this long (maxDuration is 300s on /api/cron/sync);
// reap a "running" row older than this as abandoned by a crashed/killed
// process, so one bad run can't permanently block every sync after it. Same
// threshold as reapStaleJiraSyncRuns in lib/performance/sync.ts.
const STALE_RUN_MS = 10 * 60_000;

export async function reapStaleScmSyncRuns(): Promise<void> {
  await prisma.scmSyncRun.updateMany({
    where: { status: "running", startedAt: { lt: new Date(Date.now() - STALE_RUN_MS) } },
    data: { status: "failed", finishedAt: new Date(), error: "orphaned: exceeded max run duration" },
  });
}

export async function runScheduledScmSyncIfDue(): Promise<ScmScheduledOutcome> {
  const freq = String((await getSetting("scm.auto_sync_frequency")) ?? "off") as ScmScheduleFrequency;
  if (scmIntervalMs(freq) <= 0) return { ran: false, reason: "auto-sync off" };

  const lastSyncIso = await getSetting<string>("scm.last_sync_at");
  if (!scmSyncIsDue(freq, lastSyncIso)) return { ran: false, reason: `not due yet (last ${lastSyncIso || "never"})` };

  const creds = await getGithubCreds();
  if (!creds) return { ran: false, reason: "GitHub not configured" };

  const collect = {
    prs: Boolean(await getSetting("scm.collect_prs")),
    commits: Boolean(await getSetting("scm.collect_commits")),
    issues: Boolean(await getSetting("scm.collect_issues")),
    comments: Boolean(await getSetting("scm.collect_comments")),
  };
  const { startIso, endIso } = scmSyncWindow(lastSyncIso);

  await reapStaleScmSyncRuns();

  // The partial unique index on scm_sync_runs(status) WHERE status='running'
  // (migration 20260825000002) rejects this insert if cron, the local
  // ticker, or a manual trigger already has one in flight — the two can no
  // longer run the same crawl concurrently.
  let run: { id: number };
  try {
    run = await prisma.scmSyncRun.create({
      data: { provider: "github", scope: `auto:${freq}`, status: "running", startedAt: new Date() },
      select: { id: true },
    });
  } catch {
    return { ran: false, reason: "an SCM sync is already running" };
  }
  try {
    const { events } = await fetchGithubActivityEvents(creds, startIso, endIso, collect);
    const persisted = await persistScmEvents(events);
    await setSetting("scm.last_sync_at", new Date().toISOString());
    await bumpCacheVersion();
    await prisma.scmSyncRun.update({
      where: { id: run.id },
      data: {
        status: "success",
        finishedAt: new Date(),
        summary: JSON.stringify({ ...summarizeGithubEvents(events), events_persisted: persisted, frequency: freq, window: { startIso, endIso } }),
      },
    });
    return { ran: true, reason: `synced ${freq} window`, persisted };
  } catch (error) {
    await prisma.scmSyncRun.update({
      where: { id: run.id },
      data: { status: "failed", finishedAt: new Date(), error: String(error).slice(0, 300) },
    });
    throw error;
  }
}
