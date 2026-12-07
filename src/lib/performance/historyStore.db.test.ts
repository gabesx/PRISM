import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Stage 3B changelog event tables against a real, migrated PostgreSQL. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the history database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma, syncDb } = await import("@/lib/db");
const store = await import("./historyStore");

const IDS = { storyPoints: "customfield_10029", storyPointEstimate: "customfield_10016" };
const T1 = new Date("2026-11-01T01:00:00.000Z");
const T2 = new Date("2026-11-02T01:00:00.000Z");
const hist = (id: string, created: string, items: Record<string, unknown>[]) => ({ id, created, items });
const SPRINT = (from: string, to: string) => ({ fieldId: "customfield_10020", field: "Sprint", from, to });
const histories = () => [
  hist("100", "2026-01-05T00:00:00.000Z", [SPRINT("", "7")]),
  hist("101", "2026-01-06T00:00:00.000Z", [{ fieldId: "status", fromString: "To Do", toString: "In Progress" }, { fieldId: "customfield_10029", from: "2", to: "3" }]),
  hist("102", "2026-01-20T00:00:00.000Z", [SPRINT("7", "7, 8"), { fieldId: "resolution", fromString: null, toString: "Done" }]),
];
const input = (over: Partial<Parameters<typeof store.storeIssueHistory>[0]> = {}) => ({ jiraIssueId: "9101", issueKey: "EVT-1", projectKey: "EVT", histories: histories(), total: 3, coverage: "complete" as const, error: null, ...over });
const n = async (t: string) => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from ${t}`))[0].n);

async function clean() {
  for (const t of ["jira_issue_sprint_events", "jira_issue_field_events", "jira_issue_history_coverage"]) await prisma.$executeRawUnsafe(`delete from ${t}`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key like 'EVT-%'`);
}
beforeEach(clean);
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("event persistence", () => {
  it("stores sprint and field events with Jira's event time, and a coverage row", async () => {
    const c = await store.storeIssueHistory(input(), IDS, T1);
    expect(c).toMatchObject({ sprintEventsNew: 2, fieldEventsNew: 3, skippedHistories: 0 });
    const ev = await prisma.$queryRaw<{ h: bigint; s: number; a: string; at: Date; captured: Date }[]>`select history_id h, jira_sprint_id s, action a, event_at at, captured_at captured from jira_issue_sprint_events order by history_id, jira_sprint_id`;
    expect(ev.map((e) => [Number(e.h), e.s, e.a, e.at.toISOString()])).toEqual([[100, 7, "added", "2026-01-05T00:00:00.000Z"], [102, 8, "added", "2026-01-20T00:00:00.000Z"]]);
    expect(ev[0].captured.toISOString()).toBe(T1.toISOString()); // observation time is kept apart from event time
    const [cov] = await prisma.$queryRaw<{ status: string; total: number; fetched: number }[]>`select status, histories_total total, histories_fetched fetched from jira_issue_history_coverage`;
    expect(cov).toEqual({ status: "complete", total: 3, fetched: 3 });
  });

  it("is replay-safe: the same input twice adds nothing and keeps captured_at", async () => {
    await store.storeIssueHistory(input(), IDS, T1);
    const before = [await n("jira_issue_sprint_events"), await n("jira_issue_field_events"), await n("jira_issue_history_coverage")];
    const c = await store.storeIssueHistory(input(), IDS, T2);
    expect(c).toMatchObject({ sprintEventsNew: 0, fieldEventsNew: 0 });
    expect([await n("jira_issue_sprint_events"), await n("jira_issue_field_events"), await n("jira_issue_history_coverage")]).toEqual(before);
    const [{ captured }] = await prisma.$queryRaw<{ captured: Date }[]>`select min(captured_at) captured from jira_issue_sprint_events`;
    expect(captured.toISOString()).toBe(T1.toISOString());
  });

  it("never deletes: a later read with fewer histories keeps every stored event", async () => {
    await store.storeIssueHistory(input(), IDS, T1);
    await store.storeIssueHistory(input({ histories: histories().slice(0, 1), total: 3, coverage: "partial", error: "cut" }), IDS, T2);
    expect(await n("jira_issue_sprint_events")).toBe(2);
    expect(await n("jira_issue_field_events")).toBe(3);
  });

  it("only moves coverage forward: a transient failure after a complete read does not downgrade it", async () => {
    await store.storeIssueHistory(input(), IDS, T1);
    await store.storeIssueHistory(input({ histories: [], total: null, coverage: "unavailable", error: "Jira answered 500" }), IDS, T2);
    const [cov] = await prisma.$queryRaw<{ status: string }[]>`select status from jira_issue_history_coverage`;
    expect(cov.status).toBe("complete");
    // and a partial read upgrades to complete
    await clean();
    await store.storeIssueHistory(input({ histories: histories().slice(0, 1), coverage: "partial", error: "cut" }), IDS, T1);
    await store.storeIssueHistory(input(), IDS, T2);
    expect((await prisma.$queryRaw<{ status: string }[]>`select status from jira_issue_history_coverage`)[0].status).toBe("complete");
  });

  it("downgrades 'complete' to partial when some histories could not be keyed", async () => {
    const hs = [...histories(), hist("not-a-number", "2026-02-01T00:00:00.000Z", [])];
    const c = await store.storeIssueHistory(input({ histories: hs, total: 4 }), IDS, T1);
    expect(c.skippedHistories).toBe(1);
    const [cov] = await prisma.$queryRaw<{ status: string; err: string }[]>`select status, last_error err from jira_issue_history_coverage`;
    expect(cov.status).toBe("partial");
    expect(cov.err).toMatch(/1 histories could not be stored/);
  });

  it("treats a remove and a re-add in different histories as separate events, and equal timestamps by history id", async () => {
    const t = "2026-03-01T00:00:00.000Z";
    await store.storeIssueHistory(input({ histories: [hist("201", t, [SPRINT("", "9")]), hist("200", t, [SPRINT("9", "")]), hist("202", "2026-03-02T00:00:00.000Z", [SPRINT("", "9")])], total: 3 }), IDS, T1);
    expect(await n("jira_issue_sprint_events")).toBe(3);
  });
});

