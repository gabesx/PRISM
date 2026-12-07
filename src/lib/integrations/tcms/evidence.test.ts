import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TcmsApiResult } from "./client";

/**
 * The loader that feeds Quality Coverage: how many TCMS requests it makes, what it caches, and what a page sees when TCMS is slow or down. The TCMS client is
 * a recording fake; the shared cache is replaced by a stand-in with the same contract (read-through, TTL, refresh, coalescing, a failed build is not stored).
 */
type Call = { endpoint: string; id?: number; query?: Record<string, unknown> };
const calls: Call[] = [];
let handler: (c: Call) => TcmsApiResult<unknown> | Promise<TcmsApiResult<unknown>>;
const fakeClient = { get: async (endpoint: string, args: { id?: number; query?: Record<string, unknown> } = {}) => { const c = { endpoint, id: args.id, query: args.query }; calls.push(c); return handler(c); } };
const connection = { value: { ok: true as const, client: fakeClient, baseUrl: "https://tcms.example.test/tcms" } as { ok: true; client: typeof fakeClient; baseUrl: string } | { ok: false; reason: string } };
vi.mock("./connection", () => ({ resolveTcmsClient: async () => connection.value }));

const store = new Map<string, { value: unknown; expiresAt: number }>();
const inflight = new Map<string, Promise<unknown>>();
let clockMs = Date.parse("2026-11-23T10:00:00Z");
vi.mock("@/lib/performance/cache", () => ({
  CACHE_STORE_NAME: "memory",
  cached: async (key: string, ttlMinutes: number, refresh: boolean, build: () => Promise<unknown>) => {
    const k = `${key}:${refresh}`;
    const open = inflight.get(k);
    if (open) return open;
    const run = (async () => {
      const hit = store.get(key);
      if (!refresh && hit && hit.expiresAt > clockMs) return { value: hit.value, refreshed: false, version: 1 };
      const value = await build();
      store.set(key, { value, expiresAt: clockMs + ttlMinutes * 60_000 });
      return { value, refreshed: true, version: 1 };
    })().finally(() => inflight.delete(k));
    inflight.set(k, run);
    return run;
  },
}));

const { loadTcmsEvidence, resetTcmsEvidenceMemo, TTL_MINUTES, FAILURE_PAUSE_MS, REFRESH_FLOOR_MS } = await import("./evidence");

const ok = <T,>(data: T, meta?: Record<string, unknown>): TcmsApiResult<T> => ({ ok: true, status: 200, data, ...(meta ? { meta } : {}) });
const fail = (reason: "unavailable" | "timeout" | "unauthorized"): TcmsApiResult<never> => ({ ok: false, reason });
const caseRow = (id: number, jiraKey: string | null, labels: string | null = null) => ({ id, jiraKey, labels, title: "must not be kept", description: "x" });
const runRow = (id: number, status = "completed", at = "2026-10-01T00:00:00Z") => ({ id, status, createdAt: at, completedAt: status === "completed" ? at : null });
const detail = (id: number, cases: [number, string][], status = "completed", at = "2026-10-01T00:00:00Z") => ({ ...runRow(id, status, at), cases: cases.map(([testCaseId, s]) => ({ testCaseId, status: s, title: "must not be kept", comment: "private" })) });

let runs: ReturnType<typeof runRow>[] = [];
let details: Record<number, unknown> = {};
let testCases: unknown[] = [];
let paginated = true;
/** te-tcms's paginated list: pages of pageSize (default 25), meta with the true total. */
const runsPage = (c: Call): TcmsApiResult<unknown> => {
  if (!paginated) return ok(runs);
  const size = (c.query?.pageSize as number) ?? 25, page = (c.query?.page as number) ?? 1;
  return ok(runs.slice((page - 1) * size, page * size), { page, pageSize: size, total: runs.length, totalPages: Math.max(1, Math.ceil(runs.length / size)) });
};
const happy = (c: Call): TcmsApiResult<unknown> => c.endpoint === "testCases" ? ok(testCases) : c.endpoint === "testRuns" ? runsPage(c) : c.endpoint === "testRun" ? (details[c.id as number] === undefined ? fail("unavailable") : ok(details[c.id as number])) : fail("unavailable");
const now = () => clockMs;
const load = (o: Parameters<typeof loadTcmsEvidence>[0] = {}) => loadTcmsEvidence({ now, ...o });
const names = () => calls.map((c) => c.endpoint);

