import { FEATURES, FEATURE_GROUPS, type FeatureGroup } from "@/lib/features";
import { buildNav } from "@/lib/nav";

// Roles and the pages they may open: the pure part (no database, safe in client code).
//
// MODEL
//  * Four built-in roles keep exactly the behaviour they always had. A custom role (leads, guest, ...) is based on one of manager / supervisor / user and
//    inherits that role's CAPABILITIES and DATA VISIBILITY unchanged (it is never based on admin).
//  * This layer decides only which PAGES a role may open (menu entry and direct URL). A role can never open a page its base role cannot: the existing
//    capability checks still run on every page and every API route, so the effective access is "base role can AND the role's page access allows".
//  * Page access is explicit per role. No row means ALLOWED for a built-in role (so nothing changes for them) and DENIED for a custom role (so a page added
//    later starts closed for it). Admin can open everything and cannot be restricted.

export const BUILTIN_ROLE_KEYS = ["admin", "manager", "supervisor", "user"] as const;
export type BaseRole = (typeof BUILTIN_ROLE_KEYS)[number];
/** What a custom role may be based on. Never admin: no custom role inherits administrator rights. */
export const CUSTOM_BASE_ROLES = ["manager", "supervisor", "user"] as const;
export const isBuiltinRole = (key: string): key is BaseRole => (BUILTIN_ROLE_KEYS as readonly string[]).includes(key);

/** `adminOnly`: informational, an administrator page; any role may be given or denied it, but the capability checks still decide, so ticking it does nothing for a
 *  role without that capability. Every page can be set for every role except Admin. */
export type CatalogPage = { id: string; label: string; hint: string; group: FeatureGroup; path: string; adminOnly?: boolean; /** Permissions a role gets by having this page explicitly ticked. */ grants?: readonly string[] };

/**
 * Pages whose tick also GRANTS a permission (delegated administration). A role gets these only from an explicit tick, never from the default: for these pages
 * no row means closed for every role except Admin. General, Branding and Authentication share one permission (manage_settings).
 */
export const PAGE_GRANTS: Readonly<Record<string, readonly string[]>> = {
  "user-access": ["manage_users"],
  "roles-access": ["manage_roles"],
  general: ["manage_settings"],
  branding: ["manage_settings"],
  auth: ["manage_settings"],
  // PRISM: ticking the Pull Request List gives the role the capability to open PRISM. It does NOT give access to any repository: that stays a separate,
  // per-person grant (Settings > PRISM Integration, default deny). Administration of the integration (prism_manage) is not grantable here.
  "prism-home": ["prism_access"],
  // PRISM Integration: ticking it makes the role administrators of the GitHub integration (connection, onboarding repositories, who may open which repository,
  // capabilities). This is administration, so it is a delegated permission like User Management: only an explicit tick grants it (a built-in role has no default
  // for it), only someone who holds it can tick it for a role, and a role that has it counts as an administration role.
  "prism-settings": ["prism_manage"],
};
/**
 * Capability pages that stay OPEN BY DEFAULT for the built-in roles (no row means allowed, as for any ordinary page) while a tick still grants the
 * permission. PRISM was opened to people one by one through their own extra permissions before roles could grant it, and those people must keep the
 * page; the capability check still decides whether they can really open it. A custom role still starts closed (no row means denied).
 */
export const DEFAULT_OPEN_GRANT_PAGES: ReadonlySet<string> = new Set(["prism-home", "prism-settings"]);
/** The permissions only an administrator holds by default. A non-admin may be given them through a tick, but may never hand them on. */
export const DELEGATED_PERMISSIONS = ["manage_users", "manage_roles", "manage_settings", "prism_manage"] as const;

/**
 * Pages that are OPEN BY DEFAULT for every role, custom ones included (no row means allowed), and can still be closed with an explicit untick. Team Performance
 * is the landing page, so a role created without any row for it keeps it; unticking it is a deliberate act.
 */
export const DEFAULT_OPEN_PAGES: ReadonlySet<string> = new Set(["team-performance"]);

// Pages that are not hide-able features (an administrator cannot hide them, a role can be denied them). General, Branding and Authentication are administrator
// pages: capability-gated, so for a role without that capability the box has no effect, but it can be set like any other.
const FIXED: CatalogPage[] = [
  { id: "team-performance", label: "Team Performance", hint: "Throughput per person", group: "Performance", path: "/performance" },
  { id: "general", label: "General", hint: "Module configuration", group: "Settings", path: "/settings", adminOnly: true, grants: PAGE_GRANTS.general },
  { id: "branding", label: "Branding & Appearance", hint: "Name, logo, colours & login page", group: "Settings", path: "/settings/branding", adminOnly: true, grants: PAGE_GRANTS.branding },
  { id: "auth", label: "Authentication & SSO", hint: "Sign-in methods, Google & sessions", group: "Settings", path: "/settings/auth", adminOnly: true, grants: PAGE_GRANTS.auth },
];

