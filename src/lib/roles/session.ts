import type { User } from "@prisma/client";
import { isBuiltinRole, rolePermissions, type BaseRole, type RoleAccess } from "./catalog";
import { resolveRoleAccess } from "./store";

// What the rest of the application sees for an account:
//  * a CUSTOM role (leads, guest, ...) is carried as its BASE role, so every existing capability and visibility check (permissionsFor, the Phase 4/5/6
//    capability tables, resolveVisibleIds, `role === "manager"` ...) treats the person exactly like that role. The real key stays as `roleKey`.
//  * the permissions a role gets from its explicitly ticked capability pages (User Management -> manage_users, Roles & Access -> manage_roles, General /
//    Branding / Authentication -> manage_settings) are merged into the session user's extra permissions, so `hasPermission` just works. This applies to the
//    built-in non-admin roles too. It is never written back to the account.
// Admin passes through untouched. If the role cannot be read, a custom role becomes a plain user and nothing is granted (least privilege, never broader).

export type SessionUser = User & { roleKey?: string };

function mergeExtras(current: string | null, granted: readonly string[]): string | null {
  if (granted.length === 0) return current;
  let extras: string[] = [];
  if (current) {
    try {
      const parsed = JSON.parse(current);
      if (Array.isArray(parsed)) extras = parsed.filter((p): p is string => typeof p === "string");
    } catch {
      // malformed: rebuild from the grants alone
    }
  }
  const union = [...new Set([...extras, ...granted])];
  return JSON.stringify(union);
}

export async function applyRoleBase(user: User): Promise<SessionUser> {
  if (user.role === "admin") return user;
  const builtin = isBuiltinRole(user.role);
  let access: RoleAccess | null = null;
  try {
    access = await resolveRoleAccess(user.role);
  } catch {
    access = null;
  }
  const base: BaseRole = builtin ? (user.role as BaseRole) : access && access.baseRole !== "admin" ? access.baseRole : "user";
  const granted = access ? rolePermissions(access) : [];
  const extraPermissions = mergeExtras(user.extraPermissions, granted);
  if (builtin && extraPermissions === user.extraPermissions) return user;
  return { ...user, role: base, extraPermissions, ...(builtin ? {} : { roleKey: user.role }) };
}

/** The role key an account really holds (the custom key for a custom role, the built-in name otherwise). */
export const roleKeyOf = (user: Pick<SessionUser, "role" | "roleKey">): string => user.roleKey ?? user.role;
