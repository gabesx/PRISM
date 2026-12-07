import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Stage 3C loader against a real, migrated PostgreSQL: figures AND the visibility boundary. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the sprint analytics database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const load = await import("./load");

const SPRINT = 880001;
const NOW = new Date("2026-03-01T00:00:00.000Z");
let visibleUser = 0;
let hiddenUser = 0;

async function clean() {
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key like 'SAN-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_sprints where jira_sprint_id = ${SPRINT}`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'SAN-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_users where name like 'SAN %'`);
  await prisma.$executeRawUnsafe(`delete from jira_statuses where name in ('SAN To Do', 'SAN Done')`);
}

async function seed() {
  await clean();
  const u = async (name: string) => (await prisma.$queryRawUnsafe<{ id: number }[]>(`insert into jira_users (name, created_at, updated_at) values ('${name}', now(), now()) returning id`))[0].id;
  visibleUser = await u("SAN Visible");
  hiddenUser = await u("SAN Hidden");
  const st = async (name: string, cat: string) => (await prisma.$queryRawUnsafe<{ id: number }[]>(`insert into jira_statuses (name, status_category, created_at, updated_at) values ('${name}', '${cat}', now(), now()) returning id`))[0].id;
  const todo = await st("SAN To Do", "new");
  const doneId = await st("SAN Done", "done");
  await prisma.$executeRawUnsafe(`insert into jira_sprints (jira_sprint_id, board_id, name, state, start_at, end_at, complete_at) values (${SPRINT}, 541, 'SAN Sprint', 'closed', '2026-02-01T00:00:00Z', '2026-02-15T00:00:00Z', '2026-02-15T00:00:00Z')`);
  // 1: visible, committed, delivered   2: visible, committed, not done   3: hidden, committed, delivered   4: unassigned, added after start, delivered
  const issues: Array<[number, number, number | null, number, boolean, number | null]> = [[1, 9101, visibleUser, doneId, true, 5], [2, 9102, visibleUser, todo, true, 3], [3, 9103, hiddenUser, doneId, true, 13], [4, 9104, null, doneId, true, 2]];
  for (const [n, jid, assignee, status, , pts] of issues) {
    await prisma.$executeRawUnsafe(`insert into jira_issues (issue_key, summary, created_date, assignee_id, status_id, story_point, created_at, updated_at) values ('SAN-${n}', 'issue ${n}', '2026-01-10T00:00:00Z', ${assignee ?? "null"}, ${status}, ${pts}, now(), now())`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (${jid}, 'SAN-${n}', 'SAN')`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_sprints (jira_issue_id, jira_sprint_id, is_current) values (${jid}, ${SPRINT}, true)`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_total, histories_fetched, source) values (${jid}, 'complete', 2, 2, 'changelog_endpoint')`);
    const added = n === 4 ? "2026-02-05T00:00:00Z" : "2026-01-15T00:00:00Z";
    await prisma.$executeRawUnsafe(`insert into jira_issue_sprint_events (jira_issue_id, jira_sprint_id, history_id, action, event_at, source) values (${jid}, ${SPRINT}, ${jid * 10}, 'added', '${added}', 'changelog_endpoint')`);
    if (status === doneId) {
      await prisma.$executeRawUnsafe(`insert into jira_issue_field_events (jira_issue_id, history_id, item_index, field_key, from_value, to_value, event_at, source) values (${jid}, ${jid * 10 + 1}, 0, 'status', 'SAN To Do', 'SAN Done', '2026-02-10T00:00:00Z', 'changelog_endpoint'), (${jid}, ${jid * 10 + 1}, 1, 'resolution', null, 'Done', '2026-02-10T00:00:00Z', 'changelog_endpoint')`);
    }
  }
}

