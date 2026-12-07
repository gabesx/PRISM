import { describe, expect, it } from "vitest";
import { computeSquadCapacity, type AdjustmentRec, type CapacityInput, type MembershipRec, type ScheduleRec } from "@/lib/capacity/calc";
import {
  applyScenario,
  autoGranularity,
  buildRoleRows,
  buildRoleTeamCells,
  buildTeamRow,
  confidenceOf,
  DEFAULT_MIN_GROUP,
  gapOf,
  parseScenarioOps,
  periodBuckets,
  totalRows,
  weekdaysIn,
  type PersonRoleInput,
  type ScenarioPerson,
} from "./analysis";

// 2026-03-02 is a Monday; the two-week period has 10 weekdays.
const PERIOD = { start: "2026-03-02", end: "2026-03-13" };
let seq = 0;
const mem = (jiraUserId: number, squad: string, o: Partial<MembershipRec> = {}): MembershipRec => ({ id: ++seq, jiraUserId, squad, allocationPct: 100, validFrom: "2026-01-01", validTo: null, source: "manual", ...o });
const sch = (jiraUserId: number, o: Partial<ScheduleRec> = {}): ScheduleRec => ({ id: ++seq, jiraUserId, hoursPerDay: 8, workDays: [1, 2, 3, 4, 5], holidayRegion: "ID", validFrom: "2026-01-01", validTo: null, source: "manual", ...o });
const nonDelivery = (jiraUserId: number, hours: number, o: Partial<AdjustmentRec> = {}): AdjustmentRec => ({ id: ++seq, jiraUserId, kind: "non_delivery", startDate: PERIOD.start, endDate: PERIOD.end, hours, basis: "total", squad: null, projectKey: null, label: "Interviews", justification: null, source: "manual", ...o });
const planned = (jiraUserId: number, hours: number, o: Partial<AdjustmentRec> = {}): AdjustmentRec => ({ id: ++seq, jiraUserId, kind: "planned", startDate: PERIOD.start, endDate: PERIOD.end, hours, basis: "total", squad: "Alpha", projectKey: null, label: null, justification: null, source: "manual", ...o });
const input = (o: Partial<CapacityInput> = {}): CapacityInput => ({ squad: "Alpha", period: PERIOD, memberships: [], schedules: [], holidays: {}, leave: {}, adjustments: [], ...o });
const row = (o: Partial<CapacityInput>, opts: { suppressed?: boolean; dataQuality?: string[] } = {}) =>
  buildTeamRow({ team: "Alpha", period: PERIOD, capacity: computeSquadCapacity(input(o)), suppressed: opts.suppressed ?? false, dataQuality: opts.dataQuality ?? [] });

describe("gross, unavailable and net capacity (capacity engine)", () => {
  it("gross = net + unavailable, and a holiday that is also a leave day is subtracted once", () => {
    const r = computeSquadCapacity(input({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], holidays: { ID: ["2026-03-04"] }, leave: { 1: ["2026-03-04", "2026-03-09", "2026-03-09"] } }));
    const p = r.people[0];
    expect(p).toMatchObject({ grossHours: 80, unavailableHours: 16, availableHours: 64 });
    expect(p.grossHours).toBe(p.availableHours + p.unavailableHours);
  });
  it("leave on a weekend or other non-working day removes nothing", () => {
    const r = computeSquadCapacity(input({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], leave: { 1: ["2026-03-07", "2026-03-08"] } }));
    expect(r.people[0]).toMatchObject({ grossHours: 80, unavailableHours: 0, availableHours: 80 });
  });
  it("respects a part-time schedule and a 50% team share", () => {
    const r = computeSquadCapacity(input({ memberships: [mem(1, "Alpha", { allocationPct: 50 })], schedules: [sch(1, { hoursPerDay: 4, workDays: [1, 2, 3, 4] })], leave: { 1: ["2026-03-03"] } }));
    expect(r.people[0]).toMatchObject({ grossHours: 16, unavailableHours: 2, availableHours: 14 });
  });
  it("a person with no schedule contributes nothing and is unknown, never a full-time default", () => {
    const r = computeSquadCapacity(input({ memberships: [mem(1, "Alpha"), mem(2, "Alpha")], schedules: [sch(1)] }));
    expect(r.people.find((p) => p.jiraUserId === 2)).toMatchObject({ status: "unknown", grossHours: 0, availableHours: 0 });
    expect(r.totals).toMatchObject({ complete: false, unknownMembers: 1, availableHours: 80 });
  });
  it("a person split over two teams is never counted for more than one person-day", () => {
    const both = [mem(1, "Alpha", { allocationPct: 80 }), mem(1, "Beta", { allocationPct: 80 })];
    const a = computeSquadCapacity(input({ memberships: both, schedules: [sch(1)] })).people[0];
    const b = computeSquadCapacity(input({ squad: "Beta", memberships: both, schedules: [sch(1)] })).people[0];
    expect(a.availableHours + b.availableHours).toBeCloseTo(80, 5);
    expect(a.flags).toContain("allocation_over_100");
  });
});

