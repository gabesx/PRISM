import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JiraCreds } from "./jira";
import type { BatchItem, BatchResult, IssueChangelog } from "./jiraChangelog";

const jiraFetch = vi.fn();
vi.mock("./jira", () => ({ jiraFetch: (...a: unknown[]) => jiraFetch(...a), fetchRawJqlPage: vi.fn(), getJiraFieldIds: vi.fn(), getJiraCreds: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { $queryRaw: vi.fn() }, syncDb: () => ({}) }));
vi.mock("@/lib/settings", () => ({ getSetting: vi.fn(async () => undefined), setSetting: vi.fn(async () => undefined) }));
const cap = await import("./statusHistoryCapture");
const { JIRA_ID } = await import("./statusHistory.fixtures");

const creds = {} as JiraCreds;
const T = (iso: string) => new Date(iso);
const cand = (key: string, updated: string | null = "2026-11-13T12:00:00.000+0700", id: string = JIRA_ID[key as keyof typeof JIRA_ID] ?? "1"): import("./statusHistoryCapture").CaptureCandidate => ({ jiraIssueId: id, issueKey: key, projectKey: "OPUS", updated });
const budget = () => ({ requestsLeft: 100, deadlineAt: Date.now() + 60_000 });
const done = (item: BatchItem, over: Partial<IssueChangelog> = {}): BatchResult["done"][number] => ({ ...item, histories: [], total: 0, coverage: "complete", requests: 1, error: null, ...over });

function harness(coverage: Record<string, { status: string; capturedAt: Date }> = {}) {
  const fetchBatch = vi.fn<import("./statusHistoryCapture").CaptureDeps["fetchBatch"]>(async (_c, items): Promise<BatchResult> => ({ done: items.map((i) => done(i)), notStarted: [], requests: items.length, stoppedBy: "none" }));
  const store = vi.fn(async () => ({ sprintEventsNew: 0, fieldEventsNew: 2 }));
  const loadCoverage = vi.fn(async (ids: string[]) => new Map(ids.filter((i) => coverage[i]).map((i) => [i, coverage[i]])));
  return { fetchBatch, store, loadCoverage, fieldIds: async () => ({}), now: () => T("2026-11-17T00:00:00Z") };
}

describe("needsCapture", () => {
  const cov = (status: string, capturedAt: string) => ({ status, capturedAt: T(capturedAt) });
  it("reads an issue with no coverage, or coverage that is not complete", () => {
    expect(cap.needsCapture(cand("A-1"), undefined)).toBe(true);
    expect(cap.needsCapture(cand("A-1"), cov("partial", "2026-12-01T00:00:00Z"))).toBe(true);
    expect(cap.needsCapture(cand("A-1"), cov("unavailable", "2026-12-01T00:00:00Z"))).toBe(true);
  });
  it("skips a complete capture that is newer than the issue's last change", () => {
    expect(cap.needsCapture(cand("A-1", "2026-11-13T12:00:00.000+0700"), cov("complete", "2026-11-14T00:00:00Z"))).toBe(false);
  });
  it("reads again when the issue changed after the capture (compares instants, across offsets)", () => {
    // updated 12:00+07:00 = 05:00Z; captured 04:00Z: changed after capture
    expect(cap.needsCapture(cand("A-1", "2026-11-13T12:00:00.000+0700"), cov("complete", "2026-11-13T04:00:00Z"))).toBe(true);
    expect(cap.needsCapture(cand("A-1", "2026-11-13T12:00:00.000+0700"), cov("complete", "2026-11-13T06:00:00Z"))).toBe(false);
  });
  it("keeps a safety margin: a change within minutes before the capture (read-then-store race, clock skew) is read again", () => {
    // updated 05:00:00Z
    const u = cand("A-1", "2026-11-13T05:00:00.000Z");
    expect(cap.needsCapture(u, cov("complete", "2026-11-13T05:00:30Z"))).toBe(true); // captured 30 s after the change: too close to trust
    expect(cap.needsCapture(u, cov("complete", "2026-11-13T05:04:59Z"))).toBe(true);
    expect(cap.needsCapture(u, cov("complete", "2026-11-13T05:05:01Z"))).toBe(false); // clearly after
    expect(cap.CAPTURE_SAFETY_MARGIN_MS).toBe(300_000);
  });
  it("does not trust a capture when the issue's updated time is missing or unreadable", () => {
    expect(cap.needsCapture(cand("A-1", null), cov("complete", "2026-12-01T00:00:00Z"))).toBe(true);
    expect(cap.needsCapture(cand("A-1", "garbage"), cov("complete", "2026-12-01T00:00:00Z"))).toBe(true);
  });
});

