import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { PrismAppCredentials } from "../config";
import { BACKFILL_CLOSED_DAYS, INCREMENTAL_OVERLAP_MS, QUEUE_BATCH, SWEEP_INTERVAL_MS, SYNC_REQUEST_BUDGET } from "../constants";
import { installationToken, type FetchLike } from "../github/app";
import { errorCode, PrismGithubError } from "../github/errors";
import { fetchIssueComments, fetchPullRequest, fetchPullRequestPage, fetchReviewComments } from "../github/pulls";
import { PrismReader } from "../github/reader";
import { permissionVerdict } from "../health";
import { mapComment, mapPullRequest, type CommentRow } from "./mapper";
import * as queue from "./queue";
import { removePullRequest, upsertConversation, upsertPullRequest } from "./store";

// Pull request synchronisation: GitHub -> PRISM tables, read-only. Four jobs share one set of idempotent writes (store.ts):
//   backfill     a new repository: every OPEN pull request, then CLOSED/MERGED ones updated in the last BACKFILL_CLOSED_DAYS, page by page, resumable
//   incremental  hourly: every open pull request (cheap: metadata, reviews and the check rollup arrive with the list) + closed ones changed recently
//   sweep        nightly: incremental + a conversation refresh of every open pull request + any open pull request GitHub no longer lists
//   queue        minute by minute: re-read single pull requests that webhooks marked dirty (and the conversations the other jobs asked for)
// Every job is bounded by a request budget, records its outcome in prism_sync_state / prism_sync_runs, and resumes where it stopped.

export type SyncDeps = { creds: PrismAppCredentials; fetch?: FetchLike; sleep?: (ms: number) => Promise<void>; now?: () => number; /** Requests per reader (default SYNC_REQUEST_BUDGET); lowered by tests. */ requestLimit?: number };
const clock = (d: SyncDeps) => new Date((d.now ?? Date.now)());
const DAY = 86_400_000;
const RUN_LEASE_MS = 10 * 60_000;

export type SyncRepo = { id: number; fullName: string; installationGithubId: bigint; permissionSet: "A" | "B" | null };

/** Repositories that may be synchronised: onboarded, in an active installation. `permissionSet` says what the installation currently holds. */
export async function syncableRepositories(): Promise<SyncRepo[]> {
  const rows = await prisma.prismRepository.findMany({
    where: { status: "onboarded", installation: { status: "active" } },
    select: { id: true, fullName: true, installation: { select: { githubId: true, permissions: true } } },
    orderBy: { id: "asc" },
  });
  return rows.map((r) => {
    let perms: Record<string, string> = {};
    try {
      const p = r.installation.permissions ? JSON.parse(r.installation.permissions) : {};
      if (p && typeof p === "object") perms = p as Record<string, string>;
    } catch {
      perms = {};
    }
    return { id: r.id, fullName: r.fullName, installationGithubId: r.installation.githubId, permissionSet: permissionVerdict(perms).matches };
  });
}

async function readerFor(repo: SyncRepo, deps: SyncDeps, requestLimit: number): Promise<PrismReader> {
  requestLimit = deps.requestLimit ?? requestLimit;
  // Phase B reads need the Phase B permissions. Without them GitHub would refuse; say so up front instead.
  if (repo.permissionSet !== "B") throw new PrismGithubError("forbidden", null);
  const token = await installationToken(repo.installationGithubId, { creds: deps.creds, fetch: deps.fetch, now: deps.now }, "B");
  return new PrismReader(token, { fetch: deps.fetch, sleep: deps.sleep, requestLimit });
}

// ---------- state ----------

async function ensureState(repositoryId: number) {
  return prisma.prismSyncState.upsert({ where: { repositoryId }, create: { repositoryId }, update: {} });
}

async function setState(repositoryId: number, data: Prisma.PrismSyncStateUncheckedUpdateInput) {
  // The create branch carries the same data: a state row that does not exist yet must not lose the very thing being recorded (an error, a pause).
  await prisma.prismSyncState.upsert({ where: { repositoryId }, create: { ...(data as Prisma.PrismSyncStateUncheckedCreateInput), repositoryId }, update: data });
}

