import { prisma } from "@/lib/db";
import { QUEUE_BATCH, SYNC_REQUEST_BUDGET } from "../constants";
import { PrismGithubError } from "../github/errors";
import { fetchIssueComments, fetchPullRequest, fetchReviewComments } from "../github/pulls";
import type { PrismReader } from "../github/reader";
import { mapComment, mapPullRequest, type CommentRow } from "./mapper";
import * as queue from "./queue";
import { clock, readerFor, setState, settle, syncableRepositories, type SyncDeps, type SyncRepo } from "./run";
import { removePullRequest, upsertConversation, upsertPullRequest } from "./store";

// The worker behind the queue: re-reads single pull requests, conversation included.

// ---------- one pull request ----------

export type RefreshResult = "updated" | "removed";

/** Re-read one pull request and its conversation from GitHub and store it. GitHub is the truth: a pull request it no longer has is removed here. */
async function refreshPullRequest(repo: SyncRepo, number: number, reader: PrismReader, now: Date): Promise<RefreshResult> {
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

export type QueueResult = { claimed: number; done: number; failed: number; released: number; /** GitHub requests made */ requests: number };

/** One worker pass over the dirty-pull-request queue: claim due items under a lease, refresh each, complete or hand back. Once `requests` have
 * been made no further refresh is started; one that is under way is finished, so the pass may go over by what a single pull request takes. */
export async function processQueue(deps: SyncDeps, limit: number = QUEUE_BATCH, requests = Infinity): Promise<QueueResult> {
  const now = clock(deps);
  const items = await queue.claim(limit, now);
  const result: QueueResult = { claimed: items.length, done: 0, failed: 0, released: 0, requests: 0 };
  if (items.length === 0) return result;
  const repos = new Map((await syncableRepositories()).map((r) => [r.id, r]));
  const readers = new Map<number, PrismReader>();
  const used = () => [...readers.values()].reduce((n, r) => n + r.requests, 0);
  const stopped = new Map<number, { until: Date }>(); // repositories that ran out of budget or hit a rate limit during this pass

  for (const item of items) {
    const repo = repos.get(item.repositoryId);
    if (!repo) {
      await queue.complete(item, now); // the repository is no longer syncable (disabled, removed, installation gone): nothing to refresh
      result.done++;
      continue;
    }
    if (used() >= requests) {
      await queue.release(item, clock(deps));
      result.released++;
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
  result.requests = used();
  return result;
}
