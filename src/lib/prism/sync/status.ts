import { prisma } from "@/lib/db";
import { stats, type QueueStats } from "./queue";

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
};

/** What the health page shows about synchronisation: one line per onboarded repository, and the queue. Database only, no GitHub call. */
export async function syncStatus(now: Date = new Date()): Promise<{ repositories: RepoSyncStatus[]; queue: QueueStats }> {
  const repos = await prisma.prismRepository.findMany({
    where: { status: "onboarded" },
    orderBy: { fullName: "asc" },
    select: { id: true, fullName: true, syncState: true, _count: { select: { pullRequests: true } } },
  });
  const open = await prisma.prismPullRequest.groupBy({ by: ["repositoryId"], where: { state: "open", repositoryId: { in: repos.map((r) => r.id) } }, _count: { _all: true } });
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
    })),
    queue: await stats(now),
  };
}