beforeEach(() => {
  calls.length = 0; store.clear(); inflight.clear(); resetTcmsEvidenceMemo(); paginated = true;
  clockMs = Date.parse("2026-11-23T10:00:00Z");
  connection.value = { ok: true, client: fakeClient, baseUrl: "https://tcms.example.test/tcms" };
  testCases = [caseRow(1, "OD-1"), caseRow(2, "https://x.test/browse/OD-2"), caseRow(3, null)];
  runs = [runRow(10), runRow(11, "completed", "2026-10-05T00:00:00Z"), runRow(12, "pending"), runRow(13, "aborted")];
  details = { 10: detail(10, [[1, "passed"], [2, "failed"]]), 11: detail(11, [[1, "failed"]], "completed", "2026-10-05T00:00:00Z") };
  handler = happy;
});

describe("what it asks TCMS for", () => {
  it("reads the case list, the run list and one detail per run that can hold results: a fixed number of calls, not one per requirement or page view", async () => {
    const r = await load();
    expect(r.ok).toBe(true);
    expect(names().sort()).toEqual(["testCases", "testRun", "testRun", "testRuns"]); // pending and aborted runs are never opened
    expect(calls.filter((c) => c.endpoint === "testRun").map((c) => c.id).sort()).toEqual([10, 11]);
  });
  it("keeps only what the model needs: no titles, descriptions or comments reach the snapshot or the cache", async () => {
    const r = await load();
    expect(JSON.stringify(r)).not.toMatch(/must not be kept|private/);
    expect(JSON.stringify([...store.values()])).not.toMatch(/must not be kept|private/);
  });
  it("selects the latest result across runs", async () => {
    const r = await load();
    if (!r.ok) throw new Error("expected data");
    expect(r.snapshot.linked.find((c) => c.id === 1)?.latest).toMatchObject({ status: "failed", runId: 11 });
    expect(r.snapshot.linked.find((c) => c.id === 2)?.latest).toMatchObject({ status: "failed", runId: 10 });
  });
  it("drops malformed rows instead of failing, and reads a changed shape as less data", async () => {
    testCases = [caseRow(1, "OD-1"), { id: "x" }, null, "junk", { id: 2, jiraKey: 5 }];
    runs = [runRow(10), { nonsense: true } as never];
    details = { 10: { id: 10, status: "completed", cases: [{ testCaseId: 1, status: "passed" }, { testCaseId: "bad" }, null] } };
    const r = await load();
    if (!r.ok) throw new Error("expected data");
    expect(r.snapshot.linked.map((c) => c.id)).toEqual([1]);
    expect(r.snapshot.linked[0].latest?.status).toBe("passed");
  });
});

