import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { CoverageInput, ReqInput } from "@/lib/quality/testcoverage/engine";
import { buildEvidence, type LoadResult } from "@/lib/quality/testcoverage/tcmsEvidence";

/**
 * TCMS data is not viewer-specific, so the guarantee lives in how it is joined: it may only ever be matched to requirements the viewer's scope loaded, and the
 * TCMS-wide figures are for unrestricted viewers only. The gate, the capability check and the engine are real; the session, the scope, the Jira-side
 * loader and the TCMS loader are controlled here.
 */
const auth = { user: { id: 5, role: "manager", extraPermissions: null } as { id: number; role: string; extraPermissions: string | null } | null };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user, hasPermission: () => true }));
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => (k === "quality.metrics_enabled" ? true : null), setSetting: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: new Proxy({}, { get: () => new Proxy({}, { get: () => async () => [] }) }) }));

const scoped = { restricted: false, visibleKeys: ["OD-1", "OD-2", "OD-3", "DA-1"] };
vi.mock("@/lib/quality/scope", () => ({ qualityScope: async () => ({ jira: { allowed: scoped.restricted ? [1] : null, squads: [] }, restricted: scoped.restricted, reportsVisible: !scoped.restricted }) }));

const req = (key: string): ReqInput => ({ key, summary: `summary of ${key}`, projectKey: key.split("-")[0], issueType: "Story", status: "To Do", assigneeId: 1, assigneeName: "A", squad: "Alpha", deleted: false, delivery: "not_done", fixVersions: [] });
const done = { status: "complete" as const, lastSuccessAt: new Date("2026-11-23T06:00:00Z") };
vi.mock("@/lib/quality/testcoverage/load", async (orig) => ({
  ...(await orig<typeof import("@/lib/quality/testcoverage/load")>()),
  loadOptions: async () => ({ projects: ["OD", "DA"], squads: [], releases: [] }),
  loadCoverageInput: async (): Promise<{ input: CoverageInput; release: null }> => ({
    release: null,
    input: { asOf: new Date("2026-11-23T12:00:00Z"), requirementGap: null, defectLinkGap: null, release: null, requirements: scoped.visibleKeys.map(req), refs: [], links: done, executions: done, snapshots: { restricted: scoped.restricted, reportLinked: false, rows: [] }, defectLinks: [], confirmedEscapes: null, truncated: false, canSeeIndividuals: true, trend: { restricted: scoped.restricted, points: [] } },
  }),
}));

const evidence = { result: null as LoadResult | null, calls: [] as unknown[] };
vi.mock("@/lib/integrations/tcms/evidence", () => ({ loadTcmsEvidence: async (o: unknown) => { evidence.calls.push(o); return evidence.result; } }));

// TCMS knows cases for OD-1 (passed), OD-2 (failed), OD-9 (not visible to a restricted viewer), and DA is not a TCMS project.
const snapshot = buildEvidence({
  cases: [{ id: 1, jiraKey: "OD-1", labels: null }, { id: 2, jiraKey: "OD-2", labels: null }, { id: 3, jiraKey: "OD-9", labels: null }, { id: 4, jiraKey: null, labels: null }],
  runList: [{ id: 10, status: "completed" }],
  details: [{ id: 10, status: "completed", completedAt: "2026-11-01T00:00:00Z", cases: [{ testCaseId: 1, status: "passed" }, { testCaseId: 2, status: "failed" }, { testCaseId: 3, status: "passed" }] }],
  unreadable: 0, now: new Date("2026-11-23T10:00:00Z"),
});
const fresh = { fetchedAt: "2026-11-23T10:00:00.000Z", ageSeconds: 12, source: "cache" as const, stale: false, cacheStore: "memory" as const, failure: null };

const section = await import("./route");
const drill = await import("../drilldown/route");
const get = (mod: { GET: (r: NextRequest) => Promise<Response> }, path: string) => mod.GET(new NextRequest(`http://localhost/api/performance/quality/coverage/${path}`));
type Json = { rows: { key: string }[]; total: number; unavailable: string | null; tcms: { requirements: Record<string, unknown> | null; progress: Record<string, unknown> | null; availability: { state: string; reason: string | null; code: string | null; canRefresh: boolean; partial: string[]; freshness: { ageSeconds: number; source: string } } } };
const body = async (r: Response) => (await r.json()) as Json;

