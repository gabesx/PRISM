import { CUSTOM_BASE_ROLES, PAGE_CATALOG, displayedTick, pageIdsInBaseMenu, type BaseRole, type CatalogPage } from "./catalog";
import { countUsersByRole, loadRolesFresh } from "./store";

// What the Roles & Access screen and its API need, built once: every role with its stored rows and resolved access, the page catalog, and which pages each
// kind of base role can reach by its own capabilities.

export type RoleRowView = { key: string; label: string; baseRole: BaseRole; builtin: boolean; userCount: number; pages: Record<string, boolean>; effective: Record<string, boolean> };
export type RolesPayload = { roles: RoleRowView[]; pages: readonly CatalogPage[]; baseMenus: Record<string, string[]>; customBases: readonly string[] };

export async function buildRolesPayload(): Promise<RolesPayload> {
  const [roles, counts] = await Promise.all([loadRolesFresh(), countUsersByRole()]);
  return {
    roles: [...roles.values()].map((r) => ({
      key: r.key, label: r.label, baseRole: r.baseRole, builtin: r.builtin, userCount: counts[r.key] ?? 0,
      pages: { ...r.pages },
      effective: Object.fromEntries(PAGE_CATALOG.map((p) => [p.id, displayedTick(r, p.id)])),
    })),
    pages: PAGE_CATALOG,
    baseMenus: Object.fromEntries((["admin", "manager", "supervisor", "user"] as const).map((b) => [b, pageIdsInBaseMenu(b)])),
    customBases: CUSTOM_BASE_ROLES,
  };
}
