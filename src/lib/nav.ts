// Central navigation catalog for the authenticated shell.
// Add new top-level groups/items here as pages land — do not hardcode nav in pages.
// Items an admin may hide are listed in lib/features.ts; buildNav drops the hidden ones.

import { isPathHidden } from "@/lib/features";

export type NavItem = { label: string; href: string; hint?: string };
/** Per-user page (password & profile), reached from the profile menu in the header, not from the Settings navigation. */
export const ACCOUNT_HREF = "/settings/account";

export type NavGroup = { id: string; label: string; items: NavItem[] };

/**
 * The Settings section is grouped under these headings, in this order. Each Settings page belongs to exactly one,
 * so there is one destination per page; Legal & Compliance and the audit view will join
 * "Security & Access" when those pages exist. A page is not listed here until it can be opened.
 */
export const SETTINGS_SECTIONS = ["Application", "Data & Sources", "Security & Access", "Workspace"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const SETTINGS_SECTION_BY_PATH: Record<string, SettingsSection> = {
  "/settings": "Application",
  "/settings/branding": "Application",
  // Data & Sources: where the data comes from and how it is mapped and watched. The two Sources pages keep their own URLs (they are linked from the
  // Delivery and Quality setup checklists) but belong to this Settings section.
  "/settings/data-health": "Data & Sources",
  "/settings/alerts": "Data & Sources",
  "/settings/tcms": "Data & Sources",
  "/settings/squad": "Data & Sources",
  "/performance/delivery/sources": "Data & Sources",
  "/performance/quality/sources": "Data & Sources",
  "/settings/auth": "Security & Access",
  "/settings/users": "Security & Access",
  "/settings/roles": "Security & Access",
  "/settings/activity": "Security & Access",
  "/settings/prism": "Security & Access",
  "/settings/api-contract": "Security & Access",
  "/settings/workload-analysis": "Workspace",
  "/settings/people-groups": "Workspace",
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

/** Data Health (Settings) — admin + manager. Enforced again on the page and on every API route it reads. */
export function canViewDataHealth(role: string): boolean {
  return role === "admin" || role === "manager";
}

/** KPI alerts (Performance → Alerts, and the Settings page that configures them) — admin + manager. Enforced again on every route. */
export function canViewAlerts(role: string): boolean {
  return role === "admin" || role === "manager";
}

/** Leaderboard — admin + manager (evaluative recognition / bug-budget surface). */
export function canViewLeaderboard(role: string): boolean {
  return role === "admin" || role === "manager";
}

/** Engineering deep links shown to leadership roles only. */
export function canViewEngineeringSections(role: string): boolean {
  return role === "admin" || role === "manager" || role === "supervisor";
}

/** QA Rituals — any authenticated performance user (layout already requires access_performance). */
export function canViewQaRituals(): boolean {
  return true;
}

/** Test Report Completion: any authenticated performance user, like Rituals (the layout already requires access_performance). */
export function canViewTestReportCompletion(): boolean {
  return true;
}

/** Regression Report (read from TCMS): any authenticated performance user, like the other QA pages (the layout already requires access_performance). */
export function canViewRegressionReport(): boolean {
  return true;
}

/** QA Defect Tracker — any authenticated performance user (layout already requires access_performance). */
export function canViewQaTracker(): boolean {
  return true;
}

/** Bug Budget dashboard — any authenticated performance user (Momus: view_analytics; the layout already requires access_performance). */
export function canViewBugBudget(): boolean {
  return true;
}

/** `prismAccess`: show the PRISM menu. `prismManage`: show the PRISM Integration settings page. Both only ever add entries. */
/** The four PRISM views, shown in the PRISM sidebar. Repository administration stays under Settings. */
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
  // Five menus by purpose. Who sees which page is unchanged from before the regrouping; only where it lives moved.
  // Performance: people and team throughput, and the KPI alerts that watch it.
  const performanceItems: NavItem[] = [
    {
      label: "Team Performance",
      href: "/performance",
      hint: "Throughput per person",
    },
  ];
  // Open to everyone with performance access; who they can pick is limited by
  // their visibility scope (Settings → User Management), not by role. The person form and
  // the team overview are tabs of this one page.
  performanceItems.push({
    label: "Workload Analysis",
    href: "/performance/workload-analysis",
    hint: "Person form, team overview & leave",
  });
  if (canViewLeaderboard(role)) {
    performanceItems.push({
      label: "Leaderboard",
      href: "/leaderboard",
      hint: "Top completers & bug budget",
    });
  }
  if (canViewEngineeringSections(role)) {
    performanceItems.push({ label: "Trends", href: "/performance/trends", hint: "Performance trend section" });
  }
  if (canViewAlerts(role)) {
    performanceItems.push({ label: "Alerts", href: "/performance/alerts", hint: "KPI drops & data problems" });
  }

  // Planning: what is committed, who is available, and what could go wrong with the plan.
  const planningItems: NavItem[] = [];
  // Delivery: how work flows to production (DORA, pull requests, CI/CD, reliability, git activity).
  const deliveryItems: NavItem[] = [];
  if (canViewEngineeringSections(role)) {
    planningItems.push(
      { label: "Sprints", href: "/performance/sprints", hint: "Commitment, scope change & burndown" },
      { label: "Releases", href: "/performance/releases", hint: "Versions, scope, defects & readiness" },
      { label: "Capacity", href: "/performance/capacity", hint: "Availability, allocation & planning inputs" },
      { label: "Forecast", href: "/performance/forecast", hint: "Future capacity vs demand & what-if" },
      { label: "Squad Workload", href: "/performance/workload", hint: "Capacity by squad & project" },
      { label: "Workforce Analysis", href: "/performance/workforce-analysis", hint: "Team capacity, demand, gaps & role coverage" },
      { label: "Risks", href: "/performance/risks", hint: "Bottlenecks & planning risks" }
    );
    deliveryItems.push(
      { label: "Delivery Overview", href: "/performance/delivery/overview", hint: "Delivery metrics, coverage & setup" },
      { label: "DORA Metrics", href: "/performance/delivery/dora", hint: "Deployment frequency, lead time, failures & recovery" },
      { label: "PR & Review Flow", href: "/performance/delivery/prs", hint: "PR lifecycle, review waiting & aging" },
      { label: "CI/CD Health", href: "/performance/delivery/ci", hint: "Pipeline success, duration & flaky candidates" },
      { label: "Reliability", href: "/performance/delivery/reliability", hint: "Delivery flow, bottlenecks & risks" },
      { label: "Git Dashboard", href: "/performance/github-dashboard", hint: "SCM metrics (PRs, commits)" }
    );
  }

  const groups: NavGroup[] = [{ id: "performance", label: "Performance", items: performanceItems }];
  if (planningItems.length) groups.push({ id: "planning", label: "Planning", items: planningItems });
  if (deliveryItems.length) groups.push({ id: "delivery", label: "Delivery", items: deliveryItems });

  // Quality: Quality Engineering Intelligence (same roles as the Delivery pages; each page still checks its own capability and switch)
  // followed by the QA pages that were already here.
  const qualityItems: NavItem[] = [];
  if (canViewEngineeringSections(role)) {
    qualityItems.push(
      { label: "Quality Overview", href: "/performance/quality/overview", hint: "Coverage, defects, evidence & setup" },
      { label: "Test Coverage", href: "/performance/quality/coverage", hint: "Requirement & execution coverage" },
      { label: "Defect Intelligence", href: "/performance/quality/defects", hint: "Defect trends, aging, reopen & escapes" },
      { label: "Release Quality", href: "/performance/quality/release", hint: "Quality readiness, comparison & risks" }
    );
  }
  if (canViewQaRituals()) {
    if (canViewTestReportCompletion()) {
      qualityItems.push({
        label: "Test Report Completion",
        href: "/qa/test-report-completion",
        hint: "Per-release test completion report",
      });
    }
  }
  if (canViewRegressionReport()) {
    qualityItems.push({
      label: "Regression Report",
      href: "/qa/regression-report",
      hint: "Regression execution per release, from TCMS",
    });
  }
  if (canViewQaTracker()) {
    qualityItems.push({
      label: "Defect Tracker",
      href: "/qa/tracker",
      hint: "Bugs & defects with incomplete fields",
    });
  }
  if (canViewBugBudget()) {
    qualityItems.push({
      label: "Bug Budget",
      href: "/bug-budget",
      hint: "Bug cost vs team budgets",
    });
  }
  if (canViewQaRituals()) {
    qualityItems.push({
      label: "Rituals",
      href: "/qa/rituals",
      hint: "TE/QA stage time and bugs per epic",
    });
  }
  if (qualityItems.length) groups.push({ id: "quality", label: "Quality", items: qualityItems });

  // PRISM: GitHub pull request integration. Capability-gated (prism_access) and hidden while PRISM is switched off; has its own layout.
  if (caps.prismAccess) groups.push({ id: "prism", label: "PRISM", items: PRISM_MENU_ITEMS });

  // Settings pages: General = admin; user-admin pages = manage_users; activity = all. This list keeps its order (the
  // header links to the first item); SettingsNav shows it grouped by settingsSectionFor.
  const settingsItems: NavItem[] = [];
  if (canManageSettings) {
    settingsItems.push({
      label: "General",
      href: "/settings",
      hint: "Module configuration",
    });
    settingsItems.push({
      label: "Branding & Appearance",
      href: "/settings/branding",
      hint: "Name, logo, colours & login page",
    });
    settingsItems.push({
      label: "Authentication & SSO",
      href: "/settings/auth",
      hint: "Sign-in methods, Google & sessions",
    });
  }
  if (canManageUsers) {
    settingsItems.push(
      { label: "User Management", href: "/settings/users", hint: "Accounts, roles & visibility" },
      ...(canManageRoles ? [{ label: "Roles & Access", href: "/settings/roles", hint: "Roles and which pages each can open" }] : []),
      { label: "Team Roster", href: "/settings/squad", hint: "Squad membership & GitHub links" },
      { label: "Workload Configuration", href: "/settings/workload-analysis", hint: "Form template: sections & hours" },
      { label: "People Groups", href: "/settings/people-groups", hint: "One person, several accounts" }
    );
  } else if (canManageRoles) {
    // Roles & Access held without User Management (a delegated Roles & Access tick alone).
    settingsItems.push({ label: "Roles & Access", href: "/settings/roles", hint: "Roles and which pages each can open" });
  }
  if (!canManageUsers && role === "manager") {
    settingsItems.push({
      label: "On leave",
      href: "/settings/squad?tab=leave",
      hint: "Record when people on your team are away",
    });
    // Managers group the accounts of people in their own visibility (see lib/performance/peopleGroups.ts).
    settingsItems.push({ label: "People Groups", href: "/settings/people-groups", hint: "One person, several accounts" });
  }
  if (canViewAlerts(role)) {
    settingsItems.push({ label: "KPI Alerts", href: "/settings/alerts", hint: "Rules, thresholds & periods" });
  }
  if (canViewDataHealth(role)) {
    settingsItems.push({
      label: "Data Health",
      href: "/settings/data-health",
      hint: "Sync freshness & data quality",
    });
  }
  // Configuration of the data behind Delivery and Quality (administrators; each page and API route still checks delivery.configure / quality.configure,
  // so another user holding that grant can open them by URL). They used to be reachable only from a setup-checklist link that disappears once setup is done.
  if (role === "admin") {
    settingsItems.push(
      { label: "Delivery Sources", href: "/performance/delivery/sources", hint: "Repository ownership & environments" },
      { label: "Quality Sources", href: "/performance/quality/sources", hint: "Issue-type and link mappings & evidence" }
    );
  }
  // The TCMS connection (address and API token): General-level, so whoever holds manage_settings.
  if (canManageSettings) {
    settingsItems.push({ label: "Test Case Management Integration", href: "/settings/tcms", hint: "TCMS address & API token" });
  }
  if (caps.prismManage) {
    settingsItems.push({ label: "PRISM Integration", href: "/settings/prism", hint: "GitHub connection, repositories & access" });
  }
  if (canManageSettings) {
    settingsItems.push({ label: "API Contract", href: "/settings/api-contract", hint: "Every endpoint, who may call it & limits" });
  }
  settingsItems.push(
    role === "admin"
      ? { label: "Activity log", href: "/settings/activity", hint: "Everyone's pages & time on page" }
      : { label: "My activity", href: "/settings/activity", hint: "Pages you opened & time on page" }
  );
  // My account is not an organisation setting: it lives in the profile menu (AppHeader) at ACCOUNT_HREF.
  groups.push({ id: "settings", label: "Settings", items: settingsItems });

  // Hidden features leave the menus; a group left with nothing (all of QA, say) goes too.
  return groups
    .map((g) => ({ ...g, items: g.items.filter((it) => !isPathHidden(it.href, hidden)) }))
    .filter((g) => g.items.length > 0);
}

/** The first page in a menu, in menu order (where someone is sent when the page they asked for is closed to them), or null when the menu is empty. */
export function firstNavHref(groups: readonly NavGroup[]): string | null {
  return groups.find((g) => g.items.length > 0)?.items[0]?.href ?? null;
}

/** Resolve which nav group is active from the current pathname. */
/**
 * Which menu a path belongs to. Matched on a path boundary, so /performance/workload (Planning) does not capture
 * /performance/workload-analysis (Performance). Anything else under /performance is a Performance page.
 */
const QUALITY_PATHS = ["/qa", "/performance/quality", "/bug-budget"];
const DELIVERY_PATHS = ["/performance/delivery", "/performance/github-dashboard"];
const PLANNING_PATHS = ["/performance/sprints", "/performance/releases", "/performance/capacity", "/performance/forecast", "/performance/workload", "/performance/workforce-analysis", "/performance/risks"];
const onPath = (pathname: string, paths: readonly string[]) => paths.some((p) => pathname === p || pathname.startsWith(`${p}/`));

const SETTINGS_PAGES_OUTSIDE_SETTINGS = ["/performance/delivery/sources", "/performance/quality/sources"];

export function resolveActiveGroup(pathname: string): string | undefined {
  if (pathname === ACCOUNT_HREF) return undefined; // the profile menu owns it
  if (pathname.startsWith("/settings") || onPath(pathname, SETTINGS_PAGES_OUTSIDE_SETTINGS)) return "settings";
  if (onPath(pathname, ["/prism"])) return "prism";
  if (onPath(pathname, QUALITY_PATHS)) return "quality";
  if (onPath(pathname, DELIVERY_PATHS)) return "delivery";
  if (onPath(pathname, PLANNING_PATHS)) return "planning";
  if (
    pathname.startsWith("/performance") ||
    pathname.startsWith("/users/") ||
    pathname.startsWith("/leaderboard")
  ) {
    return "performance";
  }
  return undefined;
}

/**
 * The menu for a page inside the PRISM layout. That layout does not require `access_performance`, so none of the Performance menus appear here:
 * only PRISM, plus a way to the PRISM Integration settings for a person who administers it AND can open Settings (Settings pages live in the
 * authenticated shell, which does need `access_performance`).
 */
export function buildPrismNav(opts: { canOpenSettings: boolean; hidden?: readonly string[] }): NavGroup[] {
  const hidden = opts.hidden ?? [];
  const groups: NavGroup[] = [{ id: "prism", label: "PRISM", items: PRISM_MENU_ITEMS }];
  if (opts.canOpenSettings) groups.push({ id: "settings", label: "Settings", items: [{ label: "PRISM Integration", href: "/settings/prism", hint: "GitHub connection, repositories & access" }] });
  return groups.map((g) => ({ ...g, items: g.items.filter((it) => !isPathHidden(it.href, hidden)) })).filter((g) => g.items.length > 0);
}
