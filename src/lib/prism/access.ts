import type { User } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";
import type { PrismCapability } from "./constants";

// PRISM's capability checks. Every signed-in account holds prism_access and prism_comment; only an admin holds prism_manage (administer the
// integration). See lib/permissions.ts.

type U = Pick<User, "role">;

export function hasCapability(user: U, capability: PrismCapability): boolean {
  return hasPermission(user, capability);
}
