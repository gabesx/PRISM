import { describe, expect, it } from "vitest";
import {
  addDays,
  capacityGap,
  computeSquadCapacity,
  eachDay,
  isYmd,
  membershipConflict,
  rangesOverlap,
  validatePeriod,
  type AdjustmentRec,
  type CapacityInput,
  type MembershipRec,
  type ScheduleRec,
} from "./calc";

// 2026-03-02 is a Monday; the two-week period 03-02 .. 03-13 has 10 weekdays.
const PERIOD = { start: "2026-03-02", end: "2026-03-13" };
const MON_FRI = [1, 2, 3, 4, 5];

let seq = 0;
const mem = (jiraUserId: number, squad: string, o: Partial<MembershipRec> = {}): MembershipRec => ({ id: ++seq, jiraUserId, squad, allocationPct: 100, validFrom: "2026-01-01", validTo: null, source: "manual", ...o });
const sch = (jiraUserId: number, o: Partial<ScheduleRec> = {}): ScheduleRec => ({ id: ++seq, jiraUserId, hoursPerDay: 8, workDays: MON_FRI, holidayRegion: "ID", validFrom: "2026-01-01", validTo: null, source: "manual", ...o });
const adj = (jiraUserId: number, o: Partial<AdjustmentRec>): AdjustmentRec => ({ id: ++seq, jiraUserId, kind: "non_delivery", startDate: PERIOD.start, endDate: PERIOD.end, hours: 0, basis: "per_day", squad: null, projectKey: null, label: null, justification: null, source: "manual", ...o });
const base = (o: Partial<CapacityInput> = {}): CapacityInput => ({ squad: "Alpha", period: PERIOD, memberships: [], schedules: [], holidays: {}, leave: {}, adjustments: [], ...o });
const person = (r: ReturnType<typeof computeSquadCapacity>, id: number) => r.people.find((p) => p.jiraUserId === id)!;

describe("capacity formulas", () => {
  it("available hours = (scheduled days - holidays - leave) x hours per day", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], holidays: { ID: ["2026-03-04"] }, leave: { 1: ["2026-03-09", "2026-03-10"] } }));
    const p = person(r, 1);
    expect(p).toMatchObject({ status: "known", scheduledDays: 10, holidayDays: 1, leaveDays: 2, availableDays: 7, availableHours: 56, deliveryHours: 56 });
    expect(r.totals).toMatchObject({ complete: true, availableHours: 56, deliveryHours: 56, members: 1 });
  });

  it("counts a date once when leave ranges overlap or repeat, and never subtracts weekend or holiday leave twice", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], holidays: { ID: ["2026-03-04"] }, leave: { 1: ["2026-03-09", "2026-03-09", "2026-03-10", "2026-03-10", "2026-03-07", "2026-03-04"] } }));
    expect(person(r, 1)).toMatchObject({ leaveDays: 2, holidayDays: 1, availableDays: 7, availableHours: 56 });
  });

  it("handles part-time schedules (fewer hours and fewer days)", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1, { hoursPerDay: 6, workDays: [1, 2, 3] })] }));
    expect(person(r, 1)).toMatchObject({ scheduledDays: 6, availableHours: 36 });
  });

  it("applies a squad share and keeps the total for one person at one person's worth across squads", () => {
    const m = [mem(1, "Alpha", { allocationPct: 60 }), mem(1, "Beta", { allocationPct: 40 })];
    const a = computeSquadCapacity(base({ memberships: m, schedules: [sch(1)] }));
    const b = computeSquadCapacity(base({ squad: "Beta", memberships: m, schedules: [sch(1)] }));
    expect(person(a, 1).availableHours).toBe(48);
    expect(person(b, 1).availableHours).toBe(32);
    expect(person(a, 1).availableHours + person(b, 1).availableHours).toBe(80);
  });

  it("scales over-allocated squads down so nobody counts for more than 100 %, and flags it", () => {
    const m = [mem(1, "Alpha", { allocationPct: 100 }), mem(1, "Beta", { allocationPct: 100 })];
    const a = computeSquadCapacity(base({ memberships: m, schedules: [sch(1)] }));
    const b = computeSquadCapacity(base({ squad: "Beta", memberships: m, schedules: [sch(1)] }));
    expect(person(a, 1).availableHours + person(b, 1).availableHours).toBe(80);
    expect(person(a, 1).flags).toContain("allocation_over_100");
    expect(a.flags).toContain("cross_squad_allocation_over_100");
  });

  it("uses effective-dated membership for someone who joins mid-period", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha", { validFrom: "2026-03-09" })], schedules: [sch(1)] }));
    expect(person(r, 1)).toMatchObject({ memberDays: 5, availableDays: 5, availableHours: 40, status: "known" });
  });

  it("uses effective-dated membership for someone who leaves mid-period", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha", { validTo: "2026-03-04" })], schedules: [sch(1)] }));
    expect(person(r, 1)).toMatchObject({ availableDays: 3, availableHours: 24 });
  });

  it("does not include someone whose membership ended before the period", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha", { validTo: "2026-02-28" })], schedules: [sch(1)] }));
    expect(r.people).toHaveLength(0);
    expect(r.flags).toContain("no_members");
    expect(r.totals.complete).toBe(false);
  });

  it("uses the schedule in force on each day when a schedule changes mid-period", () => {
    const r = computeSquadCapacity(base({
      memberships: [mem(1, "Alpha")],
      schedules: [sch(1, { validTo: "2026-03-06", hoursPerDay: 8 }), sch(1, { validFrom: "2026-03-07", hoursPerDay: 4 })],
    }));
    expect(person(r, 1).availableHours).toBe(5 * 8 + 5 * 4);
  });

  it("subtracts explicit non-delivery hours (per day and total bases), never below zero", () => {
    const perDay = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], adjustments: [adj(1, { hours: 1 })] }));
    expect(person(perDay, 1)).toMatchObject({ availableHours: 80, nonDeliveryHours: 10, deliveryHours: 70 });
    const total = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], adjustments: [adj(1, { hours: 20, basis: "total" })] }));
    expect(person(total, 1)).toMatchObject({ nonDeliveryHours: 20, deliveryHours: 60 });
    const huge = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], adjustments: [adj(1, { hours: 99 })] }));
    expect(person(huge, 1).deliveryHours).toBe(0);
  });

  it("applies an override in place of computed delivery hours and flags it", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], adjustments: [adj(1, { kind: "override", hours: 30, justification: "Onboarding" })] }));
    expect(person(r, 1)).toMatchObject({ deliveryHours: 30, overrideHours: 30 });
    expect(person(r, 1).flags).toContain("override_applied");
  });
});

