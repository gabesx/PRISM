import type { User } from "@prisma/client";

// Cookie-free on purpose: performance client tables import team/leave helpers.
// Session code (`next/headers`) must stay in `auth.ts`.

// PRD §2.1 — default permission grants per role
const ROLE_PERMISSIONS: Record<string, string[]> = {
  admin: ["access_performance", "manage_users", "manage_roles", "manage_settings", "run_backfill", "prism_manage"],
  supervisor: ["access_performance"],
  manager: ["access_performance"],
  user: [],
};

export function permissionsFor(user: Pick<User, "role" | "extraPermissions">): string[] {
  const base = ROLE_PERMISSIONS[user.role] ?? [];
  let extra: string[] = [];
  if (user.extraPermissions) {
    try {
      const parsed = JSON.parse(user.extraPermissions);
      if (Array.isArray(parsed)) extra = parsed.filter((p) => typeof p === "string");
    } catch {
      // malformed extraPermissions — ignore
    }
  }
  return [...new Set([...base, ...extra])];
}

export function hasPermission(
  user: Pick<User, "role" | "extraPermissions">,
  permission: string
): boolean {
  return permissionsFor(user).includes(permission);
}

/** Admins (manage_users) and managers may record personal leave. Supervisors may not. */
export function canManagePersonLeave(user: Pick<User, "role" | "extraPermissions">): boolean {
  if (hasPermission(user, "manage_users")) return true;
  return user.role === "manager" && hasPermission(user, "access_performance");
}
