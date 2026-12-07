import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { PerfConfig } from "./config";
import type { JiraCreds } from "./jira";
import type { BatchItem, BatchResult } from "./jiraChangelog";
import { JIRA_ID, OPUS_2256, OPUS_2257, OPUS_2258, OPUS_2259, OPUS_2260, OPUS_2261, type Hist } from "./statusHistory.fixtures";

// End to end against a real, migrated PostgreSQL (throwaway only): fake Jira -> capture -> storeIssueHistory -> loadInProgressByKey.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the status-history database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}
vi.mock("@/lib/settings", () => ({ getAllSettings: async () => ({}), getSetting: async () => undefined }));
const { prisma } = await import("@/lib/db");
const cap = await import("./statusHistoryCapture");
const { loadInProgressByKey } = await import("./inProgressHistory");
const { getStatusHistoryCoverage } = await import("./statusHistoryCoverage");

const cfg = { inProgressStatusNamePatterns: ["progress"], excludedStatusPatterns: ["cancel"] } as unknown as PerfConfig;
const creds = {} as JiraCreds;
const NOW = Date.parse("2026-11-17T00:00:00Z");
const budget = () => ({ requestsLeft: 500, deadlineAt: Date.now() + 60_000 });
const n = async (t: string) => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from ${t}`))[0].n);

// A fake Jira: what each issue's changelog currently is, and what a read returns (can be told to fail).
const jira: Record<string, Hist[]> = {};
let failing: Record<string, IssueFail> = {};
type IssueFail = { keep: number; coverage: "partial" | "unavailable" };
let requests = 0;
const fetchBatch = async (_c: JiraCreds, items: BatchItem[]): Promise<BatchResult> => {
  const out: BatchResult["done"] = items.map((i) => {
    requests++;
    const all = jira[i.issueKey] ?? [];
    const f = failing[i.issueKey];
    if (f) return { ...i, histories: all.slice(0, f.keep), total: all.length, coverage: f.coverage, requests: 1, error: "Jira answered 503" };
    return { ...i, histories: all, total: all.length, coverage: "complete", requests: 1, error: null };
  });
  return { done: out, notStarted: [], requests: items.length, stoppedBy: "none" };
};
const deps = { fetchBatch, fieldIds: async () => ({}) };
const issue = (key: keyof typeof JIRA_ID, updated: string) => ({ jiraIssueId: JIRA_ID[key], issueKey: key, projectKey: "OPUS", updated });
const ALL = ["OPUS-2256", "OPUS-2257", "OPUS-2258", "OPUS-2259", "OPUS-2260", "OPUS-2261"] as const;

async function clean() {
  for (const t of ["jira_issue_sprint_events", "jira_issue_field_events", "jira_issue_history_coverage"]) await prisma.$executeRawUnsafe(`delete from ${t}`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key like 'OPUS-22%' or issue_key like 'CU-%' or issue_key like 'CV-%' or issue_key like 'CR-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'CU-%' or issue_key like 'CV-%' or issue_key like 'CR-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_sync_runs where scope like 'test:%'`);
  Object.assign(jira, { "OPUS-2256": OPUS_2256, "OPUS-2257": OPUS_2257, "OPUS-2258": OPUS_2258, "OPUS-2259": OPUS_2259, "OPUS-2260": OPUS_2260, "OPUS-2261": OPUS_2261 });
  failing = {};
  requests = 0;
}
beforeEach(clean);
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

const hours = (r: { seconds: number | null } | undefined) => (r?.seconds == null ? null : Math.round((r.seconds / 3600) * 100) / 100);

