import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Who may call the Phase 4 endpoints, through the REAL capability and feature-switch code (lib/capacity/access + gate). Only the session lookup and
 * everything downstream of the gate are replaced, so a denied call can be shown to have loaded and written nothing.
 */
const auth = { user: null as null | { id: number; role: string; extraPermissions: string | null } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user, hasPermission: () => true }));
const flags: Record<string, boolean> = { "planning.capacity_enabled": true, "planning.forecast_enabled": true, "planning.risks_enabled": true };
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => flags[k] ?? null, setSetting: vi.fn() }));
const downstream = { ctx: vi.fn(), any: vi.fn() };
const ctx = { visibleIds: null, restricted: false, people: [], cfg: {}, perf: {} };
vi.mock("@/lib/capacity/load", async (o) => ({
  ...(await o<typeof import("@/lib/capacity/load")>()),
  planningContext: async (u: unknown) => { downstream.ctx(u); return { ...ctx, user: u }; },
  listSquads: async () => ["Alpha"], loadSquadCapacity: async () => ({}), loadCapacityHeatmap: async () => ({}), saveSnapshot: async () => ({ id: 1, created: true }), listSnapshots: async () => [],
}));
vi.mock("@/lib/capacity/store", async (o) => ({
  ...(await o<typeof import("@/lib/capacity/store")>()),
  createMembership: async () => { downstream.any("write"); return {}; }, createSchedule: async () => ({}), createAdjustment: async () => ({}), upsertHoliday: async () => ({}),
  updateMembership: async () => ({}), updateSchedule: async () => ({}), updateAdjustment: async () => ({}), deleteMembership: async () => { downstream.any("write"); }, deleteSchedule: async () => {}, deleteAdjustment: async () => {}, deleteHoliday: async () => {},
  listPlanningAudit: async () => [],
}));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => async () => [] }) }) }));
vi.mock("@/lib/performance/sprintAnalytics/load", () => ({ scopeFor: async () => ({ allowed: null }), loadSprintList: async () => [] }));
vi.mock("@/lib/forecast/run", async (o) => ({ ...(await o<typeof import("@/lib/forecast/run")>()), forecastSquad: async () => ({}), saveScenario: async () => ({ id: 1 }), searchPeople: async () => [], listScenarios: async () => [], deleteScenario: async () => {} }));
vi.mock("@/lib/workload/distributionLoad", () => ({ loadDistribution: async () => ({}), loadDrilldown: async () => ({ rows: [], total: 0 }) }));
vi.mock("@/lib/risks/store", async (o) => ({
  ...(await o<typeof import("@/lib/risks/store")>()),
  listRisks: async () => [], riskDistribution: async () => [], riskHistory: async () => [], persistFindings: async () => ({ raised: 0, updated: 0, resolved: 0, unchanged: 0 }),
  acknowledgeRisk: async () => ({}), dismissRisk: async () => ({}), resolveRisk: async () => ({}), reopenRisk: async () => ({}),
}));
vi.mock("@/lib/risks/run", async (o) => ({ ...(await o<typeof import("@/lib/risks/run")>()), evaluateSquads: async () => [], loadRiskConfig: async () => (await import("@/lib/risks/engine")).defaultRiskConfig(), saveRiskConfig: async () => ({ ok: true, config: {} }) }));

type Call = { name: string; flag: string; load: () => Promise<object>; method: string; url: string; body?: unknown; roles: string[] };
const ALL3 = ["admin", "manager", "supervisor"], PLAN = ["admin", "manager"];
const calls: Call[] = [
  { name: "capacity overview", flag: "capacity", load: () => import("./capacity/route"), method: "GET", url: "capacity?squad=Alpha&start=2026-03-02&end=2026-03-13", roles: ALL3 },
  { name: "capacity heatmap (weekly)", flag: "capacity", load: () => import("./capacity/weekly/route"), method: "GET", url: "capacity/weekly?squad=Alpha&start=2026-03-02&weeks=4", roles: ALL3 },
  { name: "capacity periods", flag: "capacity", load: () => import("./capacity/periods/route"), method: "GET", url: "capacity/periods", roles: ALL3 },
  { name: "capacity audit", flag: "capacity", load: () => import("./capacity/audit/route"), method: "GET", url: "capacity/audit", roles: ALL3 },
  { name: "capacity snapshots list", flag: "capacity", load: () => import("./capacity/snapshots/route"), method: "GET", url: "capacity/snapshots?squad=Alpha", roles: ALL3 },
  { name: "capacity snapshots save", flag: "capacity", load: () => import("./capacity/snapshots/route"), method: "POST", url: "capacity/snapshots", body: { squad: "Alpha", start: "2026-03-02", end: "2026-03-13" }, roles: PLAN },
  { name: "person records read", flag: "capacity", load: () => import("./capacity/records/route"), method: "GET", url: "capacity/records?jiraUserId=1", roles: PLAN },
  { name: "records create", flag: "capacity", load: () => import("./capacity/records/route"), method: "POST", url: "capacity/records", body: { type: "membership", jiraUserId: 1, squad: "Alpha", allocationPct: 50, validFrom: "2026-03-09" }, roles: PLAN },
  { name: "records delete", flag: "capacity", load: () => import("./capacity/records/route"), method: "DELETE", url: "capacity/records?type=membership&id=1", roles: PLAN },
  { name: "workload distribution", flag: "capacity", load: () => import("./workload/distribution/route"), method: "GET", url: "workload/distribution", roles: ALL3 },
  { name: "workload drilldown", flag: "capacity", load: () => import("./workload/distribution/drilldown/route"), method: "GET", url: "workload/distribution/drilldown?dimension=wip", roles: ALL3 },
  { name: "forecast options", flag: "forecast", load: () => import("./forecast/route"), method: "GET", url: "forecast", roles: ALL3 },
  { name: "forecast run", flag: "forecast", load: () => import("./forecast/route"), method: "POST", url: "forecast", body: { squad: "Alpha", start: "2026-03-02", end: "2026-03-13", demandPoints: 10 }, roles: ALL3 },
  { name: "scenarios list", flag: "forecast", load: () => import("./forecast/scenarios/route"), method: "GET", url: "forecast/scenarios?squad=Alpha", roles: ALL3 },
  { name: "forecast people search", flag: "forecast", load: () => import("./forecast/people/route"), method: "GET", url: "forecast/people?q=an&squad=Alpha", roles: ALL3 },
  { name: "scenarios save", flag: "forecast", load: () => import("./forecast/scenarios/route"), method: "POST", url: "forecast/scenarios", body: { squad: "Alpha", name: "x", ops: [] }, roles: PLAN },
  { name: "risks list", flag: "risks", load: () => import("./risks/route"), method: "GET", url: "risks", roles: ALL3 },
  { name: "risk change", flag: "risks", load: () => import("./risks/route"), method: "PATCH", url: "risks", body: { action: "acknowledge", id: 1, version: 1 }, roles: PLAN },
  { name: "risk evaluate (preview)", flag: "risks", load: () => import("./risks/evaluate/route"), method: "POST", url: "risks/evaluate", body: {}, roles: ALL3 },
  { name: "risk history", flag: "risks", load: () => import("./risks/history/route"), method: "GET", url: "risks/history?id=1", roles: ALL3 },
];

