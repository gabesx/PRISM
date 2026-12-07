import { beforeEach, describe, expect, it, vi } from "vitest";
import { testUser } from "@/lib/performance/test-fixtures";

// What the alert routes return for each role and each outcome. The role guard against real sessions is in authorization.test.ts.

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: () => currentUser() }));
const shared = vi.fn();
vi.mock("@/lib/performance/alerts/evaluate", () => ({ evaluateAlertsShared: (...a: unknown[]) => shared(...a) }));

const alerts = await import("./route");
const summary = await import("./summary/route");

const result = (over: object = {}) => ({
  enabled: true, evaluatedAt: "2026-11-05T00:00:00.000Z", windowDays: 30, lagDays: 90, periods: null, scopeNote: null, unsupported: [],
  evaluations: [{ status: "breached" }, { status: "ok" }],
  summary: { active: 2, critical: 1, warning: 1, noLongerBreached: 0, notEvaluated: 0, highest: "critical" },
  ...over,
});

beforeEach(() => {
  currentUser.mockReset();
  shared.mockReset();
  shared.mockResolvedValue(result());
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("who may call the alert routes", () => {
  it.each([["supervisor"], ["user"]])("refuses a %s, and evaluates nothing", async (role) => {
    currentUser.mockResolvedValue(testUser({ role, extraPermissions: JSON.stringify(["access_performance"]) }));
    expect((await alerts.GET()).status).toBe(403);
    expect((await summary.GET()).status).toBe(403);
    expect(shared).not.toHaveBeenCalled();
  });
  it("refuses a signed-out caller, and evaluates nothing", async () => {
    currentUser.mockResolvedValue(null);
    expect((await alerts.GET()).status).toBe(403);
    expect((await summary.GET()).status).toBe(403);
    expect(shared).not.toHaveBeenCalled();
  });
  it.each([["admin", true], ["manager", false]])("lets a %s in, telling only the administrator they may configure", async (role, canConfigure) => {
    currentUser.mockResolvedValue(testUser({ role }));
    const res = await alerts.GET();
    expect(res.status).toBe(200);
    expect((await res.json()).can_configure).toBe(canConfigure);
  });
});

describe("summary states", () => {
  const state = async () => (await (await summary.GET()).json()).state;
  beforeEach(() => currentUser.mockResolvedValue(testUser({ role: "admin" })));
  it("off while alerts are switched off", async () => {
    shared.mockResolvedValue(result({ enabled: false, evaluations: [] }));
    expect(await state()).toBe("off");
  });
  it("alerts when something is active, with counts only", async () => {
    const body = await (await summary.GET()).json();
    expect(body).toEqual({ success: true, state: "alerts", active: 2, critical: 1, warning: 1, highest: "critical" });
  });
  it("clear only when something was actually judged", async () => {
    shared.mockResolvedValue(result({ evaluations: [{ status: "ok" }], summary: { active: 0, critical: 0, warning: 0, noLongerBreached: 0, notEvaluated: 0, highest: null } }));
    expect(await state()).toBe("clear");
  });
  it("unknown, not clear, when nothing could be judged", async () => {
    shared.mockResolvedValue(result({ evaluations: [{ status: "insufficient_data" }], summary: { active: 0, critical: 0, warning: 0, noLongerBreached: 0, notEvaluated: 1, highest: null } }));
    expect(await state()).toBe("unknown");
    shared.mockResolvedValue(result({ evaluations: [], summary: { active: 0, critical: 0, warning: 0, noLongerBreached: 0, notEvaluated: 0, highest: null } }));
    expect(await state()).toBe("unknown");
  });
  it("unavailable, never clear, when the evaluation fails", async () => {
    shared.mockRejectedValue(new Error("db down"));
    const res = await summary.GET();
    expect(res.status).toBe(200);
    expect((await res.json()).state).toBe("unavailable");
  });
  it("the full list reports a failure as a failure", async () => {
    shared.mockRejectedValue(new Error("db down"));
    const res = await alerts.GET();
    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
  });
});
