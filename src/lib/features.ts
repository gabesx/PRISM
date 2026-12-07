// Feature toggle catalog: the menu items an admin may hide (Settings → General → Features).
// Hiding keeps all the code and data — the entry leaves the menus and the page shows a "turned off"
// notice — so a deprecated page can come back by ticking it again. Nothing here is deleted.
// Not listed on purpose: Team performance (the landing page; a role can be denied it, an admin cannot hide it), General, Branding & Appearance and My account,
// so nobody can hide their way out of the toggle itself.

/** The sections of Settings → Features, in order. One list, shared with the screen, so a feature can never fall outside every section. */
export const FEATURE_GROUPS = ["PRISM", "Settings"] as const;
export type FeatureGroup = (typeof FEATURE_GROUPS)[number];

export type Feature = {
  id: string;
  label: string;
  hint: string;
  group: FeatureGroup;
  /** The page this feature owns (and everything under it). */
  path: string;
};

// The order here is the order of the hidden-pages list in Settings, and it follows the menus: each section lists its pages as the menu does
// (Settings by the sidebar sections). A test keeps the two in step.
export const FEATURES: readonly Feature[] = [
  { id: "prism-home", label: "Pull Request List", hint: "Pull requests of your granted repositories", group: "PRISM", path: "/prism" },
  { id: "user-access", label: "User Management", hint: "Accounts, roles & visibility", group: "Settings", path: "/settings/users" },
  { id: "roles-access", label: "Roles & Access", hint: "Roles and which pages each role can open", group: "Settings", path: "/settings/roles" },
  { id: "prism-settings", label: "PRISM Integration", hint: "GitHub connection, repositories & access", group: "Settings", path: "/settings/prism" },
  { id: "activity", label: "Activity log", hint: "Pages opened & time on page", group: "Settings", path: "/settings/activity" },
];

export const HIDDEN_FEATURES_SETTING_KEY = "features.hidden";

const KNOWN = new Set(FEATURES.map((f) => f.id));

/** Whatever was stored, reduced to known, unique feature ids (an unknown id is ignored, never an error). */
export function sanitizeHidden(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v): v is string => typeof v === "string" && KNOWN.has(v)))];
}

/**
 * Pages a ROLE can be denied but an administrator can never hide (they are not hide-able features, so they cannot be locked out by the hidden-pages setting).
 * Matched on the exact path: "/settings" must not capture every Settings page.
 */
export const ROLE_ONLY_PAGES: readonly { id: string; path: string }[] = [
  { id: "general", path: "/settings" },
  { id: "branding", path: "/settings/branding" },
  { id: "auth", path: "/settings/auth" },
];

/** True when `pathname` (a path or an href with a query) belongs to a hidden feature (or to a role-only page named in `hidden`). */
export function isPathHidden(pathname: string, hidden: readonly string[]): boolean {
  if (hidden.length === 0) return false;
  const path = pathname.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
  return (
    FEATURES.some((f) => hidden.includes(f.id) && (path === f.path || path.startsWith(`${f.path}/`))) ||
    ROLE_ONLY_PAGES.some((p) => hidden.includes(p.id) && path === p.path)
  );
}
