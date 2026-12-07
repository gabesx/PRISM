import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";

// Phase 4C pipeline against a real PostgreSQL: reproducibility, scenario isolation, and the visibility boundary.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the forecast database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { getPerfConfig } = await import("@/lib/performance/config");
const run = await import("./run");
const PERF = await getPerfConfig();

const SQUAD = "F4-Alpha";
const ASOF = "2026-03-02";
const SPRINTS = [[880101, "2026-01-05", "2026-01-16"], [880102, "2026-01-19", "2026-01-30"], [880103, "2026-02-02", "2026-02-13"], [880104, "2026-02-16", "2026-02-27"]] as const;
const FUTURE = 880110;
const HIDDEN_SPRINT = 880111; // contains only the hidden person's work
let manager: User, supervisor: User;
let u: number[] = [];
let hidden = 0;
const ctx = (user: User, ids: number[], restricted = false) => ({ user, visibleIds: restricted ? ids : null, restricted, people: ids.map((id) => ({ id, name: `F4 ${id}`, squad: SQUAD as string | null })), cfg: { useIndonesianHolidays: false, indonesianHolidays: [] }, perf: PERF });

async function clean() {
  const k = `like 'F4-%'`;
  await prisma.$executeRawUnsafe(`delete from jira_issue_field_events where jira_issue_id in (select jira_issue_id from jira_issue_identity where issue_key ${k})`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_sprint_events where jira_issue_id in (select jira_issue_id from jira_issue_identity where issue_key ${k})`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_history_coverage where jira_issue_id in (select jira_issue_id from jira_issue_identity where issue_key ${k})`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_sprints where jira_issue_id in (select jira_issue_id from jira_issue_identity where issue_key ${k})`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key ${k}`);
  await prisma.$executeRawUnsafe(`delete from jira_sprints where jira_sprint_id between 880101 and 880120`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key ${k}`);
  await prisma.$executeRawUnsafe(`delete from planning_scenarios where squad like 'F4-%'`);
  await prisma.$executeRawUnsafe(`delete from audit_logs where resource_type in ('planning_scenario')`);
  await prisma.$executeRawUnsafe(`delete from jira_users where name like 'F4 %'`);
  await prisma.$executeRawUnsafe(`delete from jira_statuses where name like 'F4 %'`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'f4-%@test.local'`);
}

async function seed() {
  await clean();
  manager = await prisma.user.create({ data: { name: "f4m", email: "f4-m@test.local", role: "manager" } });
  supervisor = await prisma.user.create({ data: { name: "f4s", email: "f4-s@test.local", role: "supervisor" } });
  u = [];
  for (const n of ["a", "b", "c"]) u.push((await prisma.jiraUser.create({ data: { name: `F4 ${n}`, squad: SQUAD } })).id);
  hidden = (await prisma.jiraUser.create({ data: { name: "F4 hidden", squad: SQUAD } })).id;
  for (const id of [...u, hidden]) {
    await prisma.capacityMembership.create({ data: { jiraUserId: id, squad: SQUAD, allocationPct: 100, validFrom: new Date("2026-01-01") } });
    await prisma.capacitySchedule.create({ data: { jiraUserId: id, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5], validFrom: new Date("2026-01-01") } });
  }
  const st = async (name: string, cat: string) => (await prisma.jiraStatus.create({ data: { name: `F4 ${name}`, statusCategory: cat } })).id;
  const todo = await st("To Do", "new");
  const done = await st("Done", "done");
  let n = 0, jid = 990000;
  const mk = async (sprintId: number, start: string, end: string | null, assignee: number, points: number, isDone: boolean, state: "closed" | "future") => {
    n++; jid++;
    await prisma.jiraIssue.create({ data: { issueKey: `F4-${n}`, summary: `f4 ${n}`, assigneeId: assignee, statusId: isDone ? done : todo, storyPoint: points, createdDate: new Date("2025-12-01T00:00:00Z"), resolutionDate: isDone ? new Date(`${end}T00:00:00Z`) : null } });
    await prisma.$executeRawUnsafe(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (${jid}, 'F4-${n}', 'F4')`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_sprints (jira_issue_id, jira_sprint_id, is_current) values (${jid}, ${sprintId}, true)`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_total, histories_fetched, source) values (${jid}, 'complete', 2, 2, 'changelog_endpoint')`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_sprint_events (jira_issue_id, jira_sprint_id, history_id, action, event_at, source) values (${jid}, ${sprintId}, ${jid * 10}, 'added', '${start}T00:00:00Z'::timestamptz - interval '1 day', 'changelog_endpoint')`);
    if (isDone && state === "closed") await prisma.$executeRawUnsafe(`insert into jira_issue_field_events (jira_issue_id, history_id, item_index, field_key, from_value, to_value, event_at, source) values (${jid}, ${jid * 10 + 1}, 0, 'status', 'F4 To Do', 'F4 Done', '${end}T00:00:00Z'::timestamptz - interval '2 days', 'changelog_endpoint'), (${jid}, ${jid * 10 + 1}, 1, 'resolution', null, 'Done', '${end}T00:00:00Z'::timestamptz - interval '2 days', 'changelog_endpoint')`);
  };
  for (const [id, s, e] of SPRINTS) {
    await prisma.$executeRawUnsafe(`insert into jira_sprints (jira_sprint_id, board_id, name, state, start_at, end_at, complete_at) values (${id}, 7, 'F4 ${id}', 'closed', '${s}T00:00:00Z', '${e}T00:00:00Z', '${e}T00:00:00Z')`);
    await mk(id, s, e, u[0], 8, true, "closed"); await mk(id, s, e, u[1], 8, true, "closed"); await mk(id, s, e, u[2], 4, false, "closed");
  }
  await prisma.$executeRawUnsafe(`insert into jira_sprints (jira_sprint_id, board_id, name, state, start_at, end_at) values (${FUTURE}, 7, 'F4 Next', 'future', '2026-03-02T00:00:00Z', '2026-03-13T00:00:00Z')`);
  for (let k = 0; k < 5; k++) await mk(FUTURE, "2026-03-02", null, u[k % 3], 5, false, "future");
  await prisma.$executeRawUnsafe(`insert into jira_sprints (jira_sprint_id, board_id, name, state, start_at, end_at) values (${HIDDEN_SPRINT}, 8, 'F4 Hidden', 'future', '2026-03-16T00:00:00Z', '2026-03-27T00:00:00Z')`);
  await mk(HIDDEN_SPRINT, "2026-03-16", null, hidden, 3, false, "future");
}
beforeEach(seed);
afterAll(async () => { await clean(); await prisma.$disconnect(); });

