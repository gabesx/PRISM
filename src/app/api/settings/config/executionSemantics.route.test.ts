import { beforeEach, describe, expect, it, vi } from "vitest";
import { testUser } from "@/lib/performance/test-fixtures";

// POST /api/settings/config for the Test Execution semantics keys: validation before any write, and an audit row that records the values.
const writes: Array<[string, unknown]> = [];
const audits: Array<{ action: string; details: string; userId: number }> = [];
let stored: Record<string, unknown> = {};
vi.mock("@/lib/db", () => ({ prisma: { auditLog: { create: async ({ data }: { data: { action: string; details: string; userId: number } }) => { audits.push(data); } } } }));
vi.mock("@/lib/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings")>()),
  bumpCacheVersion: async () => 7,
  getSetting: async (k: string) => stored[k],
  setSetting: async (k: string, v: unknown) => { writes.push([k, v]); },
  getAllSettings: async () => stored,
}));
let actor = testUser({ role: "admin" });
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requirePermission: async (permission: string) => {
    const { hasPermission } = await importOriginal<typeof import("@/lib/auth")>();
    return hasPermission(actor, permission) ? actor : null;
  },
}));
const { POST } = await import("./route");
const put = (settings: unknown) => POST(new Request("http://x/api/settings/config", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ settings }) }) as never);

beforeEach(() => { writes.length = 0; audits.length = 0; actor = testUser({ role: "admin" }); stored = { "quality.execution_done_counts_as_executed": false, "quality.execution_negative_resolutions": ["Issue Still Found"] }; });

describe("POST /api/settings/config: Test Execution semantics", () => {
  it("rejects a non-boolean switch and a malformed list with 422 and writes nothing", async () => {
    for (const settings of [{ "quality.execution_done_counts_as_executed": "true" }, { "quality.execution_negative_resolutions": "Issue Still Found" }, { "quality.execution_negative_resolutions": [""] }]) {
      const res = await put(settings);
      expect(res.status, JSON.stringify(settings)).toBe(422);
    }
    expect(writes).toEqual([]);
    expect(audits).toEqual([]);
  });
  it("a valid change is written and the audit row records the values before and after, by the acting admin", async () => {
    const res = await put({ "quality.execution_done_counts_as_executed": true });
    expect(res.status).toBe(200);
    expect(writes).toEqual([["quality.execution_done_counts_as_executed", true]]);
    expect(audits).toHaveLength(1);
    expect(audits[0].action).toBe("settings.updated");
    expect(audits[0].userId).toBe(actor.id);
    expect(JSON.parse(audits[0].details)).toMatchObject({ keys: ["quality.execution_done_counts_as_executed"], semantics: { "quality.execution_done_counts_as_executed": { before: false, after: true } } });
  });
  it("an unrelated save carries no semantics block", async () => {
    const res = await put({ "quality.metrics_enabled": true });
    expect(res.status).toBe(200);
    expect(JSON.parse(audits[0].details).semantics).toBeUndefined();
  });
  it("a non-administrator cannot change it", async () => {
    actor = testUser({ role: "manager" });
    const res = await put({ "quality.execution_done_counts_as_executed": true });
    expect([401, 403]).toContain(res.status);
    expect(writes).toEqual([]);
  });
});
