import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";

// Record lists name people and issues across the organisation, so a manager with limited performance visibility (section 2.4)
// must not get them. The role guard itself is tested against the real session code in authorization.test.ts.

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));
const visibleIds = vi.fn();
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => ({ visibleIds: await visibleIds() }) }));
const drilldown = vi.fn();
vi.mock("@/lib/performance/dataHealthLoad", () => ({ loadQualityDrilldown: (...a: unknown[]) => drilldown(...a) }));

const { GET } = await import("./route");
const get = async (check = "users_not_on_roster") => GET(new NextRequest(`http://localhost/api/settings/data-health/records?check=${check}`));

beforeEach(() => {
  currentUser.mockReset();
  visibleIds.mockReset();
  drilldown.mockReset();
  drilldown.mockResolvedValue({ total: 1, rows: [{ title: "A", detail: "b" }], limit: 50 });
});

describe("GET /api/settings/data-health/records", () => {
  it("an admin gets the list, counted over the people their own visibility allows", async () => {
    currentUser.mockResolvedValue(testUser({ role: "admin" }));
    visibleIds.mockResolvedValue([3, 4]);
    const res = await get();
    expect(res.status).toBe(200);
    expect(drilldown).toHaveBeenCalledWith("users_not_on_roster", { visibleIds: [3, 4] });
  });
  it("unrestricted visibility counts everyone", async () => {
    currentUser.mockResolvedValue(testUser({ role: "admin" }));
    visibleIds.mockResolvedValue(null);
    await get();
    expect(drilldown).toHaveBeenCalledWith("users_not_on_roster", { visibleIds: null });
  });
  it("a visibility that cannot be resolved is an error, never a widened or an empty list", async () => {
    currentUser.mockResolvedValue(testUser({ role: "admin" }));
    visibleIds.mockRejectedValue(new Error("db"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await get()).status).toBe(500);
    expect(drilldown).not.toHaveBeenCalled();
  });
  it("a manager with unrestricted visibility gets the list", async () => {
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    visibleIds.mockResolvedValue(null);
    expect((await get()).status).toBe(200);
  });
  it("a manager limited to some people is refused, and nothing is read", async () => {
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    visibleIds.mockResolvedValue([1, 2]);
    const res = await get();
    expect(res.status).toBe(403);
    expect((await res.json()).message).toMatch(/visibility is limited/);
    expect(drilldown).not.toHaveBeenCalled();
  });
  it("a manager whose scope cannot be resolved is refused", async () => {
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    visibleIds.mockRejectedValue(new Error("db"));
    expect((await get()).status).toBe(403);
    expect(drilldown).not.toHaveBeenCalled();
  });
  it("a supervisor and a signed-out caller are refused before any scope lookup", async () => {
    currentUser.mockResolvedValue(testUser({ role: "supervisor" }));
    expect((await get()).status).toBe(403);
    currentUser.mockResolvedValue(null);
    expect((await get()).status).toBe(403);
    expect(visibleIds).not.toHaveBeenCalled();
  });
  it("rejects an unknown check", async () => {
    currentUser.mockResolvedValue(testUser({ role: "admin" }));
    expect((await get("; drop table x")).status).toBe(422);
    expect(drilldown).not.toHaveBeenCalled();
  });
});
