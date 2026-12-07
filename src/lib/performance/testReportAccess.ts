import type { User } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";

/**
 * Who may use Test Report Completion (the list, the report page, the editor, the release checklist, the exports and delete): every
 * account that can use the performance app, whatever its role (Admin, Manager, Supervisor or User). There is no role restriction of
 * its own, the same as the Rituals page; the app-wide sign-in gate (the "access performance" permission) still applies.
 */
export function canUseTestReports(user: Pick<User, "role" | "extraPermissions">): boolean {
  return hasPermission(user, "access_performance");
}
