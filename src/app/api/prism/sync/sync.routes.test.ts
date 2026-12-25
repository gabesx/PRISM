import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// What the two sync operation routes accept and answer. Who may call them is in prism.authorization.test.ts.
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ id: 5, role: "user" }), hasPermission: () => true }));
vi.mock("@/lib/prism/flags", () => ({ prismEnabled: async () => true }));
vi.mock("@/lib/prism/scope", () => ({ grantLevelFor: async () => null }));
const limit = vi.fn(async () => ({ allowed: true, count: 1, retryAfterSeconds: 60 }));
vi.mock("@/lib/rateLimit", () => ({ hitRateLimit: limit }));
vi.mock("@/lib/prism/installations", () => ({ healthSnapshot: async () => ({ state: "ok" }) }));
const retryFailed = vi.fn();
vi.mock("@/lib/prism/sync/retry", () => ({ retryFailed }));
const listSyncRuns = vi.fn();
vi.mock("@/lib/prism/sync/runs", () => ({ listSyncRuns }));

const retry = async (body: string) => (await import("./retry/route")).POST(new NextRequest("http://localhost/api/prism/sync/retry", { method: "POST", body }));
const runs = async (q: string) => (await import("./runs/route")).GET(new NextRequest(`http://localhost/api/prism/sync/runs${q}`));

beforeEach(() => {
  vi.clearAllMocks();
  retryFailed.mockResolvedValue({ status: "queued", pullRequests: 2, deliveries: 1 });
  listSyncRuns.mockResolvedValue({ runs: [], nextBeforeId: null });
});

describe("POST sync/retry", () => {
  it("retries everything, or one repository", async () => {
    const r = await retry("{}");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ success: true, pullRequests: 2, deliveries: 1, health: { state: "ok" } });
    await retry('{"repositoryId":7}');
    expect(retryFailed.mock.calls).toEqual([[null], [7]]);
  });
  it.each(['{"repositoryId":"x"}', '{"repositoryId":null}', '{"repositoryId":-1}', "[]", "nonsense"])("refuses %s instead of taking it for all repositories", async (body) => {
    expect((await retry(body)).status).toBe(422);
    expect(retryFailed).not.toHaveBeenCalled();
  });
  it("is rate limited, and says when sync is off or the repository is unknown", async () => {
    limit.mockResolvedValueOnce({ allowed: false, count: 11, retryAfterSeconds: 60 });
    expect((await retry("{}")).status).toBe(429);
    expect(retryFailed).not.toHaveBeenCalled();
    retryFailed.mockResolvedValueOnce({ status: "unavailable", reason: "sync_off" }).mockResolvedValueOnce({ status: "unavailable", reason: "not_found" });
    expect((await retry("{}")).status).toBe(409);
    expect((await retry('{"repositoryId":7}')).status).toBe(404);
  });
});

describe("GET sync/runs", () => {
  it("passes the filters on, with a default and a largest page size", async () => {
    await runs("");
    await runs("?repositoryId=3&beforeId=40&limit=5000");
    expect(listSyncRuns.mock.calls).toEqual([[{ limit: 20 }], [{ repositoryId: 3, beforeId: 40, limit: 100 }]]);
  });
  it.each(["?repositoryId=abc", "?beforeId=0", "?limit=-1", "?repositoryId="])("refuses %s", async (q) => {
    expect((await runs(q)).status).toBe(422);
    expect(listSyncRuns).not.toHaveBeenCalled();
  });
});
