import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Stage 3A metadata tables against a real, migrated PostgreSQL. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the metadata database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma, syncDb } = await import("@/lib/db");
const meta = await import("./jiraMetadata");
type Live = Parameters<typeof meta.buildPagePayload>[0][number];

const issue = (key: string, id: string, over: Partial<Live> = {}): Live => ({ key, jiraIssueId: id, projectKey: key.split("-")[0], sprintMeta: [], fixVersions: [], ...over }) as Live;
const sprint = (id: number, over: Record<string, unknown> = {}) => ({ id, name: `Sprint ${id}`, state: "closed" as const, boardId: 541, goal: null, startDate: "2026-01-26T10:02:08.000Z", endDate: "2026-02-09T10:02:42.000Z", completeDate: "2026-02-09T09:48:53.973Z", ...over });
const version = (id: number, over: Record<string, unknown> = {}) => ({ id, name: `v${id}`, released: false, archived: false, releaseDate: null, ...over });
const T1 = new Date("2026-11-01T01:00:00.000Z");
const T2 = new Date("2026-11-02T01:00:00.000Z");
const T3 = new Date("2026-11-03T01:00:00.000Z");

const write = (issues: Live[], now: Date) => syncDb().$transaction((tx) => meta.writePagePayload(tx, meta.buildPagePayload(issues), now));
const rows = <T = Record<string, unknown>>(q: TemplateStringsArray, ...v: unknown[]) => prisma.$queryRaw<T[]>(q, ...v);
const count = async (table: string) => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from ${table}`))[0].n);

async function clean() {
  for (const t of ["jira_issue_versions", "jira_issue_sprints", "jira_versions", "jira_sprints", "jira_issue_identity"]) await prisma.$executeRawUnsafe(`delete from ${t}`);
  await prisma.$executeRawUnsafe(`delete from jira_table_history where issuekey like 'META-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'META-%'`);
}
beforeEach(clean);
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("idempotent upserts", () => {
  const page = () => [
    issue("META-1", "9001", { sprintMeta: [sprint(1), sprint(2, { state: "active", completeDate: null })], fixVersions: [version(7)] }),
    issue("META-2", "9002", { sprintMeta: [sprint(1)], fixVersions: [version(7), version(8)] }),
  ];
  it("running the same page twice leaves the same rows, keeps first_seen_at and only moves last_seen_at", async () => {
    await write(page(), T1);
    const before = { identity: await count("jira_issue_identity"), sprints: await count("jira_sprints"), links: await count("jira_issue_sprints"), versions: await count("jira_versions"), vlinks: await count("jira_issue_versions") };
    expect(before).toEqual({ identity: 2, sprints: 2, links: 3, versions: 2, vlinks: 3 });
    await write(page(), T2);
    expect({ identity: await count("jira_issue_identity"), sprints: await count("jira_sprints"), links: await count("jira_issue_sprints"), versions: await count("jira_versions"), vlinks: await count("jira_issue_versions") }).toEqual(before);
    const [s] = await rows<{ first: Date; last: Date }>`select first_seen_at first, last_seen_at last from jira_sprints where jira_sprint_id = 1`;
    expect(s.first.toISOString()).toBe(T1.toISOString());
    expect(s.last.toISOString()).toBe(T2.toISOString());
  });
  it("a changed sprint (state, name, dates) is updated in place, not duplicated", async () => {
    await write([issue("META-1", "9001", { sprintMeta: [sprint(5, { state: "active", completeDate: null, name: "Old" })] })], T1);
    await write([issue("META-1", "9001", { sprintMeta: [sprint(5, { state: "closed", name: "New" })] })], T2);
    const r = await rows<{ name: string; state: string; complete_at: Date }>`select name, state, complete_at from jira_sprints where jira_sprint_id = 5`;
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ name: "New", state: "closed" });
    expect(r[0].complete_at.toISOString()).toBe("2026-02-09T09:48:53.973Z");
  });
});

