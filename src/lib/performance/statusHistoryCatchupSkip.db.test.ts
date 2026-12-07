import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { JiraCreds } from "./jira";
import type { BatchItem, BatchResult } from "./jiraChangelog";

// The cron catch-up must not be starved by keys Jira no longer returns. Real PostgreSQL and the real settings table; Jira faked.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the catch-up skip database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const cap = await import("./statusHistoryCapture");
const creds = {} as JiraCreds;
const num = (k: string) => Number(k.slice(3));

/** Jira returns only keys whose number is <= `liveUpTo`; the rest are "not found" (moved or deleted). */
let liveUpTo = 0;
let lookups: string[][] = [];
let requested: string[] = [];
const lookup = async (jql: string) => {
  const keys = [...jql.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  lookups.push(keys);
  return keys.filter((k) => num(k) <= liveUpTo).map((k) => ({ jiraIssueId: String(70000 + num(k)), issueKey: k, projectKey: "SK", updated: "2026-01-01T00:00:00.000Z" }));
};
const fetchBatch = async (_c: JiraCreds, items: BatchItem[]): Promise<BatchResult> => {
  requested.push(...items.map((i) => i.issueKey));
  return { done: items.map((i) => ({ ...i, histories: [], total: 0, coverage: "complete" as const, requests: 1, error: null })), notStarted: [], requests: items.length, stoppedBy: "none" };
};
const tick = (over: Record<string, unknown> = {}) =>
  cap.runStatusHistoryCatchupTick({ maxMs: 30_000, limit: 100 }, { enabled: async () => true, creds: async () => creds, lookup, fetchBatch, fieldIds: async () => ({}), ...over });
const skipList = async () => {
  const raw = (await prisma.$queryRaw<{ value: unknown }[]>`select value from settings where key = ${cap.NOT_FOUND_SKIP_KEY}`)[0]?.value;
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, number> | undefined;
};

async function clean() {
  // settings are cached in-process for a few seconds; this file edits the table directly, so drop the cached copy too
  (globalThis as { settingsSnapshot?: unknown }).settingsSnapshot = null;
  await prisma.$executeRawUnsafe(`delete from jira_issue_history_coverage where jira_issue_id between 70000 and 70999`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key like 'SK-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'SK-%'`);
  await prisma.$executeRawUnsafe(`delete from settings where key = '${cap.NOT_FOUND_SKIP_KEY}'`);
}
/** 250 issues; a higher number is NEWER, so the newest-first queue starts at SK-250 */
async function seed() {
  for (let i = 1; i <= 250; i++) {
    await prisma.jiraIssue.create({ data: { issueKey: `SK-${i}`, createdDate: new Date(Date.UTC(2026, 0, 1) + i * 3_600_000) } });
  }
}
beforeEach(async () => {
  await clean();
  liveUpTo = 150; // SK-151..SK-250 (the 100 NEWEST) are gone from Jira
  lookups = [];
  requested = [];
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("the not-found skip list", () => {
  it("pure: nextNotFoundSkip adds keys (upper-case), keeps the newest and caps the list", () => {
    const now = 1_000_000;
    expect(cap.nextNotFoundSkip({ "A-1": 5 }, ["b-2", "A-1"], now)).toEqual({ "B-2": now, "A-1": now });
    const big = Object.fromEntries(Array.from({ length: cap.MAX_NOT_FOUND_SKIP + 10 }, (_, i) => [`K-${i}`, i]));
    const out = cap.nextNotFoundSkip(big, ["NEW-1"], now);
    expect(Object.keys(out)).toHaveLength(cap.MAX_NOT_FOUND_SKIP);
    expect(out["NEW-1"]).toBe(now);
    expect(out["K-0"]).toBeUndefined(); // the oldest entries go first
  });

  it("the head of the queue is NOT stuck: 100 not-found keys are skipped after one tick and the real issues behind them are captured", async () => {
    await seed();
    const t1 = await tick();
    expect(t1.result).toMatchObject({ read: 0, notFoundKeys: expect.any(Array) });
    expect(t1.result!.notFoundKeys).toHaveLength(100);
    expect(Object.keys((await skipList())!)).toHaveLength(100);

    const t2 = await tick(); // WITHOUT the fix this picks the same 100 not-found keys again and reads nothing
    expect(t2.result).toMatchObject({ read: 100, complete: 100 });
    expect(requested.every((k) => num(k) <= 150 && num(k) > 50)).toBe(true);

    const t3 = await tick();
    expect(t3.result).toMatchObject({ read: 50, complete: 50 });
    expect(await tick()).toEqual({ ran: false, reason: "nothing missing" }); // only the skipped keys remain, and they are skipped
  });

  it("a skipped key is looked at again once the skip window has passed (a key that comes back is captured)", async () => {
    await seed();
    await tick();
    const stale = Object.fromEntries(Object.keys((await skipList())!).map((k) => [k, Date.now() - cap.NOT_FOUND_SKIP_MS - 60_000]));
    await prisma.$executeRaw`update settings set value = ${JSON.stringify(stale)} where key = ${cap.NOT_FOUND_SKIP_KEY}`;
    (globalThis as { settingsSnapshot?: unknown }).settingsSnapshot = null;
    liveUpTo = 250; // Jira returns them now
    lookups = [];
    const t = await tick();
    expect(t.result).toMatchObject({ read: 100 });
    expect(t.result!.notFoundKeys).toEqual([]);
    expect((await cap.loadNotFoundSkip(Date.now())).keys).toEqual([]); // expired entries are ignored on load (the stored row is only rewritten when something new is recorded)
  });

  it("a Jira failure during the lookup records NOTHING as not found", async () => {
    await seed();
    const failing = async () => {
      throw new Error("Jira answered 503");
    };
    await expect(tick({ lookup: failing })).rejects.toThrow("503");
    expect(await skipList()).toBeUndefined();
  });

  it("a corrupt skip setting is ignored, not fatal", async () => {
    await seed();
    await prisma.$executeRaw`insert into settings (key, value, updated_at) values (${cap.NOT_FOUND_SKIP_KEY}, ${JSON.stringify(["not", "a", "map"])}, now()) on conflict (key) do update set value = excluded.value`;
    (globalThis as { settingsSnapshot?: unknown }).settingsSnapshot = null;
    const t = await tick();
    expect(t.ran).toBe(true);
  });
});
