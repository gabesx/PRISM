import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";

// Workforce Analysis against a real, migrated PostgreSQL: the numbers from stored records, the visibility boundary, small-group suppression,
// no double counting across teams, and the guarantee that a scenario writes nothing.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the workforce database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { computeWorkforce, runWorkforceScenario } = await import("./load");
const { MIN_GROUP_MEMBERS } = await import("@/lib/capacity/load");
const { getPerfConfig } = await import("@/lib/performance/config");
const PERF = await getPerfConfig();

type Ctx = import("@/lib/capacity/load").PlanningContext;
let manager: User, supervisor: User;
const ids: Record<string, number> = {};
// 2026-03-02 is a Monday: two weeks = 10 weekdays.
const P = { start: "2026-03-02", end: "2026-03-13", teams: [] as string[], roles: [] as string[], granularity: "auto" as const };
const ctxFor = (user: User, who: number[], restricted = false): Ctx => ({
  user, visibleIds: restricted ? who : null, restricted,
  people: who.map((id) => ({ id, name: `WF ${Object.keys(ids).find((k) => ids[k] === id)}`, squad: null })),
  cfg: { useIndonesianHolidays: false, indonesianHolidays: [] }, perf: PERF,
});
const d = (s: string) => new Date(`${s}T00:00:00.000Z`);

async function clean() {
  await prisma.$executeRawUnsafe(`delete from capacity_holidays where region = 'WF'`);
  await prisma.$executeRawUnsafe(`delete from jira_users where name like 'WF %'`); // cascades to memberships, schedules, adjustments, leave
  await prisma.$executeRawUnsafe(`delete from users where email like 'wf-%@test.local'`);
}
async function seed() {
  await clean();
  const u = (name: string, role: string) => prisma.user.create({ data: { name, email: `wf-${name}@test.local`, role } });
  [manager, supervisor] = await Promise.all([u("manager", "manager"), u("supervisor", "supervisor")]);
  const person = async (n: string, role: string | null) => { ids[n] = (await prisma.jiraUser.create({ data: { name: `WF ${n}`, role } })).id; };
  for (const k of Object.keys(ids)) delete ids[k];
  await person("qa1", "QA"); await person("qa2", "QA"); await person("qa3", "QA"); await person("dev1", "Backend"); await person("norole", null);
}
const schedule = (n: string, o: Record<string, unknown> = {}) => prisma.capacitySchedule.create({ data: { jiraUserId: ids[n], hoursPerDay: 8, workDays: [1, 2, 3, 4, 5], holidayRegion: "WF", validFrom: d("2026-01-01"), ...o } });
const member = (n: string, squad: string, pct = 100) => prisma.capacityMembership.create({ data: { jiraUserId: ids[n], squad, allocationPct: pct, validFrom: d("2026-01-01") } });
const nonDeliv = (n: string, squad: string | null, hours: number) => prisma.capacityAdjustment.create({ data: { jiraUserId: ids[n], kind: "non_delivery", startDate: d(P.start), endDate: d(P.end), hours, basis: "total", squad } });
const plan = (n: string, squad: string, hours: number) => prisma.capacityAdjustment.create({ data: { jiraUserId: ids[n], kind: "planned", startDate: d(P.start), endDate: d(P.end), hours, basis: "total", squad } });
const tableCounts = async () => (await prisma.$queryRawUnsafe<{ n: bigint }[]>(
  `select (select count(*) from capacity_memberships) + (select count(*) from capacity_schedules) + (select count(*) from capacity_adjustments) + (select count(*) from capacity_snapshots) + (select count(*) from planning_scenarios) + (select count(*) from audit_logs) + (select count(*) from person_leave_days) + (select count(*) from settings) as n`))[0].n;

