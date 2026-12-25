import { prisma } from "@/lib/db";
import { BACKFILL_CLOSED_DAYS, INCREMENTAL_OVERLAP_MS, SYNC_REQUEST_BUDGET } from "../constants";
import { fetchPullRequestPage } from "../github/pulls";
import type { PrismReader } from "../github/reader";
import { mapPullRequest } from "./mapper";
import * as queue from "./queue";
import { clock, DAY, ensureState, readerFor, setState, settle, type PassResult, type SyncDeps, type SyncRepo } from "./run";
import { upsertPullRequest } from "./store";

// The passes that read a repository's LIST of pull requests: backfill, incremental and sweep (what each is for: engine.ts).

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
    await setState(repo.id, { status: "ok", lastErrorCode: null, pausedUntil: null }); // an old error or pause is over; this pass records its own
    const seenOpen = new Set<number>();
    for (const stage of ["open", "closed"] as const) {
      let cursor: string | null = null;
      for (;;) {
        const page = await fetchPullRequestPage(reader, repo.fullName, { states: stage === "open" ? ["OPEN"] : ["CLOSED", "MERGED"], after: cursor });
        let older = false;
        const changed: number[] = [];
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
        // Queued page by page: the rows above already carry the new timestamp, so a pass that stops later (rate limit, budget, an error) would leave the
        // next one seeing nothing changed, and these conversations would never be re-read.
        await queue.enqueue(repo.id, changed, "sweep", { now: clock(deps) });
        if (older || !page.hasNextPage) break;
        cursor = page.endCursor;
      }
    }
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