/** Take the per-repository run lease. False when another pass holds it (and it has not lapsed). */
async function acquireRun(repositoryId: number, now: Date): Promise<string | null> {
  await ensureState(repositoryId);
  const token = randomUUID();
  const r = await prisma.prismSyncState.updateMany({
    where: { repositoryId, OR: [{ runLeaseExpiresAt: null }, { runLeaseExpiresAt: { lt: now } }] },
    data: { runLeaseToken: token, runLeaseExpiresAt: new Date(now.getTime() + RUN_LEASE_MS) },
  });
  return r.count === 1 ? token : null;
}

async function releaseRun(repositoryId: number, token: string) {
  await prisma.prismSyncState.updateMany({ where: { repositoryId, runLeaseToken: token }, data: { runLeaseToken: null, runLeaseExpiresAt: null } });
}

type Outcome = "ok" | "partial" | "paused" | "failed";
export type PassResult = { status: Outcome; prCount: number; requests: number; error: string | null };

/**
 * Translate an error from a pass into state. A rate limit that carries a wait pauses the repository until it passes; a spent request budget (a
 * rate-limited error WITHOUT a wait) just ends the pass early so the next tick continues; everything else is recorded by its code.
 */
async function settle(repositoryId: number, e: unknown, now: Date): Promise<{ status: Outcome; code: string }> {
  if (e instanceof PrismGithubError && e.kind === "rate_limited") {
    if (e.retryAfterSeconds && e.retryAfterSeconds > 0) {
      await setState(repositoryId, { status: "paused", pausedUntil: new Date(now.getTime() + e.retryAfterSeconds * 1000), lastErrorCode: "rate_limited" });
      return { status: "paused", code: "rate_limited" };
    }
    return { status: "partial", code: "budget" };
  }
  const code = e instanceof Error && /^[a-z_]{1,40}$/.test(e.message) ? e.message : errorCode(e);
  await setState(repositoryId, { status: "error", lastErrorCode: code });
  return { status: "failed", code };
}

async function recordRun(repositoryId: number, kind: "backfill" | "incremental" | "sweep", startedAt: Date, result: PassResult, finishedAt: Date) {
  await prisma.prismSyncRun.create({ data: { repositoryId, kind, status: result.status === "ok" ? "ok" : result.status, startedAt, finishedAt, prCount: result.prCount, requestCount: result.requests, errorCode: result.error } });
}

// ---------- backfill ----------

/** One budgeted step of the backfill. Resumes from the stored cursor; the step ends when the budget is spent, GitHub asks us to wait, or all is read. */
export async function backfillStep(repo: SyncRepo, deps: SyncDeps): Promise<PassResult> {
  const now = clock(deps);
  const state = await ensureState(repo.id);
  if (state.backfillComplete) return { status: "ok", prCount: 0, requests: 0, error: null };
  const cutoff = state.backfillCutoff ?? new Date(now.getTime() - BACKFILL_CLOSED_DAYS * DAY);
  let stage = (state.backfillStage as "open" | "closed" | null) ?? "open";
  let cursor = state.backfillCursor;
  let count = 0;
  let reader: PrismReader | null = null;
  try {
    reader = await readerFor(repo, deps, SYNC_REQUEST_BUDGET);
    await setState(repo.id, { status: "backfilling", backfillCutoff: cutoff, lastErrorCode: null, pausedUntil: null });
    for (;;) {
      const page = await fetchPullRequestPage(reader, repo.fullName, { states: stage === "open" ? ["OPEN"] : ["CLOSED", "MERGED"], after: cursor });
      let reachedCutoff = false;
      const touched: number[] = [];
      for (const node of page.nodes) {
        const mapped = mapPullRequest(node);
        if (!mapped) continue;
        if (stage === "closed" && mapped.pr.updatedAtSrc.getTime() < cutoff.getTime()) {
          reachedCutoff = true; // updated-descending: everything after this is older still
          break;
        }
        await upsertPullRequest(repo.id, mapped, clock(deps));
        touched.push(mapped.pr.number);
        count++;
      }
      await queue.enqueue(repo.id, touched, "backfill", { now: clock(deps) });
      if (reachedCutoff || !page.hasNextPage) {
        if (stage === "open") {
          stage = "closed";
          cursor = null;
          await setState(repo.id, { backfillStage: "closed", backfillCursor: null });
          continue;
        }
        await setState(repo.id, { backfillComplete: true, backfillStage: null, backfillCursor: null, status: "ok", lastSuccessAt: clock(deps), lastErrorCode: null });
        return { status: "ok", prCount: count, requests: reader.requests, error: null };
      }
      cursor = page.endCursor;
      await setState(repo.id, { backfillStage: stage, backfillCursor: cursor }); // resumable after every page
    }
  } catch (e) {
    const s = await settle(repo.id, e, now);
    return { status: s.status, prCount: count, requests: reader?.requests ?? 0, error: s.code };
  }
}

