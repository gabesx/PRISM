import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";
import { peopleWithAccess, readableRepositoryIds } from "../scope";

// The executor of a pull request: a dashboard-only mapping from a pull request to the Performance user who actually did the work (GitHub only knows the
// account whose key pushed, the author). Not sent to GitHub, not touched by synchronisation. Authorisation first: the pull request must be among the
// repositories the actor holds an active grant on, and the executor must hold an active grant on the same repository.

export type ExecutorPerson = { id: number; name: string };
export type ExecutorChoices = { current: ExecutorPerson | null; candidates: ExecutorPerson[] };

async function visible(actorId: number, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const repoIds = await readableRepositoryIds(actorId);
  if (repoIds.length === 0) return null;
  return prisma.prismPullRequest.findFirst({
    where: { id, repositoryId: { in: repoIds } },
    select: { id: true, number: true, repositoryId: true, repository: { select: { fullName: true } }, executor: { select: { user: { select: { id: true, name: true } } } } },
  });
}

/** The current executor and the people who may be chosen, or null when the actor may not open this pull request. */
export async function executorChoices(actorId: number, id: number): Promise<ExecutorChoices | null> {
  const pr = await visible(actorId, id);
  if (!pr) return null;
  const candidates = await peopleWithAccess(pr.repositoryId);
  const current = pr.executor?.user ?? null;
  // The current executor stays in the list even if their grant was since revoked, so the page can show who it is.
  return { current, candidates: current && !candidates.some((c) => c.id === current.id) ? [...candidates, current] : candidates };
}

export type SetExecutorResult = { ok: true; executor: ExecutorPerson | null; changed: boolean } | { ok: false; reason: "not_found" | "not_eligible" };

/** Set (userId) or clear (null) the executor. Audited in the same transaction. Setting the same person again changes nothing and is not audited. */
export async function setExecutor(actorId: number, id: number, userId: number | null): Promise<SetExecutorResult> {
  const pr = await visible(actorId, id);
  if (!pr) return { ok: false, reason: "not_found" };
  let target: ExecutorPerson | null = null;
  if (userId !== null) {
    target = (await peopleWithAccess(pr.repositoryId)).find((p) => p.id === userId) ?? null;
    if (!target) return { ok: false, reason: "not_eligible" };
  }
  const before = pr.executor?.user ?? null;
  if ((before?.id ?? null) === (target?.id ?? null)) return { ok: true, executor: target, changed: false };
  await prisma.$transaction(async (tx) => {
    if (target) await tx.prismPrExecutor.upsert({ where: { pullRequestId: pr.id }, create: { pullRequestId: pr.id, userId: target.id, assignedById: actorId }, update: { userId: target.id, assignedById: actorId, assignedAt: new Date() } });
    else await tx.prismPrExecutor.deleteMany({ where: { pullRequestId: pr.id } });
    await recordSecurityEvent(
      { actorId, action: target ? "prism.executor_set" : "prism.executor_cleared", resourceType: "prism_pull_request", resourceId: pr.id, before: { executorUserId: before?.id ?? null }, after: { executorUserId: target?.id ?? null }, details: { repository: pr.repository.fullName, number: pr.number } },
      tx
    );
  });
  return { ok: true, executor: target, changed: true };
}
