import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: vi.fn() }, syncDb: () => ({}) }));
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn(async () => undefined), setSetting: vi.fn() }));
const { summarizeRecentSyncs } = await import("./statusHistoryCoverage");

const run = (statusHistory: object | null, finishedAt = "2026-11-17T01:00:00Z") => ({ finishedAt: new Date(finishedAt), summary: JSON.stringify(statusHistory === null ? { issuesSynced: 1 } : { statusHistory }) });

describe("summarizeRecentSyncs", () => {
  it("adds up reads, completions, failures and deferrals; success and failure rates are over what was read", () => {
    const r = summarizeRecentSyncs([run({ read: 8, complete: 6, partial: 1, unavailable: 1, storeErrors: 0, deferred: 4 }), run({ read: 2, complete: 2, storeErrors: 0 }, "2026-11-18T00:00:00Z")]);
    expect(r).toMatchObject({ runs: 2, read: 10, complete: 8, failed: 2, deferred: 4, successRate: 0.8, failureRate: 0.2, lastRunAt: "2026-11-18T00:00:00.000Z" });
  });
  it("store errors count as failures", () => {
    expect(summarizeRecentSyncs([run({ read: 4, complete: 3, storeErrors: 1 })])).toMatchObject({ failed: 0, storeErrors: 1, failureRate: 0.25 });
  });
  it("ignores runs without a statusHistory block and malformed summaries; rates are null when nothing was read", () => {
    const r = summarizeRecentSyncs([run(null), { finishedAt: null, summary: "{nope" }, { finishedAt: null, summary: null }, run({ read: 0, complete: 0 })]);
    expect(r).toMatchObject({ runs: 1, read: 0, successRate: null, failureRate: null });
  });
});