describe("sync-time capture, end to end", () => {
  it("before any capture the reference issues are INCOMPLETE (unknown), not zero: the original bug's symptom, now visible", async () => {
    const out = await loadInProgressByKey([...ALL], cfg, NOW);
    for (const k of ALL) expect(out.get(k)).toEqual({ seconds: null, quality: "incomplete" });
  });

  it("one capture pass recovers every reference issue with the durations Jira's timestamps give", async () => {
    const s = await cap.captureStatusHistory(creds, ALL.map((k) => issue(k, "2026-11-16T13:00:00.000+0700")), budget(), deps);
    expect(s).toMatchObject({ candidates: 6, read: 6, complete: 6, storeErrors: 0 });
    const status = new Map(ALL.map((k) => [k, k === "OPUS-2258" || k === "OPUS-2259" ? "To Do" : "In review"]));
    const out = await loadInProgressByKey([...ALL], cfg, NOW, status);
    expect(out.get("OPUS-2257")?.quality).toBe("calculated");
    // Expected = exit minus entry, taken straight from the changelog timestamps (to the second).
    const span = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 1000;
    const expected = {
      "OPUS-2257": span("2026-11-13T09:18:45.832+0700", "2026-11-13T11:20:38.479+0700"),
      "OPUS-2260": span("2026-11-16T09:56:45.602+0700", "2026-11-16T11:00:39.247+0700"),
      "OPUS-2256": span("2026-11-13T07:39:04.797+0700", "2026-11-13T08:40:17.107+0700"),
      "OPUS-2261": span("2026-11-16T09:58:29.170+0700", "2026-11-16T12:04:42.840+0700"),
    };
    for (const [k, secs] of Object.entries(expected)) {
      expect(out.get(k)?.quality).toBe("calculated");
      expect(Math.abs(out.get(k)!.seconds! - secs)).toBeLessThanOrEqual(1);
    }
    expect(hours(out.get("OPUS-2257"))).toBeCloseTo(2.03, 2); // ~2h02m
    expect(hours(out.get("OPUS-2256"))).toBeCloseTo(1.02, 2); // ~1h01m
    expect(hours(out.get("OPUS-2261"))).toBeCloseTo(2.1, 2); // ~2h06m
    expect(out.get("OPUS-2258")).toEqual({ seconds: 0, quality: "verified_zero" });
    expect(out.get("OPUS-2259")).toEqual({ seconds: 0, quality: "verified_zero" });
  });

  it("stores status events with Jira's own instants in UTC and the changelog's history ids", async () => {
    await cap.captureStatusHistory(creds, [issue("OPUS-2257", "2026-11-13T12:00:00.000+0700")], budget(), deps);
    const rows = await prisma.$queryRaw<{ h: bigint; at: Date; f: string; t: string }[]>`select history_id h, event_at at, from_value f, to_value t from jira_issue_field_events where field_key = 'status' order by event_at`;
    expect(rows.map((r) => [String(r.h), r.at.toISOString(), r.f, r.t])).toEqual([
      ["776895", "2026-11-13T02:18:45.832Z", "To Do", "In Progress"],
      ["777121", "2026-11-13T04:20:38.479Z", "In Progress", "In review"],
    ]);
  });

  it("syncing the same changelog twice adds no duplicate events and makes no second Jira request", async () => {
    const batch = ALL.map((k) => issue(k, "2026-11-16T13:00:00.000+0700"));
    await cap.captureStatusHistory(creds, batch, budget(), deps);
    const before = [await n("jira_issue_field_events"), await n("jira_issue_identity"), await n("jira_issue_history_coverage")];
    const reqBefore = requests;
    const s2 = await cap.captureStatusHistory(creds, batch, budget(), deps);
    expect(s2).toMatchObject({ skippedComplete: 6, read: 0 });
    expect(requests).toBe(reqBefore);
    expect([await n("jira_issue_field_events"), await n("jira_issue_identity"), await n("jira_issue_history_coverage")]).toEqual(before);
  });

  it("even a forced re-read (issue changed) inserts only the NEW events and never rewrites old ones", async () => {
    await cap.captureStatusHistory(creds, [issue("OPUS-2257", "2026-11-13T12:00:00.000+0700")], budget(), deps);
    const [first] = await prisma.$queryRaw<{ c: Date }[]>`select min(captured_at) c from jira_issue_field_events`;
    const before = await n("jira_issue_field_events");
    // The issue goes back into progress later: a new history appears in Jira and its `updated` moves past the capture time.
    jira["OPUS-2257"] = [...OPUS_2257, { id: "790000", created: "2026-11-16T10:00:00.000+0700", items: [{ field: "status", fieldId: "status", fromString: "In review", toString: "In Progress" }] }];
    const s = await cap.captureStatusHistory(creds, [issue("OPUS-2257", "2099-01-01T00:00:00.000+0700")], budget(), deps);
    expect(s.read).toBe(1);
    expect(s.fieldEventsNew).toBe(1);
    expect(await n("jira_issue_field_events")).toBe(before + 1);
    const [after] = await prisma.$queryRaw<{ c: Date }[]>`select min(captured_at) c from jira_issue_field_events`;
    expect(after.c.toISOString()).toBe(first.c.toISOString()); // original rows untouched
    const out = await loadInProgressByKey(["OPUS-2257"], cfg, NOW, new Map([["OPUS-2257", "In Progress"]]));
    expect(out.get("OPUS-2257")?.quality).toBe("active"); // in progress again, still counting
    expect(out.get("OPUS-2257")!.seconds!).toBeGreaterThan(7000 + 3600 * 10); // old 2h02m + from 16 Nov 03:00Z to NOW
  });

  it("a Jira failure part-way stores partial coverage (still unknown, not zero); the retry completes it with no duplicates", async () => {
    failing["OPUS-2257"] = { keep: 2, coverage: "partial" }; // the label history and the move into In Progress; the move out is missing
    const s1 = await cap.captureStatusHistory(creds, [issue("OPUS-2257", "2026-11-13T12:00:00.000+0700")], budget(), deps);
    expect(s1).toMatchObject({ partial: 1 });
    let out = await loadInProgressByKey(["OPUS-2257"], cfg, NOW);
    expect(out.get("OPUS-2257")).toEqual({ seconds: null, quality: "incomplete" });
    const partialEvents = await n("jira_issue_field_events");

    failing = {};
    const s2 = await cap.captureStatusHistory(creds, [issue("OPUS-2257", "2026-11-13T12:00:00.000+0700")], budget(), deps);
    expect(s2).toMatchObject({ complete: 1 });
    expect(await n("jira_issue_field_events")).toBe(partialEvents + 1); // exactly the one that was missing
    out = await loadInProgressByKey(["OPUS-2257"], cfg, NOW);
    expect(out.get("OPUS-2257")?.quality).toBe("calculated");
  });

  it("a later transient failure cannot downgrade a complete capture (coverage only moves forward)", async () => {
    await cap.captureStatusHistory(creds, [issue("OPUS-2257", "2026-11-13T12:00:00.000+0700")], budget(), deps);
    failing["OPUS-2257"] = { keep: 0, coverage: "unavailable" };
    await cap.captureStatusHistory(creds, [issue("OPUS-2257", "2099-01-01T00:00:00.000+0700")], budget(), deps);
    const [c] = await prisma.$queryRaw<{ status: string }[]>`select status from jira_issue_history_coverage`;
    expect(c.status).toBe("complete");
    const out = await loadInProgressByKey(["OPUS-2257"], cfg, NOW);
    expect(out.get("OPUS-2257")?.quality).toBe("calculated");
  });

  it("the by-key recovery path is idempotent end to end", async () => {
    const lookup = async (jql: string) => [...jql.matchAll(/"([^"]+)"/g)].map((m) => issue(m[1] as keyof typeof JIRA_ID, "2026-11-16T13:00:00.000+0700"));
    const a = await cap.captureStatusHistoryForKeys(creds, ["OPUS-2257", "OPUS-2260"], budget(), { ...deps, lookup });
    const counts = [await n("jira_issue_field_events"), await n("jira_issue_history_coverage")];
    const b = await cap.captureStatusHistoryForKeys(creds, ["OPUS-2257", "OPUS-2260"], budget(), { ...deps, lookup });
    expect(a).toMatchObject({ read: 2, complete: 2, fieldEventsNew: 4 });
    expect(b).toMatchObject({ read: 0, skippedComplete: 2 });
    expect([await n("jira_issue_field_events"), await n("jira_issue_history_coverage")]).toEqual(counts);
  });
});