const planningCounts = async () => ({
  m: await prisma.capacityMembership.count(), s: await prisma.capacitySchedule.count(), a: await prisma.capacityAdjustment.count(), l: await prisma.personLeaveDay.count(),
});

describe("forecast pipeline", () => {
  it("forecasts a future sprint from past sprints with known capacity, in story points", async () => {
    const r = await run.forecastSquad(ctx(manager, [...u, hidden]), { squad: SQUAD, sprintId: FUTURE, asOf: ASOF });
    expect(r.message).toBeNull();
    expect(r.history).toHaveLength(4);
    expect(r.history.every((h) => h.capacityComplete && h.deliveryHours === 320)).toBe(true); // 4 people x 10 days x 8h
    expect(r.baseline?.status).toBe("ok");
    expect(r.baseline?.demand.points).toBe(25);
    expect(r.baseline?.scenarios?.[1].completablePoints).toBe(16 * 320 / 320 * 1); // rate 16 delivered/320h x 320h
    expect(r.baseline?.method.name).toMatch(/per delivery hour/);
  });

  it("is reproducible for a pinned date", async () => {
    const a = await run.forecastSquad(ctx(manager, [...u, hidden]), { squad: SQUAD, sprintId: FUTURE, asOf: ASOF });
    const b = await run.forecastSquad(ctx(manager, [...u, hidden]), { squad: SQUAD, sprintId: FUTURE, asOf: ASOF });
    expect({ ...a, generatedAt: "" }).toEqual({ ...b, generatedAt: "" });
  });

  it("a what-if scenario changes the scenario result and nothing in the database", async () => {
    const before = await planningCounts();
    const r = await run.forecastSquad(ctx(manager, [...u, hidden]), { squad: SQUAD, sprintId: FUTURE, asOf: ASOF, ops: [{ type: "person_unavailable", jiraUserId: u[0], startDate: "2026-03-02", endDate: "2026-03-06" }, { type: "scope_change", percent: 20 }] });
    expect(r.scenario?.capacity.deliveryHours).toBe(280);
    expect(r.baseline?.capacity.deliveryHours).toBe(320);
    expect(r.scenario?.demand.points).toBe(30);
    expect(r.scenario?.notes.length).toBe(2);
    expect(await planningCounts()).toEqual(before);
  });

  it("states insufficient data when the target capacity is unknown, instead of a number", async () => {
    await prisma.capacitySchedule.deleteMany({ where: { jiraUserId: u[0] } });
    const r = await run.forecastSquad(ctx(manager, [...u, hidden]), { squad: SQUAD, sprintId: FUTURE, asOf: ASOF });
    expect(r.baseline?.status).toBe("insufficient_data");
    expect(r.baseline?.scenarios).toBeNull();
  });

  it("never includes people or issues outside the viewer's scope", async () => {
    const full = await run.forecastSquad(ctx(manager, [...u, hidden]), { squad: SQUAD, sprintId: FUTURE, asOf: ASOF });
    const r = await run.forecastSquad(ctx(manager, u, true), { squad: SQUAD, sprintId: FUTURE, asOf: ASOF });
    expect(r.baseline?.capacity.deliveryHours).toBe(240); // 3 visible people, not 4
    expect(full.baseline?.capacity.deliveryHours).toBe(320);
    expect(r.restricted).toBe(true);
  });

  it("refuses a small squad to a viewer without individual access", async () => {
    const r = await run.forecastSquad(ctx(supervisor, [u[0], u[1]], true), { squad: SQUAD, sprintId: FUTURE, asOf: ASOF });
    expect(r.suppressed).toBe(true);
    expect(r.baseline).toBeNull();
  });

  it("saves only operations, hides scenarios that name people the viewer cannot see, and audits", async () => {
    const full = ctx(manager, [...u, hidden]);
    const ops = [{ type: "person_unavailable" as const, jiraUserId: hidden, startDate: "2026-03-02", endDate: "2026-03-03" }];
    const saved = await run.saveScenario(full, { squad: SQUAD, name: "F4 hidden away", target: { sprintId: FUTURE }, ops });
    await expect(run.saveScenario(full, { squad: SQUAD, name: "F4 hidden away", target: { sprintId: FUTURE }, ops })).rejects.toMatchObject({ status: 409 });
    expect((await run.listScenarios(full, SQUAD)).map((s) => s.id)).toContain(saved.id);
    expect(await run.listScenarios(ctx(manager, u, true), SQUAD)).toEqual([]);
    await expect(run.saveScenario(ctx(manager, u, true), { squad: SQUAD, name: "F4 probe", target: { sprintId: FUTURE }, ops })).rejects.toMatchObject({ status: 404 });
    await expect(run.saveScenario(ctx(supervisor, u), { squad: SQUAD, name: "F4 sup", target: { sprintId: FUTURE }, ops: [] })).rejects.toMatchObject({ status: 403 });
    expect(await prisma.auditLog.count({ where: { action: "forecast.scenario.saved", resourceId: String(saved.id) } })).toBe(1);
  });
  describe("saved target", () => {
    const period = { start: "2026-03-02", end: "2026-03-13", demandPoints: 20, asOf: ASOF };

    it("saves, lists and restores the target with the scenario (sprint and custom period)", async () => {
      const full = ctx(manager, [...u, hidden]);
      const ops = [{ type: "scope_change" as const, percent: 10 }];
      await run.saveScenario(full, { squad: SQUAD, name: "F4 by sprint", target: { sprintId: FUTURE, demandPoints: 12 }, ops });
      await run.saveScenario(full, { squad: SQUAD, name: "F4 by period", target: period, ops });
      await run.saveScenario(full, { squad: SQUAD, name: "F4 with person", target: period, ops: [{ type: "person_unavailable" as const, jiraUserId: u[0], startDate: "2026-03-02", endDate: "2026-03-03" }] });
      const withPerson = (await run.listScenarios(full, SQUAD)).find((s) => s.name === "F4 with person")!;
      expect(Object.keys(withPerson.people)).toEqual([String(u[0])]); // names come back so a restored scenario reads by name, not "Person #id"
      expect(typeof withPerson.people[u[0]]).toBe("string");
      const list = await run.listScenarios(full, SQUAD);
      const bySprint = list.find((s) => s.name === "F4 by sprint")!;
      const byPeriod = list.find((s) => s.name === "F4 by period")!;
      expect(bySprint.target).toEqual({ status: "saved", target: { v: 1, sprintId: FUTURE, start: null, end: null, demandPoints: 12, asOf: null } });
      expect(byPeriod.target).toEqual({ status: "saved", target: { v: 1, sprintId: null, ...period } });
      const { restoreScenario } = await import("./scenario");
      expect(restoreScenario(byPeriod)).toMatchObject({ ok: true, restored: { ops, target: { squad: SQUAD, start: "2026-03-02", end: "2026-03-13", demand: "20", asOf: ASOF } } });
      expect(await prisma.planningScenario.findFirst({ where: { name: "F4 by sprint" } })).toMatchObject({ target: { v: 1, sprintId: FUTURE } });
    });

    it("refuses an invalid or missing target on save", async () => {
      const full = ctx(manager, [...u, hidden]);
      for (const target of [undefined, {}, { start: "2026-03-13", end: "2026-03-02" }, { sprintId: -1 }]) {
        await expect(run.saveScenario(full, { squad: SQUAD, name: "F4 bad", target, ops: [] }), JSON.stringify(target)).rejects.toMatchObject({ status: 422 });
      }
      expect(await prisma.planningScenario.count({ where: { name: "F4 bad" } })).toBe(0);
    });

    it("lists a legacy row (no versioned target) as 'target not saved' without crashing", async () => {
      await prisma.planningScenario.create({ data: { squad: SQUAD, name: "F4 legacy", target: {}, ops: [{ type: "scope_change", percent: 5 }] } });
      await prisma.planningScenario.create({ data: { squad: SQUAD, name: "F4 legacy2", target: { sprintId: FUTURE, start: null, end: null, demandPoints: null }, ops: [] } });
      const list = await run.listScenarios(ctx(manager, [...u, hidden]), SQUAD);
      expect(list.find((s) => s.name === "F4 legacy")?.target).toEqual({ status: "not_saved" });
      expect(list.find((s) => s.name === "F4 legacy2")?.target).toEqual({ status: "not_saved" });
    });

    it("a restricted viewer can neither save nor restore a target sprint they cannot see", async () => {
      const full = ctx(manager, [...u, hidden]);
      const restricted = ctx(manager, u, true);
      const saved = await run.saveScenario(full, { squad: SQUAD, name: "F4 hidden target", target: { sprintId: HIDDEN_SPRINT }, ops: [] });
      await run.saveScenario(full, { squad: SQUAD, name: "F4 visible target", target: { sprintId: FUTURE }, ops: [] });
      expect((await run.listScenarios(full, SQUAD)).map((s) => s.id)).toContain(saved.id);
      expect((await run.listScenarios(restricted, SQUAD)).map((s) => s.name)).toEqual(["F4 visible target"]);
      await expect(run.saveScenario(restricted, { squad: SQUAD, name: "F4 probe2", target: { sprintId: HIDDEN_SPRINT }, ops: [] })).rejects.toMatchObject({ status: 404 });
      await expect(run.deleteScenario(restricted, saved.id)).rejects.toMatchObject({ status: 404 });
    });
  });

  describe("people search", () => {
    it("matches name or email case-insensitively, bounded to 20, returning only id, name and squad", async () => {
      await prisma.jiraUser.update({ where: { id: u[0] }, data: { email: "Secret.Person@example.com" } });
      const full = { ...ctx(manager, [...u, hidden]), people: (await prisma.jiraUser.findMany({ where: { id: { in: [...u, hidden] } } })).map((p) => ({ id: p.id, name: p.name, squad: p.squad })) };
      const byName = await run.searchPeople(full, { q: "f4 A", squad: SQUAD });
      expect(byName).toEqual([{ id: u[0], name: "F4 a", squad: SQUAD }]);
      expect((await run.searchPeople(full, { q: "SECRET.person@", squad: SQUAD })).map((p) => p.id)).toEqual([u[0]]);
      expect(Object.keys(byName[0]).sort()).toEqual(["id", "name", "squad"]);
      expect(await run.searchPeople(full, { q: "zzz-nobody", squad: SQUAD })).toEqual([]);
      for (let i = 0; i < 25; i++) await prisma.jiraUser.create({ data: { name: `F4 bulk ${String(i).padStart(2, "0")}`, squad: SQUAD } });
      const many = ctx(manager, [...u, hidden], false);
      const withBulk = { ...many, people: (await prisma.jiraUser.findMany({ where: { name: { startsWith: "F4 " } } })).map((p) => ({ id: p.id, name: p.name, squad: p.squad })) };
      expect(await run.searchPeople(withBulk, { q: "bulk" })).toHaveLength(20);
    });

    it("a restricted viewer cannot find hidden people by name or by email", async () => {
      await prisma.jiraUser.update({ where: { id: hidden }, data: { email: "hidden.person@example.com" } });
      const restricted = ctx(manager, u, true);
      expect(await run.searchPeople(restricted, { q: "hidden", squad: SQUAD })).toEqual([]);
      expect(await run.searchPeople(restricted, { q: "hidden.person@example.com" })).toEqual([]);
      expect((await run.searchPeople(restricted, { q: "", squad: SQUAD })).map((p) => p.id).sort()).toEqual([...u].sort());
      expect((await run.searchPeople(ctx(manager, [...u, hidden]), { q: "hidden", squad: SQUAD })).map((p) => p.id)).toEqual([hidden]);
    });

    it("limits to the squad when one is given", async () => {
      const other = await prisma.jiraUser.create({ data: { name: "F4 elsewhere", squad: "F4-Other" } });
      await prisma.capacityMembership.create({ data: { jiraUserId: other.id, squad: "F4-Other", allocationPct: 100, validFrom: new Date("2026-01-01") } });
      const c = { ...ctx(manager, [...u, hidden]), people: [...ctx(manager, [...u, hidden]).people, { id: other.id, name: "F4 elsewhere", squad: "F4-Other" as string | null }] };
      expect((await run.searchPeople(c, { q: "elsewhere", squad: SQUAD }))).toEqual([]);
      expect((await run.searchPeople(c, { q: "elsewhere" })).map((p) => p.id)).toEqual([other.id]);
    });
  });
});
