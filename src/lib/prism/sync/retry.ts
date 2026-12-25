import { prisma } from "@/lib/db";
import { syncEnabled } from "../flags";
import { retryFailedDeliveries } from "../inbox";
import { retryDead } from "./queue";

export type RetryResult = { status: "queued"; pullRequests: number; deliveries: number } | { status: "unavailable"; reason: "sync_off" | "not_found" };

/**
 * Give what was given up on another try: the pull request refreshes of one repository, or of all of them together with the failed webhook deliveries (a
 * delivery is not tied to a repository). A backfill that stopped on an error goes on as well. Nothing is read from GitHub here: the minute pass does that.
 */
export async function retryFailed(repositoryId: number | null, now: Date = new Date()): Promise<RetryResult> {
  if (!(await syncEnabled())) return { status: "unavailable", reason: "sync_off" };
  if (repositoryId !== null && (await prisma.prismRepository.count({ where: { id: repositoryId, status: "onboarded" } })) === 0) return { status: "unavailable", reason: "not_found" };
  const pullRequests = await retryDead(repositoryId, now);
  const deliveries = repositoryId === null ? await retryFailedDeliveries() : 0;
  await prisma.prismSyncState.updateMany({ where: { status: "error", backfillComplete: false, ...(repositoryId === null ? {} : { repositoryId }) }, data: { status: "idle", lastErrorCode: null } });
  return { status: "queued", pullRequests, deliveries };
}
