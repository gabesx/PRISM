import { readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { ACTIVITY_ROUTES, matchActivityRoute } from "./routes";

// Pages recorded in the activity log live in two shells: the performance shell and the PRISM shell (its own layout, no access_performance).
const APP_DIRS = [join(process.cwd(), "src/app/(authenticated)"), join(process.cwd(), "src/app/(prism)")];

function pagePatterns(dir: string, base: string = dir): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return pagePatterns(full, base);
    if (name !== "page.tsx") return [];
    const segments = relative(base, dir).split(sep).filter(Boolean).map((s) => (/^\[.+\]$/.test(s) ? (base.includes("(prism)") ? "[pr]" : "[id]") : s));
    return ["/" + segments.join("/")];
  });
}

// Pages whose address carries private content (a repository id and a file path) and so are never recorded, whatever the visitor does there.
const NEVER_RECORDED = ["/prism/docs/[pr]/[pr]"];

describe("matchActivityRoute", () => {
  it("records the GitHub Docs picker, but never a repository or document address (they name private repositories and files)", () => {
    expect(matchActivityRoute("/prism/docs")?.route).toBe("/prism/docs");
    for (const path of ["/prism/docs/123", "/prism/docs/1234567890", "/prism/docs/123/README.md", "/prism/docs/123/docs/secret-plan.md", "/prism/docs/1/2"]) expect(matchActivityRoute(path), path).toBeNull();
  });

  it("returns the registered pattern for a static page", () => {
    expect(matchActivityRoute("/performance/workload")).toEqual({ route: "/performance/workload", targetJiraUserId: null });
    expect(matchActivityRoute("/performance/workload-analysis/overview")?.route).toBe("/performance/workload-analysis/overview");
  });

  it("stores the pattern, not the id, and returns the id as the target", () => {
    expect(matchActivityRoute("/performance/people/42")).toEqual({ route: "/performance/people/[id]", targetJiraUserId: 42 });
    expect(matchActivityRoute("/users/7/performance")).toEqual({ route: "/users/[id]/performance", targetJiraUserId: 7 });
  });

  it("records a PRISM pull request page by its pattern only: the number is a pull request, never a Jira user, and no pull request or repository identifier is stored", () => {
    for (const [path, route] of [["/prism/pull-requests/42", "/prism/pull-requests/[pr]"], ["/prism/pull-requests/42/commits", "/prism/pull-requests/[pr]/commits"], ["/prism/pull-requests/7/checks", "/prism/pull-requests/[pr]/checks"], ["/prism/pull-requests/7/summary", "/prism/pull-requests/[pr]/summary"]] as const) {
      expect(matchActivityRoute(path), path).toEqual({ route, targetJiraUserId: null });
    }
    expect(matchActivityRoute("/prism/pull-requests/abc")).toBeNull();
    expect(matchActivityRoute("/prism/pull-requests/12345678901")).toBeNull();
    expect(matchActivityRoute("/prism/pull-requests/4/files-secret")).toBeNull();
  });

  it("rejects query strings, fragments, trailing slashes, non-numeric ids and unknown paths", () => {
    for (const path of [
      "/performance?start_date=2026-01-01",
      "/performance#top",
      "/performance/",
      "/performance/people/abc",
      "/performance/people/1/extra",
      "/performance/people/12345678901",
      "/users//performance",
      "/api/activity",
      "/nope",
      "performance",
      "",
      "/" + "a".repeat(250),
    ]) {
      expect(matchActivityRoute(path), path).toBeNull();
    }
  });
});

describe("ACTIVITY_ROUTES", () => {
  it("lists exactly the pages under (authenticated) and (prism): a new page must be added to routes.ts", () => {
    expect(APP_DIRS.flatMap((d) => pagePatterns(d)).filter((p) => !NEVER_RECORDED.includes(p)).sort()).toEqual([...ACTIVITY_ROUTES].sort());
  });

  it("matches its own concrete examples", () => {
    for (const route of ACTIVITY_ROUTES) {
      expect(matchActivityRoute(route.replace("[id]", "1").replace("[pr]", "1"))?.route).toBe(route);
    }
  });
});
