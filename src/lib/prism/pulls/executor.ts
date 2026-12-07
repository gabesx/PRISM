import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";
import { readableRepositoryIds } from "../scope";

// The executor of a pull request: a dashboard-only mapping from a pull request to an executor PERSON (Settings > Users): either linked to an account or free
// text. GitHub only knows the account whose key pushed, the author. Not sent to GitHub, not touched by synchronisation. Authorisation first: the pull request
// must be among the repositories the actor may read, and the executor must be a person on the Settings list.

export type ExecutorPerson = { id: number; name: string };
export type ExecutorChoices = { current: ExecutorPerson | null; candidates: ExecutorPerson[] };

const personSelect = { id: true, name: true, user: { select: { name: true } } } as const;
const shown = (p: { id: number; name: string; user: { name: string } | null }): ExecutorPerson => ({ id: p.id, name: p.user?.name ?? p.name });

/** Everyone on the Settings > Users list, by displayed name. */
export async function listExecutorPeople(): Promise<ExecutorPerson[]> {
  const rows = await prisma.prismExecutorPerson.findMany({ select: personSelect, take: 1000 });
  return rows.map(shown).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

async function visible(actorId: number, id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const repoIds = await readableRepositoryIds(actorId);
  if (repoIds.length === 0) return null;
  return prisma.prismPullRequest.findFirst({
    where: { id, repositoryId: { in: repoIds } },
    select: { id: true, number: true, repositoryId: true, repository: { select: { fullName: true } }, executor: { select: { person: { select: personSelect } } } },
  });
}

/** The current executor and the people who may be chosen, or null when the actor may not open this pull request. */
export async function executorChoices(actorId: number, id: number): Promise<ExecutorChoices | null> {
  const pr = await visible(actorId, id);
  if (!pr) return null;
  const candidates = await listExecutorPeople();
  const current = pr.executor ? shown(pr.executor.person) : null;
  return { current, candidates };
}

export type SetExecutorResult = { ok: true; executor: ExecutorPerson | null; changed: boolean } | { ok: false; reason: "not_found" | "not_eligible" };

/** Set (personId) or clear (null) the executor. Audited in the same transaction. Setting the same person again changes nothing and is not audited. */
export async function setExecutor(actorId: number, id: number, personId: number | null): Promise<SetExecutorResult> {
  const pr = await visible(actorId, id);
  if (!pr) return { ok: false, reason: "not_found" };
  let target: ExecutorPerson | null = null;
  if (personId !== null) {
    const row = await prisma.prismExecutorPerson.findUnique({ where: { id: personId }, select: personSelect });
    if (!row) return { ok: false, reason: "not_eligible" };
    target = shown(row);
  }
  const before = pr.executor?.person ?? null;
  if ((before?.id ?? null) === (target?.id ?? null)) return { ok: true, executor: target, changed: false };
  await prisma.$transaction(async (tx) => {
    if (target) await tx.prismPrExecutor.upsert({ where: { pullRequestId: pr.id }, create: { pullRequestId: pr.id, personId: target.id, assignedById: actorId }, update: { personId: target.id, assignedById: actorId, assignedAt: new Date() } });
    else await tx.prismPrExecutor.deleteMany({ where: { pullRequestId: pr.id } });
    await recordSecurityEvent(
      { actorId, action: target ? "prism.executor_set" : "prism.executor_cleared", resourceType: "prism_pull_request", resourceId: pr.id, before: { executorPersonId: before?.id ?? null }, after: { executorPersonId: target?.id ?? null }, details: { repository: pr.repository.fullName, number: pr.number } },
      tx
    );
  });
  return { ok: true, executor: target, changed: true };
}

// ---- The list itself (Settings > Users) ----

export type ExecutorPersonRow = { id: number; name: string; userId: number | null; userName: string | null; inUse: number };
export type PersonInput = { name?: string; userId?: number | null };
export type PersonResult = { ok: true; person: ExecutorPersonRow } | { ok: false; reason: "invalid_name" | "no_such_user" | "user_taken" | "not_found" };

async function row(id: number): Promise<ExecutorPersonRow | null> {
  const r = await prisma.prismExecutorPerson.findUnique({ where: { id }, select: { id: true, name: true, userId: true, user: { select: { name: true } }, _count: { select: { executors: true } } } });
  return r ? { id: r.id, name: r.name, userId: r.userId, userName: r.user?.name ?? null, inUse: r._count.executors } : null;
}

export async function listExecutorPersonRows(): Promise<ExecutorPersonRow[]> {
  const rows = await prisma.prismExecutorPerson.findMany({ select: { id: true, name: true, userId: true, user: { select: { name: true } }, _count: { select: { executors: true } } }, take: 1000 });
  return rows
    .map((r) => ({ id: r.id, name: r.name, userId: r.userId, userName: r.user?.name ?? null, inUse: r._count.executors }))
    .sort((a, b) => (a.userName ?? a.name).localeCompare(b.userName ?? b.name) || a.id - b.id);
}

/** An account the person may be linked to: active, and not already linked to another person. */
async function checkUser(userId: number, selfId: number | null): Promise<"ok" | "no_such_user" | "user_taken"> {
  const u = await prisma.user.findFirst({ where: { id: userId, isActive: true, deletedAt: null }, select: { id: true, prismExecutorPerson: { select: { id: true } } } });
  if (!u) return "no_such_user";
  return u.prismExecutorPerson && u.prismExecutorPerson.id !== selfId ? "user_taken" : "ok";
}

/** Add a person: free text (name only), or an account (userId; the name defaults to the account's). */
export async function createExecutorPerson(actorId: number, input: { name?: string; userId?: number | null }): Promise<PersonResult> {
  let name = (input.name ?? "").trim();
  const userId = input.userId ?? null;
  if (userId !== null) {
    const c = await checkUser(userId, null);
    if (c !== "ok") return { ok: false, reason: c };
    if (!name) name = (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true } })).name;
  }
  if (!name || name.length > 120) return { ok: false, reason: "invalid_name" };
  const created = await prisma.prismExecutorPerson.create({ data: { name, userId }, select: { id: true } });
  await recordSecurityEvent({ actorId, action: "prism.executor_person_created", resourceType: "prism_executor_person", resourceId: created.id, after: { name, userId } });
  return { ok: true, person: (await row(created.id))! };
}

