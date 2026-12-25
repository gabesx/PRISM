import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";
import { findAuthorised } from "./authorised";
import { EXECUTOR_NAME_SELECT, executorName, type NamedExecutor } from "./executorName";

// The executor of a pull request: a dashboard-only mapping from a pull request to an executor PERSON (Settings > Users): either linked to an account or free
// text. GitHub only knows the account whose key pushed, the author. Not sent to GitHub, not touched by synchronisation. Authorisation first: the pull request
// must be among the repositories the actor may read, and the executor must be a person on the Settings list.

export type ExecutorPerson = { id: number; name: string };
export type ExecutorChoices = { current: ExecutorPerson | null; candidates: ExecutorPerson[] };

const personSelect = { id: true, ...EXECUTOR_NAME_SELECT } as const;
const shown = (p: { id: number } & NamedExecutor): ExecutorPerson => ({ id: p.id, name: executorName(p) });

/** Everyone on the Settings > Users list, by displayed name. */
export async function listExecutorPeople(): Promise<ExecutorPerson[]> {
  const rows = await prisma.prismExecutorPerson.findMany({ select: personSelect, take: 1000 });
  return rows.map(shown).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

const visible = (actorId: number, id: number) =>
  findAuthorised(actorId, id, { select: { id: true, number: true, repositoryId: true, repository: { select: { fullName: true } }, executor: { select: { person: { select: personSelect } } } } });

/** The current executor and the people who may be chosen, or null when the actor may not open this pull request. */
export async function executorChoices(actorId: number, id: number): Promise<ExecutorChoices | null> {
  const pr = await visible(actorId, id);
  if (!pr) return null;
  const candidates = await listExecutorPeople();
  const current = pr.executor ? shown(pr.executor.person) : null;
  return { current, candidates };
}

export type SetExecutorResult = { ok: true; executor: ExecutorPerson | null; changed: boolean } | { ok: false; reason: "not_found" | "not_eligible" };

/** Set (personId) or clear (null) the executor. Audited, and the person told (unless they did it themselves), in the same transaction. Setting the same person again changes nothing and is not audited. */
export async function setExecutor(actorId: number, id: number, personId: number | null): Promise<SetExecutorResult> {
  const pr = await visible(actorId, id);
  if (!pr) return { ok: false, reason: "not_found" };
  let target: ExecutorPerson | null = null;
  let account: number | null = null; // the account behind the name, when there is one
  if (personId !== null) {
    const row = await prisma.prismExecutorPerson.findUnique({ where: { id: personId }, select: { ...personSelect, userId: true } });
    if (!row) return { ok: false, reason: "not_eligible" };
    target = shown(row);
    account = row.userId;
  }
  const before = pr.executor?.person ?? null;
  if ((before?.id ?? null) === (target?.id ?? null)) return { ok: true, executor: target, changed: false };
  await prisma.$transaction(async (tx) => {
    if (target) await tx.prismPrExecutor.upsert({ where: { pullRequestId: pr.id }, create: { pullRequestId: pr.id, personId: target.id, assignedById: actorId }, update: { personId: target.id, assignedById: actorId, assignedAt: new Date() } });
    else await tx.prismPrExecutor.deleteMany({ where: { pullRequestId: pr.id } });
    if (account !== null && account !== actorId) await tx.prismNotification.create({ data: { userId: account, kind: "executor", pullRequestId: pr.id, actorId } });
    await recordSecurityEvent(
      { actorId, action: target ? "prism.executor_set" : "prism.executor_cleared", resourceType: "prism_pull_request", resourceId: pr.id, before: { executorPersonId: before?.id ?? null }, after: { executorPersonId: target?.id ?? null }, details: { repository: pr.repository.fullName, number: pr.number } },
      tx
    );
  });
  return { ok: true, executor: target, changed: true };
}
