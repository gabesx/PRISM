import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Description sync against a real, migrated PostgreSQL, with Jira mocked. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the description database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const jira = { page: vi.fn() };
vi.mock("./jira", async (orig) => ({
  ...(await orig<typeof import("./jira")>()),
  getJiraCreds: async () => ({ url: "https://x.atlassian.net", email: "a", token: "t" }),
  testJiraConnection: async () => "me",
  fetchRawJqlPage: (...a: unknown[]) => jira.page(...a),
}));

const { prisma } = await import("@/lib/db");
const { writeDescriptions } = await import("./descriptionStore");
const { runDescriptionBackfill, runDescriptionBackfillTick } = await import("./descriptionBackfill");
const { loadTrackerRows, loadTrackerDescription } = await import("./qaTrackerData");
const { startCustomJqlSyncRun, runCustomJqlSyncBatch } = await import("./sync");
const { runBackfillFromHistory } = await import("@/lib/backfill");
const { DESCRIPTION_PREVIEW_CHARS } = await import("./adf");
type Live = import("./jira").LiveJiraIssue;

const live = (n: number, over: Partial<Live> = {}): Live =>
  ({
    key: `DSC-${n}`, summary: `Issue ${n}`, created: "2026-03-01T00:00:00.000Z", updated: "2026-03-02T00:00:00.000Z", resolutiondate: null,
    issueTypeName: "Bug", statusName: "Open", statusCategoryKey: "new", priorityName: null, severityName: null, projectKey: "DSC",
    assignee: null, reporter: null, tester: null, owner: null, engineer: null, storyPoints: null, storyPointEstimate: null, sprints: [],
    actualStart: null, actualEnd: null, dueDate: null, service: null, parentKey: null, parentSummary: null, parentType: null, labels: [],
    rawLinks: [], ...over,
  }) as Live;

const desc = async (key: string) =>
  (await prisma.$queryRaw<{ description: string | null }[]>`select description from jira_issues where issue_key = ${key}`)[0]?.description;
const historyRows = async () => Number((await prisma.$queryRaw<{ n: bigint }[]>`select count(*) n from jira_table_history where issuekey like 'DSC-%'`)[0].n);

