import type { User } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";
import type { PrismCapability } from "./constants";

// PRISM's own capability checks. Deliberately independent of "access_performance": the PRISM layout and routes never ask for it, and holding it
// grants nothing here. Capabilities are global; WHICH repositories a person may open is a separate, per-repository grant (scope.ts).
//
//  * prism_access   open PRISM and see the repositories you have been granted
//  * prism_comment  (Phase C) may comment where a grant also says commenter
//  * prism_manage   administer the integration; held by the Admin role by default (lib/permissions.ts). It is NOT a content permission: nothing
//                   here, and no route, lets it stand in for a repository grant.

type U = Pick<User, "role" | "extraPermissions">;

export function hasCapability(user: U, capability: PrismCapability): boolean {
  return hasPermission(user, capability);
}

/** True for anyone who may see the PRISM menu at all: they can open it, or they administer it. */
export function canSeePrism(user: U): boolean {
  return hasCapability(user, "prism_access") || hasCapability(user, "prism_manage");
}
