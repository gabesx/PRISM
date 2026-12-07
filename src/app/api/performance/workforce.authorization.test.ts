import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Who may call the Workforce Analysis endpoints, through the REAL capability and feature-switch code (lib/capacity/access + gate). Only the session lookup and
 * everything downstream of the gate are replaced, so a denied call can be shown to have loaded nothing, and a scenario to have written nothing.
 */
const auth = { user: null as null | { id: number; role: string; extraPermissions: string | null } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user, hasPermission: () => true }));
const flags: Record<string, boolean> = { "planning.capacity_enabled": true };
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => flags[k] ?? null, setSetting: vi.fn() }));
const down = { ctx: vi.fn(), compute: vi.fn(), scenario: vi.fn() };
vi.mock("@/lib/capacity/load", async (o) => ({
  ...(await o<typeof import("@/lib/capacity/load")>()),
  planningContext: async (u: unknown) => { down.ctx(u); return { user: u, visibleIds: null, restricted: false, people: [], cfg: {}, perf: {} }; },
}));
vi.mock("@/lib/workforce/load", () => ({
  computeWorkforce: async (...a: unknown[]) => { down.compute(...a); return { view: { individualAccess: false } }; },
  runWorkforceScenario: async (...a: unknown[]) => { down.scenario(...a); return { hypothetical: true }; },
}));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => async () => [] }) }) }));

