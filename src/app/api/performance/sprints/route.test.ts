import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const auth = { user: null as null | { id: number; role: string } , perm: true };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user, hasPermission: () => auth.perm }));
const load = {
  scopeFor: vi.fn(), loadFilterOptions: vi.fn(), loadSprintList: vi.fn(), loadSprintReport: vi.fn(), loadSprintTrend: vi.fn(),
};
vi.mock("@/lib/performance/sprintAnalytics/load", async (orig) => ({
  ...(await orig<typeof import("@/lib/performance/sprintAnalytics/load")>()),
  scopeFor: (...a: unknown[]) => load.scopeFor(...a),
  loadFilterOptions: (...a: unknown[]) => load.loadFilterOptions(...a),
  loadSprintList: (...a: unknown[]) => load.loadSprintList(...a),
  loadSprintReport: (...a: unknown[]) => load.loadSprintReport(...a),
  loadSprintTrend: (...a: unknown[]) => load.loadSprintTrend(...a),
}));
const { GET } = await import("./route");
const get = (qs: string) => GET(new NextRequest(`http://localhost/api/performance/sprints?${qs}`));

beforeEach(() => {
  Object.values(load).forEach((m) => m.mockReset());
  auth.user = { id: 2, role: "manager" };
  auth.perm = true;
  load.scopeFor.mockResolvedValue({ allowed: [5, 6] });
  load.loadFilterOptions.mockResolvedValue({ projects: [], boards: [], squads: [] });
});

describe("access", () => {
  it.each([["no session", null], ["a plain user", { id: 9, role: "user" }]])("refuses %s and loads nothing", async (_n, user) => {
    auth.user = user;
    expect((await get("view=list")).status).toBe(403);
    expect(load.scopeFor).not.toHaveBeenCalled();
    expect(load.loadSprintList).not.toHaveBeenCalled();
  });
  it("refuses a user without access_performance", async () => {
    auth.perm = false;
    expect((await get("view=list")).status).toBe(403);
  });
});

describe("scope", () => {
  it("passes the viewer's resolved scope, never null, to every view for a restricted manager", async () => {
    load.loadSprintList.mockResolvedValue([]);
    load.loadSprintTrend.mockResolvedValue({ points: [], predictability: { value: null, sprints: 0, note: "" } });
    load.loadSprintReport.mockResolvedValue({ issues: [{ key: "A-1" }] });
    for (const qs of ["view=list", "view=trend", "view=report&sprintId=7"]) await get(qs);
    expect(load.loadSprintList).toHaveBeenCalledWith({ allowed: [5, 6] }, expect.anything());
    expect(load.loadSprintTrend).toHaveBeenCalledWith({ allowed: [5, 6] }, expect.anything());
    expect(load.loadSprintReport).toHaveBeenCalledWith({ allowed: [5, 6] }, expect.anything(), 7);
  });
  it("tells the client the view is restricted", async () => {
    load.loadSprintList.mockResolvedValue([]);
    expect(await (await get("view=list")).json()).toMatchObject({ restricted: true });
    load.scopeFor.mockResolvedValue({ allowed: null });
    expect(await (await get("view=list")).json()).toMatchObject({ restricted: false });
  });
  it("answers 404 for a sprint with no visible issue, the same as one that does not exist", async () => {
    load.loadSprintReport.mockResolvedValue({ issues: [] });
    expect((await get("view=report&sprintId=7")).status).toBe(404);
    load.loadSprintReport.mockResolvedValue(null);
    expect((await get("view=report&sprintId=7")).status).toBe(404);
  });
  it("a squad filter is handed to the scope resolver, which can only narrow it", async () => {
    load.loadSprintList.mockResolvedValue([]);
    await get("view=list&squad=Alpha");
    expect(load.scopeFor).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ squad: "Alpha" }));
  });
});

describe("input validation", () => {
  it.each([["view=report"], ["view=report&sprintId=abc"], ["view=report&sprintId=1;drop"], ["view=list&project=A'%20OR%201=1"], ["view=list&board=x"], ["view=nope"]])("rejects %s without querying", async (qs) => {
    const res = await get(qs);
    expect(res.status).toBe(422);
    expect(load.loadSprintList).not.toHaveBeenCalled();
    expect(load.loadSprintReport).not.toHaveBeenCalled();
  });
  it("is never cached", async () => {
    load.loadSprintList.mockResolvedValue([]);
    expect((await get("view=list")).headers.get("cache-control")).toBe("private, no-store");
  });
  it("a loader failure is a generic 500, not an error dump", async () => {
    load.loadSprintList.mockRejectedValue(new Error("internal-detail-sentinel-7f3a"));
    const res = await get("view=list");
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toMatch(/internal-detail-sentinel-7f3a/);
  });
});
