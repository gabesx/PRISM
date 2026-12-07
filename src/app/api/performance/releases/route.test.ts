import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const auth = { user: null as null | { id: number; role: string }, perm: true };
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => auth.user, hasPermission: () => auth.perm, requirePermission: async () => null }));
const m = { scopeFor: vi.fn(), list: vi.fn(), detail: vi.fn(), compare: vi.fn() };
vi.mock("@/lib/performance/sprintAnalytics/load", async (orig) => ({ ...(await orig<typeof import("@/lib/performance/sprintAnalytics/load")>()), scopeFor: (...a: unknown[]) => m.scopeFor(...a) }));
vi.mock("@/lib/performance/releaseAnalytics/load", async (orig) => ({
  ...(await orig<typeof import("@/lib/performance/releaseAnalytics/load")>()),
  loadVersionList: (...a: unknown[]) => m.list(...a),
  loadReleaseDetail: (...a: unknown[]) => m.detail(...a),
  loadReleaseComparison: (...a: unknown[]) => m.compare(...a),
}));
const { GET } = await import("./route");
const get = (qs: string) => GET(new NextRequest(`http://localhost/api/performance/releases?${qs}`));

beforeEach(() => {
  Object.values(m).forEach((x) => x.mockReset());
  auth.user = { id: 2, role: "manager" };
  auth.perm = true;
  m.scopeFor.mockResolvedValue({ allowed: [5] });
});

describe("access and scope", () => {
  it.each([["no session", null], ["a plain user", { id: 9, role: "user" }]])("refuses %s and reads nothing", async (_n, user) => {
    auth.user = user;
    expect((await get("view=list")).status).toBe(403);
    expect(m.scopeFor).not.toHaveBeenCalled();
    expect(m.list).not.toHaveBeenCalled();
  });
  it("passes the viewer's resolved scope to every view, never null for a restricted manager", async () => {
    m.list.mockResolvedValue([]);
    m.compare.mockResolvedValue([]);
    m.detail.mockResolvedValue({ issues: [{ key: "A-1" }] });
    for (const qs of ["view=list", "view=compare", "view=detail&versionId=9"]) await get(qs);
    expect(m.list).toHaveBeenCalledWith({ allowed: [5] }, null);
    expect(m.compare).toHaveBeenCalledWith({ allowed: [5] }, null);
    expect(m.detail).toHaveBeenCalledWith({ allowed: [5] }, 9);
  });
  it("fails the request, not open, when the scope cannot be resolved", async () => {
    m.scopeFor.mockRejectedValue(new Error("roster unavailable"));
    const res = await get("view=list");
    expect(res.status).toBe(500);
    expect(m.list).not.toHaveBeenCalled();
    expect(JSON.stringify(await res.json())).not.toMatch(/roster unavailable/);
  });
  it("a version with no visible issue is a 404 for a restricted viewer, the same as one that does not exist", async () => {
    m.detail.mockResolvedValue({ issues: [] });
    expect((await get("view=detail&versionId=9")).status).toBe(404);
    m.detail.mockResolvedValue(null);
    expect((await get("view=detail&versionId=9")).status).toBe(404);
  });
  it("an unrestricted viewer may open an empty version", async () => {
    m.scopeFor.mockResolvedValue({ allowed: null });
    m.detail.mockResolvedValue({ issues: [] });
    expect((await get("view=detail&versionId=9")).status).toBe(200);
  });
  it("is never cached", async () => {
    m.list.mockResolvedValue([]);
    expect((await get("view=list")).headers.get("cache-control")).toBe("private, no-store");
  });
});

describe("validation", () => {
  it.each([["view=detail"], ["view=detail&versionId=abc"], ["view=list&project=A'%20OR%201=1"], ["view=other"]])("rejects %s without querying", async (qs) => {
    expect((await get(qs)).status).toBe(422);
    expect(m.list).not.toHaveBeenCalled();
    expect(m.detail).not.toHaveBeenCalled();
  });
});