beforeEach(seed);
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe("capacity figures from stored records", () => {
  it("gross, unavailable and net hours subtract a holiday and a leave day once, and the gap needs a recorded plan", async () => {
    for (const n of ["qa1", "qa2", "qa3"]) { await schedule(n); await member(n, "WF-Alpha"); }
    await prisma.capacityHoliday.create({ data: { region: "WF", onDate: d("2026-03-04"), name: "Test holiday" } });
    await prisma.personLeaveDay.createMany({ data: [{ jiraUserId: ids.qa1, onDate: d("2026-03-04") }, { jiraUserId: ids.qa1, onDate: d("2026-03-09") }] }); // one is also the holiday
    await plan("qa1", "WF-Alpha", 100);
    const { view } = await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] });
    const row = view.teams[0];
    // 3 people x 80 gross = 240; holiday 3 x 8 = 24; qa1's extra leave day 8 (the holiday leave day is not subtracted twice) = 32 unavailable.
    expect(row).toMatchObject({ team: "WF-Alpha", status: "complete", members: 3, grossHours: 240, unavailableHours: 32, netHours: 208, committedHours: 100, unallocatedHours: 108 });
    expect(row.gap).toEqual({ kind: "value", hours: 108, sign: "headroom" });
    expect(view.totals).toMatchObject({ netHours: 208, gapHours: 108, complete: true });
  });

  it("the gap compares DELIVERY capacity with committed demand: non-delivery hours stay visible and out of the comparison", async () => {
    for (const n of ["qa1", "qa2", "qa3"]) { await schedule(n); await member(n, "WF-Alpha"); }
    await nonDeliv("qa1", null, 30); await nonDeliv("qa2", null, 10); // 40 h of interviews and training in total
    await plan("qa1", "WF-Alpha", 200);
    const { view } = await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] });
    expect(view.teams[0]).toMatchObject({ netHours: 240, nonDeliveryHours: 40, deliveryHours: 200, committedHours: 200, unallocatedHours: 0 });
    expect(view.teams[0].gap).toEqual({ kind: "value", hours: 0, sign: "balanced" }); // against net it would read +40 headroom
    expect(view.totals).toMatchObject({ netHours: 240, nonDeliveryHours: 40, deliveryHours: 200, gapHours: 0 });
    expect(view.people?.find((p) => p.name === "WF qa1")).toMatchObject({ netHours: 80, nonDeliveryHours: 30, deliveryHours: 50 });
  });

  it("flags a plan that has not been touched for over a month (team leads update monthly), and says nothing about a fresh one", async () => {
    for (const n of ["qa1", "qa2", "qa3"]) { await schedule(n); await member(n, "WF-Alpha"); }
    await prisma.capacityHoliday.create({ data: { region: "WF", onDate: d("2026-03-04"), name: "Test holiday" } }); // a recorded holiday list, so no "no holiday list" finding
    await plan("qa1", "WF-Alpha", 100);
    const fresh = (await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] })).view;
    expect(fresh.warnings.map((w) => w.code)).not.toContain("stale_plan");
    expect(fresh.teams[0].confidence).toBe("high");
    await prisma.$executeRawUnsafe(`update capacity_adjustments set updated_at = now() - interval '60 days' where jira_user_id in (select id from jira_users where name like 'WF %')`);
    const stale = (await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] })).view;
    expect(stale.warnings.find((w) => w.code === "stale_plan")).toMatchObject({ teams: ["WF-Alpha"] });
    expect(stale.teams[0].confidence).toBe("medium");
    expect(stale.teams[0].gap.kind).toBe("value"); // flagged, not hidden
  });

  it("planned hours that name no team are not demand for any team (no double counting for a person split across teams) and are reported", async () => {
    await schedule("dev1"); await member("dev1", "WF-Alpha", 50); await member("dev1", "WF-Beta", 50);
    for (const n of ["qa1", "qa2"]) { await schedule(n); await member(n, "WF-Alpha"); await member(n, "WF-Beta"); }
    await prisma.capacityAdjustment.create({ data: { jiraUserId: ids.dev1, kind: "planned", startDate: d(P.start), endDate: d(P.end), hours: 100, basis: "total", squad: null } });
    await plan("qa1", "WF-Alpha", 60);
    const { view } = await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha", "WF-Beta"] });
    const [alpha, beta] = view.teams;
    expect(alpha.committedHours).toBe(60); // the unassigned 100 h is not added
    expect(beta.committedHours).toBeNull(); // Beta has no plan of its own: Not recorded, not 100
    expect(view.warnings.find((w) => w.code === "plan_unassigned")?.teams).toEqual(["WF-Alpha", "WF-Beta"]);
  });

  it("a team with no plan has nothing to be stale: not recorded, not flagged", async () => {
    for (const n of ["qa1", "qa2", "qa3"]) { await schedule(n); await member(n, "WF-Alpha"); }
    const { view } = await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] });
    expect(view.warnings.map((w) => w.code)).not.toContain("stale_plan");
  });

  it("a member with no schedule makes the team incomplete: a lower bound, no gap, low confidence", async () => {
    await schedule("qa1"); await member("qa1", "WF-Alpha"); await member("qa2", "WF-Alpha"); await member("qa3", "WF-Alpha");
    await schedule("qa3");
    await plan("qa1", "WF-Alpha", 50);
    const row = (await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] })).view.teams[0];
    expect(row).toMatchObject({ status: "incomplete", members: 3, knownMembers: 2, netHours: 160, confidence: "low" });
    expect(row.gap).toMatchObject({ kind: "not_comparable", reason: "incomplete_capacity" });
  });

  it("a team with schedules but no planned hours shows demand as not recorded, not zero", async () => {
    for (const n of ["qa1", "qa2", "qa3"]) { await schedule(n); await member(n, "WF-Alpha"); }
    const { view } = await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] });
    expect(view.teams[0].committedHours).toBeNull();
    expect(view.teams[0].gap).toMatchObject({ reason: "no_committed_demand" });
    expect(view.totals.committedHours).toBeNull();
    expect(view.demand.forecast.available).toBe(false);
    expect(view.demand.historical.available).toBe(false);
    expect(view.skills.available).toBe(false);
  });

  it("a person split across two teams is counted once overall and never for more than one person-day", async () => {
    await schedule("dev1"); await member("dev1", "WF-Alpha", 80); await member("dev1", "WF-Beta", 80);
    for (const n of ["qa1", "qa2"]) { await schedule(n); await member(n, "WF-Alpha"); await member(n, "WF-Beta"); }
    const { view } = await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha", "WF-Beta"] });
    expect(view.totals.members).toBe(3);
    expect(view.totals.netHours).toBeCloseTo(3 * 80, 5); // 3 people x 80 h, whatever the split
    expect(view.warnings.map((w) => w.code)).toContain("allocation_over_100");
  });

  it("splits the period into buckets that add up to the whole period", async () => {
    for (const n of ["qa1", "qa2", "qa3"]) { await schedule(n); await member(n, "WF-Alpha"); }
    const { view } = await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"], granularity: "week" });
    expect(view.periods.map((p) => p.bucket.start)).toEqual(["2026-03-02", "2026-03-09"]);
    expect(view.periods.reduce((s, p) => s + (p.rows[0].netHours ?? 0), 0)).toBe(view.teams[0].netHours);
  });
});

