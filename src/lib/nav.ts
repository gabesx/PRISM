// Central navigation catalog for the authenticated shell (PRISM + Settings).
// Items an admin may hide are listed in lib/features.ts; the builders drop the hidden ones.

import { isPathHidden } from "@/lib/features";

export type NavItem = { label: string; href: string; hint?: string };
/** Per-user page (password & profile), reached from the profile menu in the header, not from the Settings navigation. */
export const ACCOUNT_HREF = "/settings/account";

export type NavGroup = { id: string; label: string; items: NavItem[] };

/** The Settings section is grouped under these headings, in this order. Each Settings page belongs to exactly one. */
export const SETTINGS_SECTIONS = ["Application", "Security & Access"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const SETTINGS_SECTION_BY_PATH: Record<string, SettingsSection> = {
  "/settings": "Application",
  "/settings/branding": "Application",
  "/settings/auth": "Security & Access",
  "/settings/users": "Security & Access",
  "/settings/roles": "Security & Access",
  "/settings/activity": "Security & Access",
  "/settings/prism": "Security & Access",
};

export function settingsSectionFor(href: string): SettingsSection {
  return SETTINGS_SECTION_BY_PATH[href.split(/[?#]/)[0]] ?? "Application";
}

/** The Settings items (already filtered by role and hidden features) under their headings; empty headings are dropped. */
export function groupSettingsItems(items: NavItem[]): { section: SettingsSection; items: NavItem[] }[] {
  return SETTINGS_SECTIONS.map((section) => ({ section, items: items.filter((it) => settingsSectionFor(it.href) === section) })).filter(
    (g) => g.items.length > 0
  );
}

/** General settings (/settings) — admin only. */
export function canViewGeneralSettings(role: string): boolean {
  return role === "admin";
}

/** The pull request views, shown in the PRISM sidebar. Repository administration stays under Settings. */
const PRISM_ITEMS: NavItem[] = [
  { label: "Pull Request List", href: "/prism", hint: "Pull requests of your granted repositories" },
  { label: "Authored by me", href: "/prism/authored", hint: "Pull requests you opened" },
  { label: "Assigned to me", href: "/prism/assigned", hint: "Pull requests assigned to you" },
  { label: "Review Request", href: "/prism/review-requests", hint: "Pull requests waiting for your review" },
];

/** The dropdown only links into PRISM; the other pull request views live in the PRISM sidebar. */
const PRISM_DOCS_ITEM: NavItem = { label: "GitHub Docs", href: "/prism/docs", hint: "Markdown documents of your GitHub repositories" };
const PRISM_MENU_ITEMS: NavItem[] = [PRISM_ITEMS[0], PRISM_DOCS_ITEM];

export type NavCaps = { manageRoles?: boolean; manageSettings?: boolean; prismAccess?: boolean; prismManage?: boolean };

/** `caps` carries delegated rights (a ticked Roles & Access / General page). Unset: Roles & Access follows canManageUsers; General and its siblings are admin-only. */
export function buildNav(role: string, canManageUsers: boolean, hidden: readonly string[] = [], caps: NavCaps = {}): NavGroup[] {
  const canManageRoles = caps.manageRoles ?? canManageUsers;
  const canManageSettings = caps.manageSettings ?? canViewGeneralSettings(role);
  const groups: NavGroup[] = [];
  if (caps.prismAccess) groups.push({ id: "prism", label: "PRISM", items: PRISM_MENU_ITEMS });

  const settingsItems: NavItem[] = [];
  if (canManageSettings) {
    settingsItems.push(
      { label: "General", href: "/settings", hint: "GitHub Docs connection" },
      { label: "Branding & Appearance", href: "/settings/branding", hint: "Name, logo, colours & login page" },
      { label: "Authentication & SSO", href: "/settings/auth", hint: "Sign-in methods, Google & sessions" }
    );
  }
  if (canManageUsers) settingsItems.push({ label: "User Management", href: "/settings/users", hint: "Accounts, roles & visibility" });
  if (canManageRoles) settingsItems.push({ label: "Roles & Access", href: "/settings/roles", hint: "Roles and which pages each can open" });
  if (caps.prismManage) settingsItems.push({ label: "PRISM Integration", href: "/settings/prism", hint: "GitHub connection, repositories & access" });
  settingsItems.push(
    role === "admin"
      ? { label: "Activity log", href: "/settings/activity", hint: "Everyone's pages & time on page" }
      : { label: "My activity", href: "/settings/activity", hint: "Pages you opened & time on page" }
  );
  groups.push({ id: "settings", label: "Settings", items: settingsItems });

  return groups
    .map((g) => ({ ...g, items: g.items.filter((it) => !isPathHidden(it.href, hidden)) }))
    .filter((g) => g.items.length > 0);
}

/** The first page in a menu, in menu order, or null when the menu is empty. */
export function firstNavHref(groups: readonly NavGroup[]): string | null {
  return groups.find((g) => g.items.length > 0)?.items[0]?.href ?? null;
}

/** Resolve which nav group is active from the current pathname. */
export function resolveActiveGroup(pathname: string): string | undefined {
  if (pathname === ACCOUNT_HREF) return undefined; // the profile menu owns it
  if (pathname.startsWith("/settings")) return "settings";
  if (pathname === "/prism" || pathname.startsWith("/prism/")) return "prism";
  return undefined;
}

/** The menu for a page inside the PRISM layout: PRISM, plus the PRISM Integration settings for a person who administers it. */
export function buildPrismNav(opts: { canOpenSettings: boolean; hidden?: readonly string[] }): NavGroup[] {
  const hidden = opts.hidden ?? [];
  const groups: NavGroup[] = [{ id: "prism", label: "PRISM", items: PRISM_MENU_ITEMS }];
  if (opts.canOpenSettings) groups.push({ id: "settings", label: "Settings", items: [{ label: "PRISM Integration", href: "/settings/prism", hint: "GitHub connection, repositories & access" }] });
  return groups.map((g) => ({ ...g, items: g.items.filter((it) => !isPathHidden(it.href, hidden)) })).filter((g) => g.items.length > 0);
}