describe("constraints", () => {
  it("rejects an unknown action, field key, source or coverage status, and an event for an unknown issue", async () => {
    await store.storeIssueHistory(input(), IDS, T1);
    const bad = (sql: string) => expect(prisma.$executeRawUnsafe(sql)).rejects.toThrow();
    await bad(`insert into jira_issue_sprint_events (jira_issue_id, jira_sprint_id, history_id, action, event_at, source) values (9101, 1, 1, 'moved', now(), 'changelog_endpoint')`);
    await bad(`insert into jira_issue_sprint_events (jira_issue_id, jira_sprint_id, history_id, action, event_at, source) values (9101, 1, 1, 'added', now(), 'guess')`);
    await bad(`insert into jira_issue_field_events (jira_issue_id, history_id, item_index, field_key, event_at, source) values (9101, 1, 0, 'assignee', now(), 'changelog_endpoint')`);
    await bad(`update jira_issue_history_coverage set status = 'ok'`);
    await bad(`insert into jira_issue_sprint_events (jira_issue_id, jira_sprint_id, history_id, action, event_at, source) values (999999, 1, 1, 'added', now(), 'changelog_endpoint')`);
  });
  it("accepts an event for a sprint this app has never seen (no sprint foreign key)", async () => {
    await store.storeIssueHistory(input({ histories: [hist("300", "2026-01-05T00:00:00.000Z", [SPRINT("", "987654")])], total: 1 }), IDS, T1);
    expect(await n("jira_issue_sprint_events")).toBe(1);
  });
  it("cascades with the issue identity only", async () => {
    await store.storeIssueHistory(input(), IDS, T1);
    await syncDb().$executeRawUnsafe(`delete from jira_issue_identity where issue_key = 'EVT-1'`);
    expect([await n("jira_issue_sprint_events"), await n("jira_issue_field_events"), await n("jira_issue_history_coverage")]).toEqual([0, 0, 0]);
  });
});