describe("visibility and privacy", () => {
  it("the privacy floor is 3 people (the loader reuses the capacity floor, which the KPI Alerts also use)", () => {
    expect(MIN_GROUP_MEMBERS).toBe(3);
  });

  it("a group under 3 people is suppressed for a viewer without individual access, with no per-person data; a manager sees it", async () => {
    for (const n of ["qa1", "qa2"]) { await schedule(n); await member(n, "WF-Small"); }
    const everyone = Object.values(ids);
    const sup = (await computeWorkforce(ctxFor(supervisor, everyone), { ...P, teams: ["WF-Small"] })).view;
    expect(sup.individualAccess).toBe(false);
    expect(sup.people).toBeNull();
    expect(sup.teams[0]).toMatchObject({ status: "suppressed", members: 0, netHours: null, committedHours: null });
    expect(sup.totals).toMatchObject({ netHours: null, suppressedTeams: 1, reportedTeams: 0, complete: false });
    expect(JSON.stringify(sup)).not.toContain("WF qa1");
    const mgr = (await computeWorkforce(ctxFor(manager, everyone), { ...P, teams: ["WF-Small"] })).view;
    expect(mgr.teams[0]).toMatchObject({ status: "complete", members: 2, netHours: 160 });
    expect(mgr.people?.map((p) => p.name)).toEqual(["WF qa1", "WF qa2"]);
  });

  it("a restricted viewer's figures cover only the people in scope, and an unseen team does not exist for them", async () => {
    for (const n of ["qa1", "qa2", "qa3"]) { await schedule(n); await member(n, "WF-Alpha"); }
    await schedule("dev1"); await member("dev1", "WF-Hidden");
    const { view } = await computeWorkforce(ctxFor(manager, [ids.qa1, ids.qa2, ids.qa3], true), { ...P, teams: ["WF-Alpha", "WF-Hidden"] });
    expect(view.teams.map((t) => t.team)).toEqual(["WF-Alpha"]);
    expect(view.restricted).toBe(true);
    expect(view.warnings.map((w) => w.code)).toContain("restricted_view");
    expect(JSON.stringify(view)).not.toContain("WF dev1");
  });

  it("a role filter that leaves under 3 people suppresses the group for a viewer without individual access (a single filtered group is never reported)", async () => {
    for (const n of ["qa1", "qa2", "qa3", "dev1"]) { await schedule(n); await member(n, "WF-Alpha"); }
    const everyone = Object.values(ids);
    const all = (await computeWorkforce(ctxFor(supervisor, everyone), { ...P, teams: ["WF-Alpha"] })).view;
    expect(all.teams[0]).toMatchObject({ status: "complete", members: 4 });
    const dev = (await computeWorkforce(ctxFor(supervisor, everyone), { ...P, teams: ["WF-Alpha"], roles: ["Backend"] })).view;
    expect(dev.teams[0]).toMatchObject({ status: "suppressed", netHours: null });
    const qa = (await computeWorkforce(ctxFor(supervisor, everyone), { ...P, teams: ["WF-Alpha"], roles: ["QA"] })).view;
    expect(qa.teams[0]).toMatchObject({ status: "suppressed", netHours: null }); // 3 of 4 leaves a hidden group of 1 (see the next test)
  });

  it("a role filter cannot be differenced against the unfiltered team to recover a hidden person (complementary suppression)", async () => {
    for (const n of ["qa1", "qa2", "qa3", "dev1"]) { await schedule(n); await member(n, "WF-Alpha"); }
    const everyone = Object.values(ids);
    const all = (await computeWorkforce(ctxFor(supervisor, everyone), { ...P, teams: ["WF-Alpha"] })).view.teams[0];
    const qa = (await computeWorkforce(ctxFor(supervisor, everyone), { ...P, teams: ["WF-Alpha"], roles: ["QA"] })).view;
    // 4 people minus 3 = 1 hidden person: the filtered figure would reveal that person's hours as (all - filtered), so it is suppressed.
    expect(all).toMatchObject({ status: "complete", members: 4, netHours: 320 });
    expect(qa.teams[0]).toMatchObject({ status: "suppressed", netHours: null });
    expect(qa.totals.netHours).toBeNull();
    // A manager (individual access) still sees the filtered figure.
    const mgr = (await computeWorkforce(ctxFor(manager, everyone), { ...P, teams: ["WF-Alpha"], roles: ["QA"] })).view;
    expect(mgr.teams[0]).toMatchObject({ status: "complete", members: 3, netHours: 240 });
  });

  it("a complement-suppressed team feeds no scenario: its row stays suppressed and add/remove/leave changes are skipped, not applied", async () => {
    for (const n of ["qa1", "qa2", "qa3", "dev1"]) { await schedule(n); await member(n, "WF-Alpha"); }
    const everyone = Object.values(ids);
    const r = await runWorkforceScenario(ctxFor(supervisor, everyone), { ...P, teams: ["WF-Alpha"], roles: ["QA"] }, [
      { type: "add_headcount", team: "WF-Alpha", count: 3, hoursPerDay: 8, allocationPct: 100 },
      { type: "remove_headcount", team: "WF-Alpha", count: 1 },
      { type: "model_leave", team: "WF-Alpha", people: 1, days: 1, hoursPerDay: 8 },
    ]);
    expect(r.baseline.rows[0]).toMatchObject({ status: "suppressed", netHours: null });
    expect(r.scenario.rows[0]).toMatchObject({ status: "suppressed", netHours: null, deliveryHours: null });
    expect(r.scenario.hypotheticalTeams).toEqual([]);
    expect(r.scenario.notes.every((n) => n.includes("skipped"))).toBe(true);
  });

  it("role coverage uses the declared roster role only: undeclared people are their own group and a single holder is flagged", async () => {
    for (const n of ["qa1", "qa2", "qa3", "dev1", "norole"]) { await schedule(n); await member(n, "WF-Alpha"); }
    const { view } = await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] });
    expect(view.roles.rows.map((r) => [r.role, r.people])).toEqual([["Backend", 1], ["QA", 3], ["Not declared", 1]]);
    expect(view.roles.rows.find((r) => r.role === "Backend")?.singlePersonTeams).toBe(1);
    expect(view.roles.undeclaredPeople).toBe(1);
    expect(view.warnings.map((w) => w.code)).toContain("role_not_declared");
    const sup = (await computeWorkforce(ctxFor(supervisor, Object.values(ids)), { ...P, teams: ["WF-Alpha"] })).view;
    expect(sup.roles.rows.find((r) => r.role === "Backend")).toMatchObject({ suppressed: true, people: null, singlePersonTeams: null });
  });
});

