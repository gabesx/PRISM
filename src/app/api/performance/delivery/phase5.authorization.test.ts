import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Who may call the Phase 5 endpoints, through the REAL capability and feature-switch code (lib/delivery/access + gate). Only the session lookup, the
 * database and the viewer-context loaders are replaced. "Passed the gate" is observed as the context loader having been called; a denied call must be
 * shown to have loaded nothing. A route that throws after the gate (because the database is a stub) still counts as having passed it.
 */
const auth = { user: null as null | { id: number; role: string; extraPermissions: string | null } };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user, hasPermission: () => true }));
const flags: Record<string, boolean> = { "delivery.metrics_enabled": true, "delivery.reliability_enabled": true, "delivery.ingestion_enabled": true };
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => flags[k] ?? null, setSetting: vi.fn() }));
const downstream = { ctx: vi.fn() };
vi.mock("@/lib/capacity/load", async (o) => ({
  ...(await o<typeof import("@/lib/capacity/load")>()),
  planningContext: async (u: unknown) => { downstream.ctx(u); return { user: u, visibleIds: null, restricted: false, people: [], cfg: {}, perf: {} }; },
}));
vi.mock("@/lib/delivery/scope", async (o) => ({ ...(await o<typeof import("@/lib/delivery/scope")>()), deliveryScope: async () => ({ restricted: false, repositoryIds: null, squads: null, visibleAuthors: null }) }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => async () => [] }) }) }));

type Call = { name: string; flag: "metrics" | "reliability" | "ingestion"; load: () => Promise<object>; method: string; url: string; body?: unknown; roles: string[] };
const ALL3 = ["admin", "manager", "supervisor"], EVIDENCE = ["admin", "manager"], ADMIN = ["admin"];
const P = "delivery";
const RANGE = "from=2026-03-01&to=2026-03-31";
const calls: Call[] = [
  { name: "overview", flag: "metrics", load: () => import("./overview/route"), method: "GET", url: `overview?${RANGE}`, roles: ALL3 },
  { name: "dora summary", flag: "metrics", load: () => import("./dora/route"), method: "GET", url: `dora?${RANGE}`, roles: ALL3 },
  { name: "dora drilldown", flag: "metrics", load: () => import("./dora/drilldown/route"), method: "GET", url: `dora/drilldown?${RANGE}&kind=deployments`, roles: EVIDENCE },
  { name: "pr flow summary", flag: "metrics", load: () => import("./prs/route"), method: "GET", url: `prs?${RANGE}`, roles: ALL3 },
  { name: "pr flow drilldown", flag: "metrics", load: () => import("./prs/drilldown/route"), method: "GET", url: `prs/drilldown?${RANGE}&kind=open`, roles: EVIDENCE },
  { name: "ci summary", flag: "metrics", load: () => import("./ci/route"), method: "GET", url: `ci?${RANGE}`, roles: ALL3 },
  { name: "ci drilldown", flag: "metrics", load: () => import("./ci/drilldown/route"), method: "GET", url: `ci/drilldown?${RANGE}&kind=failures`, roles: EVIDENCE },
  { name: "sources", flag: "metrics", load: () => import("./sources/route"), method: "GET", url: "sources", roles: ALL3 },
  { name: "mappings read", flag: "metrics", load: () => import("./sources/mappings/route"), method: "GET", url: "sources/mappings?repositoryId=1", roles: ALL3 },
  { name: "mappings create", flag: "metrics", load: () => import("./sources/mappings/route"), method: "POST", url: "sources/mappings", body: { repositoryId: 1, squad: "Alpha", effectiveFrom: "2026-03-01" }, roles: ADMIN },
  { name: "mappings end", flag: "metrics", load: () => import("./sources/mappings/route"), method: "PATCH", url: "sources/mappings", body: { id: 1 }, roles: ADMIN },
  { name: "mappings delete", flag: "metrics", load: () => import("./sources/mappings/route"), method: "DELETE", url: "sources/mappings?id=1", roles: ADMIN },
  { name: "environments read", flag: "metrics", load: () => import("./sources/environments/route"), method: "GET", url: "sources/environments", roles: ALL3 },
  { name: "environments save", flag: "metrics", load: () => import("./sources/environments/route"), method: "PUT", url: "sources/environments", body: { production: ["prod"], nonProduction: [] }, roles: ADMIN },
  { name: "incidents list", flag: "metrics", load: () => import("./incidents/route"), method: "GET", url: "incidents", roles: ALL3 },
  { name: "incident link create", flag: "metrics", load: () => import("./incidents/link/route"), method: "POST", url: "incidents/link", body: { incidentId: 1, deploymentId: 1, evidence: "explicit_link", note: "Deploy log shows the cause" }, roles: ADMIN },
  { name: "incident link delete", flag: "metrics", load: () => import("./incidents/link/route"), method: "DELETE", url: "incidents/link?incidentId=1&deploymentId=1", roles: ADMIN },
  { name: "ingestion runs", flag: "ingestion", load: () => import("./ingest/route"), method: "GET", url: "ingest", roles: ADMIN },
  { name: "ingestion start", flag: "ingestion", load: () => import("./ingest/route"), method: "POST", url: "ingest", body: { dataset: "pull_requests", repositoryId: 1, from: "2026-03-01", to: "2026-03-10", mode: "dry_run" }, roles: ADMIN },
  { name: "ingestion control", flag: "ingestion", load: () => import("./ingest/route"), method: "PATCH", url: "ingest", body: { id: 1, action: "pause" }, roles: ADMIN },
  { name: "reliability overview", flag: "reliability", load: () => import("./reliability/route"), method: "GET", url: `reliability?${RANGE}`, roles: ALL3 },
  { name: "reliability risk change", flag: "reliability", load: () => import("./reliability/route"), method: "PATCH", url: "reliability", body: { action: "acknowledge", id: 1, version: 1 }, roles: EVIDENCE },
  { name: "reliability flow drilldown", flag: "reliability", load: () => import("./reliability/flow/drilldown/route"), method: "GET", url: `reliability/flow/drilldown?${RANGE}`, roles: EVIDENCE },
  { name: "reliability evaluate (preview)", flag: "reliability", load: () => import("./reliability/evaluate/route"), method: "POST", url: "reliability/evaluate", body: {}, roles: ALL3 },
  { name: "reliability rules read", flag: "reliability", load: () => import("./reliability/rules/route"), method: "GET", url: "reliability/rules", roles: ALL3 },
  { name: "reliability rules save", flag: "reliability", load: () => import("./reliability/rules/route"), method: "PUT", url: "reliability/rules", body: { rules: {} }, roles: ADMIN },
  { name: "reliability risk history", flag: "reliability", load: () => import("./reliability/history/route"), method: "GET", url: "reliability/history?id=1", roles: EVIDENCE },
];