describe("capacity gap rules", () => {
  it("is net available minus committed demand, with a sign word", () => {
    expect(gapOf(80, 60, { complete: true, members: 1 })).toEqual({ kind: "value", hours: 20, sign: "headroom" });
    expect(gapOf(80, 100, { complete: true, members: 1 })).toEqual({ kind: "value", hours: -20, sign: "shortfall" });
    expect(gapOf(80, 80, { complete: true, members: 1 })).toEqual({ kind: "value", hours: 0, sign: "balanced" });
  });
  it("is not comparable without demand, with incomplete capacity, with no members, or when suppressed: never a zero", () => {
    expect(gapOf(80, null, { complete: true, members: 1 })).toMatchObject({ kind: "not_comparable", reason: "no_committed_demand" });
    expect(gapOf(80, 10, { complete: false, members: 2 })).toMatchObject({ kind: "not_comparable", reason: "incomplete_capacity" });
    expect(gapOf(null, 10, { complete: true, members: 1 })).toMatchObject({ kind: "not_comparable" });
    expect(gapOf(0, 0, { complete: true, members: 0 })).toMatchObject({ kind: "not_comparable", reason: "no_members" });
    expect(gapOf(80, 10, { complete: true, members: 3, suppressed: true })).toMatchObject({ kind: "not_comparable", reason: "suppressed" });
  });
});

describe("non-delivery hours stay visible but out of the gap (decision: the gap compares delivery capacity with committed delivery demand)", () => {
  const ok = { memberships: [mem(1, "Alpha")], schedules: [sch(1)] };
  it("delivery capacity = net available - non-delivery hours, and the gap is measured against it", () => {
    const r = row({ ...ok, adjustments: [nonDelivery(1, 20), planned(1, 50)] });
    expect(r).toMatchObject({ netHours: 80, nonDeliveryHours: 20, deliveryHours: 60, committedHours: 50, unallocatedHours: 10 });
    expect(r.gap).toEqual({ kind: "value", hours: 10, sign: "headroom" }); // not 30: against net it would look like headroom of 30
  });
  it("a team that is short on delivery capacity is a shortfall even though net capacity covers the plan", () => {
    const r = row({ ...ok, adjustments: [nonDelivery(1, 40), planned(1, 60)] });
    expect(r.netHours).toBeGreaterThanOrEqual(60);
    expect(r.gap).toEqual({ kind: "value", hours: -20, sign: "shortfall" });
  });
  it("without any non-delivery record delivery capacity equals net capacity", () => {
    const r = row({ ...ok, adjustments: [planned(1, 50)] });
    expect(r.nonDeliveryHours).toBe(0);
    expect(r.deliveryHours).toBe(r.netHours);
  });
  it("non-delivery hours cannot exceed the day's hours (they never push delivery capacity below zero)", () => {
    const r = row({ ...ok, adjustments: [nonDelivery(1, 500), planned(1, 10)] });
    expect(r.deliveryHours).toBe(0);
    expect(r.gap).toEqual({ kind: "value", hours: -10, sign: "shortfall" });
  });
  it("unknown capacity makes delivery capacity unknown too, never zero", () => {
    const r = row({ memberships: [mem(1, "Alpha")], schedules: [], adjustments: [nonDelivery(1, 20), planned(1, 10)] });
    expect(r).toMatchObject({ deliveryHours: null, netHours: null });
  });
  it("totals carry non-delivery and delivery hours, and the confidence rules are unchanged", () => {
    const t = totalRows([row({ ...ok, adjustments: [nonDelivery(1, 20), planned(1, 50)] })], 1);
    expect(t).toMatchObject({ netHours: 80, nonDeliveryHours: 20, deliveryHours: 60, gapHours: 10, confidence: "high" });
  });
  it("scenarios move delivery capacity and re-derive the gap from it", () => {
    const base = [row({ ...ok, adjustments: [nonDelivery(1, 20), planned(1, 50)] })];
    const r = applyScenario(base, [{ jiraUserId: 1, team: "Alpha", netHours: 80, deliveryHours: 60, known: true }], [{ type: "model_leave", team: "Alpha", people: 1, days: 2, hoursPerDay: 8 }], PERIOD);
    expect(r.rows[0]).toMatchObject({ netHours: 64, deliveryHours: 44, nonDeliveryHours: 20 });
    expect(r.rows[0].gap).toEqual({ kind: "value", hours: -6, sign: "shortfall" });
    const mv = applyScenario([base[0], { ...base[0], team: "Beta" }], [{ jiraUserId: 1, team: "Alpha", netHours: 80, deliveryHours: 60, known: true }], [{ type: "move_person", jiraUserId: 1, fromTeam: "Alpha", toTeam: "Beta", pct: 50 }], PERIOD);
    expect(mv.rows[0].deliveryHours).toBe(30);
    expect(mv.rows[1].deliveryHours).toBe(90);
  });
  it("the privacy floor stays at 3 people", () => {
    expect(DEFAULT_MIN_GROUP).toBe(3);
  });
});