async function clean() {
  await prisma.$executeRawUnsafe(`delete from jira_issue_links where from_key like 'DSC-%' or to_key like 'DSC-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_table_history where issuekey like 'DSC-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'DSC-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_sync_runs`);
  await prisma.$executeRawUnsafe(`delete from settings where key = 'performance.description_backfill'`);
}
async function seedIssue(n: number, description?: string | null) {
  const type = await prisma.jiraIssueType.upsert({ where: { name: "Bug" }, update: {}, create: { name: "Bug" } });
  await prisma.jiraIssue.create({ data: { issueKey: `DSC-${n}`, summary: `Issue ${n}`, createdDate: new Date("2026-03-01T00:00:00Z"), issueTypeId: type.id, ...(description === undefined ? {} : { description }) } });
}
beforeEach(async () => {
  await clean();
  jira.page.mockReset();
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("migration", () => {
  it("adds a nullable text column and leaves existing rows NULL ('not synced')", async () => {
    const [col] = await prisma.$queryRaw<{ is_nullable: string; data_type: string; column_default: string | null }[]>`
      select is_nullable, data_type, column_default from information_schema.columns where table_name = 'jira_issues' and column_name = 'description'`;
    expect(col).toEqual({ is_nullable: "YES", data_type: "text", column_default: null });
    await seedIssue(1);
    expect(await desc("DSC-1")).toBeNull();
  });
});

describe("writeDescriptions", () => {
  it("writes text, tells '' (none) from NULL (not synced), and is idempotent", async () => {
    await seedIssue(1);
    await seedIssue(2);
    const first = await writeDescriptions([{ key: "DSC-1", description: "hello" }, { key: "DSC-2", description: "" }]);
    expect(first).toMatchObject({ updated: 2, unchanged: 0, missing: [] });
    expect(await desc("DSC-1")).toBe("hello");
    expect(await desc("DSC-2")).toBe("");

    const again = await writeDescriptions([{ key: "DSC-1", description: "hello" }, { key: "DSC-2", description: "" }]);
    expect(again).toMatchObject({ updated: 0, unchanged: 2 });
  });

  it("does not touch rows whose value is unchanged (updated_at stays put) and reports rows that do not exist yet", async () => {
    await seedIssue(1, "same");
    const before = (await prisma.jiraIssue.findUnique({ where: { issueKey: "DSC-1" } }))!.updatedAt;
    await new Promise((r) => setTimeout(r, 15));
    const res = await writeDescriptions([{ key: "DSC-1", description: "same" }, { key: "DSC-9", description: "later" }]);
    expect(res.updated).toBe(0);
    expect(res.missing).toEqual([{ key: "DSC-9", description: "later" }]);
    expect((await prisma.jiraIssue.findUnique({ where: { issueKey: "DSC-1" } }))!.updatedAt).toEqual(before);
  });

  it("stores long, multi-line, unicode text exactly", async () => {
    await seedIssue(1);
    const text = ["## Steps", "1. open", "```\ncode\n```", "日本語 ✓", "x".repeat(50_000)].join("\n\n");
    await writeDescriptions([{ key: "DSC-1", description: text }]);
    expect(await desc("DSC-1")).toBe(text);
  });
});

describe("sync path (custom JQL batch = same ingestIssuePage as the regular sync)", () => {
  async function runBatch(issues: Live[]) {
    jira.page.mockResolvedValueOnce({ issues, nextPageToken: null });
    const { runId } = await startCustomJqlSyncRun("project = DSC", null);
    await runCustomJqlSyncBatch({ runId, jql: "project = DSC", batchSize: 50, maxIssues: 100, cursor: null, actorUserId: null });
    await prisma.$executeRawUnsafe(`delete from jira_sync_runs`);
  }

  it("stores the description of a brand-new issue (row created by the star-schema backfill, then described)", async () => {
    await runBatch([live(1, { description: "Expected: a\nActual: b" }), live(2, { description: "" })]);
    expect(await desc("DSC-1")).toBe("Expected: a\nActual: b");
    expect(await desc("DSC-2")).toBe("");
    expect(jira.page.mock.calls[0][2].extraFields).toContain("description");
  });

  it("does not write a history row for a description-only difference and does not rewrite unchanged issues", async () => {
    await runBatch([live(1, { description: "v1" })]);
    const rows = await historyRows();
    await runBatch([live(1, { description: "v2" })]); // identical fingerprint, new description
    expect(await historyRows()).toBe(rows); // fingerprint untouched: no new history snapshot
    expect(await desc("DSC-1")).toBe("v2");
    await runBatch([live(1, { description: "v2" })]);
    expect(await historyRows()).toBe(rows);
  });

  it("leaves the description alone when Jira did not return the field (unknown is not empty)", async () => {
    await runBatch([live(1, { description: "kept" })]);
    await runBatch([live(1)]); // description undefined
    expect(await desc("DSC-1")).toBe("kept");
  });

  it("keeps the description when the star-schema row is rebuilt from history", async () => {
    await runBatch([live(1, { description: "survives" })]);
    await prisma.$executeRawUnsafe(`update jira_table_history set summary = 'Renamed' where issuekey = 'DSC-1'`);
    await runBackfillFromHistory(null, { issueKeys: ["DSC-1"] });
    expect((await prisma.jiraIssue.findUnique({ where: { issueKey: "DSC-1" } }))!.summary).toBe("Renamed");
    expect(await desc("DSC-1")).toBe("survives");
    await runBackfillFromHistory(null, { reset: true });
    expect(await desc("DSC-1")).toBe("survives");
  });
});

describe("historical backfill", () => {
  const opts = { trackerTypes: ["Bug"], delayMs: 0, sleep: async () => {} };
  const jiraHas = (map: Record<string, string>) => async (keys: string[]) => new Map(keys.filter((k) => k in map).map((k) => [k, map[k]]));

  it("fills only NULL descriptions, in batches, and a second run is a no-op", async () => {
    for (let i = 1; i <= 5; i++) await seedIssue(i);
    await seedIssue(6, "already there");
    const fetchDescriptions = vi.fn(jiraHas({ "DSC-1": "d1", "DSC-2": "", "DSC-3": "d3", "DSC-4": "d4", "DSC-5": "d5", "DSC-6": "JIRA CHANGED" }));
    const first = await runDescriptionBackfill(null, { ...opts, batchSize: 2, fetchDescriptions });
    expect(first).toMatchObject({ scanned: 5, updated: 5, notFound: 0, failedBatches: 0, completed: true });
    expect(fetchDescriptions).toHaveBeenCalledTimes(3);
    expect(await desc("DSC-2")).toBe("");
    expect(await desc("DSC-6")).toBe("already there"); // not refreshed unless asked

    fetchDescriptions.mockClear();
    const second = await runDescriptionBackfill(null, { ...opts, fetchDescriptions });
    expect(second).toMatchObject({ scanned: 0, updated: 0, completed: true });
    expect(fetchDescriptions).not.toHaveBeenCalled();
  });

  it("resumes after a failed batch: the failure is reported, other batches still land, and a re-run finishes the rest", async () => {
    for (let i = 1; i <= 4; i++) await seedIssue(i);
    const all = { "DSC-1": "a", "DSC-2": "b", "DSC-3": "c", "DSC-4": "d" };
    let calls = 0;
    const flaky = async (keys: string[]) => {
      if (++calls === 1) throw new Error("Jira search failed (503)");
      return jiraHas(all)(keys);
    };
    const run1 = await runDescriptionBackfill(null, { ...opts, batchSize: 2, fetchDescriptions: flaky });
    expect(run1).toMatchObject({ scanned: 4, updated: 2, failedBatches: 1 });
    expect(run1.failures[0]).toMatchObject({ firstKey: "DSC-1", lastKey: "DSC-2", count: 2 });
    expect(await desc("DSC-1")).toBeNull();
    expect(await desc("DSC-3")).toBe("c");

    const run2 = await runDescriptionBackfill(null, { ...opts, batchSize: 2, fetchDescriptions: jiraHas(all) });
    expect(run2).toMatchObject({ scanned: 2, updated: 2, failedBatches: 0, completed: true });
    expect(await desc("DSC-1")).toBe("a");
  });

  it("leaves issues Jira does not return as NULL (not 'empty') and lists them", async () => {
    await seedIssue(1);
    await seedIssue(2);
    const res = await runDescriptionBackfill(null, { ...opts, fetchDescriptions: jiraHas({ "DSC-1": "x" }) });
    expect(res).toMatchObject({ updated: 1, notFound: 1, notFoundKeys: ["DSC-2"] });
    expect(await desc("DSC-2")).toBeNull();
  });

  it("dry run writes nothing; --limit stops early and reports it; --refresh re-fetches existing text; --after-id resumes", async () => {
    for (let i = 1; i <= 3; i++) await seedIssue(i, i === 3 ? "old" : undefined);
    const f = jiraHas({ "DSC-1": "a", "DSC-2": "b", "DSC-3": "new" });
    const dry = await runDescriptionBackfill(null, { ...opts, dryRun: true, fetchDescriptions: f });
    expect(dry).toMatchObject({ scanned: 2, updated: 2, dryRun: true });
    expect(await desc("DSC-1")).toBeNull();

    const limited = await runDescriptionBackfill(null, { ...opts, batchSize: 1, limit: 1, fetchDescriptions: f });
    expect(limited).toMatchObject({ scanned: 1, completed: false });
    expect(await desc("DSC-1")).toBe("a");
    expect(await desc("DSC-2")).toBeNull();

    const refreshed = await runDescriptionBackfill(null, { ...opts, refresh: true, fetchDescriptions: f });
    expect(refreshed).toMatchObject({ scanned: 3, updated: 2, unchanged: 1 }); // DSC-1 already equal
    expect(await desc("DSC-3")).toBe("new");

    const resumed = await runDescriptionBackfill(null, { ...opts, refresh: true, afterId: refreshed.lastId - 1, fetchDescriptions: f });
    expect(resumed.scanned).toBe(1);
  });

  it("only touches bug/defect types unless allTypes is set, and never touches deleted issues", async () => {
    await seedIssue(1);
    const task = await prisma.jiraIssueType.upsert({ where: { name: "Task" }, update: {}, create: { name: "Task" } });
    await prisma.jiraIssue.create({ data: { issueKey: "DSC-2", issueTypeId: task.id } });
    await prisma.jiraIssue.create({ data: { issueKey: "DSC-3", issueTypeId: task.id, deletedAt: new Date() } });
    const f = jiraHas({ "DSC-1": "a", "DSC-2": "b", "DSC-3": "c" });
    await runDescriptionBackfill(null, { ...opts, fetchDescriptions: f });
    expect([await desc("DSC-1"), await desc("DSC-2")]).toEqual(["a", null]);
    await runDescriptionBackfill(null, { ...opts, allTypes: true, fetchDescriptions: f });
    expect([await desc("DSC-2"), await desc("DSC-3")]).toEqual(["b", null]);
  });

  it("does not modify any other column or relationship", async () => {
    await seedIssue(1);
    const before = await prisma.jiraIssue.findUnique({ where: { issueKey: "DSC-1" } });
    await runDescriptionBackfill(null, { ...opts, fetchDescriptions: jiraHas({ "DSC-1": "text" }) });
    const after = await prisma.jiraIssue.findUnique({ where: { issueKey: "DSC-1" } });
    expect({ ...after, description: null }).toEqual({ ...before, description: null });
  });
});

describe("tracker read path", () => {
  it("shows the real description (preview in the list, full text on demand) independent of the missing-fields flag", async () => {
    const long = `Steps to reproduce\n${"line of detail ".repeat(100)}`;
    await seedIssue(1, long);
    await seedIssue(2, "");
    await seedIssue(3); // never synced
    const rows = await loadTrackerRows("all", ["Bug"], []);
    const by = Object.fromEntries(rows.filter((r) => r.key.startsWith("DSC-")).map((r) => [r.key, r]));

    expect(by["DSC-1"]).toMatchObject({ descriptionState: "synced", descriptionLength: long.length });
    expect(by["DSC-1"].description).toBe(long.slice(0, DESCRIPTION_PREVIEW_CHARS)); // preview only, line breaks kept
    expect(by["DSC-1"].description!.length).toBeLessThan(long.length);
    expect(by["DSC-2"]).toMatchObject({ descriptionState: "empty", description: null, descriptionLength: 0 });
    expect(by["DSC-3"]).toMatchObject({ descriptionState: "not_synced", description: null });

    expect(await loadTrackerDescription("DSC-1", ["Bug"], [])).toEqual({ state: "synced", description: long });
    expect(await loadTrackerDescription("DSC-2", ["Bug"], [])).toEqual({ state: "empty", description: "" });
    expect(await loadTrackerDescription("DSC-3", ["Bug"], [])).toEqual({ state: "not_synced", description: "" });
  });

  it("will not serve the description of an issue outside the tracker's scope", async () => {
    const task = await prisma.jiraIssueType.upsert({ where: { name: "Task" }, update: {}, create: { name: "Task" } });
    await prisma.jiraIssue.create({ data: { issueKey: "DSC-7", issueTypeId: task.id, description: "secret" } });
    expect(await loadTrackerDescription("DSC-7", ["Bug"], [])).toBeNull();
    expect(await loadTrackerDescription("DSC-404", ["Bug"], [])).toBeNull();
  });
});

describe("cron tick", () => {
  const jiraHas = (map: Record<string, string>) => async (keys: string[]) => new Map(keys.filter((k) => k in map).map((k) => [k, map[k]]));
  const all = { "DSC-1": "a", "DSC-2": "b", "DSC-3": "c" };
  const T0 = new Date("2026-11-10T00:00:00Z");
  const state = async (): Promise<{ afterId: number; doneAt: string | null } | undefined> => {
    const raw = (await prisma.$queryRaw<{ value: unknown }[]>`select value from settings where key = 'performance.description_backfill'`)[0]?.value;
    return typeof raw === "string" ? JSON.parse(raw) : (raw as { afterId: number; doneAt: string | null } | undefined);
  };

  it("fills everything, then rests: later ticks within 24h do no query and no Jira call", async () => {
    for (let i = 1; i <= 3; i++) await seedIssue(i);
    const fetchDescriptions = vi.fn(jiraHas(all));
    const first = await runDescriptionBackfillTick({ now: T0, delayMs: 0, fetchDescriptions });
    expect(first).toMatchObject({ ran: true, reason: "cycle complete" });
    expect(first.summary).toMatchObject({ scanned: 3, updated: 3 });
    expect(await desc("DSC-3")).toBe("c");

    fetchDescriptions.mockClear();
    await seedIssue(4); // a straggler appearing during the rest period waits for the next cycle
    const resting = await runDescriptionBackfillTick({ now: new Date(T0.getTime() + 3600_000), delayMs: 0, fetchDescriptions });
    expect(resting).toEqual({ ran: false, reason: "cycle complete, next check within 24h" });
    expect(fetchDescriptions).not.toHaveBeenCalled();

    const next = await runDescriptionBackfillTick({ now: new Date(T0.getTime() + 25 * 3600_000), delayMs: 0, fetchDescriptions: jiraHas({ "DSC-4": "d" }) });
    expect(next.summary).toMatchObject({ scanned: 1, updated: 1 });
    expect(await desc("DSC-4")).toBe("d");
  });

  it("uses its time budget, remembers where it stopped, and continues from there on the next tick", async () => {
    for (let i = 1; i <= 3; i++) await seedIssue(i);
    // maxMs 0: the budget is spent immediately, so nothing is scanned and the cursor does not move
    const none = await runDescriptionBackfillTick({ now: T0, maxMs: 0, delayMs: 0, fetchDescriptions: jiraHas(all) });
    expect(none).toMatchObject({ ran: true, reason: "time budget used, continues next tick" });
    expect(none.summary!.scanned).toBe(0);

    let calls = 0;
    const slow = async (keys: string[]) => (++calls, jiraHas(all)(keys));
    // a budget that allows exactly the first batch (batch=50 holds all 3) then stops: the cursor is saved past what was done
    const part = await runDescriptionBackfillTick({ now: T0, maxMs: 1, delayMs: 5, fetchDescriptions: slow });
    expect(part.summary!.scanned).toBe(3);
    expect(calls).toBe(1);
    expect(part.reason).toBe("time budget used, continues next tick");
    expect(await state()).toMatchObject({ doneAt: null });
    expect((await state())!.afterId).toBeGreaterThan(0);

    const rest = await runDescriptionBackfillTick({ now: T0, delayMs: 0, fetchDescriptions: jiraHas(all) });
    expect(rest).toMatchObject({ reason: "cycle complete" }); // nothing left after the cursor
    expect(await desc("DSC-1")).toBe("a");
  });

  it("does not rest after a cycle with failed batches: the next tick retries them from the start", async () => {
    await seedIssue(1);
    let first = true;
    const flaky = async (keys: string[]) => {
      if (first) { first = false; throw new Error("Jira 503"); }
      return jiraHas(all)(keys);
    };
    const bad = await runDescriptionBackfillTick({ now: T0, delayMs: 0, fetchDescriptions: flaky });
    expect(bad).toMatchObject({ ran: true, reason: "cycle finished with failed batches, will retry" });
    expect(await desc("DSC-1")).toBeNull();
    expect(await state()).toEqual({ afterId: 0, doneAt: null });

    const retry = await runDescriptionBackfillTick({ now: new Date(T0.getTime() + 3600_000), delayMs: 0, fetchDescriptions: flaky });
    expect(retry.reason).toBe("cycle complete");
    expect(await desc("DSC-1")).toBe("a");
  });
});