describe("unknown is not zero", () => {
  it("marks a member with no schedule unknown, contributes nothing, and makes the squad incomplete", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha"), mem(2, "Alpha")], schedules: [sch(1)] }));
    expect(person(r, 2)).toMatchObject({ status: "unknown", availableHours: 0, unknownDays: 12, allocationPct: null });
    expect(person(r, 2).flags).toContain("no_schedule");
    expect(r.totals).toMatchObject({ complete: false, unknownMembers: 1, knownMembers: 1, availableHours: 80, zeroCapacity: false });
    expect(r.flags).toContain("incomplete_capacity");
  });

  it("marks a partial schedule gap partial, with the known days counted", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1, { validFrom: "2026-03-09" })] }));
    expect(person(r, 1)).toMatchObject({ status: "partial", unknownDays: 7, availableHours: 40 });
    expect(r.totals.complete).toBe(false);
  });

  it("does not manufacture an allocation percentage when the squad is incomplete", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha"), mem(2, "Alpha")], schedules: [sch(1)], adjustments: [adj(1, { kind: "planned", hours: 40 })] }));
    expect(r.totals.allocationPct).toBeNull();
    expect(r.totals.allocationNote).toMatch(/unknown/);
  });

  it("reports zero capacity honestly (complete, no hours) and gives a null allocation, not infinity", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], leave: { 1: eachDay(PERIOD.start, PERIOD.end) }, adjustments: [adj(1, { kind: "planned", hours: 10 })] }));
    expect(person(r, 1)).toMatchObject({ status: "known", availableHours: 0, allocationPct: null, allocationNote: "Zero available hours." });
    expect(r.totals).toMatchObject({ complete: true, zeroCapacity: true, allocationPct: null });
  });

  it("computes allocation % only from recorded planned hours", () => {
    const withPlan = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], adjustments: [adj(1, { kind: "planned", hours: 60 })] }));
    expect(person(withPlan, 1).allocationPct).toBe(75);
    expect(withPlan.totals.allocationPct).toBe(75);
    const noPlan = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)] }));
    expect(person(noPlan, 1)).toMatchObject({ allocationPct: null, allocationNote: "No planned hours recorded." });
  });

  it("prorates a planned-hours record that only partly overlaps the period", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], adjustments: [adj(1, { kind: "planned", startDate: "2026-03-09", endDate: "2026-03-22", hours: 56 })] }));
    expect(person(r, 1).plannedHours).toBe(20);
  });

  it("treats a region with no holiday list as 'no holidays recorded', not as an error", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha")], schedules: [sch(1, { holidayRegion: "SG" })] }));
    expect(person(r, 1).availableDays).toBe(10);
  });
});