describe("team rows", () => {
  const ok = { memberships: [mem(1, "Alpha")], schedules: [sch(1)] };
  it("complete capacity with a plan gives a gap, unallocated capacity and high confidence", () => {
    const r = row({ ...ok, adjustments: [planned(1, 50)] });
    expect(r).toMatchObject({ status: "complete", netHours: 80, committedHours: 50, unallocatedHours: 30, confidence: "high", completenessPct: 100 });
    expect(r.gap).toEqual({ kind: "value", hours: 30, sign: "headroom" });
  });
  it("no planned hours: committed demand is null (not zero), the gap is not comparable, confidence drops to medium", () => {
    const r = row(ok);
    expect(r.committedHours).toBeNull();
    expect(r.unallocatedHours).toBeNull();
    expect(r.gap).toMatchObject({ kind: "not_comparable", reason: "no_committed_demand" });
    expect(r.confidence).toBe("medium");
  });
  it("an incomplete team keeps a lower-bound net figure, no gap, and low confidence", () => {
    const r = row({ memberships: [mem(1, "Alpha"), mem(2, "Alpha")], schedules: [sch(1)], adjustments: [planned(1, 50)] });
    expect(r).toMatchObject({ status: "incomplete", netHours: 80, completenessPct: 50, confidence: "low" });
    expect(r.gap).toMatchObject({ kind: "not_comparable", reason: "incomplete_capacity" });
  });
  it("a data-quality finding lowers a complete, planned team from high to medium", () => {
    expect(row({ ...ok, adjustments: [planned(1, 50)] }, { dataQuality: ["Overlapping schedule records exist."] }).confidence).toBe("medium");
  });
  it("a team where nobody has any schedule on record has UNKNOWN capacity, not a lower bound of zero", () => {
    const r = row({ memberships: [mem(1, "Alpha"), mem(2, "Alpha")], schedules: [], adjustments: [planned(1, 50)] });
    expect(r).toMatchObject({ status: "incomplete", members: 2, knownMembers: 0, grossHours: null, unavailableHours: null, netHours: null, completenessPct: 0, confidence: "low" });
    expect(r.gap).toMatchObject({ kind: "not_comparable", reason: "incomplete_capacity" });
    expect(totalRows([r], 2)).toMatchObject({ netHours: null, grossHours: null, gapHours: null, complete: false });
  });
  it("a suppressed team carries no figures at all", () => {
    const r = row({ ...ok, adjustments: [planned(1, 50)] }, { suppressed: true });
    expect(r).toMatchObject({ status: "suppressed", members: 0, grossHours: null, netHours: null, committedHours: null, unallocatedHours: null, confidence: "none", sources: [] });
  });
  it("an empty team is reported as empty, not as zero capacity", () => {
    const r = row({});
    expect(r).toMatchObject({ status: "empty", confidence: "none" });
    expect(r.gap).toMatchObject({ reason: "no_members" });
  });
  it("planned hours of another team are not this team's demand", () => {
    expect(row({ ...ok, adjustments: [planned(1, 50, { squad: "Beta" })] }).committedHours).toBeNull();
  });
  it("a planned record that only partly overlaps the period is prorated by calendar days", () => {
    // the record spans 28 calendar days (03-02..03-29), 12 of them inside the period (03-02..03-13): 100 x 12 / 28
    expect(row({ ...ok, adjustments: [planned(1, 100, { startDate: "2026-03-02", endDate: "2026-03-29" })] }).committedHours).toBe(42.86);
  });
  it("is deterministic: the same inputs give the same row", () => {
    const i = { ...ok, adjustments: [planned(1, 50)] };
    expect(row(i)).toEqual(row(i));
  });
});

