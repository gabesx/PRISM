import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  BUILTIN_ROLE_KEYS, MAX_ROLES, PAGE_CATALOG, displayedTick, isBuiltinRole, slugifyRoleKey, validateBaseRole, validatePageMap, validateRoleLabel,
  type BaseRole, type RoleAccess,
} from "./catalog";

// Roles and their page access: reads (cached for a few seconds, invalidated on every write) and audited writes. Every write is one transaction with its audit row.
// Built-in roles keep their behaviour: only their page rows can be changed here, never their name or base. Admin cannot be changed at all.

export class RoleError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 422, message: string) {
    super(message);
  }
}

export type RoleView = RoleAccess & { label: string; createdAt: Date; updatedAt: Date };

const TTL_MS = 10_000;
let cache: { at: number; roles: Map<string, RoleView> } | null = null;
export const invalidateRoleCache = () => { cache = null; };

type DbRole = { key: string; label: string; baseRole: string; builtin: boolean; createdAt: Date; updatedAt: Date; pages: { pageId: string; allowed: boolean }[] };
const toView = (r: DbRole): RoleView => ({
  key: r.key, label: r.label, builtin: r.builtin, baseRole: (isBuiltinRole(r.baseRole) ? r.baseRole : "user") as BaseRole, createdAt: r.createdAt, updatedAt: r.updatedAt,
  pages: Object.fromEntries(r.pages.map((p) => [p.pageId, p.allowed])),
});

export async function loadRoles(now = Date.now()): Promise<Map<string, RoleView>> {
  if (cache && now - cache.at < TTL_MS) return cache.roles;
  const rows = (await prisma.role.findMany({ include: { pages: true }, orderBy: [{ builtin: "desc" }, { label: "asc" }] })) as DbRole[];
  const roles = new Map(rows.map((r) => [r.key, toView(r)]));
  cache = { at: now, roles };
  return roles;
}

/** A read that bypasses the cache (admin screens and every write path). */
export async function loadRolesFresh(): Promise<Map<string, RoleView>> {
  invalidateRoleCache();
  return loadRoles();
}

/**
 * The page access and base role for a user's role key. Fails closed: a key with no role row (should not happen: users.role is a foreign key) is treated as
 * a plain user with no page access, never as anything broader.
 */
export async function resolveRoleAccess(roleKey: string): Promise<RoleAccess> {
  const role = (await loadRoles()).get(roleKey);
  if (role) return role;
  return { key: roleKey, builtin: false, baseRole: "user", pages: {} };
}

/** A user's role key mapped to the role the rest of the application should treat them as. Built-ins are returned unchanged and cost no query. */
export async function baseRoleFor(roleKey: string): Promise<BaseRole> {
  if (isBuiltinRole(roleKey)) return roleKey;
  return (await resolveRoleAccess(roleKey)).baseRole;
}

// ---- audited writes ---------------------------------------------------------------------------------------------------------------------------

type Tx = Prisma.TransactionClient;
const audit = (tx: Tx, userId: number, action: string, key: string, before: unknown, after: unknown) =>
  tx.auditLog.create({ data: { userId, action, category: "auth", resourceType: "role", resourceId: key, beforeState: before == null ? null : JSON.stringify(before), afterState: after == null ? null : JSON.stringify(after) } });

const snapshot = (r: { key: string; label: string; baseRole: string; builtin: boolean }, pages: Record<string, boolean>) => ({ key: r.key, label: r.label, baseRole: r.baseRole, builtin: r.builtin, pages });

/** The pages a role can effectively open by its own page access (every catalog page, resolved), used when a new role copies another. */
const effectivePages = (role: RoleAccess): Record<string, boolean> => Object.fromEntries(PAGE_CATALOG.filter((p) => !p.adminOnly).map((p) => [p.id, displayedTick(role, p.id)]));

/** Who is acting on roles (see delegation.ts). Declared here so the store stays free of the delegation module. */
export type RoleActorLike = { id: number; unrestricted: boolean; roleKey: string; baseRole: string; canTick: (pageId: string) => boolean };
const RANK: Record<string, number> = { user: 0, supervisor: 1, manager: 2, admin: 3 };

export async function createRole(actor: RoleActorLike, input: { label: unknown; baseRole: unknown; copyFrom?: unknown }): Promise<RoleView> {
  const actorId = actor.id;
  const bad = validateRoleLabel(input.label);
  if (bad) throw new RoleError(422, bad);
  if (!validateBaseRole(input.baseRole)) throw new RoleError(422, "A custom role must be based on manager, supervisor or user.");
  if (!actor.unrestricted && (RANK[input.baseRole as string] ?? 0) > (RANK[actor.baseRole] ?? 0)) throw new RoleError(403, "You can't create a role with more access than your own.");
  const label = (input.label as string).trim();
  const key = slugifyRoleKey(label);
  if ((BUILTIN_ROLE_KEYS as readonly string[]).includes(key)) throw new RoleError(409, `"${label}" is the name of a built-in role.`);
  const roles = await loadRolesFresh();
  if (roles.size >= MAX_ROLES) throw new RoleError(422, `At most ${MAX_ROLES} roles are allowed.`);
  if (roles.has(key) || [...roles.values()].some((r) => r.label.toLowerCase() === label.toLowerCase())) throw new RoleError(409, `A role named "${label}" already exists.`);
  let pages: Record<string, boolean> = {};
  if (input.copyFrom !== undefined && input.copyFrom !== null && input.copyFrom !== "") {
    const src = roles.get(String(input.copyFrom));
    if (!src) throw new RoleError(422, "The role to copy does not exist.");
    pages = effectivePages(src);
    // A non-admin copies only what they could tick themselves.
    if (!actor.unrestricted) pages = Object.fromEntries(Object.entries(pages).filter(([id, allowed]) => !allowed || actor.canTick(id)));
  }
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.role.create({ data: { key, label, baseRole: input.baseRole as string, builtin: false, createdByUserId: actorId } });
    const entries = Object.entries(pages).filter(([, allowed]) => allowed).map(([pageId]) => ({ roleKey: key, pageId, allowed: true }));
    if (entries.length) await tx.rolePageAccess.createMany({ data: entries });
    await audit(tx, actorId, "role.created", key, null, snapshot(row, Object.fromEntries(entries.map((e) => [e.pageId, true]))));
    return row;
  });
  invalidateRoleCache();
  return toView({ key: created.key, label: created.label, baseRole: created.baseRole, builtin: created.builtin, createdAt: created.createdAt, updatedAt: created.updatedAt, pages: Object.entries(pages).filter(([, a]) => a).map(([pageId]) => ({ pageId, allowed: true })) });
}

