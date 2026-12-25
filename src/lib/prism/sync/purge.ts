import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";
import { PURGE_AFTER_DAYS, SYNC_RUN_RETENTION_DAYS } from "../constants";

// Retention. Access to a repository's pull requests stops the instant it is disabled or removed (the grant path checks the repository's status on
// every read). The COPY of its data is kept for PURGE_AFTER_DAYS in case it is switched back on, then removed.

export type PurgeResult = { repositories: number; pullRequests: number };

/** Remove the synchronised data of repositories that have been inaccessible for longer than the retention period. Audited per repository. */
export async function purgeInaccessible(now: Date = new Date()): Promise<PurgeResult> {
  const cutoff = new Date(now.getTime() - PURGE_AFTER_DAYS * 86_400_000);
  const repos = await prisma.prismRepository.findMany({
    where: { status: { not: "onboarded" }, inaccessibleSince: { not: null, lt: cutoff } },
    select: { id: true, fullName: true },
  });
  const out: PurgeResult = { repositories: 0, pullRequests: 0 };
  for (const repo of repos) {
    await prisma.$transaction(async (tx) => {
      const pullRequests = await tx.prismPullRequest.deleteMany({ where: { repositoryId: repo.id } }); // reviews, comments, labels, people cascade
      const checks = await tx.prismCheck.deleteMany({ where: { repositoryId: repo.id } });
      const queued = await tx.prismSyncQueueItem.deleteMany({ where: { repositoryId: repo.id } });
      const runs = await tx.prismSyncRun.deleteMany({ where: { repositoryId: repo.id } });
      const state = await tx.prismSyncState.deleteMany({ where: { repositoryId: repo.id } });
      if (pullRequests.count + checks.count + queued.count + runs.count + state.count === 0) return; // nothing left: do not audit again every hour
      await recordSecurityEvent({ actorId: null, action: "prism.data_purged", resourceType: "prism_repository", resourceId: repo.id, details: { repository: repo.fullName, pullRequests: pullRequests.count, reason: "inaccessible_retention" } }, tx);
      out.repositories++;
      out.pullRequests += pullRequests.count;
    });
  }
  return out;
}

/** The history of passes, past its retention (one row per repository per hour otherwise adds up for ever). */
export async function pruneSyncRuns(now: Date = new Date()): Promise<number> {
  return (await prisma.prismSyncRun.deleteMany({ where: { startedAt: { lt: new Date(now.getTime() - SYNC_RUN_RETENTION_DAYS * 86_400_000) } } })).count;
}

/** Check rows whose commit is no longer the head of any pull request (after a force push or a closed PR's head moved). */
export async function purgeOrphanChecks(): Promise<number> {
  return prisma.$executeRaw`
    DELETE FROM prism_checks c
     WHERE NOT EXISTS (SELECT 1 FROM prism_pull_requests p WHERE p.repository_id = c.repository_id AND p.head_sha = c.head_sha)`;
}
