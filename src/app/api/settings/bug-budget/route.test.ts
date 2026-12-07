import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: () => currentUser() }));
const store = { loadBugBudgetConfig: vi.fn(), saveProjectSettings: vi.fn(), saveMultipliers: vi.fn() };
vi.mock("@/lib/performance/bugBudgetStore", () => ({
  loadBugBudgetConfig: (...a: unknown[]) => store.loadBugBudgetConfig(...a),
  saveProjectSettings: (...a: unknown[]) => store.saveProjectSettings(...a),
  saveMultipliers: (...a: unknown[]) => store.saveMultipliers(...a),
}));
const findProjects = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { jiraProject: { findMany: (...a: unknown[]) => findProjects(...a) } } }));
const getJiraCreds = vi.fn();
vi.mock("@/lib/performance/jira", () => ({ getJiraCreds: () => getJiraCreds() }));
const listJiraProjects = vi.fn();
vi.mock("@/lib/performance/jiraProjects", () => ({ listJiraProjects: (...a: unknown[]) => listJiraProjects(...a) }));

const config = await import("./route");
const projects = await import("./projects/route");
const multipliers = await import("./multipliers/route");
const fetchProjects = await import("./fetch-projects/route");

const JSON_H = { "content-type": "application/json" };
const req = (path: string, method: string, body?: unknown, headers: Record<string, string> = JSON_H) =>
  new NextRequest(`http://localhost/api/settings/bug-budget${path}`, { method, headers, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });

const GOOD_PROJECTS = { budget_data: { projects: ["SWAT"], amounts: [100] }, mapping_data: { jira_projects: ["AL"], display_names: ["SWAT"] } };
const GOOD_MULT = { priority_highest: 2, priority_high: 0.75, priority_medium: 0.5, priority_low: 0.25, priority_lowest: 0.1, severity_critical: 75, severity_major: 50, severity_moderate: 5, severity_minor: 2.5, severity_low: 1 };
const calls = {
  config: () => config.GET(req("", "GET")),
  projects: (b: unknown = GOOD_PROJECTS) => projects.POST(req("/projects", "POST", b)),
  multipliers: (b: unknown = GOOD_MULT) => multipliers.POST(req("/multipliers", "POST", b)),
  fetch: () => fetchProjects.POST(req("/fetch-projects", "POST", {})),
};

beforeEach(() => {
  currentUser.mockReset().mockResolvedValue(testUser({ id: 7, role: "admin" }));
  store.loadBugBudgetConfig.mockReset().mockResolvedValue({ project_budgets: {} });
  store.saveProjectSettings.mockReset().mockResolvedValue(undefined);
  store.saveMultipliers.mockReset().mockResolvedValue(undefined);
  findProjects.mockReset().mockResolvedValue([{ projectKey: "OD", name: "Operation Downstream" }]);
  getJiraCreds.mockReset().mockResolvedValue({ url: "https://x.atlassian.net", email: "a", token: "t" });
  listJiraProjects.mockReset().mockResolvedValue([{ key: "AL", name: "Allofresh Logistics" }]);
});

describe("authorization: admin / editor / viewer", () => {
  const who: [string, () => ReturnType<typeof testUser> | null, boolean][] = [
    ["anonymous", () => null, false],
    ["viewer (access_performance only)", () => testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) }), false],
    ["manager (access_performance only)", () => testUser({ role: "manager" }), false],
    ["supervisor", () => testUser({ role: "supervisor" }), false],
    ["editor (custom role granted manage_settings)", () => testUser({ role: "settings-editor", extraPermissions: JSON.stringify(["access_performance", "manage_settings"]) }), true],
    ["admin", () => testUser({ role: "admin" }), true],
  ];
  for (const [name, make, allowed] of who) {
    it(`${name}: ${allowed ? "may read and write" : "403 on every endpoint, nothing loaded or saved"}`, async () => {
      currentUser.mockResolvedValue(make());
      const statuses = [(await calls.config()).status, (await calls.projects()).status, (await calls.multipliers()).status, (await calls.fetch()).status];
      if (allowed) expect(statuses).toEqual([200, 200, 200, 200]);
      else {
        expect(statuses).toEqual([403, 403, 403, 403]);
        expect(store.loadBugBudgetConfig).not.toHaveBeenCalled();
        expect(store.saveProjectSettings).not.toHaveBeenCalled();
        expect(store.saveMultipliers).not.toHaveBeenCalled();
        expect(findProjects).not.toHaveBeenCalled();
        expect(listJiraProjects).not.toHaveBeenCalled();
      }
    });
  }

  it("writes refuse a cross-site request and a non-JSON body (reads are unaffected)", async () => {
    const cross = { "content-type": "application/json", "sec-fetch-site": "cross-site" };
    expect((await projects.POST(req("/projects", "POST", GOOD_PROJECTS, cross))).status).toBe(403);
    expect((await multipliers.POST(req("/multipliers", "POST", GOOD_MULT, cross))).status).toBe(403);
    expect((await fetchProjects.POST(req("/fetch-projects", "POST", {}, cross))).status).toBe(403);
    const form = { "content-type": "application/x-www-form-urlencoded" };
    expect((await projects.POST(req("/projects", "POST", "a=b", form))).status).toBe(415);
    expect((await multipliers.POST(req("/multipliers", "POST", "a=b", form))).status).toBe(415);
    expect(store.saveProjectSettings).not.toHaveBeenCalled();
    expect(store.saveMultipliers).not.toHaveBeenCalled();
  });
});

