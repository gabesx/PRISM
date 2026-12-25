import { prisma } from "@/lib/db";

export type SyncRunItem = {
  id: number;
  repositoryId: number;
  repository: string;
  kind: string;
  /** "partial" is ordinary: the pass used up its requests and the next one goes on from there */
  status: string;
  startedAt: string;
  finishedAt: string | null;
  prCount: number;
  requestCount: number;
  errorCode: string | null;
};
export type SyncRunPage = { runs: SyncRunItem[]; nextBeforeId: number | null };

/** The most recent passes, newest first, of one repository or of all. `beforeId` continues after an earlier page. */
export async function listSyncRuns(q: { repositoryId?: number; beforeId?: number; limit: number }): Promise<SyncRunPage> {
  const rows = await prisma.prismSyncRun.findMany({
    where: { ...(q.repositoryId ? { repositoryId: q.repositoryId } : {}), ...(q.beforeId ? { id: { lt: q.beforeId } } : {}) },
    orderBy: { id: "desc" },
    take: q.limit + 1, // one more than asked for tells whether there is a next page
    include: { repository: { select: { fullName: true } } },
  });
  const page = rows.slice(0, q.limit);
  return {
    runs: page.map((r) => ({
      id: r.id, repositoryId: r.repositoryId, repository: r.repository.fullName, kind: r.kind, status: r.status, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null,
      prCount: r.prCount, requestCount: r.requestCount, errorCode: r.errorCode,
    })),
    nextBeforeId: rows.length > q.limit ? page[page.length - 1].id : null,
  };
}