beforeEach(seed);
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("figures for an unrestricted viewer", () => {
  it("counts every issue and labels the evidence", async () => {
    const r = (await load.loadSprintReport({ allowed: null }, {}, SPRINT, NOW))!;
    expect(r.issues.map((i) => i.key).sort()).toEqual(["SAN-1", "SAN-2", "SAN-3", "SAN-4"]);
    expect(r.committed).toMatchObject({ count: 3, points: 21, evidence: "reconstructed" });
    expect(r.completedCommitted.count).toBe(2);
    expect(r.addedAfterStart.count).toBe(1);
    expect(r.carryOver.count).toBe(1);
    expect(r.completionRate.rateCount).toBeCloseTo(2 / 3);
    expect(r.burndown.evidence).toBe("reconstructed");
  });
  it("marks the sprint incomplete when one issue's history was never read", async () => {
    await prisma.$executeRawUnsafe(`delete from jira_issue_history_coverage where jira_issue_id = 9102`);
    const r = (await load.loadSprintReport({ allowed: null }, {}, SPRINT, NOW))!;
    expect(r.committed.evidence).toBe("incomplete");
    expect(r.burndown.days).toEqual([]);
  });
});

describe("a restricted viewer never receives data outside their scope", () => {
  const scope = () => ({ allowed: [visibleUser] });
  it("report contains only their issues and the aggregates are computed from only those", async () => {
    const r = (await load.loadSprintReport(scope(), {}, SPRINT, NOW))!;
    expect(r.issues.map((i) => i.key).sort()).toEqual(["SAN-1", "SAN-2"]);
    expect(r.committed).toMatchObject({ count: 2, points: 8 }); // the hidden 13-point issue is not in the total
    expect(r.delivered.count).toBe(1);
    expect(JSON.stringify(r)).not.toMatch(/SAN-3|SAN-4|issue 3|issue 4/);
  });
  it("unassigned issues are hidden from restricted viewers", async () => {
    const r = (await load.loadSprintReport(scope(), {}, SPRINT, NOW))!;
    expect(r.issues.find((i) => i.key === "SAN-4")).toBeUndefined();
  });
  it("an empty scope sees nothing: no issues, no sprint in the list, no trend", async () => {
    const empty = { allowed: [] as number[] };
    const r = (await load.loadSprintReport(empty, {}, SPRINT, NOW))!;
    expect(r.issues).toEqual([]);
    expect((await load.loadSprintList(empty, {})).find((s) => s.id === SPRINT)).toBeUndefined();
  });
  it("a sprint with no visible issue is not listed for them, and listed with the right count when it has", async () => {
    expect((await load.loadSprintList({ allowed: [hiddenUser] }, {})).find((s) => s.id === SPRINT)?.issues).toBe(1);
    expect((await load.loadSprintList(scope(), {})).find((s) => s.id === SPRINT)?.issues).toBe(2);
    expect((await load.loadSprintList({ allowed: null }, {})).find((s) => s.id === SPRINT)?.issues).toBe(4);
  });
  it("filters can only narrow: a project or board filter never widens the scope", async () => {
    expect((await load.loadSprintList(scope(), { project: "SAN" })).find((s) => s.id === SPRINT)?.issues).toBe(2);
    expect((await load.loadSprintList(scope(), { project: "OTHER" })).find((s) => s.id === SPRINT)).toBeUndefined();
    expect((await load.loadSprintList(scope(), { board: 999 })).find((s) => s.id === SPRINT)).toBeUndefined();
    expect(await load.loadSprintReport(scope(), { board: 999 }, SPRINT, NOW)).toBeNull();
  });
  it("rejects a malformed project filter instead of putting it in SQL", async () => {
    expect(load.cleanProject("SAN'); DROP TABLE x;--")).toBeNull();
    expect(load.cleanProject("san")).toBe("SAN");
  });
});

describe("filter options", () => {
  it("offers only projects and squads drawn from the viewer's scope", async () => {
    expect((await load.loadFilterOptions({ allowed: [visibleUser], squads: ["Alpha"] })).projects).toContain("SAN");
    expect((await load.loadFilterOptions({ allowed: [], squads: [] })).projects).not.toContain("SAN");
    expect((await load.loadFilterOptions({ allowed: [visibleUser], squads: ["Alpha"] })).squads).toEqual(["Alpha"]);
  });
});
