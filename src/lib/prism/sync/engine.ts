import { prisma } from "@/lib/db";
import { MINUTE_BACKFILL_BUDGET, MINUTE_DRAIN_MS, MINUTE_REQUEST_BUDGET, QUEUE_BATCH, SWEEP_INTERVAL_MS, SYNC_REQUEST_BUDGET } from "../constants";
import { backfillStep, listPass } from "./passes";
import { acquireRun, clock, ensureState, recordRun, releaseRun, setState, settle, syncableRepositories, type Outcome, type PassResult, type SyncDeps, type SyncRepo } from "./run";
import { processQueue, type QueueResult } from "./worker";

// Pull request synchronisation: GitHub -> PRISM tables, read-only. Four jobs share one set of idempotent writes (store.ts):
//   backfill     a new repository: every OPEN pull request, then CLOSED/MERGED ones updated in the last BACKFILL_CLOSED_DAYS, page by page, resumable
//   incremental  hourly: every open pull request (cheap: metadata, reviews and the check rollup arrive with the list) + closed ones changed recently
//   sweep        nightly: incremental + a conversation refresh of every open pull request + any open pull request GitHub no longer lists
//   queue        minute by minute: re-read single pull requests that webhooks marked dirty (and the conversations the other jobs asked for); unfinished
//                backfills go on in the same minute pass
// Every job is bounded by a request budget, records its outcome in prism_sync_state / prism_sync_runs, and resumes where it stopped.

// ---------- the scheduled passes ----------

export type TickResult = { repositories: number; passes: { repositoryId: number; kind: string; status: Outcome; prCount: number; requests: number; error: string | null }[]; queue: QueueResult };
type Pass = TickResult["passes"][number];
const noQueue = (): QueueResult => ({ claimed: 0, done: 0, failed: 0, released: 0, requests: 0 });
const addQueue = (sum: QueueResult, q: QueueResult) => {
  sum.claimed += q.claimed; sum.done += q.done; sum.failed += q.failed; sum.released += q.released; sum.requests += q.requests;
};

/** The hourly tick (cron): for each syncable repository, backfill if unfinished, otherwise an incremental pass (a sweep when one is due); then drain the queue. */
export async function hourlySync(deps: SyncDeps): Promise<TickResult> {
  const repos = await syncableRepositories();
  const out: TickResult = { repositories: repos.length, passes: [], queue: noQueue() };
  for (const repo of repos) {
    const pass = await syncRepositorySafely(repo, deps);
    if (pass) out.passes.push(pass);
  }
  for (let i = 0; i < 5; i++) {
    const q = await processQueue(deps);
    addQueue(out.queue, q);
    if (q.claimed === 0) break;
  }
  return out;
}

export type MinuteSyncResult = Pick<TickResult, "passes" | "queue">;

/**
 * The minute tick: drain the queue (webhooks come first in it), then continue the backfills that are not finished, so a new repository fills up within
 * minutes instead of one step per hour. All of it shares MINUTE_REQUEST_BUDGET. A backfill that stopped on an error is left to the hourly tick (or to a
 * person asking for a retry): trying every minute what GitHub refuses helps nobody.
 */
export async function minuteSync(deps: SyncDeps): Promise<MinuteSyncResult> {
  const out: MinuteSyncResult = { passes: [], queue: noQueue() };
  const unfinished = await prisma.prismRepository.findMany({ where: { status: "onboarded", installation: { status: "active" }, OR: [{ syncState: null }, { syncState: { backfillComplete: false, status: { not: "error" } } }] }, select: { id: true } });
  const ids = new Set(unfinished.map((r) => r.id));
  const backfills = ids.size ? (await syncableRepositories()).filter((r) => ids.has(r.id) && r.permissionSet === "B") : [];

  const forQueue = MINUTE_REQUEST_BUDGET - (backfills.length ? MINUTE_BACKFILL_BUDGET : 0);
  const end = clock(deps).getTime() + MINUTE_DRAIN_MS;
  while (out.queue.requests < forQueue && clock(deps).getTime() < end) {
    const q = await processQueue(deps, QUEUE_BATCH, forQueue - out.queue.requests);
    addQueue(out.queue, q);
    if (q.claimed < QUEUE_BATCH) break; // that was all that is due
  }

  let left = MINUTE_BACKFILL_BUDGET;
  for (const repo of backfills) {
    if (left <= 0) break;
    const pass = await syncRepositorySafely(repo, { ...deps, requestLimit: Math.min(deps.requestLimit ?? SYNC_REQUEST_BUDGET, left) });
    if (!pass) continue;
    out.passes.push(pass);
    left -= pass.requests;
  }
  return out;
}

/** One repository's trouble (a database error that the pass itself could not record) must not cost the others their turn. */
async function syncRepositorySafely(repo: SyncRepo, deps: SyncDeps): Promise<Pass | null> {
  try {
    return await syncRepository(repo, deps);
  } catch (e) {
    const { code } = await settle(repo.id, e, clock(deps)).catch(() => ({ code: "error" }));
    return { repositoryId: repo.id, kind: "error", status: "failed", prCount: 0, requests: 0, error: code };
  }
}

/** One repository's turn. Null when there was nothing to do now: permissions missing (recorded), paused, or another pass holds it. */
async function syncRepository(repo: SyncRepo, deps: SyncDeps): Promise<Pass | null> {
  if (repo.permissionSet !== "B") {
    await setState(repo.id, { status: "error", lastErrorCode: "permissions_missing" });
    return null;
  }
  const now = clock(deps); // read per repository: the ones before it may have taken longer than a lease lasts
  const state = await ensureState(repo.id);
  if (state.pausedUntil && state.pausedUntil > now) return null;
  const lease = await acquireRun(repo.id, now);
  if (!lease) return null; // another pass (another instance, or Sync now) is on it
  try {
    const startedAt = clock(deps);
    let kind: "backfill" | "incremental" | "sweep";
    let result: PassResult;
    if (!state.backfillComplete) {
      kind = "backfill";
      result = await backfillStep(repo, deps);
    } else {
      kind = !state.lastSweepAt || now.getTime() - state.lastSweepAt.getTime() > SWEEP_INTERVAL_MS ? "sweep" : "incremental";
      result = await listPass(repo, deps, kind);
    }
    await recordRun(repo.id, kind, startedAt, result, clock(deps));
    return { repositoryId: repo.id, kind, status: result.status, prCount: result.prCount, requests: result.requests, error: result.error };
  } finally {
    await releaseRun(repo.id, lease);
  }
}
