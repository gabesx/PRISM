import { hasPermission } from "@/lib/permissions";
import { hasDelegatedPermission, pageAccessAllows, pageById, rolePermissions, type BaseRole } from "./catalog";
import { roleKeyOf, type SessionUser } from "./session";
import { resolveRoleAccess } from "./store";

// Delegated administration: a non-admin who has been given User Management or Roles & Access (by a ticked page, see catalog.PAGE_GRANTS).
//
// THE RULE: delegation never creates a path to more power than the delegate already has.
//   * Accounts: a non-admin cannot create, edit, deactivate, reset or disconnect an account that is Admin or holds administration rights (a role that grants
//     User Management, Roles & Access, General/Branding/Authentication or PRISM Integration), cannot assign such a role, and cannot assign a role above their own capability
//     level. They cannot change their own role (the Users route) or their own visibility scope (the visibility route).
//   * Roles: a non-admin cannot change their own role, can tick a page for a role only if they hold that page themselves ("you cannot grant what you
//     do not have"; the capability pages are held only by an explicit tick), and cannot base a role above their own capability level.
// Admin is unrestricted. Every check reads the roles; if they cannot be read the call fails (nothing is changed).

export type Verdict = { ok: true } | { ok: false; message: string };
const OK: Verdict = { ok: true };
const deny = (message: string): Verdict => ({ ok: false, message });

const RANK: Record<string, number> = { user: 0, supervisor: 1, manager: 2, admin: 3 };
export const isAdminUser = (user: Pick<SessionUser, "role">) => user.role === "admin";

/** True for Admin, and for any role that grants User Management, Roles & Access, General/Branding/Authentication or PRISM Integration. */
export async function roleConfersAdministration(roleKey: string): Promise<boolean> {
  if (roleKey === "admin") return true;
  return hasDelegatedPermission(rolePermissions(await resolveRoleAccess(roleKey)));
}

/** May this actor create or change the account `target`? (Their own role and scope are protected by the routes themselves.) */
export async function canManageAccount(actor: SessionUser, target: { id: number; role: string }): Promise<Verdict> {
  if (isAdminUser(actor)) return OK;
  if (target.id === actor.id) return OK;
  if (await roleConfersAdministration(target.role)) return deny("You can't change an account that holds administration rights.");
  return OK;
}

/** May this actor give someone this role? */
export async function canAssignRole(actor: SessionUser, roleKey: string): Promise<Verdict> {
  if (isAdminUser(actor)) return OK;
  if (await roleConfersAdministration(roleKey)) return deny("You can't assign a role that includes administration rights (Admin, or a role with User Management, Roles & Access, General / Branding / Authentication or PRISM Integration ticked).");
  const base = (await resolveRoleAccess(roleKey)).baseRole;
  if ((RANK[base] ?? 0) > (RANK[actor.role] ?? 0)) return deny("You can't assign a role with more access than your own.");
  return OK;
}

/** Who is acting on roles. `unrestricted` is Admin only; everyone else is bound by the rules above. */
export type RoleActor = { id: number; unrestricted: boolean; roleKey: string; baseRole: BaseRole; canTick: (pageId: string) => boolean };

export const adminRoleActor = (id: number): RoleActor => ({ id, unrestricted: true, roleKey: "admin", baseRole: "admin", canTick: () => true });

export async function roleActorFor(user: SessionUser): Promise<RoleActor> {
  if (isAdminUser(user)) return adminRoleActor(user.id);
  const access = await resolveRoleAccess(roleKeyOf(user));
  return { id: user.id, unrestricted: false, roleKey: roleKeyOf(user), baseRole: user.role as BaseRole, // "You cannot grant what you do not have": for a page that grants a permission the actor must hold that permission themselves (a page that stays open by
    // default, such as the PRISM list, can be open for someone who lacks the capability).
    canTick: (pageId) => pageAccessAllows(access, pageId) && (pageById(pageId)?.grants ?? []).every((g) => hasPermission(user, g)) };
}

export const baseRank = (b: string): number => RANK[b] ?? 0;
