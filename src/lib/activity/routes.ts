export const ACTIVITY_ROUTES = [
  "/bug-budget",
  "/bug-budget/[id]",
  "/leaderboard",
  "/performance",
  "/performance/alerts",
  "/performance/capacity",
  "/performance/delivery",
  "/performance/delivery/overview",
  "/performance/delivery/ci",
  "/performance/delivery/dora",
  "/performance/delivery/prs",
  "/performance/delivery/reliability",
  "/performance/delivery/sources",
  "/performance/events",
  "/performance/forecast",
  "/performance/github-dashboard",
  "/performance/quality",
  "/performance/quality/coverage",
  "/performance/quality/defects",
  "/performance/quality/overview",
  "/performance/quality/release",
  "/performance/quality/sources",
  "/performance/people",
  "/performance/people/[id]",
  "/performance/releases",
  "/performance/risks",
  "/performance/sprints",
  "/performance/trends",
  "/performance/workload",
  "/performance/workload-analysis",
  "/performance/workload-analysis/overview",
  "/performance/workforce-analysis",
  "/prism",
  "/prism/assigned",
  // GitHub Docs: only the picker page. A repository or document page (/prism/docs/<id>/<path>) is deliberately NOT here: its address names a private repository and file.
  "/prism/docs",
  "/prism/authored",
  "/prism/pull-requests/[pr]",
  "/prism/pull-requests/[pr]/checks",
  "/prism/pull-requests/[pr]/commits",
  "/prism/pull-requests/[pr]/files",
  "/prism/pull-requests/[pr]/summary",
  "/prism/review-requests",
  "/qa/regression-report",
  "/qa/rituals",
  "/qa/test-report-completion",
  "/qa/tracker",
  "/settings",
  "/settings/account",
  "/settings/activity",
  "/settings/auth",
  "/settings/alerts",
  "/settings/branding",
  "/settings/data-health",
  "/settings/github-roster",
  "/settings/performance-visibility",
  "/settings/prism",
  "/settings/roles",
  "/settings/squad",
  "/settings/users",
  "/settings/users/registrations",
  "/settings/people-groups",
  "/settings/api-contract",
  "/settings/tcms",
  "/settings/workload-analysis",
  "/users/[id]/performance",
] as const;

const MAX_PATH_LENGTH = 200;
const ID_SEGMENT = /^[0-9]{1,9}$/;

type RouteMatch = { route: string; targetJiraUserId: number | null };

const PATTERNS = ACTIVITY_ROUTES.map((route) => ({ route, segments: route.split("/") }));

export function matchActivityRoute(pathname: string): RouteMatch | null {
  if (pathname.length > MAX_PATH_LENGTH || !pathname.startsWith("/")) return null;
  const parts = pathname.split("/");
  for (const { route, segments } of PATTERNS) {
    if (segments.length !== parts.length) continue;
    let targetJiraUserId: number | null = null;
    const matches = segments.every((segment, i) => {
      // [pr]: a PRISM pull request page. Its number is valid in the address but is NOT a Jira user: nothing about it is recorded.
      if (segment === "[pr]") return ID_SEGMENT.test(parts[i]);
      if (segment !== "[id]") return segment === parts[i];
      if (!ID_SEGMENT.test(parts[i])) return false;
      targetJiraUserId = Number(parts[i]);
      return true;
    });
    if (matches) return { route, targetJiraUserId };
  }
  return null;
}
