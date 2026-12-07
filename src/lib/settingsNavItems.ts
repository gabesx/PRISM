import { hasPermission, type getCurrentUser } from "@/lib/auth";
import { buildNav, type NavItem } from "@/lib/nav";
import { HIDDEN_FEATURES_SETTING_KEY, sanitizeHidden } from "@/lib/features";
import { getSetting } from "@/lib/settings";
import { deniedPagesFor } from "@/lib/roles/access";
import { hasCapability } from "@/lib/prism/access";

type User = NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>;

/**
 * The Settings navigation entries this person may see (role, hidden features and denied pages applied). Shared by the
 * Settings layout and by pages that live outside /settings but belong to a Settings section (the Sources pages).
 */
export async function getSettingsNavItems(user: User | null): Promise<NavItem[]> {
  if (!user) return [];
  const hidden = sanitizeHidden(await getSetting(HIDDEN_FEATURES_SETTING_KEY));
  // Pages the person's role may not open leave the Settings navigation too (the authenticated layout also refuses to render them).
  const denied = await deniedPagesFor(user);
  // A person without performance access reaches only My account here (see the authenticated layout): no Settings pages to list.
  if (!hasPermission(user, "access_performance")) return [];
  return (
    buildNav(user.role, hasPermission(user, "manage_users"), [...new Set([...hidden, ...denied])], {
      manageRoles: hasPermission(user, "manage_roles"),
      manageSettings: hasPermission(user, "manage_settings"),
      prismManage: hasCapability(user, "prism_manage"),
    }).find((g) => g.id === "settings")?.items ?? []
  );
}