/** Every page a role can be given, in menu order, one entry per page. */
export const PAGE_CATALOG: readonly CatalogPage[] = FEATURE_GROUPS.flatMap((group) => [
  ...FIXED.filter((p) => p.group === group),
  ...FEATURES.filter((f) => f.group === group).map((f): CatalogPage => ({ id: f.id, label: f.label, hint: f.hint, group: f.group, path: f.path, ...(PAGE_GRANTS[f.id] ? { grants: PAGE_GRANTS[f.id] } : {}) })),
]);
const PAGE_BY_ID = new Map(PAGE_CATALOG.map((p) => [p.id, p]));
export const isKnownPageId = (id: string): boolean => PAGE_BY_ID.has(id);
export const pageById = (id: string): CatalogPage | undefined => PAGE_BY_ID.get(id);

/** A role with its explicit page rows. `pages` holds only stored rows. */
export type RoleAccess = { key: string; builtin: boolean; baseRole: BaseRole; pages: Readonly<Record<string, boolean>> };

/** Whether the role's page access allows opening this page. This is only the page-access half: the base role's capability checks still apply. */
export function pageAccessAllows(role: RoleAccess, pageId: string): boolean {
  if (role.key === "admin") return true;
  const page = PAGE_BY_ID.get(pageId);
  if (!page) return false;
  const explicit = role.pages[pageId];
  // A page that grants a permission is open only when explicitly ticked: the built-in "no row means allowed" never hands out administration.
  if (page.grants && !DEFAULT_OPEN_GRANT_PAGES.has(pageId)) return explicit === true;
  return explicit !== undefined ? explicit : role.builtin || DEFAULT_OPEN_PAGES.has(pageId);
}

/**
 * What the Roles & Access screen shows as ticked. For a capability page that is open by default (see DEFAULT_OPEN_GRANT_PAGES) the box means "this role is
 * GRANTED the permission", which only an explicit tick does, so it is unticked for a built-in role until someone ticks it (the screen saves only the boxes
 * that changed, so showing the default-open state as ticked would make the grant impossible to give). For every other page it is the page access itself.
 */
export function displayedTick(role: RoleAccess, pageId: string): boolean {
  if (role.key !== "admin" && DEFAULT_OPEN_GRANT_PAGES.has(pageId)) return role.pages[pageId] === true;
  return pageAccessAllows(role, pageId);
}

/**
 * The permissions a role gets from its ticked capability pages (none for Admin, which holds them through its own role). Only explicit ticks count, and
 * only for pages that grant something.
 */
export function rolePermissions(role: Pick<RoleAccess, "key" | "pages">): string[] {
  if (role.key === "admin") return [];
  const out = new Set<string>();
  for (const page of PAGE_CATALOG) if (page.grants && role.pages[page.id] === true) for (const g of page.grants) out.add(g);
  return [...out];
}

/** True when any of these permissions is one only an administrator holds by default. */
export const hasDelegatedPermission = (perms: readonly string[]): boolean => perms.some((p) => (DELEGATED_PERMISSIONS as readonly string[]).includes(p));

/** The page ids this role may NOT open (hide-able features, Team Performance and the three administrator pages). They leave the menus and the pages show a "no access" notice. Empty for admin. */
export function deniedPageIds(role: RoleAccess): string[] {
  if (role.key === "admin") return [];
  return PAGE_CATALOG.filter((p) => !pageAccessAllows(role, p.id)).map((p) => p.id);
}
export const deniedFeatureIds = deniedPageIds; // the earlier name

/** The catalog page ids that appear in the menu of a plain role of this kind today (what the base role can reach by its own capabilities). */
export function pageIdsInBaseMenu(base: BaseRole): string[] {
  const hrefs = new Set(buildNav(base, base === "admin").flatMap((g) => g.items.map((i) => i.href.split(/[?#]/)[0])));
  return PAGE_CATALOG.filter((p) => hrefs.has(p.path)).map((p) => p.id);
}

// ---- validation -------------------------------------------------------------------------------------------------------------------------------

export const ROLE_KEY_RE = /^[a-z][a-z0-9_-]{1,39}$/;
export const MAX_ROLES = 50;

export function slugifyRoleKey(label: string): string {
  const base = label.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
  return /^[a-z]/.test(base) ? base : `r-${base}`.slice(0, 40);
}

/** A message when the label is not acceptable, else null. */
export function validateRoleLabel(label: unknown): string | null {
  if (typeof label !== "string") return "A role name is required.";
  const t = label.trim();
  if (t.length < 2 || t.length > 60) return "The role name must be 2 to 60 characters.";
  if (/[\u0000-\u001f<>]/.test(t)) return "The role name cannot contain control characters or angle brackets.";
  return null;
}

export function validateBaseRole(base: unknown): base is (typeof CUSTOM_BASE_ROLES)[number] {
  return typeof base === "string" && (CUSTOM_BASE_ROLES as readonly string[]).includes(base);
}

/** Page rows from a request: known page ids only, booleans only. Every page can be set. */
export function validatePageMap(raw: unknown): { ok: true; pages: Record<string, boolean> } | { ok: false; message: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, message: "pages must be an object of page id to true/false." };
  const pages: Record<string, boolean> = {};
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const page = PAGE_BY_ID.get(id);
    if (!page) return { ok: false, message: `Unknown page "${id}".` };
    if (typeof v !== "boolean") return { ok: false, message: `The access for "${id}" must be true or false.` };
    pages[id] = v;
  }
  return { ok: true, pages };
}