/** Rename, link to an account (userId) or unlink (null). Pull requests keep pointing at the person, so they follow the link. */
export async function updateExecutorPerson(actorId: number, id: number, input: PersonInput): Promise<PersonResult> {
  const before = await prisma.prismExecutorPerson.findUnique({ where: { id }, select: { name: true, userId: true } });
  if (!before) return { ok: false, reason: "not_found" };
  const data: { name?: string; userId?: number | null } = {};
  if (input.name !== undefined) {
    const n = input.name.trim();
    if (!n || n.length > 120) return { ok: false, reason: "invalid_name" };
    data.name = n;
  }
  if (input.userId !== undefined) {
    if (input.userId !== null) {
      const c = await checkUser(input.userId, id);
      if (c !== "ok") return { ok: false, reason: c };
    }
    data.userId = input.userId;
  }
  await prisma.prismExecutorPerson.update({ where: { id }, data });
  await recordSecurityEvent({ actorId, action: "prism.executor_person_updated", resourceType: "prism_executor_person", resourceId: id, before, after: { ...before, ...data } });
  return { ok: true, person: (await row(id))! };
}

/** Delete a person who is not the executor of any pull request. Returns "in_use" otherwise. */
export async function deleteExecutorPerson(actorId: number, id: number): Promise<"ok" | "not_found" | "in_use"> {
  const r = await row(id);
  if (!r) return "not_found";
  if (r.inUse > 0) return "in_use";
  await prisma.prismExecutorPerson.delete({ where: { id } });
  await recordSecurityEvent({ actorId, action: "prism.executor_person_deleted", resourceType: "prism_executor_person", resourceId: id, before: { name: r.name, userId: r.userId } });
  return "ok";
}

/** HTTP message and status for a failed person change. */
export const PERSON_ERRORS: Record<string, [string, number]> = {
  invalid_name: ["The name must be 1 to 120 characters.", 422],
  no_such_user: ["That account does not exist or is not active.", 422],
  user_taken: ["That account is already on the list.", 409],
  not_found: ["Not found.", 404],
};
