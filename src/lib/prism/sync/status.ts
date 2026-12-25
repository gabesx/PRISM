import { prisma } from "@/lib/db";
import { deadByRepository, stats, type QueueStats } from "./queue";

export type RepoSyncStatus = {
  repositoryId: number;
  fullName: string;
  status: string;
  backfillComplete: boolean;
  lastSuccessAt: string | null;
  lastErrorCode: string | null;
  pausedUntil: string | null;
  pullRequests: number;
  openPullRequests: number;
  /** refreshes given up on after repeated failures; POST /api/prism/sync/retry puts them back in line */
  deadLetters: number;
};

/** What the health page shows about synchronisation: one line per onboarded repository, and the queue. Database only, no GitHub call. */
export async function syncStatus(now: Date = new Date()): Promise<{ repositories: RepoSyncStatus[]; queue: QueueStats }> {
  const repos = await prisma.prismRepository.findMany({
    where: { status: "onboarded" },
    orderBy: { fullName: "asc" },
    select: { id: true, fullName: true, syncState: true, _count: { select: { pullRequests: true } } },
  });
  const open = await prisma.prismPullRequest.groupBy({ by: ["repositoryId"], where: { state: "open", repositoryId: { in: repos.map((r) => r.id) } }, _count: { _all: true } });
  const dead = await deadByRepository(now);
  const openBy = new Map(open.map((o) => [o.repositoryId, o._count._all]));
  return {
    repositories: repos.map((r) => ({
      repositoryId: r.id,
      fullName: r.fullName,
      status: r.syncState?.status ?? "idle",
      backfillComplete: r.syncState?.backfillComplete ?? false,
      lastSuccessAt: r.syncState?.lastSuccessAt?.toISOString() ?? null,
      lastErrorCode: r.syncState?.lastErrorCode ?? null,
      pausedUntil: r.syncState?.pausedUntil && r.syncState.pausedUntil > now ? r.syncState.pausedUntil.toISOString() : null,
      pullRequests: r._count.pullRequests,
      openPullRequests: openBy.get(r.id) ?? 0,
      deadLetters: dead.get(r.id) ?? 0,
    })),
    queue: await stats(now),
  };
}

export type InsightCoverage = { repositoryId: number; fullName: string; backfillComplete: boolean; completeFrom: string | null; lastSuccessAt: string | null };

/**
 * From when the held pull requests are complete, per repository: every one merged or closed on or after `completeFrom` is here (the backfill reads closed ones
 * by when they were last updated, and closing updates them). Null while the backfill is unfinished: nothing can be claimed yet.
 */
export async function insightCoverage(repositoryIds: number[]): Promise<InsightCoverage[]> {
  const rows = await prisma.prismRepository.findMany({ where: { id: { in: repositoryIds } }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, syncState: { select: { backfillComplete: true, backfillCutoff: true, lastSuccessAt: true } } } });
  return rows.map((r) => {
    const backfillComplete = r.syncState?.backfillComplete ?? false;
    return { repositoryId: r.id, fullName: r.fullName, backfillComplete, completeFrom: backfillComplete ? (r.syncState?.backfillCutoff?.toISOString() ?? null) : null, lastSuccessAt: r.syncState?.lastSuccessAt?.toISOString() ?? null };
  });
}
