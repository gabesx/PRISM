import type { Prisma } from "@prisma/client";
import type { MappedPullRequest } from "./mapper";

// The notifications that come from GitHub rather than from a person in PRISM: a review was requested, or the checks of someone's own pull request failed.
// Written in the same transaction as the change they report, so neither can exist without the other. Two rules keep the bell quiet:
//   * nothing until the repository's backfill is complete, and nothing about a pull request GitHub has not updated for a day: that is history, not news;
//   * one notification per event, whoever reads it again: the database refuses a second row with the same key for the same person.

const NEWS_MS = 24 * 3_600_000;
const FAILED = new Set(["failure", "error"]);

export type PullRequestChange = {
  id: number;
  repositoryId: number;
  /** what was held before this write; null when the pull request is new here */
  before: { headSha: string | null; checkState: string | null } | null;
  /** the people rows this write added */
  added: { id: number; role: string; githubId: bigint | null }[];
};

export async function notifyOfChange(tx: Prisma.TransactionClient, change: PullRequestChange, { pr }: MappedPullRequest, now: Date): Promise<void> {
  if (pr.state !== "open" || now.getTime() - pr.updatedAtSrc.getTime() > NEWS_MS) return;
  const events: { kind: "review_requested" | "checks_failed"; githubId: bigint; dedupeKey: string }[] = [];
  // Only people: a request to a team names nobody. The row survives later syncs and is made anew when a review is requested again, so its id is the event.
  for (const p of change.added) if (p.role === "requested_reviewer" && p.githubId) events.push({ kind: "review_requested", githubId: p.githubId, dedupeKey: `review_requested:${p.id}` });
  // Turned red, or red on a new commit. Once per commit: checks that are run again and fail again are not news.
  const wasFailing = !!change.before && change.before.headSha === pr.headSha && FAILED.has(change.before.checkState ?? "");
  if (FAILED.has(pr.checkState) && !wasFailing && pr.headSha && pr.authorGithubId) events.push({ kind: "checks_failed", githubId: pr.authorGithubId, dedupeKey: `checks_failed:${change.id}:${pr.headSha}` });
  if (events.length === 0) return;

  const state = await tx.prismSyncState.findUnique({ where: { repositoryId: change.repositoryId }, select: { backfillComplete: true } });
  if (!state?.backfillComplete) return;
  const linked = await tx.prismGithubConnection.findMany({ where: { githubUserId: { in: events.map((e) => e.githubId) }, user: { isActive: true, deletedAt: null } }, select: { userId: true, githubUserId: true } });
  const data = events.flatMap(({ githubId, kind, dedupeKey }) => linked.filter((l) => l.githubUserId === githubId).map((l) => ({ userId: l.userId, kind, dedupeKey, pullRequestId: change.id })));
  if (data.length) await tx.prismNotification.createMany({ data, skipDuplicates: true });
}