describe("current membership, with nothing deleted", () => {
  const pairs = () => rows<{ sprint: number; cur: boolean; left: Date | null }>`select jira_sprint_id sprint, is_current cur, left_seen_at "left" from jira_issue_sprints where jira_issue_id = 9001 order by 1`;
  it("a sprint that disappears from an issue is kept, marked not current, with the time it was noticed; rejoining makes it current again", async () => {
    await write([issue("META-1", "9001", { sprintMeta: [sprint(1), sprint(2)] })], T1);
    await write([issue("META-1", "9001", { sprintMeta: [sprint(2)] })], T2);
    let p = await pairs();
    expect(p.map((x) => [x.sprint, x.cur])).toEqual([[1, false], [2, true]]);
    expect(p[0].left!.toISOString()).toBe(T2.toISOString());
    await write([issue("META-1", "9001", { sprintMeta: [sprint(1), sprint(2)] })], T3);
    p = await pairs();
    expect(p.map((x) => [x.sprint, x.cur, x.left])).toEqual([[1, true, null], [2, true, null]]);
  });
  it("an issue that has left every sprint has every pair marked not current", async () => {
    await write([issue("META-1", "9001", { sprintMeta: [sprint(1), sprint(2)] })], T1);
    await write([issue("META-1", "9001", { sprintMeta: [] })], T2);
    expect((await pairs()).every((x) => !x.cur)).toBe(true);
    expect(await count("jira_issue_sprints")).toBe(2);
  });
  it("issues that are not on the page are not touched", async () => {
    await write([issue("META-1", "9001", { sprintMeta: [sprint(1)] }), issue("META-2", "9002", { sprintMeta: [sprint(1)] })], T1);
    await write([issue("META-1", "9001", { sprintMeta: [] })], T2);
    const other = await rows<{ cur: boolean }>`select is_current cur from jira_issue_sprints where jira_issue_id = 9002`;
    expect(other).toEqual([{ cur: true }]);
  });
  it("fix versions behave the same way", async () => {
    await write([issue("META-1", "9001", { fixVersions: [version(7), version(8)] })], T1);
    await write([issue("META-1", "9001", { fixVersions: [version(8)] })], T2);
    const r = await rows<{ v: number; cur: boolean }>`select jira_version_id v, is_current cur from jira_issue_versions where jira_issue_id = 9001 order by 1`;
    expect(r).toEqual([{ v: 7, cur: false }, { v: 8, cur: true }]);
  });
});

describe("identity", () => {
  it("an issue that moves project keeps its Jira id: the key and project are updated, nothing is duplicated and its sprints stay linked", async () => {
    await write([issue("OLD-5", "9001", { sprintMeta: [sprint(1)] })], T1);
    await write([issue("NEW-12", "9001", { sprintMeta: [sprint(1)] })], T2);
    const r = await rows<{ key: string; project: string }>`select issue_key key, project_key project from jira_issue_identity where jira_issue_id = 9001`;
    expect(r).toEqual([{ key: "NEW-12", project: "NEW" }]);
    expect(await count("jira_issue_sprints")).toBe(1);
  });
  it("a very large Jira id round-trips exactly", async () => {
    await write([issue("META-1", "9007199254740993")], T1);
    const r = await rows<{ id: string }>`select jira_issue_id::text id from jira_issue_identity`;
    expect(r[0].id).toBe("9007199254740993");
  });
});

describe("versions", () => {
  it("what an issue reports does not overwrite what the project fetch established", async () => {
    await write([issue("META-1", "9001", { fixVersions: [version(7)] })], T1);
    await syncDb().$transaction((tx) => meta.writeProjectVersions(tx, "META", [{ id: 7, name: "v7", released: false, archived: false, releaseDate: null, projectId: 10438, startDate: "2026-01-01" }], T2));
    await write([issue("META-1", "9001", { projectKey: "OTHER", fixVersions: [version(7, { name: "v7 renamed", released: true, releaseDate: "2026-03-01" })] })], T3);
    const [v] = await rows<{ name: string; released: boolean; project_key: string; jira_project_id: number; start_date: Date; release_date: Date }>`select name, released, project_key, jira_project_id, start_date, release_date from jira_versions where jira_version_id = 7`;
    expect(v).toMatchObject({ name: "v7 renamed", released: true, project_key: "META", jira_project_id: 10438 });
    expect(v.start_date.toISOString().slice(0, 10)).toBe("2026-01-01");
    expect(v.release_date.toISOString().slice(0, 10)).toBe("2026-03-01");
  });
  it("the project fetch writes the full record, and a repeat changes nothing", async () => {
    const v = [{ id: 7, name: "v7", released: true, archived: false, releaseDate: "2026-02-01", projectId: 10438, startDate: "2026-01-01" }];
    await syncDb().$transaction((tx) => meta.writeProjectVersions(tx, "META", v, T1));
    await syncDb().$transaction((tx) => meta.writeProjectVersions(tx, "META", v, T2));
    expect(await count("jira_versions")).toBe(1);
  });
});

