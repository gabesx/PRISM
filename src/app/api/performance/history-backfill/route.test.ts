import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

// Guards and shape of the capture_keys action (the one history-backfill action that writes status history by issue key).

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
  hasPermission: (u: { perms?: string[] }) => !!u.perms?.includes("access_performance"),
}));
const auditCreate = vi.fn().mockResolvedValue({});
vi.mock("@/lib/db", () => ({ prisma: { auditLog: { create: (...a: unknown[]) => auditCreate(...a) } }, syncDb: () => ({}) }));
const getJiraCreds = vi.fn();
vi.mock("@/lib/performance/jira", () => ({ getJiraCreds: () => getJiraCreds() }));
const captureForKeys = vi.fn();
vi.mock("@/lib/performance/statusHistoryCapture", () => ({ captureStatusHistoryForKeys: (...a: unknown[]) => captureForKeys(...a) }));
const listRuns = vi.fn();
vi.mock("@/lib/performance/historyBackfill", () => ({ ScopeError: class extends Error {}, listRuns: (...a: unknown[]) => listRuns(...a), requestStop: vi.fn(), resumeRun: vi.fn(), startRun: vi.fn() }));

const coverageReport = vi.fn();
vi.mock("@/lib/performance/statusHistoryCoverage", () => ({ getStatusHistoryCoverage: () => coverageReport() }));
const { GET, POST } = await import("./route");

const post = (body: unknown) => POST(new Request("http://x/api/performance/history-backfill", { method: "POST", body: JSON.stringify(body) }));
const admin = { id: 7, role: "admin", perms: ["access_performance"] };
const RESULT = { candidates: 2, read: 2, complete: 2, notFoundKeys: [], invalidKeys: [], incompleteKeys: [] };

const savedFlag = process.env.ALLOW_WEB_MIGRATE;
beforeEach(() => {
  process.env.ALLOW_WEB_MIGRATE = "true";
  currentUser.mockReset().mockResolvedValue(admin);
  getJiraCreds.mockReset().mockResolvedValue({ url: "https://x.atlassian.net" });
  captureForKeys.mockReset().mockResolvedValue(RESULT);
  auditCreate.mockClear();
});
afterEach(() => {
  if (savedFlag === undefined) delete process.env.ALLOW_WEB_MIGRATE;
  else process.env.ALLOW_WEB_MIGRATE = savedFlag;
});

describe("POST capture_keys: guards", () => {
  it("rejects a signed-out user, a user without the permission, and a non-admin, without touching Jira", async () => {
    currentUser.mockResolvedValueOnce(null);
    expect((await post({ action: "capture_keys", keys: ["A-1"] })).status).toBe(403);
    currentUser.mockResolvedValueOnce({ id: 1, role: "admin", perms: [] });
    expect((await post({ action: "capture_keys", keys: ["A-1"] })).status).toBe(403);
    currentUser.mockResolvedValueOnce({ id: 1, role: "member", perms: ["access_performance"] });
    expect((await post({ action: "capture_keys", keys: ["A-1"] })).status).toBe(403);
    expect(captureForKeys).not.toHaveBeenCalled();
  });

  it("is disabled unless ALLOW_WEB_MIGRATE is exactly 'true'", async () => {
    for (const v of [undefined, "false", "1", "TRUE"]) {
      if (v === undefined) delete process.env.ALLOW_WEB_MIGRATE;
      else process.env.ALLOW_WEB_MIGRATE = v;
      expect((await post({ action: "capture_keys", keys: ["A-1"] })).status).toBe(403);
    }
    expect(captureForKeys).not.toHaveBeenCalled();
    expect(getJiraCreds).not.toHaveBeenCalled();
  });
});

describe("POST capture_keys: request handling", () => {
  it("validates the key list (shape, count, types)", async () => {
    for (const keys of [undefined, [], "A-1", [1], ["A-1", 2], Array.from({ length: 201 }, (_, i) => `A-${i}`)]) {
      expect((await post({ action: "capture_keys", keys })).status).toBe(422);
    }
    expect(captureForKeys).not.toHaveBeenCalled();
  });

  it("answers 422 when Jira is not configured", async () => {
    getJiraCreds.mockResolvedValueOnce(null);
    expect((await post({ action: "capture_keys", keys: ["A-1"] })).status).toBe(422);
  });

  it("runs the capture with a bounded budget, returns the summary and writes an audit row", async () => {
    const res = await post({ action: "capture_keys", keys: ["OPUS-2257", "OPUS-2260"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, result: RESULT });
    const [, keys, budget] = captureForKeys.mock.calls[0] as [unknown, string[], { requestsLeft: number; deadlineAt: number }];
    expect(keys).toEqual(["OPUS-2257", "OPUS-2260"]);
    expect(budget.requestsLeft).toBe(400);
    expect(budget.deadlineAt - Date.now()).toBeLessThanOrEqual(90_000);
    expect(auditCreate).toHaveBeenCalledTimes(1);
    expect(auditCreate.mock.calls[0][0].data).toMatchObject({ userId: 7, action: "history_backfill.capture_keys" });
  });

  it("a failing capture answers a generic 500 (no internals) and a failing audit write does not fail the request", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    captureForKeys.mockRejectedValueOnce(new Error("secret internals"));
    const bad = await post({ action: "capture_keys", keys: ["A-1"] });
    expect(bad.status).toBe(500);
    expect(JSON.stringify(await bad.json())).not.toContain("secret internals");
    auditCreate.mockRejectedValueOnce(new Error("audit down"));
    expect((await post({ action: "capture_keys", keys: ["A-1"] })).status).toBe(200);
    err.mockRestore();
  });
});

describe("GET: run list, with the coverage report on request", () => {
  const get = (qs = "") => GET(new Request(`http://x/api/performance/history-backfill${qs}`));
  beforeEach(() => {
    listRuns.mockReset().mockResolvedValue([{ id: 1 }]);
    coverageReport.mockReset().mockResolvedValue({ eligible: 10, complete: 7, awaiting: 3 });
  });

  it("stays admin-only, with no database scan for a refused caller", async () => {
    currentUser.mockResolvedValueOnce({ id: 1, role: "member", perms: ["access_performance"] });
    expect((await get("?coverage=1")).status).toBe(403);
    expect(coverageReport).not.toHaveBeenCalled();
  });

  it("returns only the run list by default (it is polled), so existing consumers see exactly what they did", async () => {
    const body = await (await get()).json();
    expect(body).toEqual({ success: true, runs: [{ id: 1 }] });
    expect(coverageReport).not.toHaveBeenCalled();
  });

  it("adds the coverage report only for ?coverage=1", async () => {
    expect(await (await get("?coverage=0")).json()).not.toHaveProperty("coverage");
    const body = await (await get("?coverage=1")).json();
    expect(body.coverage).toEqual({ eligible: 10, complete: 7, awaiting: 3 });
    expect(body.runs).toEqual([{ id: 1 }]);
  });
});
