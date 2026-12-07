import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";

// Phase 4A against a real, migrated PostgreSQL: storage rules, audit, concurrency, history stability and the visibility boundary.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the capacity database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const store = await import("./store");
const load = await import("./load");
const { getPerfConfig } = await import("@/lib/performance/config");
const PERF = await getPerfConfig();
const { parseMembership, parseSchedule, parseAdjustment } = await import("./validate");

let admin: User, manager: User, supervisor: User;
let a = 0, b = 0, c = 0, hidden = 0;
const TODAY = "2026-03-02";
const people = (ids: number[]) => ids.map((id) => ({ id, name: `P4 ${id}`, squad: null as string | null }));
const actor = (user: User, visibleIds: number[] | null = null) => ({ user, visibleIds, today: TODAY });
const ctxFor = (user: User, ids: number[], restricted = false): import("./load").PlanningContext => ({ user, visibleIds: restricted ? ids : null, restricted, people: people(ids), cfg: { useIndonesianHolidays: false, indonesianHolidays: [] }, perf: PERF });
const mem = (o: Record<string, unknown>) => { const r = parseMembership({ squad: "P4-Alpha", allocationPct: 100, validFrom: "2026-03-09", ...o }); if (!r.ok) throw new Error(r.message); return r.value; };
const sch = (o: Record<string, unknown>) => { const r = parseSchedule({ hoursPerDay: 8, workDays: [1, 2, 3, 4, 5], holidayRegion: null, validFrom: "2026-03-09", ...o }); if (!r.ok) throw new Error(r.message); return r.value; };
const adj = (o: Record<string, unknown>) => { const r = parseAdjustment({ kind: "non_delivery", startDate: "2026-03-09", endDate: "2026-03-20", hours: 1, basis: "per_day", ...o }); if (!r.ok) throw new Error(r.message); return r.value; };
const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as { status?: number }).status ?? 500; } };