describe("scenarios are read-only", () => {
  it("compute against the live baseline without writing a single row anywhere", async () => {
    for (const n of ["qa1", "qa2", "qa3"]) { await schedule(n); await member(n, "WF-Alpha"); }
    await plan("qa1", "WF-Alpha", 100);
    const before = await tableCounts();
    const r = await runWorkforceScenario(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] }, [
      { type: "add_headcount", team: "WF-Alpha", count: 2, hoursPerDay: 8, allocationPct: 100 },
      { type: "move_person", jiraUserId: ids.qa1, fromTeam: "WF-Alpha", toTeam: "WF-Other", pct: 50 },
      { type: "adjust_demand", team: "WF-Alpha", mode: "percent", value: 20 },
    ]);
    expect(r.hypothetical).toBe(true);
    expect(r.baseline.rows[0].netHours).toBe(240);
    expect(r.scenario.rows[0]).toMatchObject({ netHours: 240 + 160, committedHours: 120 });
    expect(r.scenario.hypotheticalTeams).toEqual(["WF-Alpha"]);
    expect(r.scenario.totals.members).toBe(5);
    expect(await tableCounts()).toBe(before);
    // and the live read afterwards is unchanged
    expect((await computeWorkforce(ctxFor(manager, Object.values(ids)), { ...P, teams: ["WF-Alpha"] })).view.teams[0]).toMatchObject({ netHours: 240, committedHours: 100 });
  });
});
