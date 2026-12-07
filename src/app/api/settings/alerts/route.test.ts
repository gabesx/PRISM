import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";
import { defaultConfig } from "@/lib/performance/alerts/engine";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: () => currentUser() }));
const stored: Record<string, unknown> = {};
const setSetting = vi.fn(async (k: string, v: unknown) => void (stored[k] = v));
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => stored[k], setSetting: (...a: [string, unknown]) => setSetting(...a) }));
const auditCreate = vi.fn(async () => ({}));
vi.mock("@/lib/db", () => ({ prisma: { auditLog: { create: (...a: unknown[]) => auditCreate(...(a as [])) } } }));
const reset = vi.fn();
vi.mock("@/lib/performance/alerts/evaluate", () => ({ ALERTS_SETTING_KEY: "alerts.config", resetAlertsCache: () => reset() }));

const { GET, PUT } = await import("./route");
const put = (body: unknown) => PUT(new NextRequest("http://localhost/api/settings/alerts", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) }));

beforeEach(() => {
  currentUser.mockReset();
  setSetting.mockClear();
  auditCreate.mockClear();
  reset.mockClear();
  for (const k of Object.keys(stored)) delete stored[k];
});

describe("GET /api/settings/alerts", () => {
  it("refuses supervisors, plain users and signed-out callers", async () => {
    for (const u of [testUser({ role: "supervisor" }), testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) }), null]) {
      currentUser.mockResolvedValue(u);
      expect((await GET()).status).toBe(403);
    }
  });
  it("shows an administrator every rule and lets them edit", async () => {
    currentUser.mockResolvedValue(testUser({ role: "admin" }));
    const body = await (await GET()).json();
    expect(body.can_edit).toBe(true);
    expect(body.rules.map((r: { id: string }) => r.id)).toContain("workload_over_utilized_share");
    expect(body.config.enabled).toBe(false); // nothing is on until an administrator says so
  });
  it("shows a manager only the rules that apply to them, read-only", async () => {
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    const body = await (await GET()).json();
    expect(body.can_edit).toBe(false);
    expect(body.rules.map((r: { id: string }) => r.id)).not.toContain("workload_over_utilized_share");
    expect(Object.keys(body.config.rules)).not.toContain("workload_over_utilized_share");
  });
});

describe("PUT /api/settings/alerts", () => {
  const valid = () => ({ ...defaultConfig(), enabled: true });
  it("refuses everyone who is not an administrator, and writes nothing", async () => {
    for (const u of [testUser({ role: "manager" }), testUser({ role: "supervisor" }), testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) }), null]) {
      currentUser.mockResolvedValue(u);
      expect((await put(valid())).status).toBe(403);
    }
    expect(setSetting).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });
  it("rejects invalid input on the server, and writes nothing", async () => {
    currentUser.mockResolvedValue(testUser({ role: "admin" }));
    const bad = [
      "not json", [], { enabled: "yes" }, { windowDays: 2 }, { lagDays: 1000 }, { surprise: true },
      { rules: { team_completion_decline: { threshold: -5 } } },
      { rules: { team_completion_decline: { threshold: 500 } } },
      { rules: { sync_failures: { severity: "fatal" } } },
      { rules: { nope: {} } },
    ];
    for (const body of bad) {
      const res = await put(body);
      expect([400, 422], JSON.stringify(body)).toContain(res.status);
    }
    expect(setSetting).not.toHaveBeenCalled();
    expect(auditCreate).not.toHaveBeenCalled();
  });
  it("saves a valid configuration with an audit record of before and after, and clears the shared evaluation", async () => {
    currentUser.mockResolvedValue(testUser({ id: 9, role: "admin" }));
    const res = await put({ enabled: true, rules: { team_completion_decline: { threshold: 8 } } });
    expect(res.status).toBe(200);
    expect(setSetting).toHaveBeenCalledWith("alerts.config", expect.objectContaining({ enabled: true }));
    expect((stored["alerts.config"] as { rules: { team_completion_decline: { threshold: number } } }).rules.team_completion_decline.threshold).toBe(8);
    expect(auditCreate).toHaveBeenCalledTimes(1);
    const data = (auditCreate.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
    expect(data).toMatchObject({ userId: 9, action: "alerts.config_changed", resourceId: "alerts.config" });
    expect(JSON.parse(data.beforeState as string).enabled).toBe(false);
    expect(JSON.parse(data.afterState as string).enabled).toBe(true);
    expect(reset).toHaveBeenCalled();
  });
});