const FLAG_KEY: Record<string, string> = { metrics: "delivery.metrics_enabled", reliability: "delivery.reliability_enabled", ingestion: "delivery.ingestion_enabled" };
const invoke = async (c: Call): Promise<number> => {
  const mod = await c.load();
  try {
    const res = await (mod as Record<string, (r: NextRequest) => Promise<Response>>)[c.method](new NextRequest(`http://localhost/api/performance/${P}/${c.url}`, { method: c.method, ...(c.body ? { body: JSON.stringify(c.body), headers: { "content-type": "application/json" } } : {}) }));
    return res.status;
  } catch {
    return 599; // threw after the gate (stub database): the gate itself was passed
  }
};
const as = (role: string | null, extra: string[] | null = null) => { auth.user = role ? { id: 5, role, extraPermissions: extra ? JSON.stringify(extra) : null } : null; };

beforeEach(() => {
  Object.keys(flags).forEach((k) => (flags[k] = true));
  downstream.ctx.mockReset();
});

describe.each(calls)("$name", (c) => {
  it.each([["no session", null], ["a plain user", "user"]])("refuses %s with 403 and loads nothing", async (_n, role) => {
    as(role);
    expect(await invoke(c)).toBe(403);
    expect(downstream.ctx).not.toHaveBeenCalled();
  });
  it("allows exactly the documented roles", async () => {
    for (const role of ["admin", "manager", "supervisor"]) {
      as(role);
      const status = await invoke(c);
      if (c.roles.includes(role)) { expect(status, `${role} allowed`).not.toBe(403); expect(downstream.ctx, `${role} reached the loader`).toHaveBeenCalled(); }
      else { expect(status, `${role} refused`).toBe(403); expect(downstream.ctx).not.toHaveBeenCalled(); }
      downstream.ctx.mockReset();
    }
  });
  it("answers 404 and loads nothing while its switch is off, only for callers who would be allowed", async () => {
    flags[FLAG_KEY[c.flag]] = false;
    as("admin");
    expect(await invoke(c)).toBe(404);
    expect(downstream.ctx).not.toHaveBeenCalled();
    as("user");
    expect(await invoke(c)).toBe(403); // an unauthorised caller cannot learn whether the switch is on
  });
});

describe("specific rules", () => {
  it("one switch does not open another feature", async () => {
    flags["delivery.metrics_enabled"] = false;
    as("admin");
    expect(await invoke(calls.find((c) => c.name === "ingestion runs")!)).not.toBe(404);
  });
  it("a supervisor cannot persist a reliability evaluation even though they may preview", async () => {
    as("supervisor");
    const mod = (await import("./reliability/evaluate/route")) as { POST: (r: NextRequest) => Promise<Response> };
    const res = await mod.POST(new NextRequest("http://localhost/api/performance/delivery/reliability/evaluate", { method: "POST", body: JSON.stringify({ persist: true }), headers: { "content-type": "application/json" } }));
    expect(res.status).toBe(403);
  });
  it("the ingestion switch is separate from the metrics switch", async () => {
    flags["delivery.ingestion_enabled"] = false;
    as("admin");
    expect(await invoke(calls.find((c) => c.name === "dora summary")!)).not.toBe(404);
    expect(await invoke(calls.find((c) => c.name === "ingestion start")!)).toBe(404);
  });
  it("an extra grant lets a supervisor configure, and only that", async () => {
    as("supervisor", ["delivery_configure"]);
    expect(await invoke(calls.find((c) => c.name === "mappings create")!)).not.toBe(403);
    expect(await invoke(calls.find((c) => c.name === "ingestion start")!)).toBe(403);
    expect(await invoke(calls.find((c) => c.name === "dora drilldown")!)).toBe(403);
  });
  it("responses are never cacheable", async () => {
    as("admin");
    const mod = (await import("./sources/route")) as { GET: (r: NextRequest) => Promise<Response> };
    const res = await mod.GET(new NextRequest("http://localhost/api/performance/delivery/sources"));
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });
});