describe("GET config", () => {
  it("returns the config, uncached", async () => {
    store.loadBugBudgetConfig.mockResolvedValue({ project_budgets: { SWAT: 100 }, configured: { projects: true, multipliers: false } });
    const res = await calls.config();
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await res.json()).toMatchObject({ success: true, config: { project_budgets: { SWAT: 100 } } });
  });
  it("a load failure is a 500", async () => {
    store.loadBugBudgetConfig.mockRejectedValue(new Error("db"));
    expect((await calls.config()).status).toBe(500);
  });
});

describe("POST projects", () => {
  it("saves the validated shapes for the acting user and returns the warnings", async () => {
    const res = await calls.projects({ budget_data: { projects: ["SWAT", "Finance"], amounts: [100, "50"] }, mapping_data: { jira_projects: ["al", "FIN"], display_names: ["SWAT", "Operation Finance"] } });
    expect(res.status).toBe(200);
    expect(store.saveProjectSettings).toHaveBeenCalledWith({ budgets: { SWAT: 100, Finance: 50 }, mappings: { AL: "SWAT", FIN: "Operation Finance" } }, 7);
    expect((await res.json()).warnings.length).toBe(2); // FIN -> a name with no budget; "Finance" budget unused
  });

  it("validation failures are 422 with every error, and nothing is written", async () => {
    const res = await calls.projects({ budget_data: { projects: ["A", "a", ""], amounts: [1, -2, "x"] }, mapping_data: { jira_projects: ["AL", "AL"], display_names: ["A", ""] } });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.errors).toHaveLength(3); // one problem per bad row: duplicate name, blank name, duplicate Jira key
    expect(body.errors.join(" ")).toMatch(/duplicate/);
    expect(body.message).toBe(body.errors[0]);
    expect(store.saveProjectSettings).not.toHaveBeenCalled();
  });

  it("bad JSON is 400, a missing payload is 422, a storage failure is a 500 that says nothing changed", async () => {
    expect((await projects.POST(req("/projects", "POST", "{nope"))).status).toBe(400);
    expect((await calls.projects({})).status).toBe(422);
    store.saveProjectSettings.mockRejectedValue(new Error("db down"));
    const res = await calls.projects();
    expect(res.status).toBe(500);
    expect((await res.json()).message).toMatch(/nothing was changed/);
  });
});

describe("POST multipliers", () => {
  it("saves a valid body, including the boundary values 0.1 and 1000", async () => {
    expect((await calls.multipliers({ ...GOOD_MULT, priority_lowest: 0.1, severity_critical: 1000 })).status).toBe(200);
    expect(store.saveMultipliers).toHaveBeenCalledWith(expect.objectContaining({ priority_lowest: 0.1, severity_critical: 1000 }), 7);
  });
  it("rejects out-of-range, non-numeric and missing weights with Momus's message, and writes nothing", async () => {
    for (const bad of [{ priority_high: 0.09 }, { severity_major: 1000.1 }, { priority_low: "abc" }, { severity_low: null }]) {
      const res = await calls.multipliers({ ...GOOD_MULT, ...bad });
      expect(res.status, JSON.stringify(bad)).toBe(422);
      expect((await res.json()).message).toMatch(/^Invalid value for (priority|severity)_\w+: must be between 0\.1 and 1000$/);
    }
    const { severity_low, ...missing } = GOOD_MULT;
    void severity_low;
    expect((await calls.multipliers(missing)).status).toBe(422);
    expect(store.saveMultipliers).not.toHaveBeenCalled();
  });
  it("bad JSON is 400; a storage failure is a 500", async () => {
    expect((await multipliers.POST(req("/multipliers", "POST", "{nope"))).status).toBe(400);
    store.saveMultipliers.mockRejectedValue(new Error("db"));
    expect((await calls.multipliers()).status).toBe(500);
  });
});

describe("POST fetch-projects", () => {
  it("merges the Jira projects with the synced ones (Jira's name wins), read-only", async () => {
    const res = await calls.fetch();
    expect(await res.json()).toMatchObject({ success: true, jira_count: 1, synced_count: 1, projects: [{ key: "AL", name: "Allofresh Logistics" }, { key: "OD", name: "Operation Downstream" }] });
  });
  it("falls back to the synced projects, with a warning, when Jira is not configured or fails", async () => {
    getJiraCreds.mockResolvedValue(null);
    const a = await (await calls.fetch()).json();
    expect(a).toMatchObject({ success: true, jira_count: 0, projects: [{ key: "OD" }] });
    expect(a.warning).toMatch(/not configured/);
    getJiraCreds.mockResolvedValue({ url: "u", email: "e", token: "t" });
    listJiraProjects.mockRejectedValue(new Error("403"));
    const b = await (await calls.fetch()).json();
    expect(b.warning).toMatch(/could not be reached/);
    expect(b.projects).toHaveLength(1);
  });
  it("a database failure is a 500", async () => {
    findProjects.mockRejectedValue(new Error("db"));
    expect((await calls.fetch()).status).toBe(500);
  });
});