describe("totals", () => {
  const a = row({ memberships: [mem(1, "Alpha")], schedules: [sch(1)], adjustments: [planned(1, 50)] });
  const b = { ...row({ memberships: [mem(2, "Alpha")], schedules: [sch(2)], adjustments: [planned(2, 100)] }), team: "Beta" };
  const none = { ...row({ memberships: [mem(3, "Alpha")], schedules: [sch(3)] }), team: "Gamma" };
  it("sums hours and sums the gap of comparable teams only", () => {
    const t = totalRows([a, b, none], 3);
    expect(t).toMatchObject({ netHours: 240, committedHours: 150, gapHours: 30 - 20, comparableTeams: 2, members: 3, complete: true, confidence: "medium" });
  });
  it("is incomplete (a lower bound) when any team is suppressed or incomplete, and says so", () => {
    const hidden = { ...row({ memberships: [mem(4, "Alpha")], schedules: [sch(4)] }, { suppressed: true }), team: "Hidden" };
    expect(totalRows([a, hidden], 1)).toMatchObject({ complete: false, suppressedTeams: 1, reportedTeams: 1 });
  });
  it("has no gap and no committed total when nothing is comparable", () => {
    expect(totalRows([none], 1)).toMatchObject({ gapHours: null, committedHours: null, comparableTeams: 0 });
  });
});

describe("period buckets", () => {
  it("weeks are Mon-Sun, clipped to the period, with no gap and no overlap", () => {
    const b = periodBuckets("2026-03-04", "2026-03-18", "week");
    expect(b.map((x) => [x.start, x.end])).toEqual([["2026-03-04", "2026-03-08"], ["2026-03-09", "2026-03-15"], ["2026-03-16", "2026-03-18"]]);
  });
  it("months are calendar months, clipped, and handle leap years and year ends", () => {
    expect(periodBuckets("2028-02-15", "2028-03-10", "month").map((x) => [x.start, x.end])).toEqual([["2028-02-15", "2028-02-29"], ["2028-03-01", "2028-03-10"]]);
    expect(periodBuckets("2026-12-20", "2027-01-05", "month").map((x) => x.label)).toEqual(["2026-12", "2027-01"]);
  });
  it("covers every day exactly once", () => {
    const days = periodBuckets("2026-01-01", "2026-12-31", "month").reduce((n, x) => n + (Date.parse(x.end) - Date.parse(x.start)) / 86_400_000 + 1, 0);
    expect(days).toBe(365);
  });
  it("auto picks weeks up to 10 weeks and months beyond", () => {
    expect(autoGranularity("2026-03-02", "2026-05-10")).toBe("week");
    expect(autoGranularity("2026-03-02", "2026-05-11")).toBe("month");
  });
});