const as = (role: string | null, extra: string[] | null = null) => { auth.user = role ? { id: 5, role, extraPermissions: extra ? JSON.stringify(extra) : null } : null; };
const Q = "start=2026-03-02&end=2026-03-13";
const get = async (qs = Q) => (await import("./workforce-analysis/route")).GET(new NextRequest(`http://localhost/api/performance/workforce-analysis?${qs}`));
const OP = { type: "add_headcount", team: "Alpha", count: 1, hoursPerDay: 8, allocationPct: 100 };
const post = async (body: unknown) => (await import("./workforce-analysis/scenario/route")).POST(new NextRequest("http://localhost/api/performance/workforce-analysis/scenario", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
const valid = { start: "2026-03-02", end: "2026-03-13", ops: [OP] };

beforeEach(() => { flags["planning.capacity_enabled"] = true; Object.values(down).forEach((f) => f.mockReset()); });

describe("GET /workforce-analysis", () => {
  it("tells the page whether this viewer may run scenarios", async () => {
    const caps = async () => ((await (await get()).json()) as { capabilities: { scenarios: boolean } }).capabilities.scenarios;
    as("manager"); expect(await caps()).toBe(true);
    as("supervisor"); expect(await caps()).toBe(false);
    as("supervisor", ["workforce_scenario"]); expect(await caps()).toBe(true);
  });
  it.each([["no session", null], ["a plain user", "user"]])("refuses %s and loads nothing", async (_n, role) => {
    as(role);
    expect((await get()).status).toBe(403);
    expect(down.ctx).not.toHaveBeenCalled();
    expect(down.compute).not.toHaveBeenCalled();
  });
  it("allows admin, manager and supervisor", async () => {
    for (const role of ["admin", "manager", "supervisor"]) { as(role); expect((await get()).status, role).toBe(200); }
  });
  it("is 404 while the capacity switch is off (and still 403 for a caller who would not be allowed)", async () => {
    flags["planning.capacity_enabled"] = false;
    as("admin");
    expect((await get()).status).toBe(404);
    expect(down.compute).not.toHaveBeenCalled();
    as("user");
    expect((await get()).status).toBe(403);
  });
  it("never caches", async () => {
    as("manager");
    expect((await get()).headers.get("cache-control")).toBe("private, no-store");
  });
  it.each([
    ["missing period", ""], ["bad date", "start=2026-02-30&end=2026-03-13"], ["end before start", "start=2026-03-13&end=2026-03-02"],
    ["over 400 days", "start=2026-01-01&end=2027-03-01"], ["bad granularity", `${Q}&granularity=day`], ["markup in a team", `${Q}&team=%3Cscript%3E`],
    ["a 101-character team", `${Q}&team=${"x".repeat(101)}`],
  ])("422 and no work for %s", async (_n, qs) => {
    as("manager");
    expect((await get(qs)).status).toBe(422);
    expect(down.compute).not.toHaveBeenCalled();
  });
  it("passes only validated, de-duplicated filters down", async () => {
    as("manager");
    await get(`${Q}&team=Alpha&team=Alpha&team=Beta&role=QA&granularity=week`);
    expect(down.compute.mock.calls[0][1]).toEqual({ start: "2026-03-02", end: "2026-03-13", teams: ["Alpha", "Beta"], roles: ["QA"], granularity: "week" });
  });
});

describe("POST /workforce-analysis/scenario", () => {
  it.each([["no session", null], ["a plain user", "user"]])("refuses %s", async (_n, role) => {
    as(role);
    expect((await post(valid)).status).toBe(403);
    expect(down.scenario).not.toHaveBeenCalled();
  });
  it("allows admins and managers, but not supervisors by default (a supervisor may run forecasts, not workforce scenarios)", async () => {
    for (const role of ["admin", "manager"]) { as(role); expect((await post(valid)).status, role).toBe(200); }
    as("supervisor");
    expect((await post(valid)).status).toBe(403);
    expect(down.scenario).toHaveBeenCalledTimes(2);
  });
  it("an authorised planning lead (per-user grant workforce_scenario) may run scenarios, and the grant alone is not enough without capacity access", async () => {
    as("supervisor", ["workforce_scenario"]);
    expect((await post(valid)).status).toBe(200);
    as("user", ["access_performance", "workforce_scenario"]); // no capacity.view_squad: refused at the gate
    expect((await post(valid)).status).toBe(403);
    as("user", ["workforce_scenario"]); // no access_performance
    expect((await post(valid)).status).toBe(403);
  });
  it("holding forecast.run is not enough", async () => {
    const { can } = await import("@/lib/capacity/access");
    expect(can({ role: "supervisor", extraPermissions: null }, "forecast.run")).toBe(true);
    expect(can({ role: "supervisor", extraPermissions: null }, "workforce.scenario")).toBe(false);
    as("user", ["access_performance", "capacity_view_squad", "forecast_run"]);
    expect((await post(valid)).status).toBe(403);
    expect(down.scenario).not.toHaveBeenCalled();
  });
  it("moving a named person also needs individual access: a lead with only the scenario grant is refused; with both, or as a manager, allowed", async () => {
    const move = { ...valid, ops: [{ type: "move_person", jiraUserId: 1, fromTeam: "A", toTeam: "B", pct: 50 }] };
    as("supervisor", ["workforce_scenario"]);
    expect((await post(move)).status).toBe(403);
    expect(down.scenario).not.toHaveBeenCalled();
    as("supervisor", ["workforce_scenario", "capacity_view_individual"]);
    expect((await post(move)).status).toBe(200);
    as("manager");
    expect((await post(move)).status).toBe(200);
  });
  it("is 404 while the capacity switch is off", async () => {
    flags["planning.capacity_enabled"] = false;
    as("admin");
    expect((await post(valid)).status).toBe(404);
  });
  it.each([
    ["not JSON", "{nope"], ["an array body", []], ["no ops", { ...valid, ops: [] }], ["13 ops", { ...valid, ops: Array.from({ length: 13 }, () => OP) }],
    ["a bad change", { ...valid, ops: [{ ...OP, count: 99 }] }], ["a bad period", { ...valid, end: "2026-03-01" }],
  ])("422 and no calculation for %s", async (_n, body) => {
    as("manager");
    expect((await post(body)).status).toBe(422);
    expect(down.scenario).not.toHaveBeenCalled();
  });
});
