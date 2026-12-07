import type { User } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";
import type { PrismCapability } from "./constants";

// PRISM's capability checks. Every signed-in account holds prism_access and prism_comment; only an admin holds prism_manage (administer the
// integration). See lib/permissions.ts.

type U = Pick<User, "role">;

export function hasCapability(user: U, capability: PrismCapability): boolean {
  return hasPermission(user, capability);
}

/** True for anyone who may see the PRISM menu at all. */
export function canSeePrism(user: U): boolean {
  return hasCapability(user, "prism_access") || hasCapability(user, "prism_manage");
}