beforeEach(() => {
  auth.user = { id: 5, role: "manager", extraPermissions: null };
  scoped.restricted = false; scoped.visibleKeys = ["OD-1", "OD-2", "OD-3", "DA-1"];
  evidence.result = { ok: true, snapshot, freshness: fresh }; evidence.calls = [];
});

describe("the TCMS section", () => {
  it("matches TCMS to the visible requirements only, and measures only projects TCMS names", async () => {
    const b = await body(await get(section, "tcms"));
    expect(b.tcms.requirements).toMatchObject({ state: "ok", inReach: 3, outOfReach: 1, tcmsProjects: ["OD"], withCase: 2, executed: 2 });
    expect(b.tcms.requirements?.outcomes).toEqual({ no_case: 1, not_executed: 0, partly_passed: 0, failed: 1, passed: 1 });
    expect(b.tcms.progress).toMatchObject({ state: "ok", cases: 4 });
    expect(b.tcms.availability).toMatchObject({ state: "ok", canRefresh: true });
    expect(b.tcms.availability.freshness.ageSeconds).toBe(12);
  });

  it("a restricted viewer gets figures for their requirements only, and nothing about TCMS as a whole", async () => {
    scoped.restricted = true; scoped.visibleKeys = ["OD-1"];
    auth.user = { id: 6, role: "supervisor", extraPermissions: null };
    const res = await get(section, "tcms");
    const b = await body(res);
    expect(b.tcms.requirements).toMatchObject({ inReach: 1, withCase: 1, outOfReach: 0 });
    expect(b.tcms.progress).toMatchObject({ state: "restricted", cases: null, latest: null, runs: null });
    const text = JSON.stringify(b);
    expect(text).not.toContain("OD-2"); // visible to someone else, not to this viewer
    expect(text).not.toContain("OD-9");
    scoped.visibleKeys = ["DA-1"]; // a viewer who sees only a project TCMS does not cover learns nothing about which projects it does
    const other = JSON.stringify(await body(await get(section, "tcms")));
    expect(other).not.toMatch(/"OD"|OD-/);
    expect(text).not.toMatch(/"failed":\s*[1-9]/); // OD-2's failure is not this viewer's data
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("incomplete-data notices tell a restricted viewer that figures may be incomplete, never how big TCMS is", async () => {
    const partial = buildEvidence({
      cases: [{ id: 1, jiraKey: "OD-1", labels: null }, { id: 2, jiraKey: "see wiki", labels: null }],
      runList: [{ id: 1, status: "completed" }, { id: 2, status: "completed" }, { id: 3, status: "completed" }],
      details: [{ id: 1, status: "completed", completedAt: "2026-11-01T00:00:00Z", cases: [{ testCaseId: 1, status: "passed" }] }],
      unreadable: 2, runsTotal: 166, now: new Date("2026-11-23T10:00:00Z"),
    });
    evidence.result = { ok: true, snapshot: partial, freshness: fresh };
    scoped.restricted = true; scoped.visibleKeys = ["OD-1"];
    auth.user = { id: 6, role: "supervisor", extraPermissions: null };
    const r = await body(await get(section, "tcms"));
    expect(r.tcms.availability.partial).toEqual(["Some TCMS data could not be read, so these figures may be incomplete."]);
    expect(JSON.stringify(r)).not.toMatch(/166|\b3 test runs|no readable issue key/);
    scoped.restricted = false; auth.user = { id: 5, role: "manager", extraPermissions: null };
    const u = await body(await get(section, "tcms"));
    expect(u.tcms.availability.partial.join(" ")).toMatch(/166/);
  });

  it("TCMS is current only: a past as-of date is not read and not shown, today's date is", async () => {
    const past = await body(await get(section, "tcms?asOf=2026-01-15"));
    expect(past.tcms.availability.state).toBe("unavailable");
    expect(past.tcms.availability.reason).toMatch(/not shown for a past as-of date/);
    expect(past.tcms.requirements).toBeNull();
    expect(evidence.calls).toHaveLength(0);
    const today = new Date().toISOString().slice(0, 10);
    const now = await body(await get(section, `tcms?asOf=${today}`));
    expect(now.tcms.availability.state).toBe("ok");
    expect(evidence.calls).toHaveLength(1);
    const d = await body(await get(drill, "drilldown?kind=tcms-requirements&asOf=2026-01-15"));
    expect(d.rows).toEqual([]);
    expect(d.unavailable).toMatch(/past as-of date/);
  });

  it("the refresh switch is honoured only for a viewer who may see evidence", async () => {
    await get(section, "tcms?refresh=1");
    expect(evidence.calls.at(-1)).toEqual({ refresh: true });
    auth.user = { id: 6, role: "supervisor", extraPermissions: null };
    scoped.restricted = true;
    await get(section, "tcms?refresh=1");
    expect(evidence.calls.at(-1)).toEqual({ refresh: false });
    await get(section, "tcms");
    expect(evidence.calls.at(-1)).toEqual({ refresh: false });
  });

  it("an unreachable TCMS is a stated state with no numbers, and the request still succeeds", async () => {
    for (const reason of ["unavailable", "timeout", "disabled", "unauthorized", "warming"] as const) {
      evidence.result = { ok: false, reason };
      const res = await get(section, "tcms");
      expect(res.status).toBe(200);
      const b = await body(res);
      expect(b.tcms.availability.state).toBe(reason === "warming" ? "warming" : "unavailable");
      expect(b.tcms.requirements).toBeNull();
      expect(b.tcms.progress).toBeNull();
    }
  });

  it("serves a stale copy with its age and the reason", async () => {
    evidence.result = { ok: true, snapshot, freshness: { ...fresh, source: "last_good", stale: true, ageSeconds: 5400, failure: "unavailable" } };
    const b = await body(await get(section, "tcms"));
    expect(b.tcms.availability).toMatchObject({ state: "stale", code: "unavailable" });
    expect(b.tcms.availability.freshness).toMatchObject({ source: "last_good", ageSeconds: 5400 });
  });

  it("rejects a filter outside the viewer's options like any other Coverage endpoint, without calling TCMS", async () => {
    const res = await get(section, "tcms?project=ZZ");
    expect(res.status).toBe(404);
    expect(evidence.calls).toHaveLength(0);
  });

  it("is forbidden without a session or the quality view capability, without calling TCMS", async () => {
    auth.user = null;
    expect((await get(section, "tcms")).status).toBe(403);
    auth.user = { id: 7, role: "user", extraPermissions: null };
    expect((await get(section, "tcms")).status).toBe(403);
    expect(evidence.calls).toHaveLength(0);
  });
});

describe("the TCMS drilldown", () => {
  it("lists only requirements the viewer's scope loaded", async () => {
    scoped.visibleKeys = ["OD-1", "OD-3"];
    const b = await body(await get(drill, "drilldown?kind=tcms-requirements"));
    expect(b.rows.map((r) => r.key)).toEqual(["OD-1", "OD-3"]);
    expect(JSON.stringify(b)).not.toContain("OD-2");
    expect(b.total).toBe(2);
  });
  it("filters by outcome and rejects a Jira bucket name for this kind", async () => {
    const f = await body(await get(drill, "drilldown?kind=tcms-requirements&bucket=failed"));
    expect(f.rows.map((r) => r.key)).toEqual(["OD-2"]);
    expect((await get(drill, "drilldown?kind=tcms-requirements&bucket=executed")).status).toBe(422);
    expect((await get(drill, "drilldown?kind=requirements&bucket=failed")).status).toBe(422);
  });
  it("says why there is nothing to list when TCMS is unavailable", async () => {
    evidence.result = { ok: false, reason: "unavailable" };
    const b = await body(await get(drill, "drilldown?kind=tcms-requirements"));
    expect(b.rows).toEqual([]);
    expect(b.unavailable).toMatch(/cannot be reached/);
  });
  it("does not call TCMS for the other drilldown kinds", async () => {
    await get(drill, "drilldown?kind=requirements");
    expect(evidence.calls).toHaveLength(0);
  });
  it("needs the evidence capability", async () => {
    auth.user = { id: 6, role: "supervisor", extraPermissions: null };
    expect((await get(drill, "drilldown?kind=tcms-requirements")).status).toBe(403);
    expect(evidence.calls).toHaveLength(0);
  });
});