describe("paginated runs (te-tcms returns 25 per page by default and reports meta.total)", () => {
  const many = (n: number) => {
    runs = Array.from({ length: n }, (_, i) => runRow(i + 1, "completed", new Date(Date.UTC(2026, 8, 1) + i * 86_400_000).toISOString()));
    details = Object.fromEntries(runs.map((r) => [r.id, detail(r.id, [[1, r.id % 2 ? "passed" : "failed"]], "completed", r.createdAt)]));
  };
  const runPages = () => calls.filter((c) => c.endpoint === "testRuns").map((c) => c.query);
  it("reads every page, not just the first 25: 166 runs are 2 requests of 100, and every run with results is opened", async () => {
    many(166);
    const r = await load();
    if (!r.ok) throw new Error("expected data");
    expect(runPages()).toEqual([{ page: 1, pageSize: 100 }, { page: 2, pageSize: 100 }]);
    expect(calls.filter((c) => c.endpoint === "testRun")).toHaveLength(166);
    expect(r.snapshot.runs).toMatchObject({ total: 166, read: 166, unreadable: 0 });
    expect(r.snapshot.partial).toEqual([]);
    // case 1's latest result comes from the newest run (id 166, even, failed), not from the first page of an older-first listing
    expect(r.snapshot.linked.find((c) => c.id === 1)?.latest).toMatchObject({ status: "failed", runId: 166 });
  });
  it("the oldest run's result is used when it is the only one for a case", async () => {
    many(166);
    details[1] = detail(1, [[2, "passed"]], "completed", runs[0].createdAt); // only run 1 (page 2 of a newest-first list) mentions case 2
    const r = await load();
    if (!r.ok) throw new Error("expected data");
    expect(r.snapshot.linked.find((c) => c.id === 2)?.latest).toMatchObject({ status: "passed", runId: 1 });
  });
  it("a page that cannot be read leaves the snapshot incomplete and says how many runs TCMS reports", async () => {
    many(166);
    handler = (c) => (c.endpoint === "testRuns" && c.query?.page === 2 ? fail("unavailable") : happy(c));
    const r = await load();
    if (!r.ok) throw new Error("expected data");
    expect(r.snapshot.partial.join(" ")).toMatch(/TCMS reports 166 test runs but only 100 could be listed/);
    expect(r.snapshot.runs?.total).toBe(166);
  });
  it("a response with no meta (an older TCMS) is one complete page", async () => {
    paginated = false;
    const r = await load();
    expect(runPages()).toHaveLength(1);
    expect(r.ok && r.snapshot.partial).toEqual([]);
  });
  it("lists a run that shifted between pages once", async () => {
    many(120);
    handler = (c) => {
      const res = happy(c);
      if (c.endpoint === "testRuns" && c.query?.page === 2 && res.ok) return ok([...(res.data as unknown[]), runRow(1)], res.meta);
      return res;
    };
    const r = await load();
    expect(r.ok && r.snapshot.runs?.total).toBe(120);
    expect(calls.filter((c) => c.endpoint === "testRun" && c.id === 1)).toHaveLength(1);
  });
  it("opens paused runs (they hold results) and never pending or aborted ones", async () => {
    runs = [runRow(10), runRow(11, "paused"), runRow(12, "pending"), runRow(13, "aborted")];
    details = { 10: detail(10, [[1, "passed"]]), 11: detail(11, [[2, "failed"]], "paused", "2026-10-02T00:00:00Z") };
    const r = await load();
    expect(calls.filter((c) => c.endpoint === "testRun").map((c) => c.id).sort()).toEqual([10, 11]);
    expect(r.ok && r.snapshot.linked.find((c) => c.id === 2)?.latest?.status).toBe("failed");
  });
  it("opens at most the newest 300 runs with results and says older ones are missing", async () => {
    many(350);
    const r = await load();
    if (!r.ok) throw new Error("expected data");
    expect(calls.filter((c) => c.endpoint === "testRun")).toHaveLength(300);
    expect(r.snapshot.partial.join(" ")).toMatch(/only the newest 300/);
  });
  it("when no run detail can be read at all, execution is unknown, not zero", async () => {
    details = {};
    const r = await load();
    if (!r.ok) throw new Error("expected data");
    expect(r.snapshot.runs).toBeNull();
    expect(r.snapshot.partial.join(" ")).toMatch(/None of the 2 test runs with results could be read/);
  });
});

describe("caching", () => {
  it("serves later views from the cache without calling TCMS again, and reports the age", async () => {
    const first = await load();
    expect(first.ok && first.freshness).toMatchObject({ source: "live", stale: false, cacheStore: "memory", ageSeconds: 0 });
    const n = calls.length;
    clockMs += 5 * 60_000;
    const second = await load();
    expect(calls.length).toBe(n);
    expect(second.ok && second.freshness).toMatchObject({ source: "cache", stale: false, ageSeconds: 300 });
  });
  it("rebuilds once the entry has expired", async () => {
    await load();
    const n = calls.length;
    clockMs += (TTL_MINUTES + 1) * 60_000;
    await load();
    expect(calls.length).toBeGreaterThan(n);
  });
  it("coalesces concurrent views into one build", async () => {
    await Promise.all([load(), load(), load(), load()]);
    expect(calls.filter((c) => c.endpoint === "testCases")).toHaveLength(1);
  });
  it("a manual refresh rebuilds, but not twice inside the floor, so the button cannot hammer TCMS", async () => {
    await load();
    clockMs += REFRESH_FLOOR_MS + 1000;
    calls.length = 0;
    await load({ refresh: true });
    expect(calls.filter((c) => c.endpoint === "testCases")).toHaveLength(1);
    clockMs += 10_000;
    calls.length = 0;
    const again = await load({ refresh: true });
    expect(calls).toHaveLength(0);
    expect(again.ok && again.freshness.source).toBe("cache");
  });
  it("keeps separate entries for addresses that share a long prefix", async () => {
    await load();
    connection.value = { ok: true, client: fakeClient, baseUrl: "https://tcms.example.test/tcms-staging" }; // shares its first 30 characters with the first address
    calls.length = 0;
    await load();
    expect(calls.length).toBeGreaterThan(0);
    expect(store.size).toBe(2);
  });
  it("keeps separate entries per TCMS address", async () => {
    await load();
    connection.value = { ok: true, client: fakeClient, baseUrl: "https://other.example.test/tcms" };
    calls.length = 0;
    await load();
    expect(calls.length).toBeGreaterThan(0);
  });
});

