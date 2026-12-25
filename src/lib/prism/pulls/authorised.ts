import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { readableRepositoryIds } from "../scope";

/**
 * One pull request, looked up among the repositories the person may read right now, or null when it is not there: a pull request they may not open looks
 * exactly like one that does not exist. Reads of a single pull request start here, before anything is fetched or served from a cache.
 */
export async function findAuthorised<A extends { select: Prisma.PrismPullRequestSelect } | { include: Prisma.PrismPullRequestInclude }>(userId: number, id: number, args: A): Promise<Prisma.PrismPullRequestGetPayload<A> | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const repoIds = await readableRepositoryIds(userId);
  if (repoIds.length === 0) return null;
  const found: unknown = await prisma.prismPullRequest.findFirst({ ...args, where: { id, repositoryId: { in: repoIds } } } as Prisma.PrismPullRequestFindFirstArgs);
  return found as Prisma.PrismPullRequestGetPayload<A> | null;
}