describe("roles", () => {
  const p = (id: number, role: string | null, teams: string[], net = 40, status: PersonRoleInput["status"] = "known"): PersonRoleInput => ({ jiraUserId: id, role, teams, netHours: net, status });
  const people = [p(1, "QA", ["A"]), p(2, "QA", ["A"]), p(3, "QA", ["A", "B"]), p(4, "Backend", ["A"]), p(5, null, ["B"], 40, "unknown")];
  it("groups by declared role over distinct people, with the undeclared ones in their own group (never inferred)", () => {
    const r = buildRoleRows(people, { individual: true });
    expect(r.map((x) => x.role)).toEqual(["Backend", "QA", "Not declared"]);
    expect(r.find((x) => x.role === "QA")).toMatchObject({ people: 3, netHours: 120, teams: 2 });
    expect(r.find((x) => x.role === "Not declared")).toMatchObject({ declared: false, unknownPeople: 1 });
  });
  it("flags a team that depends on one person for a role", () => {
    expect(buildRoleRows(people, { individual: true }).find((x) => x.role === "QA")?.singlePersonTeams).toBe(1); // team B has only person 3
    const c = buildRoleTeamCells(people, { individual: true });
    expect(c.find((x) => x.team === "B" && x.role === "QA")).toMatchObject({ people: 1, singlePerson: true });
    expect(c.find((x) => x.team === "A" && x.role === "QA")).toMatchObject({ people: 3, singlePerson: false });
  });
  it("without individual access a group under 3 is suppressed, including its single-person flag", () => {
    const r = buildRoleRows(people, { individual: false });
    expect(r.find((x) => x.role === "Backend")).toMatchObject({ suppressed: true, people: null, netHours: null, singlePersonTeams: null });
    expect(r.find((x) => x.role === "QA")).toMatchObject({ suppressed: false, people: 3 });
    const c = buildRoleTeamCells(people, { individual: false });
    expect(c.find((x) => x.team === "B" && x.role === "QA")).toMatchObject({ suppressed: true, people: null, singlePerson: null });
    expect(c.find((x) => x.team === "A" && x.role === "QA")).toMatchObject({ suppressed: false, people: 3 });
  });
});

