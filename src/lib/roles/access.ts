import { PAGE_CATALOG, deniedPageIds } from "./catalog";
import { roleKeyOf, type SessionUser } from "./session";
import { resolveRoleAccess } from "./store";

/**
 * The hide-able page ids this person's role may not open (empty for admin). Built-in roles with no stored rows get none, exactly as before. If the roles
 * cannot be read: a built-in role is left unrestricted (nothing changes for it), a custom role is denied every page (fail closed, never broader).
 */
export async function deniedPagesFor(user: Pick<SessionUser, "role" | "roleKey">): Promise<string[]> {
  if (user.role === "admin") return [];
  try {
    return deniedPageIds(await resolveRoleAccess(roleKeyOf(user)));
  } catch {
    return user.roleKey ? PAGE_CATALOG.map((p) => p.id) : [];
  }
}