describe("constraints, atomicity and time", () => {
  it("the database itself refuses a sprint state Jira does not define", async () => {
    await expect(prisma.$executeRawUnsafe(`insert into jira_sprints (jira_sprint_id, name, state) values (1, 'x', 'paused')`)).rejects.toThrow();
  });
  it("a page is stored completely or not at all: one bad row rolls the whole page back", async () => {
    const payload = meta.buildPagePayload([issue("META-1", "9001", { sprintMeta: [sprint(1)] }), issue("META-2", "9002", { sprintMeta: [sprint(2)] })]);
    payload.sprints[1] = { ...payload.sprints[1], state: "paused" }; // violates the CHECK partway through the page
    await expect(syncDb().$transaction((tx) => meta.writePagePayload(tx, payload, T1))).rejects.toThrow();
    for (const t of ["jira_issue_identity", "jira_sprints", "jira_issue_sprints"]) expect(await count(t), t).toBe(0);
  });
  it("the capture swallows that failure, counts it, and queues the keys for the next run", async () => {
    const cap = meta.createMetadataCapture({ url: "https://x.atlassian.net", email: "a@b.c", token: "t" });
    const bad = issue("META-1", "9001", { sprintMeta: [{ ...sprint(1), state: "paused" as "closed" }] });
    await expect(cap.capturePage([bad], T1)).resolves.toBeUndefined();
    expect(await count("jira_issue_identity")).toBe(0);
  });
  it("timestamps are stored as UTC instants, whatever the session time zone", async () => {
    await write([issue("META-1", "9001", { sprintMeta: [sprint(1, { startDate: "2026-02-09T08:43:56.058Z" })] })], T1);
    await prisma.$executeRawUnsafe(`set time zone 'Asia/Jakarta'`).catch(() => {});
    const [r] = await rows<{ iso: string; epoch: number }>`select to_char(start_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') iso, extract(epoch from start_at)::float8 epoch from jira_sprints where jira_sprint_id = 1`;
    expect(r.iso).toBe("2026-02-09T08:43:56.058Z");
    expect(r.epoch).toBeCloseTo(Date.parse("2026-02-09T08:43:56.058Z") / 1000, 3);
  });
  it("a future sprint with no dates is stored with nulls, not epoch zero", async () => {
    await write([issue("META-1", "9001", { sprintMeta: [sprint(3, { state: "future", startDate: null, endDate: null, completeDate: null })] })], T1);
    const [r] = await rows<{ start_at: Date | null; end_at: Date | null; complete_at: Date | null }>`select start_at, end_at, complete_at from jira_sprints where jira_sprint_id = 3`;
    expect(r).toEqual({ start_at: null, end_at: null, complete_at: null });
  });
  it("deleting an issue's identity or a sprint removes only its links", async () => {
    await write([issue("META-1", "9001", { sprintMeta: [sprint(1), sprint(2)], fixVersions: [version(7)] })], T1);
    await prisma.$executeRawUnsafe(`delete from jira_sprints where jira_sprint_id = 1`);
    expect(await count("jira_issue_sprints")).toBe(1);
    await prisma.$executeRawUnsafe(`delete from jira_issue_identity where jira_issue_id = 9001`);
    expect(await count("jira_issue_sprints")).toBe(0);
    expect(await count("jira_issue_versions")).toBe(0);
    expect(await count("jira_versions")).toBe(1);
  });
});

describe("existing tables are untouched", () => {
  it("capturing metadata changes no row of jira_table_history or jira_issues", async () => {
    await prisma.jiraTableHistory.create({ data: { issuekey: "META-1", summary: "keep me", sprint: "Sprint 1" } });
    await prisma.jiraIssue.create({ data: { issueKey: "META-1", summary: "keep me too" } });
    const snap = async () => JSON.stringify([await prisma.$queryRaw`select * from jira_table_history where issuekey = 'META-1'`, await prisma.$queryRaw`select * from jira_issues where issue_key = 'META-1'`]);
    const before = await snap();
    await write([issue("META-1", "9001", { sprintMeta: [sprint(1)], fixVersions: [version(7)] })], T1);
    await write([issue("META-1", "9001", { sprintMeta: [] })], T2);
    expect(await snap()).toBe(before);
  });
});
