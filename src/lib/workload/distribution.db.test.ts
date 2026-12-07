import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";

// Phase 4B loader against a real PostgreSQL: one count per issue, existing classification rules, blocked signal, and the visibility boundary.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the workload database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { getPerfConfig } = await import("@/lib/performance/config");
const dist = await import("./distributionLoad");
const PERF = await getPerfConfig();

const ASOF = "2026-03-30";
let manager: User, supervisor: User;
let vis = 0, hid = 0, vis2 = 0;
const ctx = (user: User, ids: number[], restricted: boolean) => ({ user, visibleIds: restricted ? ids : null, restricted, people: ids.map((id) => ({ id, name: `W4 ${id}`, squad: "W4-Alpha" as string | null })), cfg: { useIndonesianHolidays: false, indonesianHolidays: [] }, perf: PERF });

async function clean() {
  await prisma.$executeRawUnsafe(`delete from jira_issue_links where from_key like 'W4-%' or to_key like 'W4-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_sprints where jira_issue_id in (select jira_issue_id from jira_issue_identity where issue_key like 'W4-%')`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key like 'W4-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_sprints where jira_sprint_id in (870001, 870002)`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'W4-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_users where name like 'W4 %'`);
  await prisma.$executeRawUnsafe(`delete from jira_statuses where name like 'W4 %'`);
  await prisma.$executeRawUnsafe(`delete from jira_priorities where name like 'W4 %'`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'w4-%@test.local'`);
}
async function seed() {
  await clean();
  manager = await prisma.user.create({ data: { name: "w4m", email: "w4-m@test.local", role: "manager" } });
  supervisor = await prisma.user.create({ data: { name: "w4s", email: "w4-s@test.local", role: "supervisor" } });
  const ju = async (n: string) => (await prisma.jiraUser.create({ data: { name: `W4 ${n}`, squad: "W4-Alpha" } })).id;
  [vis, hid, vis2] = [await ju("vis"), await ju("hid"), await ju("vis2")];
  const st = async (name: string, cat: string) => (await prisma.jiraStatus.create({ data: { name: `W4 ${name}`, statusCategory: cat } })).id;
  const [todo, prog, done, cancelled] = [await st("To Do", "new"), await st("In Progress", "indeterminate"), await st("Done", "done"), await st("Cancelled", "done")];
  const prHigh = (await prisma.jiraPriority.create({ data: { name: "W4 High" } })).id;
  const mk = (n: number, assigneeId: number | null, statusId: number, o: { sp?: number | null; created?: string; resolved?: string | null; prio?: number | null } = {}) =>
    prisma.jiraIssue.create({ data: { issueKey: `W4-${n}`, summary: `issue ${n}`, assigneeId, statusId, priorityId: o.prio === undefined ? prHigh : o.prio, storyPoint: o.sp === undefined ? 3 : o.sp, createdDate: new Date(`${o.created ?? "2026-03-20"}T05:00:00Z`), resolutionDate: o.resolved ? new Date(`${o.resolved}T05:00:00Z`) : null } });
  await mk(1, vis, prog); await mk(2, vis, todo, { sp: null }); await mk(3, vis2, prog); await mk(4, vis, done, { resolved: "2026-03-25" });
  await mk(5, hid, prog); await mk(6, hid, todo); await mk(7, null, todo); await mk(8, vis, cancelled, { resolved: "2026-03-26" });
  // issue 1 sits in TWO current sprints: it must still be one issue
  for (const [id, name, start] of [[870001, "W4 Sprint A", "2026-03-02"], [870002, "W4 Sprint B", "2026-03-16"]] as const) await prisma.$executeRawUnsafe(`insert into jira_sprints (jira_sprint_id, board_id, name, state, start_at) values (${id}, 1, '${name}', 'active', '${start}T00:00:00Z')`);
  await prisma.$executeRawUnsafe(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (860001, 'W4-1', 'W4')`);
  await prisma.$executeRawUnsafe(`insert into jira_issue_sprints (jira_issue_id, jira_sprint_id, is_current) values (860001, 870001, true), (860001, 870002, true)`);
}
beforeEach(seed);
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe("distribution loader", () => {
  it("counts each issue once, drops cancelled work, and uses the existing done / in-progress classification", async () => {
    const v = await dist.loadDistribution(ctx(manager, [vis, hid, vis2], false), {}, { asOf: ASOF });
    // active: 1,2,3,5,6,7 (4 done, 8 cancelled/done) -> 6 ; in progress: 1,3,5
    expect(v.report.active).toMatchObject({ issues: 6, wip: { issues: 3 }, unassigned: { issues: 1 } });
    expect(v.report.bySprint.find((r) => r.name === "W4 Sprint B")?.issues).toBe(1); // issue 1 once, in its latest sprint
    expect(v.report.bySprint.reduce((s, r) => s + r.issues, 0)).toBe(6);
    expect(v.report.active.points).toEqual({ sum: 15, estimated: 5, missing: 1 });
  });

  it("gives a restricted viewer only their people's issues, everywhere", async () => {
    const v = await dist.loadDistribution(ctx(manager, [vis, vis2], true), {}, { asOf: ASOF });
    expect(v.restricted).toBe(true);
    expect(v.report.active.issues).toBe(3); // 1,2,3 : not 5,6 (hidden) and not the unassigned 7
    expect(v.report.active.unassigned.issues).toBe(0);
    expect(v.people?.map((p) => p.assigneeId).sort()).toEqual([vis, vis2].sort());
    expect(JSON.stringify(v)).not.toMatch(/W4-5|W4-6|W4-7|W4 hid/);
    const d = await dist.loadDrilldown(ctx(manager, [vis, vis2], true), {}, { dimension: "priority", value: "W4 High" }, { asOf: ASOF });
    expect(d.rows.map((r) => r.key)).toEqual(["W4-1", "W4-2", "W4-3"]);
    const all = await dist.loadDrilldown(ctx(manager, [vis, vis2], true), {}, { dimension: "unassigned" }, { asOf: ASOF });
    expect(all.total).toBe(0);
  });

  it("derives filter options from the visible issues only", async () => {
    await prisma.$executeRawUnsafe(`update jira_issues set priority_id = (select id from jira_priorities where name = 'W4 High') where issue_key = 'W4-1'`);
    const hidPrio = await prisma.jiraPriority.create({ data: { name: "W4 HiddenOnly" } });
    await prisma.jiraIssue.update({ where: { issueKey: "W4-5" }, data: { priorityId: hidPrio.id } });
    const v = await dist.loadDistribution(ctx(manager, [vis, vis2], true), {}, { asOf: ASOF });
    expect(v.options.priority).not.toContain("W4 HiddenOnly");
    expect(v.options.engineer?.map((e) => e.name)).not.toContain(`W4 ${hid}`);
  });

  it("gives viewers without individual access no people, no assignee names, and ignores an engineer filter", async () => {
    const c = ctx(supervisor, [vis, hid, vis2], false);
    const v = await dist.loadDistribution(c, { engineer: [vis] }, { asOf: ASOF });
    expect(v.people).toBeNull();
    expect(v.options.engineer).toBeNull();
    expect(v.report.active.issues).toBe(6); // the engineer filter was not honoured
    const d = await dist.loadDrilldown(c, {}, { dimension: "wip" }, { asOf: ASOF });
    expect(d.rows.every((r) => r.assignee === null)).toBe(true);
  });

  it("reports blocked as unknown without any signal, and as a count with one", async () => {
    const none = await dist.loadDistribution(ctx(manager, [vis, hid, vis2], false), {}, { asOf: ASOF });
    expect(none.blockedSignal).toBe(false);
    expect(none.report.active.blocked.issues).toBeNull();
    // a "blocks" link from an unfinished issue (W4-5) onto W4-1, plus a Blocked status in use
    await prisma.jiraIssueLink.create({ data: { fromKey: "W4-5", toKey: "W4-1", linkType: "Blocks", outwardLabel: "blocks", inwardLabel: "is blocked by", syncedAt: new Date() } });
    const some = await dist.loadDistribution(ctx(manager, [vis, hid, vis2], false), {}, { asOf: ASOF });
    expect(some.blockedSignal).toBe(true);
    expect(some.report.active.blocked.issues).toBe(1);
    const d = await dist.loadDrilldown(ctx(manager, [vis, hid, vis2], false), {}, { dimension: "blocked" }, { asOf: ASOF });
    expect(d.rows.map((r) => r.key)).toEqual(["W4-1"]);
    expect(JSON.stringify(d)).not.toContain("W4-5"); // the blocker's key is not exposed
  });

  it("filters narrow within the viewer's scope and never widen it", async () => {
    const v = await dist.loadDistribution(ctx(manager, [vis, vis2], true), { squad: ["W4-Alpha"], priority: ["W4 High"] }, { asOf: ASOF });
    expect(v.report.active.issues).toBe(3);
    const none = await dist.loadDistribution(ctx(manager, [vis, vis2], true), { project: ["NOPE"] }, { asOf: ASOF });
    expect(none.report.active.issues).toBe(0);
  });

  describe("drilldown pagination", () => {
    // extra visible and hidden issues, with keys that sort differently as text vs numbers (W4-10 < W4-2 by code units)
    async function more() {
      const st = (await prisma.jiraStatus.findFirstOrThrow({ where: { name: "W4 In Progress" } })).id;
      const pr = (await prisma.jiraPriority.findFirstOrThrow({ where: { name: "W4 High" } })).id;
      for (let n = 10; n < 35; n++) await prisma.jiraIssue.create({ data: { issueKey: `W4-${n}`, summary: `issue ${n}`, assigneeId: n % 2 ? vis : hid, statusId: st, priorityId: pr, storyPoint: 1, createdDate: new Date("2026-03-20T05:00:00Z") } });
    }
    const wip = { dimension: "wip" } as const;

    it("returns total, page, pageSize, pageCount and the right slice in a stable order", async () => {
      await more();
      const c = ctx(manager, [vis, vis2, hid], false);
      const all = await dist.loadDrilldown(c, {}, wip, { asOf: ASOF, page: 1, pageSize: 100 });
      const keys = all.rows.map((r) => r.key);
      expect(keys).toEqual([...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
      expect(all.total).toBe(keys.length);
      const p1 = await dist.loadDrilldown(c, {}, wip, { asOf: ASOF, page: 1, pageSize: 10 });
      const p2 = await dist.loadDrilldown(c, {}, wip, { asOf: ASOF, page: 2, pageSize: 10 });
      const p3 = await dist.loadDrilldown(c, {}, wip, { asOf: ASOF, page: 3, pageSize: 10 });
      expect(p1).toMatchObject({ total: all.total, page: 1, pageSize: 10, pageCount: Math.ceil(all.total / 10) });
      expect([...p1.rows, ...p2.rows, ...p3.rows].map((r) => r.key)).toEqual(keys.slice(0, 30));
      // the same request twice gives the same page (no drift)
      expect((await dist.loadDrilldown(c, {}, wip, { asOf: ASOF, page: 2, pageSize: 10 })).rows.map((r) => r.key)).toEqual(p2.rows.map((r) => r.key));
    });

    it("defaults to 50 per page and caps pageSize at 100", async () => {
      const c = ctx(manager, [vis, vis2, hid], false);
      expect(await dist.loadDrilldown(c, {}, wip, { asOf: ASOF })).toMatchObject({ page: 1, pageSize: 50 });
      expect((await dist.loadDrilldown(c, {}, wip, { asOf: ASOF, pageSize: 5000 })).pageSize).toBe(100);
    });

    it("counts only visible issues for a restricted viewer, so the total never reveals hidden ones", async () => {
      await more();
      const restricted = await dist.loadDrilldown(ctx(manager, [vis, vis2], true), {}, wip, { asOf: ASOF, pageSize: 100 });
      const full = await dist.loadDrilldown(ctx(manager, [vis, vis2, hid], false), {}, wip, { asOf: ASOF, pageSize: 100 });
      expect(restricted.total).toBeLessThan(full.total);
      expect(restricted.total).toBe(restricted.rows.length);
      expect(restricted.rows.every((r) => [1, 3, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31, 33].includes(Number(r.key.slice(3))))).toBe(true); // vis / vis2 issues only
      expect(restricted.rows.map((r) => r.key)).not.toContain("W4-5");
      // a page size of 1 on a restricted viewer: pageCount equals the visible total, not the global one
      const one = await dist.loadDrilldown(ctx(manager, [vis, vis2], true), {}, wip, { asOf: ASOF, pageSize: 1 });
      expect(one.pageCount).toBe(restricted.total);
    });

    it("applies filters before counting", async () => {
      await more();
      const c = ctx(manager, [vis, vis2, hid], false);
      const none = await dist.loadDrilldown(c, { project: ["NOPE"] }, wip, { asOf: ASOF });
      expect(none).toMatchObject({ total: 0, rows: [], pageCount: 0 });
    });

    it("returns an empty page, with the true total, beyond the last page", async () => {
      await more();
      const c = ctx(manager, [vis, vis2, hid], false);
      const last = await dist.loadDrilldown(c, {}, wip, { asOf: ASOF, pageSize: 10 });
      const beyond = await dist.loadDrilldown(c, {}, wip, { asOf: ASOF, page: last.pageCount + 5, pageSize: 10 });
      expect(beyond.rows).toEqual([]);
      expect(beyond.total).toBe(last.total);
      expect(beyond.pageCount).toBe(last.pageCount);
    });
  });
});
