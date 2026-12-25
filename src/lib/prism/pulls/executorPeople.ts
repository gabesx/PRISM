import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";

// The people who can be named as the executor of a pull request (Settings > Users): add, rename, link to an account, delete. Setting one on a pull request is
// executor.ts.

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