describe("scenarios", () => {
  const base = [row({ memberships: [mem(1, "Alpha"), mem(2, "Alpha")], schedules: [sch(1), sch(2)], adjustments: [planned(1, 100)] }), { ...row({ memberships: [mem(3, "Alpha")], schedules: [sch(3)], adjustments: [planned(3, 40)] }), team: "Beta" }];
  const ppl: ScenarioPerson[] = [{ jiraUserId: 1, team: "Alpha", netHours: 80, deliveryHours: 80, known: true }, { jiraUserId: 2, team: "Alpha", netHours: 80, deliveryHours: 80, known: true }, { jiraUserId: 3, team: "Beta", netHours: 80, deliveryHours: 80, known: true }];
  const snapshot = JSON.stringify(base);

  it("never mutates the baseline rows", () => {
    applyScenario(base, ppl, [{ type: "add_headcount", team: "Alpha", count: 2, hoursPerDay: 8, allocationPct: 100 }], PERIOD);
    expect(JSON.stringify(base)).toBe(snapshot);
  });
  it("adds headcount on weekdays only, marks the team hypothetical and lowers confidence", () => {
    const r = applyScenario(base, ppl, [{ type: "add_headcount", team: "Alpha", count: 1, hoursPerDay: 8, allocationPct: 50 }], PERIOD);
    const a = r.rows.find((x) => x.team === "Alpha")!;
    expect(weekdaysIn(PERIOD.start, PERIOD.end)).toBe(10);
    expect(a.netHours).toBe(160 + 40);
    expect(a.gap).toEqual({ kind: "value", hours: 100, sign: "headroom" });
    expect(r.hypotheticalTeams).toEqual(["Alpha"]);
    expect(a.sources).toContain("scenario (hypothetical)");
    expect(a.confidence).toBe("medium");
    expect(r.rows.find((x) => x.team === "Beta")).toEqual(base[1]);
  });
  it("removes headcount at the team's average, and refuses to remove more people than are known", () => {
    expect(applyScenario(base, ppl, [{ type: "remove_headcount", team: "Alpha", count: 1 }], PERIOD).rows[0].netHours).toBe(80);
    const r = applyScenario(base, ppl, [{ type: "remove_headcount", team: "Beta", count: 2 }], PERIOD);
    expect(r.rows[1]).toEqual(base[1]);
    expect(r.notes[0]).toMatch(/skipped/);
  });
  it("moves a share of a person's hours between teams, conserving the total", () => {
    const r = applyScenario(base, ppl, [{ type: "move_person", jiraUserId: 1, fromTeam: "Alpha", toTeam: "Beta", pct: 50 }], PERIOD);
    expect(r.rows[0].netHours).toBe(120);
    expect(r.rows[1].netHours).toBe(120);
    expect(r.rows[0].netHours! + r.rows[1].netHours!).toBe(240);
  });
  it("adjusts demand only where a committed figure exists, and says what it skipped", () => {
    const noPlan = [...base, { ...row({ memberships: [mem(9, "Alpha")], schedules: [sch(9)] }), team: "Gamma" }];
    const r = applyScenario(noPlan, ppl, [{ type: "adjust_demand", team: null, mode: "percent", value: 50 }], PERIOD);
    expect(r.rows[0].committedHours).toBe(150);
    expect(r.rows[2].committedHours).toBeNull();
    expect(r.notes.some((n) => /Gamma.*skipped/.test(n))).toBe(true);
  });
  it("models leave as a subtraction that never goes below zero", () => {
    expect(applyScenario(base, ppl, [{ type: "model_leave", team: "Beta", people: 1, days: 3, hoursPerDay: 8 }], PERIOD).rows[1].netHours).toBe(56);
    expect(applyScenario(base, ppl, [{ type: "model_leave", team: "Beta", people: 50, days: 60, hoursPerDay: 12 }], PERIOD).rows[1].netHours).toBe(0);
  });
  it("skips a change on a team with no reportable figures instead of inventing one", () => {
    const hidden = [{ ...row({ memberships: [mem(4, "Alpha")], schedules: [sch(4)] }, { suppressed: true }), team: "Hidden" }];
    const r = applyScenario(hidden, [], [{ type: "add_headcount", team: "Hidden", count: 1, hoursPerDay: 8, allocationPct: 100 }], PERIOD);
    expect(r.rows[0].netHours).toBeNull();
    expect(r.hypotheticalTeams).toEqual([]);
  });
});

describe("scenario input validation", () => {
  it("accepts a valid list and rejects bad shapes and out-of-range values", () => {
    expect(parseScenarioOps([{ type: "add_headcount", team: "A", count: 2, hoursPerDay: 8, allocationPct: 100 }])).toMatchObject({ ok: true });
    for (const bad of [
      null, [], Array.from({ length: 13 }, () => ({ type: "remove_headcount", team: "A", count: 1 })),
      [{ type: "nope" }], [{ type: "add_headcount", team: "A", count: 0, hoursPerDay: 8, allocationPct: 100 }],
      [{ type: "add_headcount", team: "A", count: 1, hoursPerDay: 13, allocationPct: 100 }], [{ type: "add_headcount", team: "A", count: 1, hoursPerDay: 8, allocationPct: 101 }],
      [{ type: "move_person", jiraUserId: 1, fromTeam: "A", toTeam: "A", pct: 50 }], [{ type: "adjust_demand", team: null, mode: "percent", value: 9999 }],
      [{ type: "model_leave", team: "A", people: 1, days: 61, hoursPerDay: 8 }], [{ type: "adjust_demand", team: "A", mode: "x", value: 1 }],
      [{ type: "add_headcount", team: "A", count: 1.5, hoursPerDay: 8, allocationPct: 100 }], [{ type: "add_headcount", team: "A", count: 1, hoursPerDay: Number.NaN, allocationPct: 100 }],
    ]) expect(parseScenarioOps(bad), JSON.stringify(bad)).toMatchObject({ ok: false });
  });
});

describe("confidence", () => {
  it("explains itself", () => {
    expect(confidenceOf({ status: "incomplete", completenessPct: 50, hasCommitted: true, dataQuality: [] }).reasons[0]).toMatch(/50%/);
    expect(confidenceOf({ status: "complete", completenessPct: 100, hasCommitted: false, dataQuality: [] }).level).toBe("medium");
  });
});
