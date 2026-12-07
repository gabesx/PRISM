import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Who may call the Phase 6 endpoints, through the REAL capability and feature-switch code (lib/quality/access + gate). Only the session lookup, the
 * database and the viewer-scope loader are replaced. "Passed the gate" is observed as the scope loader having been called; a denied call must be shown
 * to have loaded nothing. A route that throws after the gate (the database is a stub) still counts as having passed it.
 */
const auth = { user: null as null | { id: number; role: string; extraPermissions: string | null } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user, hasPermission: () => true }));
const flags: Record<string, boolean> = { "quality.metrics_enabled": true, "quality.release_enabled": true, "quality.ingestion_enabled": true };
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => flags[k] ?? null, setSetting: vi.fn() }));
const downstream = { scope: vi.fn() };
vi.mock("@/lib/quality/scope", async (o) => ({
  ...(await o<typeof import("@/lib/quality/scope")>()),
  qualityScope: async (u: unknown) => { downstream.scope(u); return { jira: { allowed: null, squads: [] }, restricted: false, reportsVisible: true }; },
}));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => async () => [] }) }) }));

type Call = { name: string; flag: "metrics" | "release" | "ingestion"; load: () => Promise<object>; method: string; url: string; body?: unknown; roles: string[] };
const ALL3 = ["admin", "manager", "supervisor"], MGR = ["admin", "manager"], ADMIN = ["admin"];
const RANGE = "from=2026-03-01&to=2026-03-31";
const calls: Call[] = [
  { name: "overview", flag: "metrics", load: () => import("./overview/route"), method: "GET", url: `overview?${RANGE}`, roles: ALL3 },
  { name: "coverage summary", flag: "metrics", load: () => import("./coverage/route"), method: "GET", url: `coverage?${RANGE}`, roles: ALL3 },
  { name: "coverage TCMS section", flag: "metrics", load: () => import("./coverage/tcms/route"), method: "GET", url: `coverage/tcms?${RANGE}`, roles: ALL3 },
  { name: "coverage drilldown", flag: "metrics", load: () => import("./coverage/drilldown/route"), method: "GET", url: `coverage/drilldown?${RANGE}&kind=requirements`, roles: MGR },
  { name: "coverage TCMS drilldown", flag: "metrics", load: () => import("./coverage/drilldown/route"), method: "GET", url: `coverage/drilldown?${RANGE}&kind=tcms-requirements`, roles: MGR },
  { name: "coverage snapshot save", flag: "metrics", load: () => import("./coverage/snapshots/route"), method: "POST", url: "coverage/snapshots", body: { project: "ABC" }, roles: MGR },
  { name: "defects summary", flag: "metrics", load: () => import("./defects/route"), method: "GET", url: `defects?${RANGE}`, roles: ALL3 },
  { name: "defects drilldown", flag: "metrics", load: () => import("./defects/drilldown/route"), method: "GET", url: `defects/drilldown?${RANGE}&kind=list`, roles: MGR },
  { name: "defect classification history", flag: "metrics", load: () => import("./defects/history/route"), method: "GET", url: "defects/history?defectKey=ABC-1", roles: MGR },
  { name: "defect classify", flag: "metrics", load: () => import("./defects/classify/route"), method: "POST", url: "defects/classify", body: { defectKey: "ABC-1", stage: "pre_release", productionImpact: "none", basis: "Found in regression before release" }, roles: MGR },
  { name: "sources", flag: "metrics", load: () => import("./sources/route"), method: "GET", url: "sources", roles: ALL3 },
  { name: "mapping create", flag: "metrics", load: () => import("./sources/mappings/route"), method: "POST", url: "sources/mappings", body: { kind: "defect_type", value: "Bug" }, roles: ADMIN },
  { name: "mapping delete", flag: "metrics", load: () => import("./sources/mappings/route"), method: "DELETE", url: "sources/mappings", body: { kind: "defect_type", value: "Bug" }, roles: ADMIN },
  { name: "evidence runs", flag: "ingestion", load: () => import("./ingest/route"), method: "GET", url: "ingest", roles: ADMIN },
  { name: "evidence derivation start", flag: "ingestion", load: () => import("./ingest/route"), method: "POST", url: "ingest", body: { dataset: "evidence_refs", mode: "dry_run" }, roles: ADMIN },
  { name: "evidence derivation control", flag: "ingestion", load: () => import("./ingest/route"), method: "PATCH", url: "ingest", body: { id: 1, action: "pause" }, roles: ADMIN },
  { name: "release quality", flag: "release", load: () => import("./release/route"), method: "GET", url: "release?release=1", roles: ALL3 },
  { name: "release risk change", flag: "release", load: () => import("./release/route"), method: "PATCH", url: "release", body: { action: "acknowledge", id: 1, version: 1 }, roles: MGR },
  { name: "release history", flag: "release", load: () => import("./release/history/route"), method: "GET", url: "release/history?release=1", roles: MGR },
  { name: "release evaluate (preview)", flag: "release", load: () => import("./release/evaluate/route"), method: "POST", url: "release/evaluate", body: {}, roles: ALL3 },
  { name: "release rules read", flag: "release", load: () => import("./release/rules/route"), method: "GET", url: "release/rules", roles: ALL3 },
  { name: "release rules save", flag: "release", load: () => import("./release/rules/route"), method: "PUT", url: "release/rules", body: { rules: {} }, roles: ADMIN },
  { name: "release snapshots list", flag: "release", load: () => import("./release/snapshots/route"), method: "GET", url: "release/snapshots?release=1", roles: ALL3 },
  { name: "release snapshot save", flag: "release", load: () => import("./release/snapshots/route"), method: "POST", url: "release/snapshots", body: { release: 1 }, roles: MGR },
];