describe("when TCMS is not available", () => {
  it("is a stated reason when it is not configured or not valid, and never calls TCMS", async () => {
    for (const reason of ["disabled", "misconfigured"]) {
      connection.value = { ok: false, reason };
      expect(await load()).toEqual({ ok: false, reason });
    }
    expect(calls).toHaveLength(0);
  });
  it("returns the reason when there is no earlier copy, and does not cache the failure", async () => {
    handler = (c) => (c.endpoint === "testCases" ? fail("unavailable") : happy(c));
    expect(await load()).toEqual({ ok: false, reason: "unavailable" });
    expect(store.size).toBe(0);
  });
  it("pauses after a failure so an outage does not cost every view a timeout, then tries again", async () => {
    handler = () => fail("timeout");
    await load();
    const n = calls.length;
    clockMs += 10_000;
    expect(await load()).toEqual({ ok: false, reason: "timeout" });
    expect(calls.length).toBe(n);
    clockMs += FAILURE_PAUSE_MS;
    handler = happy;
    expect((await load()).ok).toBe(true);
  });
  it("serves the last good copy, marked stale with its age and the reason, when TCMS stops answering", async () => {
    await load();
    clockMs += (TTL_MINUTES + 1) * 60_000;
    handler = () => fail("unavailable");
    const r = await load();
    expect(r.ok && r.freshness).toMatchObject({ source: "last_good", stale: true, failure: "unavailable" });
    expect(r.ok && r.freshness.ageSeconds).toBe((TTL_MINUTES + 1) * 60);
    expect(r.ok && r.snapshot.linked.length).toBeGreaterThan(0);
  });
  it("does not show a copy from a different TCMS address as the last good one", async () => {
    await load();
    connection.value = { ok: true, client: fakeClient, baseUrl: "https://other.example.test/tcms" };
    handler = () => fail("unavailable");
    expect(await load()).toEqual({ ok: false, reason: "unavailable" });
  });
  it("a rejected token is reported as such", async () => {
    handler = () => fail("unauthorized");
    expect(await load()).toEqual({ ok: false, reason: "unauthorized" });
  });
  it("when only the run list fails, test cases still load and execution is marked unknown", async () => {
    handler = (c) => (c.endpoint === "testRuns" ? fail("unavailable") : happy(c));
    const r = await load();
    if (!r.ok) throw new Error("expected data");
    expect(r.snapshot.runs).toBeNull();
    expect(r.snapshot.partial.join(" ")).toMatch(/list of test runs could not be read/);
    expect(r.snapshot.linked.every((c) => c.latest === null)).toBe(true);
  });
  it("when some run details fail, the snapshot is partial and says how many", async () => {
    delete details[11];
    const r = await load();
    if (!r.ok) throw new Error("expected data");
    expect(r.snapshot.partial.join(" ")).toMatch(/1 of 2 test runs with results could not be read/);
    expect(r.snapshot.runs?.unreadable).toBe(1);
  });
  it("does not wait for a slow first build: it reports warming, and the finished build is there for the next view", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    handler = async (c) => { if (c.endpoint === "testCases") await gate; return happy(c); };
    const early = await load({ waitMs: 10 });
    expect(early).toEqual({ ok: false, reason: "warming" });
    release();
    await new Promise((r) => setTimeout(r, 20));
    const later = await load();
    expect(later.ok).toBe(true);
    expect(later.ok && later.freshness.source).toBe("cache");
  });
});