export async function updateRole(actor: RoleActorLike, key: string, input: { label?: unknown; baseRole?: unknown; pages?: unknown }): Promise<RoleView> {
  const actorId = actor.id;
  if (key === "admin") throw new RoleError(403, "The Admin role always has access to everything and cannot be changed.");
  if (!actor.unrestricted && key === actor.roleKey) throw new RoleError(403, "You can't change your own role.");
  const roles = await loadRolesFresh();
  const current = roles.get(key);
  if (!current) throw new RoleError(404, "Role not found.");
  if (current.builtin && (input.label !== undefined || input.baseRole !== undefined)) throw new RoleError(422, "A built-in role's name and base cannot be changed; only its page access can.");
  let label = current.label, baseRole: BaseRole = current.baseRole;
  if (input.label !== undefined) {
    const bad = validateRoleLabel(input.label);
    if (bad) throw new RoleError(422, bad);
    label = (input.label as string).trim();
    if ([...roles.values()].some((r) => r.key !== key && r.label.toLowerCase() === label.toLowerCase())) throw new RoleError(409, `A role named "${label}" already exists.`);
  }
  if (input.baseRole !== undefined) {
    if (!validateBaseRole(input.baseRole)) throw new RoleError(422, "A custom role must be based on manager, supervisor or user.");
    baseRole = input.baseRole;
    if (!actor.unrestricted && (RANK[baseRole] ?? 0) > (RANK[actor.baseRole] ?? 0)) throw new RoleError(403, "You can't give a role more access than your own.");
  }
  let changes: Record<string, boolean> = {};
  if (input.pages !== undefined) {
    const v = validatePageMap(input.pages);
    if (!v.ok) throw new RoleError(422, v.message);
    changes = v.pages;
    // You cannot grant what you do not have: ticking a page needs holding that page yourself (closing one is always allowed).
    if (!actor.unrestricted) {
      const notYours = Object.entries(changes).filter(([id, allowed]) => allowed && !actor.canTick(id)).map(([id]) => id);
      if (notYours.length > 0) throw new RoleError(403, `You can't give a role access you don't have yourself (${notYours.slice(0, 3).join(", ")}${notYours.length > 3 ? ", ..." : ""}).`);
    }
  }
  const after: Record<string, boolean> = { ...current.pages, ...changes };
  await prisma.$transaction(async (tx) => {
    await tx.role.update({ where: { key }, data: { label, baseRole, updatedAt: new Date() } });
    for (const [pageId, allowed] of Object.entries(changes)) {
      await tx.rolePageAccess.upsert({ where: { roleKey_pageId: { roleKey: key, pageId } }, create: { roleKey: key, pageId, allowed }, update: { allowed } });
    }
    await audit(tx, actorId, "role.updated", key, snapshot({ key, label: current.label, baseRole: current.baseRole, builtin: current.builtin }, current.pages), snapshot({ key, label, baseRole, builtin: current.builtin }, after));
  });
  invalidateRoleCache();
  return (await loadRolesFresh()).get(key) as RoleView;
}

export async function deleteRole(actor: RoleActorLike, key: string): Promise<void> {
  const actorId = actor.id;
  if (!actor.unrestricted && key === actor.roleKey) throw new RoleError(403, "You can't delete your own role.");
  if (isBuiltinRole(key)) throw new RoleError(403, "A built-in role cannot be deleted.");
  const roles = await loadRolesFresh();
  const current = roles.get(key);
  if (!current) throw new RoleError(404, "Role not found.");
  await prisma.$transaction(async (tx) => {
    const holders = await tx.user.count({ where: { role: key } });
    if (holders > 0) throw new RoleError(409, `${holders} account${holders === 1 ? " has" : "s have"} this role (including deactivated accounts). Move them to another role first.`);
    await tx.role.delete({ where: { key } });
    await audit(tx, actorId, "role.deleted", key, snapshot({ key, label: current.label, baseRole: current.baseRole, builtin: false }, current.pages), null);
  });
  invalidateRoleCache();
}

/** Accounts per role key (every account, including deactivated ones, because a role in use cannot be deleted). */
export async function countUsersByRole(): Promise<Record<string, number>> {
  const rows = await prisma.user.groupBy({ by: ["role"], _count: { _all: true } });
  return Object.fromEntries(rows.map((r) => [r.role, r._count._all]));
}