const FLAG_KEY: Record<string, string> = { capacity: "planning.capacity_enabled", forecast: "planning.forecast_enabled", risks: "planning.risks_enabled" };
const invoke = async (c: Call) => {
  const mod = await c.load();
  return (mod as Record<string, (r: NextRequest) => Promise<Response>>)[c.method](new NextRequest(`http://localhost/api/performance/${c.url}`, { method: c.method, ...(c.body ? { body: JSON.stringify(c.body), headers: { "content-type": "application/json" } } : {}) }));
};
const as = (role: string | null, extra: string[] | null = null) => { auth.user = role ? { id: 5, role, extraPermissions: extra ? JSON.stringify(extra) : null } : null; };

beforeEach(() => {
  Object.keys(flags).forEach((k) => (flags[k] = true));
  downstream.ctx.mockReset(); downstream.any.mockReset();
});

describe.each(calls)("$name", (c) => {
  it.each([["no session", null], ["a plain user", "user"]])("refuses %s and loads nothing", async (_n, role) => {
    as(role);
    const res = await invoke(c);
    expect(res.status).toBe(403);
    expect(downstream.ctx).not.toHaveBeenCalled();
    expect(downstream.any).not.toHaveBeenCalled();
  });
  it("allows exactly the documented roles", async () => {
    for (const role of ["admin", "manager", "supervisor"]) {
      as(role);
      const res = await invoke(c);
      if (c.roles.includes(role)) expect(res.status, `${role} allowed`).not.toBe(403);
      else { expect(res.status, `${role} refused`).toBe(403); expect(downstream.ctx).not.toHaveBeenCalledWith(expect.objectContaining({ role })); }
      downstream.ctx.mockReset();
    }
  });
  it("answers 404 and reads nothing while its feature switch is off, only for callers who would be allowed", async () => {
    flags[FLAG_KEY[c.flag]] = false;
    as("admin");
    const res = await invoke(c);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { message: string }).message).toMatch(/switched off/);
    expect(downstream.ctx).not.toHaveBeenCalled();
    as("user");
    expect((await invoke(c)).status).toBe(403); // an unauthorised caller cannot learn whether the switch is on
  });
});

describe("specific rules", () => {
  it("a supervisor cannot persist a risk evaluation even though they may preview", async () => {
    as("supervisor");
    const mod = await import("./risks/evaluate/route");
    const res = await mod.POST(new NextRequest("http://localhost/api/performance/risks/evaluate", { method: "POST", body: JSON.stringify({ persist: true }) }));
    expect(res.status).toBe(403);
  });
  it("an extra grant lets a supervisor edit planning records, and only that", async () => {
    as("supervisor", ["capacity_edit"]);
    const w = calls.find((c) => c.name === "records create")!;
    expect((await invoke(w)).status).not.toBe(403);
    expect((await invoke(calls.find((c) => c.name === "person records read")!)).status).toBe(403);
  });
  it("responses are never cacheable", async () => {
    as("admin");
    const res = await invoke(calls[0]);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
  it("rejects a malformed body without touching the store", async () => {
    as("admin");
    const mod = await import("./capacity/records/route");
    const res = await mod.POST(new NextRequest("http://localhost/api/performance/capacity/records", { method: "POST", body: "{not json" }));
    expect(res.status).toBe(400);
    expect(downstream.any).not.toHaveBeenCalled();
  });
});