describe("determinism and shape", () => {
  it("returns identical output for identical input, regardless of input order", () => {
    const m = [mem(2, "Alpha"), mem(1, "Alpha")];
    const s = [sch(2), sch(1, { hoursPerDay: 6 })];
    const a = computeSquadCapacity(base({ memberships: m, schedules: s, includeDays: true }));
    const b = computeSquadCapacity(base({ memberships: [...m].reverse(), schedules: [...s].reverse(), includeDays: true }));
    expect(b).toEqual(a);
    expect(a.people.map((p) => p.jiraUserId)).toEqual([1, 2]);
  });

  it("describes every day of the period for the calendar", () => {
    const r = computeSquadCapacity(base({ memberships: [mem(1, "Alpha", { validFrom: "2026-03-09" })], schedules: [sch(1)], holidays: { ID: ["2026-03-10"] }, leave: { 1: ["2026-03-11"] }, includeDays: true }));
    const d = person(r, 1).days!;
    expect(d["2026-03-02"]).toBe("not_member");
    expect(d["2026-03-09"]).toBe("available");
    expect(d["2026-03-10"]).toBe("holiday");
    expect(d["2026-03-11"]).toBe("leave");
    expect(d["2026-03-14"]).toBeUndefined();
    expect(Object.keys(d)).toHaveLength(12);
  });

  it("rejects an invalid or oversized period", () => {
    expect(() => computeSquadCapacity(base({ period: { start: "2026-03-13", end: "2026-03-02" } }))).toThrow(RangeError);
    expect(validatePeriod("2026-02-30", "2026-03-01")).toMatch(/real calendar/);
    expect(validatePeriod("2025-01-01", "2026-12-31")).toMatch(/at most/);
    expect(validatePeriod("2026-03-01", "2026-03-01")).toBeNull();
  });
});

describe("helpers", () => {
  it("capacityGap is demand - capacity, and null unless both are hour figures", () => {
    expect(capacityGap(100, 80)).toBe(20);
    expect(capacityGap(60, 80)).toBe(-20);
    expect(capacityGap(null, 80)).toBeNull();
    expect(capacityGap(100, undefined)).toBeNull();
    expect(capacityGap(Number.NaN, 5)).toBeNull();
  });

  it("detects a membership that would push a person over 100 % on any day", () => {
    const existing = [mem(1, "Alpha", { allocationPct: 60, validFrom: "2026-01-01", validTo: "2026-06-30" })];
    expect(membershipConflict(existing, { jiraUserId: 1, squad: "Beta", allocationPct: 40, validFrom: "2026-03-01", validTo: null })).toBeNull();
    expect(membershipConflict(existing, { jiraUserId: 1, squad: "Beta", allocationPct: 50, validFrom: "2026-03-01", validTo: null })).toEqual({ date: "2026-03-01", total: 110 });
    expect(membershipConflict(existing, { jiraUserId: 1, squad: "Beta", allocationPct: 50, validFrom: "2026-07-01", validTo: null })).toBeNull();
    // starting later but a prior record begins inside the candidate's range
    const later = [mem(1, "Alpha", { allocationPct: 60, validFrom: "2026-05-01" })];
    expect(membershipConflict(later, { jiraUserId: 1, squad: "Beta", allocationPct: 50, validFrom: "2026-03-01", validTo: null })).toEqual({ date: "2026-05-01", total: 110 });
    // editing a record does not conflict with itself
    expect(membershipConflict(existing, { id: existing[0].id, jiraUserId: 1, squad: "Alpha", allocationPct: 100, validFrom: "2026-01-01", validTo: "2026-06-30" })).toBeNull();
  });

  it("date helpers", () => {
    expect(isYmd("2026-02-29")).toBe(false);
    expect(isYmd("2028-02-29")).toBe(true);
    expect(addDays("2026-02-28", 1)).toBe("2026-03-01");
    expect(rangesOverlap({ validFrom: "2026-01-01", validTo: "2026-01-31" }, { validFrom: "2026-02-01", validTo: null })).toBe(false);
    expect(rangesOverlap({ validFrom: "2026-01-01", validTo: null }, { validFrom: "2026-02-01", validTo: null })).toBe(true);
  });
});