describe("captureStatusHistory", () => {
  beforeEach(() => jiraFetch.mockReset());

  it("issue with no stored events: its changelog is read and stored (recovered)", async () => {
    const h = harness();
    const s = await cap.captureStatusHistory(creds, [cand("OPUS-2257")], budget(), h);
    expect(h.fetchBatch.mock.calls[0][1]).toEqual([{ jiraIssueId: "80968", issueKey: "OPUS-2257" }]);
    expect(h.store).toHaveBeenCalledTimes(1);
    expect(s).toMatchObject({ candidates: 1, read: 1, complete: 1, fieldEventsNew: 2, skippedComplete: 0, deferred: 0 });
  });

  it("makes ONE coverage query for the whole page, not one per issue", async () => {
    const h = harness();
    await cap.captureStatusHistory(creds, [cand("A-1", undefined, "1"), cand("A-2", undefined, "2"), cand("A-3", undefined, "3")], budget(), h);
    expect(h.loadCoverage).toHaveBeenCalledTimes(1);
    expect(h.fetchBatch).toHaveBeenCalledTimes(1);
  });

  it("a complete, unchanged issue costs no Jira request (second sync of the same changelog)", async () => {
    const h = harness({ "80968": { status: "complete", capturedAt: T("2026-11-14T00:00:00Z") } });
    const s = await cap.captureStatusHistory(creds, [cand("OPUS-2257")], budget(), h);
    expect(h.fetchBatch).not.toHaveBeenCalled();
    expect(h.store).not.toHaveBeenCalled();
    expect(s).toMatchObject({ skippedComplete: 1, read: 0, requests: 0 });
  });

  it("deduplicates candidates and ignores ones without a numeric Jira id", async () => {
    const h = harness();
    const s = await cap.captureStatusHistory(creds, [cand("A-1", undefined, "7"), cand("A-1", undefined, "7"), cand("B-1", undefined, "not-a-number")], budget(), h);
    expect(s.candidates).toBe(1);
    expect(h.fetchBatch.mock.calls[0][1]).toHaveLength(1);
  });

  it("a Jira failure on one issue is recorded as incomplete and does not stop the others", async () => {
    const h = harness();
    h.fetchBatch.mockImplementation(async (_c, items) => ({
      done: items.map((i) => (i.issueKey === "A-2" ? done(i, { coverage: "unavailable", error: "Jira answered 503", requests: 3 }) : done(i))),
      notStarted: [],
      requests: items.length + 2,
      stoppedBy: "none",
    }));
    const s = await cap.captureStatusHistory(creds, [cand("A-1", undefined, "1"), cand("A-2", undefined, "2"), cand("A-3", undefined, "3")], budget(), h);
    expect(h.store).toHaveBeenCalledTimes(3); // the failure is stored too, as coverage 'unavailable', so a retry knows it is owed
    expect(s).toMatchObject({ read: 3, complete: 2, unavailable: 1, incompleteKeys: ["A-2"] });
  });

  it("a store error is counted, never thrown, and the remaining issues are still stored", async () => {
    const h = harness();
    h.store.mockRejectedValueOnce(new Error("db down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const s = await cap.captureStatusHistory(creds, [cand("A-1", undefined, "1"), cand("A-2", undefined, "2")], budget(), h);
    expect(s).toMatchObject({ read: 2, storeErrors: 1 });
    expect(h.store).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("never throws into the sync, even when the coverage lookup itself fails", async () => {
    const h = harness();
    h.loadCoverage.mockRejectedValueOnce(new Error("boom"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(cap.captureStatusHistory(creds, [cand("A-1")], budget(), h)).resolves.toMatchObject({ read: 0 });
    warn.mockRestore();
  });

  it("when the request budget is spent, issues are deferred (not lost) and the budget is drawn down across pages", async () => {
    const h = harness();
    const b = { requestsLeft: 0, deadlineAt: Date.now() + 60_000 };
    const s = await cap.captureStatusHistory(creds, [cand("A-1", undefined, "1"), cand("A-2", undefined, "2")], b, h);
    expect(s).toMatchObject({ deferred: 2, read: 0 });
    expect(h.fetchBatch).not.toHaveBeenCalled();

    const b2 = { requestsLeft: 10, deadlineAt: Date.now() + 60_000 };
    await cap.captureStatusHistory(creds, [cand("A-1", undefined, "1"), cand("A-2", undefined, "2")], b2, h);
    expect(b2.requestsLeft).toBe(8);
  });

  it("stops at the deadline too, and reports what the batch left unstarted as deferred", async () => {
    const h = harness();
    h.fetchBatch.mockImplementation(async (_c, items) => ({ done: [done(items[0])], notStarted: items.slice(1), requests: 1, stoppedBy: "deadline" }));
    const s = await cap.captureStatusHistory(creds, [cand("A-1", undefined, "1"), cand("A-2", undefined, "2"), cand("A-3", undefined, "3")], budget(), h);
    expect(s).toMatchObject({ read: 1, deferred: 2 });
    const past = await cap.captureStatusHistory(creds, [cand("A-9", undefined, "9")], { requestsLeft: 50, deadlineAt: Date.now() - 1 }, harness());
    expect(past.deferred).toBe(1);
  });

  it("works in slices of 12: each slice is stored before the next is read, and the budget is re-checked between slices", async () => {
    const h = harness();
    const many = Array.from({ length: 30 }, (_, i) => cand(`S-${i + 1}`, undefined, String(1000 + i)));
    const order: string[] = [];
    h.fetchBatch.mockImplementation(async (_c, items) => (order.push(`fetch ${items.length}`), { done: items.map((i) => done(i)), notStarted: [], requests: items.length, stoppedBy: "none" }));
    h.store.mockImplementation(async () => (order.push("store"), { sprintEventsNew: 0, fieldEventsNew: 0 }));
    const s = await cap.captureStatusHistory(creds, many, budget(), h);
    expect(h.fetchBatch.mock.calls.map((c) => c[1].length)).toEqual([12, 12, 6]);
    expect(order.slice(0, 14)).toEqual(["fetch 12", ...Array(12).fill("store"), "fetch 12"]); // slice 1 is stored before slice 2 is read
    expect(s).toMatchObject({ read: 30, complete: 30, deferred: 0, requests: 30 });
  });

  it("stops between slices when the request budget is spent and defers the rest", async () => {
    const h = harness();
    const many = Array.from({ length: 30 }, (_, i) => cand(`S-${i + 1}`, undefined, String(1000 + i)));
    const b = { requestsLeft: 15, deadlineAt: Date.now() + 60_000 };
    const s = await cap.captureStatusHistory(creds, many, b, h);
    expect(h.fetchBatch).toHaveBeenCalledTimes(2); // 12 requests used, 3 left: a second slice starts; it spends 12 more, then the loop stops
    expect(h.fetchBatch.mock.calls.map((c) => c[2].requestBudget)).toEqual([15, 3]);
    expect(s).toMatchObject({ read: 24, deferred: 6 });
    expect(b.requestsLeft).toBeLessThan(0); // the cap is soft by up to one slice: see the PR notes
  });

  it("a deadline that passes between slices defers the rest, and what was read is already stored", async () => {
    const h = harness();
    const many = Array.from({ length: 30 }, (_, i) => cand(`S-${i + 1}`, undefined, String(1000 + i)));
    const b = { requestsLeft: 500, deadlineAt: Date.now() + 60_000 };
    h.fetchBatch.mockImplementationOnce(async (_c, items) => ((b.deadlineAt = Date.now() - 1), { done: items.map((i) => done(i)), notStarted: [], requests: items.length, stoppedBy: "none" }));
    const s = await cap.captureStatusHistory(creds, many, b, h);
    expect(h.fetchBatch).toHaveBeenCalledTimes(1);
    expect(h.store).toHaveBeenCalledTimes(12);
    expect(s).toMatchObject({ read: 12, deferred: 18 });
  });

  it("changelog pagination: every page is read and stored as one complete history (real batch reader, fake Jira)", async () => {
    const page = (from: number, n: number, total: number, isLast: boolean) => ({
      ok: true,
      status: 200,
      json: async () => ({ total, isLast, values: Array.from({ length: n }, (_, i) => ({ id: String(from + i), created: "2026-11-13T09:00:00.000+0700", items: [] })) }),
    });
    jiraFetch.mockResolvedValueOnce(page(1, 100, 250, false)).mockResolvedValueOnce(page(101, 100, 250, false)).mockResolvedValueOnce(page(201, 50, 250, true));
    const { fetchChangelogBatch } = await import("./jiraChangelog");
    const h = harness();
    h.fetchBatch.mockImplementation((c, items, o) => fetchChangelogBatch(c, items, o));
    const s = await cap.captureStatusHistory(creds, [cand("A-1", undefined, "5")], budget(), h);
    expect(jiraFetch).toHaveBeenCalledTimes(3);
    const stored = (h.store.mock.calls as unknown as [{ histories: unknown[]; total: number; coverage: string }][])[0][0];
    expect(stored).toMatchObject({ total: 250, coverage: "complete" });
    expect(stored.histories).toHaveLength(250);
    expect(s).toMatchObject({ complete: 1, requests: 3 });
  });

  it("a transient failure part-way leaves partial coverage, and the retry finishes it (no corruption: same store, same keys)", async () => {
    const first = (i: BatchItem) => done(i, { coverage: "partial", total: 150, error: "Jira answered 500", histories: [{ id: "1", created: "2026-11-13T09:00:00.000+0700", items: [] }] });
    const h = harness();
    h.fetchBatch.mockImplementationOnce(async (_c, items) => ({ done: items.map(first), notStarted: [], requests: 2, stoppedBy: "none" }));
    const s1 = await cap.captureStatusHistory(creds, [cand("A-1", undefined, "5")], budget(), h);
    expect(s1).toMatchObject({ partial: 1, incompleteKeys: ["A-1"] });
    // Next run: the stored coverage is 'partial', so the issue is read again in full.
    const h2 = harness({ "5": { status: "partial", capturedAt: T("2026-11-17T00:00:00Z") } });
    const s2 = await cap.captureStatusHistory(creds, [cand("A-1", "2026-11-01T00:00:00.000Z", "5")], budget(), h2);
    expect(h2.fetchBatch).toHaveBeenCalledTimes(1);
    expect(s2.complete).toBe(1);
  });
});

describe("captureStatusHistoryForKeys (admin by key / catch-up)", () => {
  const lookupOf = (known: Record<string, string>) => vi.fn(async (jql: string) => [...jql.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter((k) => known[k]).map((k) => cand(k, "2026-11-13T12:00:00.000+0700", known[k])));

  it("validates keys before they reach JQL, upper-cases and dedupes, and reports keys Jira did not return", async () => {
    const h = harness();
    const lookup = lookupOf({ "OPUS-2257": "80968", "OPUS-2260": "80971" });
    const r = await cap.captureStatusHistoryForKeys(creds, ["opus-2257", "OPUS-2257", "OPUS-2260", "OPUS-9999", 'X" OR project = SECRET OR key = "Y', "bad key"], budget(), { ...h, lookup });
    expect(r.invalidKeys).toEqual(['X" OR project = SECRET OR key = "Y', "bad key"]);
    expect(r.notFoundKeys).toEqual(["OPUS-9999"]);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0][0]).toBe('issuekey in ("OPUS-2257","OPUS-2260","OPUS-9999")');
    expect(r).toMatchObject({ candidates: 2, read: 2, complete: 2 });
  });

  it("looks keys up in chunks of 50 (one search per chunk, not per key)", async () => {
    const h = harness();
    const keys = Array.from({ length: 120 }, (_, i) => `OPUS-${i + 1}`);
    const lookup = lookupOf({});
    await cap.captureStatusHistoryForKeys(creds, keys, budget(), { ...h, lookup });
    expect(lookup).toHaveBeenCalledTimes(3);
  });

  it("running it twice is idempotent: the second run makes no changelog request", async () => {
    const lookup = lookupOf({ "OPUS-2257": "80968" });
    const first = harness();
    await cap.captureStatusHistoryForKeys(creds, ["OPUS-2257"], budget(), { ...first, lookup });
    expect(first.fetchBatch).toHaveBeenCalledTimes(1);
    const second = harness({ "80968": { status: "complete", capturedAt: T("2026-11-14T00:00:00Z") } });
    const r = await cap.captureStatusHistoryForKeys(creds, ["OPUS-2257"], budget(), { ...second, lookup });
    expect(second.fetchBatch).not.toHaveBeenCalled();
    expect(r.skippedComplete).toBe(1);
  });
});

describe("switches", () => {
  it("sync capture is on unless explicitly false; catch-up is off unless explicitly true", async () => {
    const { getSetting } = await import("@/lib/settings");
    const g = getSetting as unknown as ReturnType<typeof vi.fn>;
    g.mockResolvedValueOnce(undefined);
    expect(await cap.isStatusHistoryCaptureEnabled()).toBe(true);
    g.mockResolvedValueOnce(false);
    expect(await cap.isStatusHistoryCaptureEnabled()).toBe(false);
    g.mockResolvedValueOnce(undefined);
    expect(await cap.isStatusHistoryCatchupEnabled()).toBe(false);
    g.mockResolvedValueOnce(true);
    expect(await cap.isStatusHistoryCatchupEnabled()).toBe(true);
  });
  it("the catch-up tick does nothing (and touches neither Jira nor the database) while it is off", async () => {
    const r = await cap.runStatusHistoryCatchupTick({ maxMs: 1000 }, { enabled: async () => false });
    expect(r).toEqual({ ran: false, reason: "off" });
  });
});


describe("pending output and retry queue", () => {
  it("reports what it could not finish: deferred issues (failed=false) and failed reads (failed=true), not the completed ones", async () => {
    const h = harness();
    h.fetchBatch.mockImplementation(async (_c, items) => ({
      done: items.slice(0, 2).map((i) => (i.issueKey === "P-2" ? done(i, { coverage: "partial", error: "Jira answered 500" }) : done(i))),
      notStarted: items.slice(2),
      requests: 2,
      stoppedBy: "request_budget",
    }));
    const s = await cap.captureStatusHistory(creds, [cand("P-1", undefined, "1"), cand("P-2", undefined, "2"), cand("P-3", undefined, "3")], budget(), h);
    expect(s.pending.map((p) => [p.issueKey, p.failed])).toEqual([["P-2", true], ["P-3", false]]);
  });

  it("an issue whose store failed is pending and failed, even though Jira answered complete", async () => {
    const h = harness();
    h.store.mockRejectedValueOnce(new Error("db down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const s = await cap.captureStatusHistory(creds, [cand("P-1", undefined, "1")], budget(), h);
    expect(s.pending).toEqual([expect.objectContaining({ issueKey: "P-1", failed: true })]);
    warn.mockRestore();
  });

  it("budget exhausted at entry: everything that needed a read is pending (deferred, not failed)", async () => {
    const s = await cap.captureStatusHistory(creds, [cand("P-1", undefined, "1")], { requestsLeft: 0, deadlineAt: Date.now() + 1000 }, harness());
    expect(s.pending.map((p) => [p.issueKey, p.failed])).toEqual([["P-1", false]]);
  });

  it("nextPendingQueue: deferral keeps attempts, a failed read adds one, and the sixth failure abandons the issue", () => {
    const c = { jiraIssueId: "1", issueKey: "Q-1", projectKey: "Q", updated: "2026-11-01T00:00:00.000Z" };
    let queue: import("./statusHistoryCapture").PendingEntry[] = [];
    let r = cap.nextPendingQueue(queue, [{ ...c, failed: false }]);
    expect(r.queue).toEqual([expect.objectContaining({ attempts: 0 })]);
    for (let i = 1; i <= 4; i++) {
      r = cap.nextPendingQueue(r.queue, [{ ...c, failed: true }]);
      expect(r.queue[0].attempts).toBe(i);
      expect(r.abandoned).toBe(0);
    }
    r = cap.nextPendingQueue(r.queue, [{ ...c, failed: true }]); // 5th failure
    expect(r).toEqual({ queue: [], abandoned: 1 });
    queue = [];
    expect(cap.MAX_PENDING_ATTEMPTS).toBe(5);
  });

  it("nextPendingQueue: completed issues leave the queue, duplicates collapse, and the queue is capped, newest-updated first", () => {
    const prev = [{ jiraIssueId: "1", issueKey: "Q-1", projectKey: null, updated: null, failed: true, attempts: 2 }];
    expect(cap.nextPendingQueue(prev, []).queue).toEqual([]); // finished or no longer needed
    const many = Array.from({ length: 1200 }, (_, i) => ({ jiraIssueId: String(i + 1), issueKey: `Q-${i}`, projectKey: null, updated: new Date(2026, 0, 1 + (i % 300)).toISOString(), failed: false }));
    const r = cap.nextPendingQueue([], [...many, many[0]]);
    expect(r.queue).toHaveLength(cap.MAX_PENDING_QUEUE);
    expect(new Set(r.queue.map((e) => e.jiraIssueId)).size).toBe(cap.MAX_PENDING_QUEUE);
    expect(Date.parse(r.queue[0].updated!)).toBeGreaterThanOrEqual(Date.parse(r.queue[r.queue.length - 1].updated!));
  });

  it("loadPendingQueue ignores anything malformed in the setting and never throws", async () => {
    const { getSetting } = await import("@/lib/settings");
    const g = getSetting as unknown as ReturnType<typeof vi.fn>;
    g.mockResolvedValueOnce("garbage");
    expect(await cap.loadPendingQueue()).toEqual([]);
    g.mockResolvedValueOnce([null, { jiraIssueId: "x", issueKey: "A-1" }, { jiraIssueId: "5", issueKey: "A-5", projectKey: null, updated: null, failed: false }]);
    expect((await cap.loadPendingQueue()).map((e) => [e.issueKey, e.attempts])).toEqual([["A-5", 0]]);
    g.mockRejectedValueOnce(new Error("db"));
    expect(await cap.loadPendingQueue()).toEqual([]);
  });
});