const FLAG_KEY: Record<string, string> = { metrics: "quality.metrics_enabled", release: "quality.release_enabled", ingestion: "quality.ingestion_enabled" };
const invoke = async (c: Call): Promise<number> => {
  const mod = await c.load();
  try {
    const res = await (mod as Record<string, (r: NextRequest) => Promise<Response>>)[c.method](new NextRequest(`http://localhost/api/performance/quality/${c.url}`, { method: c.method, ...(c.body ? { body: JSON.stringify(c.body), headers: { "content-type": "application/json" } } : {}) }));
    return res.status;
  } catch {
    return 599; // threw after the gate (stub database): the gate itself was passed
  }
};
const as = (role: string | null, extra: string[] | null = null) => { auth.user = role ? { id: 5, role, extraPermissions: extra ? JSON.stringify(extra) : null } : null; };

beforeEach(() => {
  Object.keys(flags).forEach((k) => (flags[k] = true));
  downstream.scope.mockReset();
});

describe.each(calls)("$name", (c) => {
  it.each([["no session", null], ["a plain user", "user"]])("refuses %s with 403 and loads nothing", async (_n, role) => {
    as(role);
    expect(await invoke(c)).toBe(403);
    expect(downstream.scope).not.toHaveBeenCalled();
  });
  it("allows exactly the documented roles", async () => {
    for (const role of ["admin", "manager", "supervisor"]) {
      as(role);
      const status = await invoke(c);
      if (c.roles.includes(role)) { expect(status, `${role} allowed`).not.toBe(403); expect(downstream.scope, `${role} reached the loader`).toHaveBeenCalled(); }
      else { expect(status, `${role} refused`).toBe(403); expect(downstream.scope).not.toHaveBeenCalled(); }
      downstream.scope.mockReset();
    }
  });
  it("answers 404 and loads nothing while its switch is off, only for callers who would be allowed", async () => {
    flags[FLAG_KEY[c.flag]] = false;
    as("admin");
    expect(await invoke(c)).toBe(404);
    expect(downstream.scope).not.toHaveBeenCalled();
    as("user");
    expect(await invoke(c)).toBe(403); // an unauthorised caller cannot learn whether the switch is on
  });
});

describe("specific rules", () => {
  it("the three switches are independent", async () => {
    flags["quality.metrics_enabled"] = false;
    as("admin");
    expect(await invoke(calls.find((c) => c.name === "release quality")!)).not.toBe(404);
    expect(await invoke(calls.find((c) => c.name === "evidence runs")!)).not.toBe(404);
    flags["quality.metrics_enabled"] = true; flags["quality.ingestion_enabled"] = false;
    expect(await invoke(calls.find((c) => c.name === "coverage summary")!)).not.toBe(404);
    expect(await invoke(calls.find((c) => c.name === "evidence derivation start")!)).toBe(404);
  });
  it("a supervisor cannot persist a release evaluation even though they may preview", async () => {
    as("supervisor");
    const mod = (await import("./release/evaluate/route")) as { POST: (r: NextRequest) => Promise<Response> };
    const res = await mod.POST(new NextRequest("http://localhost/api/performance/quality/release/evaluate", { method: "POST", body: JSON.stringify({ persist: true }), headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(403);
  });
  it("an extra grant lets a supervisor classify, and only that", async () => {
    as("supervisor", ["quality_classify"]);
    expect(await invoke(calls.find((c) => c.name === "defect classify")!)).not.toBe(403);
    expect(await invoke(calls.find((c) => c.name === "mapping create")!)).toBe(403);
    expect(await invoke(calls.find((c) => c.name === "defects drilldown")!)).toBe(403);
  });
  it("responses are never cacheable", async () => {
    as("admin");
    const mod = (await import("./sources/route")) as { GET: (r: NextRequest) => Promise<Response> };
    const res = await mod.GET(new NextRequest("http://localhost/api/performance/quality/sources"));
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});
