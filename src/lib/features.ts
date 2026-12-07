// Feature toggle catalog: the menu items an admin may hide (Settings → General → Features).
// Hiding keeps all the code and data — the entry leaves the menus and the page shows a "turned off"
// notice — so a deprecated page can come back by ticking it again. Nothing here is deleted.
// Not listed on purpose: Team performance (the landing page; a role can be denied it, an admin cannot hide it), General, Branding & Appearance and My account,
// so nobody can hide their way out of the toggle itself.

/** The sections of Settings → Features, in order. One list, shared with the screen, so a feature can never fall outside every section. */
export const FEATURE_GROUPS = ["Performance", "Planning", "Delivery", "Quality", "PRISM", "Settings"] as const;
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
  { id: "workload-analysis", label: "Workload Analysis", hint: "Person form and team overview", group: "Performance", path: "/performance/workload-analysis" },
  { id: "leaderboard", label: "Leaderboard", hint: "Top completers & bug budget", group: "Performance", path: "/leaderboard" },
  { id: "trends", label: "Trends", hint: "Performance trend section", group: "Performance", path: "/performance/trends" },
  { id: "kpi-alerts", label: "Alerts", hint: "KPI drops & data problems", group: "Performance", path: "/performance/alerts" },
  { id: "sprint-analytics", label: "Sprints", hint: "Commitment, scope change & burndown", group: "Planning", path: "/performance/sprints" },
  { id: "release-analytics", label: "Releases", hint: "Versions, scope, defects & readiness", group: "Planning", path: "/performance/releases" },
  { id: "capacity", label: "Capacity", hint: "Availability, allocation & planning inputs", group: "Planning", path: "/performance/capacity" },
  { id: "forecast", label: "Forecast", hint: "Future capacity vs demand & what-if", group: "Planning", path: "/performance/forecast" },
  { id: "workload", label: "Squad Workload", hint: "Capacity by squad & project", group: "Planning", path: "/performance/workload" },
  { id: "workforce-analysis", label: "Workforce Analysis", hint: "Team capacity, demand, gaps & role coverage", group: "Planning", path: "/performance/workforce-analysis" },
  { id: "risks", label: "Risks", hint: "Bottlenecks & planning risks", group: "Planning", path: "/performance/risks" },
  { id: "delivery-overview", label: "Delivery Overview", hint: "Delivery metrics, coverage & setup", group: "Delivery", path: "/performance/delivery/overview" },
  { id: "dora", label: "DORA Metrics", hint: "Deployment frequency, lead time, failures & recovery", group: "Delivery", path: "/performance/delivery/dora" },
  { id: "pr-flow", label: "PR & Review Flow", hint: "PR lifecycle, review waiting & aging", group: "Delivery", path: "/performance/delivery/prs" },
  { id: "ci-health", label: "CI/CD Health", hint: "Pipeline success, duration & flaky candidates", group: "Delivery", path: "/performance/delivery/ci" },
  { id: "delivery-reliability", label: "Reliability", hint: "Delivery flow, bottlenecks & risks", group: "Delivery", path: "/performance/delivery/reliability" },
  { id: "github-dashboard", label: "Git Dashboard", hint: "SCM metrics (PRs, commits)", group: "Delivery", path: "/performance/github-dashboard" },
  { id: "quality-overview", label: "Quality Overview", hint: "Coverage, defects, evidence & setup", group: "Quality", path: "/performance/quality/overview" },
  { id: "test-coverage", label: "Test Coverage", hint: "Requirement & execution coverage", group: "Quality", path: "/performance/quality/coverage" },
  { id: "defect-intelligence", label: "Defect Intelligence", hint: "Defect trends, aging, reopen & escapes", group: "Quality", path: "/performance/quality/defects" },
  { id: "release-quality", label: "Release Quality", hint: "Quality readiness, comparison & risks", group: "Quality", path: "/performance/quality/release" },
  { id: "test-report-completion", label: "Test Report Completion", hint: "Per-release test completion report", group: "Quality", path: "/qa/test-report-completion" },
  { id: "regression-report", label: "Regression Report", hint: "Regression execution per release, from TCMS", group: "Quality", path: "/qa/regression-report" },
  { id: "qa-tracker", label: "Defect Tracker", hint: "Bugs & defects with incomplete fields", group: "Quality", path: "/qa/tracker" },
  { id: "bug-budget", label: "Bug Budget", hint: "Bug cost vs team budgets", group: "Quality", path: "/bug-budget" },
  { id: "qa-rituals", label: "Rituals", hint: "TE/QA stage time and bugs per epic", group: "Quality", path: "/qa/rituals" },
  { id: "prism-home", label: "Pull Request List", hint: "Pull requests of your granted repositories", group: "PRISM", path: "/prism" },
  { id: "team-roster", label: "Team Roster", hint: "Squad membership, GitHub links & leave", group: "Settings", path: "/settings/squad" },
  { id: "kpi-alert-settings", label: "KPI Alerts", hint: "Rules, thresholds & periods", group: "Settings", path: "/settings/alerts" },
  { id: "data-health", label: "Data Health", hint: "Sync freshness & data quality", group: "Settings", path: "/settings/data-health" },
  { id: "delivery-sources", label: "Delivery Sources", hint: "Repository ownership & environments", group: "Settings", path: "/performance/delivery/sources" },
  { id: "quality-sources", label: "Quality Sources", hint: "Issue-type and link mappings & evidence", group: "Settings", path: "/performance/quality/sources" },
  { id: "tcms-settings", label: "Test Case Management Integration", hint: "TCMS address & API token", group: "Settings", path: "/settings/tcms" },
  { id: "user-access", label: "User Management", hint: "Accounts, roles & visibility", group: "Settings", path: "/settings/users" },
  { id: "roles-access", label: "Roles & Access", hint: "Roles and which pages each role can open", group: "Settings", path: "/settings/roles" },
  { id: "prism-settings", label: "PRISM Integration", hint: "GitHub connection, repositories & access", group: "Settings", path: "/settings/prism" },
  { id: "api-contract", label: "API Contract", hint: "Every endpoint, who may call it & limits", group: "Settings", path: "/settings/api-contract" },
  { id: "activity", label: "Activity log", hint: "Pages opened & time on page", group: "Settings", path: "/settings/activity" },
  { id: "workload-template", label: "Workload Configuration", hint: "Form template: sections & hours", group: "Settings", path: "/settings/workload-analysis" },
  { id: "people-groups", label: "People Groups", hint: "One person, several accounts", group: "Settings", path: "/settings/people-groups" },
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
  { id: "team-performance", path: "/performance" }, // exact: "/performance/..." pages are their own features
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
