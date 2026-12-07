import type { User } from "@prisma/client";
import { canSeePrism, hasCapability } from "./access";
import { prismEnabled } from "./flags";

/**
 * Sign-in and "/" send everyone to /performance. A person who can use PRISM but not the performance dashboard (no `access_performance`) would
 * land on a 403 there, so the performance shell sends them to PRISM instead. Never while a password change is forced: that flow lives at
 * /settings/account (performance shell) and redirecting away from it would loop with the proxy's forced-change redirect.
 */
export async function shouldLandInPrism(user: Pick<User, "role" | "extraPermissions" | "mustChangePassword">): Promise<boolean> {
  if (user.mustChangePassword) return false;
  if (!hasCapability(user, "prism_access")) return false;
  return prismEnabled();
}

/**
 * "My account" (/settings/account) is where a person completes the mandatory account action (a forced password change) and manages their sign-in.
 * It lives in the performance shell, whose layout needs `access_performance`. A person who cannot open the performance dashboard but must change their
 * password, or who uses PRISM, still gets that one page, in a minimal shell with no performance menu. Everything else in the performance shell stays
 * closed to them. Without this, a PRISM-only account with a forced password change would be stuck on a 403.
 */
export function mayOpenAccountPageWithoutPerformance(user: Pick<User, "role" | "extraPermissions" | "mustChangePassword">): boolean {
  return user.mustChangePassword || canSeePrism(user);
}

/**
 * PRISM Integration (/settings/prism) lives in the performance shell too, whose layout needs `access_performance`. A person who administers PRISM
 * (`prism_manage`, for example through a role based on User) but cannot open the performance dashboard still gets that one Settings page, in the
 * same minimal shell as My account. Nothing else in the performance shell opens for them. Never while a password change is forced.
 */
export function mayOpenPrismSettingsWithoutPerformance(user: Pick<User, "role" | "extraPermissions" | "mustChangePassword">): boolean {
  return !user.mustChangePassword && hasCapability(user, "prism_manage");
}