// ---------- incremental and sweep ----------

/**
 * Re-read what may have changed: every open pull request (their check rollups move without the PR's own timestamp), then closed/merged ones updated
 * since the last pass (minus an overlap for late changes). A sweep additionally asks for a conversation refresh of every open pull request and for
 * a re-read of any locally-open pull request GitHub no longer lists (closed or removed while webhooks were missed).
 */
export async function listPass(repo: SyncRepo, deps: SyncDeps, mode: "incremental" | "sweep"): Promise<PassResult> {
  const now = clock(deps);
  const state = await ensureState(repo.id);
  const since = state.lastIncrementalAt ? new Date(state.lastIncrementalAt.getTime() - INCREMENTAL_OVERLAP_MS) : new Date(now.getTime() - BACKFILL_CLOSED_DAYS * DAY);
  let count = 0;
  let reader: PrismReader | null = null;
  try {
    reader = await readerFor(repo, deps, SYNC_REQUEST_BUDGET);
    await setState(repo.id, { lastErrorCode: null, pausedUntil: null });
    const seenOpen = new Set<number>();
    const changed: number[] = [];
    for (const stage of ["open", "closed"] as const) {
      let cursor: string | null = null;
      for (;;) {
        const page = await fetchPullRequestPage(reader, repo.fullName, { states: stage === "open" ? ["OPEN"] : ["CLOSED", "MERGED"], after: cursor });
        let older = false;
        for (const node of page.nodes) {
          const mapped = mapPullRequest(node);
          if (!mapped) continue;
          if (stage === "closed" && mapped.pr.updatedAtSrc.getTime() < since.getTime()) {
            older = true;
            break;
          }
          const res = await upsertPullRequest(repo.id, mapped, clock(deps));
          count++;
          if (stage === "open") seenOpen.add(mapped.pr.number);
          if (res.created || res.updatedAtChanged || res.headChanged || mode === "sweep") changed.push(mapped.pr.number);
        }
        if (older || !page.hasNextPage) break;
        cursor = page.endCursor;
      }
    }
    await queue.enqueue(repo.id, changed, "sweep", { now: clock(deps) });
    // The open list was read to the end: an open pull request we hold that it did not return changed state (or vanished) while we were not told.
    const localOpen = await prisma.prismPullRequest.findMany({ where: { repositoryId: repo.id, state: "open" }, select: { number: true } });
    await queue.enqueue(repo.id, localOpen.map((p) => p.number).filter((n) => !seenOpen.has(n)), "sweep", { now: clock(deps) });
    await setState(repo.id, { status: "ok", lastIncrementalAt: now, lastSuccessAt: clock(deps), ...(mode === "sweep" ? { lastSweepAt: now } : {}) });
    return { status: "ok", prCount: count, requests: reader.requests, error: null };
  } catch (e) {
    const s = await settle(repo.id, e, now);
    return { status: s.status, prCount: count, requests: reader?.requests ?? 0, error: s.code };
  }
}

// ---------- one pull request ----------

export type RefreshResult = "updated" | "removed";

/** Re-read one pull request and its conversation from GitHub and store it. GitHub is the truth: a pull request it no longer has is removed here. */
export async function refreshPullRequest(repo: SyncRepo, number: number, reader: PrismReader, now: Date): Promise<RefreshResult> {
  const node = await fetchPullRequest(reader, repo.fullName, number);
  if (!node) {
    await removePullRequest(repo.id, number);
    return "removed";
  }
  const mapped = mapPullRequest(node);
  if (!mapped) throw new Error("unmappable");
  const stored = await upsertPullRequest(repo.id, mapped, now);
  const [issue, review] = [await fetchIssueComments(reader, repo.fullName, number), await fetchReviewComments(reader, repo.fullName, number)];
  const rows = (kind: "issue" | "review", items: Parameters<typeof mapComment>[1][]) => items.map((c) => mapComment(kind, c)).filter((r): r is CommentRow => r !== null);
  await upsertConversation(stored.id, { issue: { rows: rows("issue", issue.items), complete: issue.complete }, review: { rows: rows("review", review.items), complete: review.complete } }, now);
  return "updated";
}