async function clean() {
  await prisma.$executeRawUnsafe(`delete from audit_logs where category = 'planning' and (resource_type like 'capacity_%')`);
  await prisma.$executeRawUnsafe(`delete from capacity_snapshots where squad like 'P4-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_users where name like 'P4 %'`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'p4-%@test.local'`);
}
async function seed() {
  await clean();
  const u = (name: string, role: string) => prisma.user.create({ data: { name, email: `p4-${name}@test.local`, role } });
  [admin, manager, supervisor] = await Promise.all([u("admin", "admin"), u("manager", "manager"), u("supervisor", "supervisor")]);
  const j = async (n: string) => (await prisma.jiraUser.create({ data: { name: `P4 ${n}` } })).id;
  [a, b, c, hidden] = [await j("a"), await j("b"), await j("c"), await j("hidden")];
}
beforeEach(seed);
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe("planning writes", () => {
  it("creates records, audits them in the same transaction, and enforces capabilities", async () => {
    const m = await store.createMembership(actor(manager), mem({ jiraUserId: a }));
    expect(m).toMatchObject({ squad: "P4-Alpha", allocationPct: 100, version: 1 });
    const rows = await prisma.auditLog.findMany({ where: { category: "planning", resourceType: "capacity_membership", resourceId: String(m.id) } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "capacity.membership.created", userId: manager.id });
    expect(await code(store.createMembership(actor(supervisor), mem({ jiraUserId: b })))).toBe(403);
    expect(await code(store.createMembership(actor(manager, [b]), mem({ jiraUserId: a, squad: "P4-Other" })))).toBe(404);
  });

  it("only an authorised role can override, and an override needs a justification (also enforced by the database)", async () => {
    await store.createSchedule(actor(admin), sch({ jiraUserId: a }));
    const o = adj({ jiraUserId: a, kind: "override", hours: 10, justification: "Onboarding week" });
    expect(await code(store.createAdjustment(actor(manager), o))).toBe(403);
    const row = await store.createAdjustment(actor(admin), o);
    expect(row.justification).toBe("Onboarding week");
    expect(parseAdjustment({ jiraUserId: a, kind: "override", startDate: "2026-03-09", endDate: "2026-03-10", hours: 5 }).ok).toBe(false);
    await expect(prisma.$executeRawUnsafe(`insert into capacity_adjustments (jira_user_id, kind, start_date, end_date, hours, basis, source, updated_at) values (${a}, 'override', '2026-03-09', '2026-03-10', 5, 'total', 'manual', now())`)).rejects.toThrow();
  });

  it("rejects an overlapping membership of the same squad and one that exceeds 100% across squads", async () => {
    await store.createMembership(actor(admin), mem({ jiraUserId: a, allocationPct: 60 }));
    expect(await code(store.createMembership(actor(admin), mem({ jiraUserId: a, allocationPct: 20, validFrom: "2026-04-01" })))).toBe(409);
    expect(await code(store.createMembership(actor(admin), mem({ jiraUserId: a, squad: "P4-Beta", allocationPct: 50 })))).toBe(409);
    expect(await code(store.createMembership(actor(admin), mem({ jiraUserId: a, squad: "P4-Beta", allocationPct: 40 })))).toBe(200);
  });

  it("serialises concurrent conflicting writes: only one of two 60% memberships is accepted", async () => {
    const results = await Promise.all([
      code(store.createMembership(actor(admin), mem({ jiraUserId: b, squad: "P4-Alpha", allocationPct: 60 }))),
      code(store.createMembership(actor(admin), mem({ jiraUserId: b, squad: "P4-Beta", allocationPct: 60 }))),
    ]);
    expect(results.sort()).toEqual([200, 409]);
    expect(await prisma.capacityMembership.count({ where: { jiraUserId: b } })).toBe(1);
  });

  it("detects concurrent edits with the version counter", async () => {
    const m = await store.createMembership(actor(admin), mem({ jiraUserId: a, validFrom: "2026-06-01" }));
    const first = store.updateMembership(actor(admin), m.id, m.version, { allocationPct: 50 });
    const second = store.updateMembership(actor(admin), m.id, m.version, { allocationPct: 70 });
    const r = (await Promise.all([code(first), code(second)])).sort();
    expect(r).toEqual([200, 409]);
    expect((await prisma.capacityMembership.findUniqueOrThrow({ where: { id: m.id } })).version).toBe(2);
  });

  it("does not edit a record already in force; a new record from a later date leaves past capacity unchanged", async () => {
    const s1 = await store.createSchedule(actor(admin), sch({ jiraUserId: a, validFrom: "2026-01-05" }));
    await store.createMembership(actor(admin), mem({ jiraUserId: a, validFrom: "2026-01-05" }));
    expect(await code(store.updateSchedule(actor(admin), s1.id, s1.version, { hoursPerDay: 4 }))).toBe(422);
    const past = ctxFor(admin, [a]);
    const before = await load.loadSquadCapacity(past, "P4-Alpha", "2026-02-02", "2026-02-13");
    expect(before.totals?.availableHours).toBe(80);
    // part-time from 2 March: a new record closes the open one the day before
    await store.createSchedule(actor(admin), sch({ jiraUserId: a, validFrom: "2026-03-02", hoursPerDay: 4 }), { closeOpen: true });
    const after = await load.loadSquadCapacity(past, "P4-Alpha", "2026-02-02", "2026-02-13");
    expect(after.totals?.availableHours).toBe(80);
    expect(after.inputsHash).not.toBe(""); // inputs changed (a closed record) but the figures did not
    const now = await load.loadSquadCapacity(past, "P4-Alpha", "2026-03-02", "2026-03-13");
    expect(now.totals?.availableHours).toBe(40);
    const ended = await prisma.capacitySchedule.findUniqueOrThrow({ where: { id: s1.id } });
    expect(ended.validTo?.toISOString().slice(0, 10)).toBe("2026-03-01");
    expect(await code(store.deleteSchedule(actor(admin), s1.id))).toBe(422);
  });

  it("reports a member with no schedule as Unknown, not zero", async () => {
    await store.createMembership(actor(admin), mem({ jiraUserId: a, validFrom: "2026-01-01" }));
    await store.createMembership(actor(admin), mem({ jiraUserId: b, validFrom: "2026-01-01" }));
    await store.createSchedule(actor(admin), sch({ jiraUserId: a, validFrom: "2026-01-01" }));
    const v = await load.loadSquadCapacity(ctxFor(admin, [a, b]), "P4-Alpha", "2026-03-02", "2026-03-13");
    expect(v.totals).toMatchObject({ members: 2, unknownMembers: 1, complete: false, availableHours: 80 });
    expect(v.people?.find((p) => p.jiraUserId === b)).toMatchObject({ status: "unknown", availableHours: 0 });
    expect(v.warnings.map((w) => w.code)).toContain("unknown_capacity");
  });
});

describe("visibility", () => {
  it("never writes for, reads, or audits a person outside the viewer's scope", async () => {
    await store.createMembership(actor(admin), mem({ jiraUserId: hidden, validFrom: "2026-01-01" }));
    await store.createSchedule(actor(admin), sch({ jiraUserId: hidden, validFrom: "2026-01-01" }));
    await store.createMembership(actor(admin), mem({ jiraUserId: a, validFrom: "2026-01-01" }));
    await store.createSchedule(actor(admin), sch({ jiraUserId: a, validFrom: "2026-01-01" }));
    expect(await code(store.createMembership(actor(manager, [a]), mem({ jiraUserId: hidden, squad: "P4-Other" })))).toBe(404);
    const restricted = ctxFor(manager, [a], true);
    const v = await load.loadSquadCapacity(restricted, "P4-Alpha", "2026-03-02", "2026-03-13");
    expect(v.totals?.members).toBe(1);
    expect(v.totals?.availableHours).toBe(80); // not 160: the hidden person is not in it
    expect(v.people?.map((p) => p.jiraUserId)).toEqual([a]);
    expect(JSON.stringify(v)).not.toContain(`P4 ${hidden}`);
    expect(v.warnings.map((w) => w.code)).toContain("restricted_view");
    const log = await store.listPlanningAudit(actor(manager, [a]));
    expect(log.every((r) => (r.after as { jiraUserId?: number } | null)?.jiraUserId !== hidden)).toBe(true);
    expect(log.length).toBeGreaterThan(0);
    expect(await load.listSquads(restricted)).toEqual(["P4-Alpha"]);
  });

  it("gives viewers without individual access aggregates only, and no figure for a squad too small to be anonymous", async () => {
    for (const id of [a, b]) {
      await store.createMembership(actor(admin), mem({ jiraUserId: id, validFrom: "2026-01-01" }));
      await store.createSchedule(actor(admin), sch({ jiraUserId: id, validFrom: "2026-01-01" }));
    }
    const small = await load.loadSquadCapacity(ctxFor(supervisor, [a, b]), "P4-Alpha", "2026-03-02", "2026-03-13");
    expect(small).toMatchObject({ people: null, suppressed: true, totals: null });
    await store.createMembership(actor(admin), mem({ jiraUserId: c, validFrom: "2026-01-01" }));
    await store.createSchedule(actor(admin), sch({ jiraUserId: c, validFrom: "2026-01-01" }));
    const three = await load.loadSquadCapacity(ctxFor(supervisor, [a, b, c]), "P4-Alpha", "2026-03-02", "2026-03-13");
    expect(three.people).toBeNull();
    expect(three.totals?.availableHours).toBe(240);
  });
});

describe("snapshots", () => {
  it("are idempotent on identical inputs, unrestricted-only, and re-totalled for the viewer", async () => {
    for (const id of [a, b]) {
      await store.createMembership(actor(admin), mem({ jiraUserId: id, validFrom: "2026-01-01" }));
      await store.createSchedule(actor(admin), sch({ jiraUserId: id, validFrom: "2026-01-01" }));
    }
    const full = ctxFor(admin, [a, b]);
    const first = await load.saveSnapshot(full, "P4-Alpha", "2026-03-02", "2026-03-13");
    const second = await load.saveSnapshot(full, "P4-Alpha", "2026-03-02", "2026-03-13");
    expect(first.created).toBe(true);
    expect(second).toEqual({ id: first.id, created: false });
    await expect(load.saveSnapshot(ctxFor(manager, [a], true), "P4-Alpha", "2026-03-02", "2026-03-13")).rejects.toMatchObject({ status: 403 });
    await expect(load.saveSnapshot(ctxFor(supervisor, [a, b]), "P4-Alpha", "2026-03-02", "2026-03-13")).rejects.toMatchObject({ status: 403 });
    // a schedule change after the snapshot does not alter it
    await store.createSchedule(actor(admin), sch({ jiraUserId: a, validFrom: "2026-03-02", hoursPerDay: 2 }), { closeOpen: true });
    const [snap] = await load.listSnapshots(full, "P4-Alpha");
    expect(snap.totals?.availableHours).toBe(160);
    const [mine] = await load.listSnapshots(ctxFor(manager, [a], true), "P4-Alpha");
    expect(mine.totals?.availableHours).toBe(80);
    expect(mine.people).toHaveLength(1);
  });
});

describe("heatmap (weekly data)", () => {
  async function team() {
    for (const id of [a, b, c, hidden]) await store.createMembership(actor(admin), mem({ jiraUserId: id, validFrom: "2026-01-01" }));
    // a and hidden have schedules; b has none (Unknown); c has one starting only in the second week (Unknown, then known).
    for (const id of [a, hidden]) await store.createSchedule(actor(admin), sch({ jiraUserId: id, validFrom: "2026-01-01" }));
    await store.createSchedule(actor(admin), sch({ jiraUserId: c, validFrom: "2026-03-16" }));
  }

  it("a restricted viewer sees only the people in their scope, and Unknown stays Unknown", async () => {
    await team();
    const h = await load.loadCapacityHeatmap(ctxFor(manager, [a, b, c], true), "P4-Alpha", "2026-03-09", 2);
    expect(h.restricted).toBe(true);
    expect(h.people!.map((p) => p.jiraUserId).sort()).toEqual([a, b, c].sort());
    expect(h.people!.some((p) => p.jiraUserId === hidden)).toBe(false);
    expect(JSON.stringify(h)).not.toContain("P4 hidden");
    const by = (id: number) => h.people!.find((p) => p.jiraUserId === id)!;
    expect(by(a).cells[0]).toMatchObject({ status: "known", availableDays: 5, deliveryHours: 40 });
    expect(by(b).cells.map((x) => x.status)).toEqual(["unknown", "unknown"]);
    expect(by(b).cells[0]).toMatchObject({ availableDays: 0, deliveryHours: 0 });
    expect(by(b).cells[0].unknownDays).toBeGreaterThan(0);
    expect(by(c).cells.map((x) => x.status)).toEqual(["unknown", "known"]);
    // squad totals count only visible people and never include unknown members' hours; incomplete is flagged
    expect(h.squadWeeks[0]).toMatchObject({ members: 3, deliveryHours: 40, complete: false });
    expect(h.squadWeeks[1]).toMatchObject({ members: 3, deliveryHours: 80, complete: false });
  });

  it("people are ordered by name, not by capacity", async () => {
    await team();
    const h = await load.loadCapacityHeatmap(ctxFor(admin, [a, b, c, hidden]), "P4-Alpha", "2026-03-09", 1);
    const names = h.people!.map((p) => p.name);
    expect(names).toEqual([...names].sort((x, y) => x.localeCompare(y)));
  });

  it("without individual access there are no per-person rows and small groups are suppressed", async () => {
    await team();
    const small = await load.loadCapacityHeatmap(ctxFor(supervisor, [a, b], true), "P4-Alpha", "2026-03-09", 2);
    expect(small.people).toBeNull();
    expect(small.squadWeeks).toEqual([null, null]);
    expect(small.suppressedWeeks).toBe(2);
    const big = await load.loadCapacityHeatmap(ctxFor(supervisor, [a, b, c, hidden]), "P4-Alpha", "2026-03-09", 1);
    expect(big.people).toBeNull();
    expect(big.squadWeeks[0]).toMatchObject({ members: 4 });
  });

  it("marks a week before a membership starts as not a member, and clamps the number of weeks", async () => {
    await store.createMembership(actor(admin), mem({ jiraUserId: a, validFrom: "2026-03-16" }));
    await store.createSchedule(actor(admin), sch({ jiraUserId: a, validFrom: "2026-01-01" }));
    const h = await load.loadCapacityHeatmap(ctxFor(admin, [a]), "P4-Alpha", "2026-03-09", 2);
    expect(h.people![0].cells.map((x) => x.status)).toEqual(["not_member", "known"]);
    expect((await load.loadCapacityHeatmap(ctxFor(admin, [a]), "P4-Alpha", "2026-03-09", 500)).weeks).toHaveLength(load.MAX_HEATMAP_WEEKS);
  });
});

describe("all squads", () => {
  const P = ["2026-03-09", "2026-03-20"] as const;
  async function member(id: number, squad: string, pct = 100, schedule = true) {
    await store.createMembership(actor(admin), mem({ jiraUserId: id, squad, allocationPct: pct, validFrom: "2026-01-01" }));
    if (schedule) await store.createSchedule(actor(admin), sch({ jiraUserId: id, validFrom: "2026-01-01" }));
  }
  const sumOf = (vs: Awaited<ReturnType<typeof load.loadSquadCapacity>>[], k: "availableHours" | "deliveryHours" | "availableDays" | "nonDeliveryHours") => Math.round(vs.reduce((s, v) => s + (v.totals?.[k] ?? 0), 0) * 100) / 100;

  it("counts a person split 50/50 across two squads once, and equals the sum of the single-squad results", async () => {
    await member(a, "P4-Alpha", 50);
    await store.createMembership(actor(admin), mem({ jiraUserId: a, squad: "P4-Beta", allocationPct: 50, validFrom: "2026-01-01" }));
    await member(b, "P4-Beta");
    const ctx = ctxFor(admin, [a, b]);
    const all = await load.loadAllSquadsCapacity(ctx, ...P);
    const alpha = await load.loadSquadCapacity(ctx, "P4-Alpha", ...P);
    const beta = await load.loadSquadCapacity(ctx, "P4-Beta", ...P);
    expect(all.squads.map((s) => s.squad)).toEqual(["P4-Alpha", "P4-Beta"]);
    expect(alpha.totals?.availableHours).toBe(40); // half of 10 days x 8h
    expect(all.totals.members).toBe(2); // a is one person, not two
    expect(all.totals.availableHours).toBe(160); // a contributes 40 + 40 = 80 once (not 160), b 80
    expect(all.totals.deliveryHours).toBe(sumOf([alpha, beta], "deliveryHours"));
    expect(all.totals.availableHours).toBe(sumOf([alpha, beta], "availableHours"));
    expect(all.totals.availableDays).toBe(sumOf([alpha, beta], "availableDays"));
    expect(all.totals.nonDeliveryHours).toBe(sumOf([alpha, beta], "nonDeliveryHours"));
    expect(all.totals.complete).toBe(true);
  });

  it("an unknown-schedule member makes All incomplete and is never counted as zero hours", async () => {
    await member(a, "P4-Alpha");
    await member(b, "P4-Beta", 100, false);
    const all = await load.loadAllSquadsCapacity(ctxFor(admin, [a, b]), ...P);
    expect(all.totals).toMatchObject({ members: 2, unknownMembers: 1, knownMembers: 1, complete: false, availableHours: 80 });
    expect(all.squads.map((s) => [s.squad, s.status])).toEqual([["P4-Alpha", "complete"], ["P4-Beta", "incomplete"]]);
  });

  it("a restricted viewer's All covers only visible people; a hidden person or squad changes nothing", async () => {
    await member(a, "P4-Alpha");
    await member(hidden, "P4-Alpha");
    await member(c, "P4-Secret");
    const restricted = ctxFor(manager, [a], true);
    const before = await load.loadAllSquadsCapacity(restricted, ...P);
    expect(before.squads.map((s) => s.squad)).toEqual(["P4-Alpha"]);
    expect(before.totals).toMatchObject({ members: 1, availableHours: 80, complete: true });
    expect(JSON.stringify(before)).not.toMatch(/P4-Secret|P4 hidden/);
    // Adding more hidden data leaves the restricted result unchanged.
    await member(b, "P4-Secret");
    const after = await load.loadAllSquadsCapacity(restricted, ...P);
    expect(after.totals).toEqual(before.totals);
    expect(after.squads).toEqual(before.squads);
    const full = await load.loadAllSquadsCapacity(ctxFor(admin, [a, b, c, hidden]), ...P);
    expect(full.totals.members).toBe(4);
  });

  it("hides small squads from viewers without individual access and leaves them out of the totals", async () => {
    await member(a, "P4-Alpha");
    for (const id of [a, b, c]) if (id !== a) await member(id, "P4-Beta");
    await member(hidden, "P4-Beta");
    const all = await load.loadAllSquadsCapacity(ctxFor(supervisor, [a, b, c, hidden]), ...P);
    expect(all.squads.find((s) => s.squad === "P4-Alpha")).toMatchObject({ status: "hidden", suppressed: true, members: 0, deliveryHours: 0 });
    expect(all.squads.find((s) => s.squad === "P4-Beta")?.members).toBe(3);
    expect(all.totals).toMatchObject({ members: 3, availableHours: 240, complete: false });
    expect(all.hiddenSquads).toBe(1);
  });

  it("the All heatmap has one alphabetical row per visible squad", async () => {
    await member(a, "P4-Beta");
    await member(b, "P4-Alpha");
    const h = await load.loadAllSquadsHeatmap(ctxFor(admin, [a, b]), "2026-03-09", 2);
    expect(h.rows.map((r) => r.squad)).toEqual(["P4-Alpha", "P4-Beta"]);
    expect(h.weeks).toHaveLength(2);
    expect(h.rows[0].squadWeeks[0]).toMatchObject({ members: 1, deliveryHours: 40 });
  });

  it("reserves the All sentinel: it cannot be created as a squad name", async () => {
    expect(parseMembership({ squad: "__all__", jiraUserId: a, allocationPct: 100, validFrom: "2026-03-09" }).ok).toBe(false);
  });
});

describe("merged Jira accounts", () => {
  const P = ["P4-Alpha", "2026-03-02", "2026-03-13"] as const; // ten working days
  const merge = () => prisma.workloadPersonMerge.create({ data: { aliasJiraUserId: b, primaryJiraUserId: a } });

  it("counts two accounts of one person twice until they are merged", async () => {
    for (const id of [a, b]) {
      await store.createMembership(actor(admin), mem({ jiraUserId: id, validFrom: "2026-01-01" }));
      await store.createSchedule(actor(admin), sch({ jiraUserId: id, validFrom: "2026-01-01" }));
    }
    const apart = await load.loadSquadCapacity(ctxFor(admin, [a, b]), ...P);
    expect(apart.totals).toMatchObject({ members: 2, availableHours: 160 });
    await merge();
    const merged = await load.loadSquadCapacity(ctxFor(admin, [a, b]), ...P);
    expect(merged.totals).toMatchObject({ members: 1, availableHours: 80 });
    expect(merged.people?.map((p) => p.jiraUserId)).toEqual([a]);
    expect(merged.warnings.map((w) => w.code)).toEqual(expect.arrayContaining(["merged_accounts", "merged_overlap"]));
  });

  it("uses the merged account's schedule when the person has none of their own", async () => {
    await store.createMembership(actor(admin), mem({ jiraUserId: a, validFrom: "2026-01-01" }));
    await store.createSchedule(actor(admin), sch({ jiraUserId: b, validFrom: "2026-01-01", hoursPerDay: 6 }));
    await merge();
    const v = await load.loadSquadCapacity(ctxFor(admin, [a, b]), ...P);
    expect(v.totals).toMatchObject({ members: 1, unknownMembers: 0, availableHours: 60 });
    expect(v.warnings.map((w) => w.code)).not.toContain("merged_overlap");
  });

  it("the person's own schedule wins on the dates both cover", async () => {
    await store.createMembership(actor(admin), mem({ jiraUserId: a, validFrom: "2026-01-01" }));
    await store.createSchedule(actor(admin), sch({ jiraUserId: a, validFrom: "2026-01-01", hoursPerDay: 8 }));
    await store.createSchedule(actor(admin), sch({ jiraUserId: b, validFrom: "2026-01-01", hoursPerDay: 4 }));
    await merge();
    const v = await load.loadSquadCapacity(ctxFor(admin, [a, b]), ...P);
    expect(v.totals).toMatchObject({ members: 1, availableHours: 80 });
  });

  it("does not merge a group that reaches outside the viewer's scope", async () => {
    for (const id of [a, b]) await store.createMembership(actor(admin), mem({ jiraUserId: id, validFrom: "2026-01-01" }));
    await merge();
    const v = await load.loadSquadCapacity(ctxFor(admin, [b], true), ...P); // can see the alias only
    expect(v.people?.map((p) => p.jiraUserId)).toEqual([b]);
    expect(v.warnings.map((w) => w.code)).not.toContain("merged_accounts");
  });
});