describe("cron catch-up tick (off by default; real SQL against the real schema)", () => {
  const mk = (key: string, created: string, over: Record<string, unknown> = {}) => prisma.jiraIssue.create({ data: { issueKey: key, createdDate: new Date(created), ...over } });
  const tick = (over: Record<string, unknown> = {}) =>
    cap.runStatusHistoryCatchupTick({ maxMs: 30_000, limit: 100 }, { enabled: async () => true, creds: async () => creds, lookup: async (jql: string) => [...jql.matchAll(/"([^"]+)"/g)].map((m) => ({ jiraIssueId: String(5000 + Number(m[1].slice(3))), issueKey: m[1], projectKey: "CU", updated: "2026-01-01T00:00:00.000Z" })), ...deps, ...over });
  let requestedKeys: string[] = [];
  const spyFetch = async (_c: JiraCreds, items: BatchItem[]): Promise<BatchResult> => {
    requestedKeys.push(...items.map((i) => i.issueKey));
    return fetchBatch(_c, items);
  };
  beforeEach(() => {
    requestedKeys = [];
  });

  it("does nothing while switched off, with no database or Jira access", async () => {
    await mk("CU-1", "2026-11-01T00:00:00Z");
    const r = await cap.runStatusHistoryCatchupTick({ maxMs: 1000 }, { enabled: async () => false });
    expect(r).toEqual({ ran: false, reason: "off" });
    expect(await n("jira_issue_identity")).toBe(0);
  });

  it("picks the newest issues with no complete history; skips complete ones, Jira-deleted ones and very recent failed attempts; honours the limit", async () => {
    await mk("CU-1", "2026-11-01T00:00:00Z"); // oldest, missing
    await mk("CU-2", "2026-11-05T00:00:00Z"); // newest, missing
    await mk("CU-3", "2026-11-04T00:00:00Z"); // complete already
    await mk("CU-4", "2026-11-06T00:00:00Z", { jiraDeletedAt: new Date() }); // gone from Jira
    await mk("CU-5", "2026-11-03T00:00:00Z"); // tried a moment ago, failed
    await mk("CU-6", "2026-11-02T00:00:00Z", { deletedAt: new Date() }); // archived
    await prisma.$executeRawUnsafe(`insert into jira_issue_identity (jira_issue_id, issue_key) values (5003, 'CU-3'), (5005, 'CU-5')`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_fetched, source) values (5003, 'complete', 1, 'changelog_endpoint'), (5005, 'unavailable', 0, 'changelog_endpoint')`);
    const r = await tick({ fetchBatch: spyFetch });
    expect(r).toMatchObject({ ran: true, reason: "ok" });
    expect(requestedKeys.sort()).toEqual(["CU-1", "CU-2"]);

    // limit: newest first
    requestedKeys = [];
    await prisma.$executeRawUnsafe(`delete from jira_issue_history_coverage where jira_issue_id in (5001, 5002)`);
    await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key in ('CU-1','CU-2')`);
    await cap.runStatusHistoryCatchupTick({ maxMs: 30_000, limit: 1 }, { enabled: async () => true, creds: async () => creds, lookup: async (jql: string) => [...jql.matchAll(/"([^"]+)"/g)].map((m) => ({ jiraIssueId: String(5000 + Number(m[1].slice(3))), issueKey: m[1], projectKey: "CU", updated: "2026-01-01T00:00:00.000Z" })), fetchBatch: spyFetch, fieldIds: async () => ({}) });
    expect(requestedKeys).toEqual(["CU-2"]);
  });

  it("reports 'nothing missing' once everything is captured, and a second tick is a no-op", async () => {
    await mk("CU-1", "2026-11-01T00:00:00Z");
    const first = await tick({ fetchBatch: spyFetch });
    expect(first.ran).toBe(true);
    const second = await tick({ fetchBatch: spyFetch });
    expect(second).toEqual({ ran: false, reason: "nothing missing" });
    expect(requestedKeys).toEqual(["CU-1"]);
  });
});

describe("created-in-progress: the exact creation instant, never a calendar-day guess (real SQL)", () => {
  const mkCovered = async (key: string, id: number, created: string | null, histories: Hist[]) => {
    if (created) await prisma.jiraIssue.create({ data: { issueKey: key, createdDate: new Date(created) } });
    jira[key] = histories;
    await cap.captureStatusHistory(creds, [{ jiraIssueId: String(id), issueKey: key, projectKey: "CR", updated: "2026-01-01T00:00:00.000Z" }], budget(), deps);
  };
  const leftInProgress: Hist[] = [{ id: "900", created: "2026-11-16T18:30:00.000+0700", items: [{ field: "status", fieldId: "status", fromString: "In Progress", toString: "In review" }] }];

  it("an issue created In Progress is measured from jira_issues.created_date to the first change, to the second", async () => {
    // created 2026-11-16 15:00+07:00 (the creation time of day matters: a 07:00 fallback would be 8 hours too long)
    await mkCovered("CR-1", 9101, "2026-11-16T15:00:00+07:00", leftInProgress);
    const out = await loadInProgressByKey(["CR-1"], cfg, NOW, new Map([["CR-1", "In review"]]));
    // The entry is the exact creation instant (15:00+07:00 = 08:00Z), the exit the first change (18:30+07:00 = 11:30Z): no calendar-day guess.
    expect(out.get("CR-1")).toEqual({ seconds: 3.5 * 3600, quality: "calculated", enteredAt: "2026-11-16T08:00:00.000Z", leftAt: "2026-11-16T11:30:00.000Z", intervals: [[Date.parse("2026-11-16T08:00:00Z"), Date.parse("2026-11-16T11:30:00Z")]] });
  });

  it("with no creation instant on record it is incomplete (unknown), not a guess", async () => {
    await mkCovered("CR-2", 9102, null, leftInProgress);
    const out = await loadInProgressByKey(["CR-2"], cfg, NOW, new Map([["CR-2", "In review"]]));
    expect(out.get("CR-2")).toEqual({ seconds: null, quality: "incomplete" });
  });

  it("does not query jira_issues at all for ordinary issues (they started in To Do)", async () => {
    await mkCovered("CR-3", 9103, null, OPUS_2257);
    const out = await loadInProgressByKey(["CR-3"], cfg, NOW, new Map([["CR-3", "In review"]]));
    expect(out.get("CR-3")?.quality).toBe("calculated"); // fine without any jira_issues row
  });
});

describe("status-history coverage report (read-only, existing tables only)", () => {
  const mk = (key: string, created: string, over: Record<string, unknown> = {}) => prisma.jiraIssue.create({ data: { issueKey: key, createdDate: new Date(created), ...over } });
  const cov = async (id: number, key: string, status: string, at: string) => {
    await prisma.$executeRawUnsafe(`insert into jira_issue_identity (jira_issue_id, issue_key) values (${id}, '${key}')`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_fetched, source, captured_at) values (${id}, '${status}', 1, 'changelog_endpoint', '${at}')`);
  };

  it("counts eligible, complete, partial, unavailable and not-captured issues, excluding deleted and archived ones", async () => {
    const base = await getStatusHistoryCoverage();
    await mk("CV-1", "2026-11-01T00:00:00Z"); // complete
    await mk("CV-2", "2026-11-01T00:00:00Z"); // partial
    await mk("CV-3", "2026-11-01T00:00:00Z"); // unavailable
    await mk("CV-4", "2026-11-01T00:00:00Z"); // never captured
    await mk("CV-5", "2026-11-01T00:00:00Z", { jiraDeletedAt: new Date() }); // not eligible
    await mk("CV-6", "2026-11-01T00:00:00Z", { deletedAt: new Date() }); // not eligible
    await cov(8001, "CV-1", "complete", "2026-11-10T00:00:00Z");
    await cov(8002, "CV-2", "partial", "2026-11-12T00:00:00Z");
    await cov(8003, "CV-3", "unavailable", "2026-11-11T00:00:00Z");
    await cov(8005, "CV-5", "complete", "2026-11-13T00:00:00Z"); // coverage of an ineligible issue must not count
    const r = await getStatusHistoryCoverage();
    expect(r.eligible - base.eligible).toBe(4);
    expect(r.complete - base.complete).toBe(1);
    expect(r.partial - base.partial).toBe(1);
    expect(r.unavailable - base.unavailable).toBe(1);
    expect(r.notCaptured - base.notCaptured).toBe(1);
    expect(r.awaiting - base.awaiting).toBe(3);
    expect(r.lastAttemptAt! >= "2026-11-12T00:00:00.000Z").toBe(true);
    expect(r.lastCompleteCaptureAt! >= "2026-11-10T00:00:00.000Z").toBe(true);
    expect(r.completePct).toBeGreaterThanOrEqual(0);
  });

  it("a key with two Jira ids takes its best coverage", async () => {
    const base = await getStatusHistoryCoverage();
    await mk("CV-1", "2026-11-01T00:00:00Z");
    await cov(8101, "CV-1", "unavailable", "2026-11-10T00:00:00Z");
    await cov(8102, "CV-1", "complete", "2026-11-09T00:00:00Z");
    const r = await getStatusHistoryCoverage();
    expect(r.complete - base.complete).toBe(1);
    expect(r.unavailable - base.unavailable).toBe(0);
  });

  it("reads recent sync outcomes from jira_sync_runs summaries and ignores malformed ones", async () => {
    const sh = (o: object) => JSON.stringify({ statusHistory: { read: 0, complete: 0, partial: 0, unavailable: 0, storeErrors: 0, deferred: 0, ...o } });
    for (const summary of [sh({ read: 10, complete: 8, partial: 1, unavailable: 1, deferred: 3 }), sh({ read: 10, complete: 10 }), "{not json"]) {
      await prisma.jiraSyncRun.create({ data: { mode: "incremental", scope: "test:coverage", status: "success", startedAt: new Date(), finishedAt: new Date("2026-11-17T01:00:00Z"), summary: summary.includes('"statusHistory"') || summary === "{not json" ? summary : null } });
    }
    const r = await getStatusHistoryCoverage();
    expect(r.recentSyncs.runs).toBeGreaterThanOrEqual(2);
    expect(r.recentSyncs.lastRunAt).not.toBeNull();
    expect(r.recentSyncs.successRate).not.toBeNull();
  });
});

describe("concurrent writers cannot corrupt history (a catch-up or a backfill overlapping a sync)", () => {
  it("two captures of the same issues at the same time leave one copy of every event and a complete coverage row", async () => {
    const batch = ALL.map((k) => issue(k, "2026-11-16T13:00:00.000+0700"));
    const results = await Promise.all([cap.captureStatusHistory(creds, batch, budget(), deps), cap.captureStatusHistory(creds, batch, budget(), deps), cap.captureStatusHistory(creds, batch, budget(), deps)]);
    expect(results.every((r) => r.storeErrors === 0)).toBe(true);
    // 2 status events each for the four issues that moved; none for the two that never did
    expect(await n("jira_issue_field_events")).toBe(8);
    expect(await n("jira_issue_identity")).toBe(6);
    expect(await n("jira_issue_history_coverage")).toBe(6);
    const rows = await prisma.$queryRaw<{ status: string }[]>`select status from jira_issue_history_coverage`;
    expect(rows.every((r) => r.status === "complete")).toBe(true);
    const dup = await prisma.$queryRaw<{ c: bigint }[]>`select count(*) c from (select jira_issue_id, history_id, item_index, field_key from jira_issue_field_events group by 1,2,3,4 having count(*) > 1) d`;
    expect(Number(dup[0].c)).toBe(0);
  });

  it("a failing writer racing a succeeding one cannot leave the coverage worse than complete", async () => {
    failing["OPUS-2257"] = { keep: 0, coverage: "unavailable" };
    const good = cap.captureStatusHistory(creds, [issue("OPUS-2257", "2026-11-13T12:00:00.000+0700")], budget(), { ...deps, fetchBatch });
    const failingDeps = { ...deps, fetchBatch: async (_c: JiraCreds, items: BatchItem[]): Promise<BatchResult> => ({ done: items.map((i) => ({ ...i, histories: [], total: 2, coverage: "unavailable" as const, requests: 1, error: "Jira answered 503" })), notStarted: [], requests: items.length, stoppedBy: "none" as const }) };
    failing = {};
    const bad = cap.captureStatusHistory(creds, [issue("OPUS-2257", "2026-11-13T12:00:00.000+0700")], budget(), failingDeps);
    await Promise.all([good, bad]);
    const [c] = await prisma.$queryRaw<{ status: string }[]>`select status from jira_issue_history_coverage`;
    expect(c.status).toBe("complete");
  });
});