// ---------- the queue worker ----------

export type QueueResult = { claimed: number; done: number; failed: number; released: number };

/** One worker pass over the dirty-pull-request queue: claim due items under a lease, refresh each, complete or hand back. */
export async function processQueue(deps: SyncDeps, limit: number = QUEUE_BATCH): Promise<QueueResult> {
  const now = clock(deps);
  const items = await queue.claim(limit, now);
  const result: QueueResult = { claimed: items.length, done: 0, failed: 0, released: 0 };
  if (items.length === 0) return result;
  const repos = new Map((await syncableRepositories()).map((r) => [r.id, r]));
  const readers = new Map<number, PrismReader>();
  const stopped = new Map<number, { until: Date }>(); // repositories that ran out of budget or hit a rate limit during this pass

  for (const item of items) {
    const repo = repos.get(item.repositoryId);
    if (!repo) {
      await queue.complete(item, now); // the repository is no longer syncable (disabled, removed, installation gone): nothing to refresh
      result.done++;
      continue;
    }
    const halt = stopped.get(repo.id);
    if (halt) {
      await queue.release(item, halt.until);
      result.released++;
      continue;
    }
    try {
      let reader = readers.get(repo.id);
      if (!reader) {
        reader = await readerFor(repo, deps, SYNC_REQUEST_BUDGET);
        readers.set(repo.id, reader);
      }
      await refreshPullRequest(repo, item.prNumber, reader, clock(deps));
      await queue.complete(item, clock(deps));
      result.done++;
    } catch (e) {
      if (e instanceof PrismGithubError && e.kind === "rate_limited") {
        const s = await settle(repo.id, e, clock(deps));
        const until = s.status === "paused" ? ((await prisma.prismSyncState.findUnique({ where: { repositoryId: repo.id }, select: { pausedUntil: true } }))?.pausedUntil ?? new Date(now.getTime() + 60_000)) : new Date(now.getTime() + 30_000);
        stopped.set(repo.id, { until });
        await queue.release(item, until);
        result.released++;
      } else {
        const code = e instanceof PrismGithubError ? e.kind : e instanceof Error && /^[a-z_]{1,40}$/.test(e.message) ? e.message : "error";
        if (e instanceof PrismGithubError && (e.kind === "forbidden" || e.kind === "unauthorized")) await setState(repo.id, { status: "error", lastErrorCode: code });
        await queue.fail(item, code, clock(deps));
        result.failed++;
      }
    }
  }
  return result;
}

// ---------- the scheduled passes ----------

export type TickResult = { repositories: number; passes: { repositoryId: number; kind: string; status: Outcome; prCount: number }[]; queue: QueueResult };

/** The hourly tick (cron): for each syncable repository, backfill if unfinished, otherwise an incremental pass (a sweep when one is due); then drain the queue. */
export async function hourlySync(deps: SyncDeps): Promise<TickResult> {
  const now = clock(deps);
  const repos = await syncableRepositories();
  const out: TickResult = { repositories: repos.length, passes: [], queue: { claimed: 0, done: 0, failed: 0, released: 0 } };
  for (const repo of repos) {
    if (repo.permissionSet !== "B") {
      await setState(repo.id, { status: "error", lastErrorCode: "permissions_missing" });
      continue;
    }
    const state = await ensureState(repo.id);
    if (state.pausedUntil && state.pausedUntil > now) continue;
    const lease = await acquireRun(repo.id, now);
    if (!lease) continue; // another pass (the minute worker or another instance) is on it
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
      out.passes.push({ repositoryId: repo.id, kind, status: result.status, prCount: result.prCount });
    } finally {
      await releaseRun(repo.id, lease);
    }
  }
  for (let i = 0; i < 5; i++) {
    const q = await processQueue(deps);
    out.queue.claimed += q.claimed; out.queue.done += q.done; out.queue.failed += q.failed; out.queue.released += q.released;
    if (q.claimed === 0) break;
  }
  return out;
}
