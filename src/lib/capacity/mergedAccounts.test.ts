import { describe, expect, it } from "vitest";
import type { AdjustmentRec, MembershipRec, ScheduleRec } from "./calc";
import { foldMergedAccounts, subtractRanges } from "./mergedAccounts";

const aliases = new Map([[2, 1]]); // account 2 is merged into person 1
const sched = (id: number, jiraUserId: number, validFrom: string, validTo: string | null, hoursPerDay = 8): ScheduleRec => ({ id, jiraUserId, hoursPerDay, workDays: [1, 2, 3, 4, 5], holidayRegion: "ID", validFrom, validTo, source: "manual" });
const member = (id: number, jiraUserId: number, validFrom: string, validTo: string | null, squad = "CSE", allocationPct = 100): MembershipRec => ({ id, jiraUserId, squad, allocationPct, validFrom, validTo, source: "manual" });
const adj = (id: number, jiraUserId: number, hours = 4): AdjustmentRec => ({ id, jiraUserId, kind: "non_delivery", startDate: "2026-11-16", endDate: "2026-11-20", hours, basis: "per_day", squad: null, projectKey: null, label: "Training", justification: null, source: "manual" });
const fold = (o: Partial<Parameters<typeof foldMergedAccounts>[0]>, a = aliases) => foldMergedAccounts({ memberships: [], schedules: [], adjustments: [], ...o }, a);

describe("subtractRanges", () => {
  it("returns the range when nothing covers it", () => expect(subtractRanges("2026-01-01", "2026-01-31", [])).toEqual([["2026-01-01", "2026-01-31"]]));
  it("returns nothing when fully covered", () => expect(subtractRanges("2026-01-05", "2026-01-10", [["2026-01-01", "9999-12-31"]])).toEqual([]));
  it("keeps the parts before and after a covered middle", () => expect(subtractRanges("2026-01-01", "2026-01-31", [["2026-01-10", "2026-01-20"]])).toEqual([["2026-01-01", "2026-01-09"], ["2026-01-21", "2026-01-31"]]));
  it("handles touching and overlapping covers", () => expect(subtractRanges("2026-01-01", "2026-01-31", [["2026-01-01", "2026-01-10"], ["2026-01-08", "2026-01-15"]])).toEqual([["2026-01-16", "2026-01-31"]]));
});

describe("foldMergedAccounts", () => {
  it("is a no-op without merges", () => {
    const schedules = [sched(1, 1, "2026-01-01", null)];
    const r = fold({ schedules }, new Map());
    expect(r.schedules).toBe(schedules);
    expect(r.stats).toEqual({ accounts: 0, overlaps: 0, duplicateAdjustments: 0 });
  });

  it("moves an alias's records under the person when nothing overlaps", () => {
    const r = fold({ schedules: [sched(2, 2, "2026-01-01", null, 6)], memberships: [member(5, 2, "2026-01-01", null)] });
    expect(r.schedules).toHaveLength(1);
    expect(r.schedules[0]).toMatchObject({ jiraUserId: 1, hoursPerDay: 6, validFrom: "2026-01-01", validTo: null, source: "manual (merged account)" });
    expect(r.memberships[0]).toMatchObject({ jiraUserId: 1, squad: "CSE" });
    expect(r.stats).toEqual({ accounts: 1, overlaps: 0, duplicateAdjustments: 0 });
  });

  it("the person's own schedule wins on overlap; the alias only fills the earlier gap", () => {
    const r = fold({ schedules: [sched(1, 1, "2026-06-01", null, 8), sched(2, 2, "2026-01-01", null, 6)] });
    const byFrom = [...r.schedules].sort((a, b) => (a.validFrom < b.validFrom ? -1 : 1));
    expect(byFrom).toHaveLength(2);
    expect(byFrom[0]).toMatchObject({ jiraUserId: 1, hoursPerDay: 6, validFrom: "2026-01-01", validTo: "2026-05-31" });
    expect(byFrom[1]).toMatchObject({ jiraUserId: 1, hoursPerDay: 8, validFrom: "2026-06-01", validTo: null });
    expect(r.stats.overlaps).toBe(1);
  });

  it("never doubles a membership: 100% + 100% over the same dates stays 100%", () => {
    const r = fold({ memberships: [member(1, 1, "2026-01-01", null), member(2, 2, "2026-01-01", null)] });
    expect(r.memberships).toHaveLength(1);
    expect(r.memberships[0].jiraUserId).toBe(1);
    expect(r.stats.overlaps).toBe(1);
  });

  it("drops an adjustment entered identically on both accounts, keeps a different one", () => {
    const r = fold({ adjustments: [adj(1, 1), adj(2, 2), adj(3, 2, 2)] });
    expect(r.adjustments.map((a) => [a.id, a.jiraUserId, a.hours])).toEqual([[1, 1, 4], [3, 1, 2]]);
    expect(r.stats.duplicateAdjustments).toBe(1);
  });

  it("leaves records of unmerged people alone", () => {
    const r = fold({ schedules: [sched(1, 9, "2026-01-01", null)], adjustments: [adj(1, 9)] });
    expect(r.schedules[0].jiraUserId).toBe(9);
    expect(r.adjustments[0].jiraUserId).toBe(9);
    expect(r.stats.accounts).toBe(0);
  });

  it("the first merged alias wins over a later one", () => {
    const r = fold({ schedules: [sched(1, 2, "2026-01-01", null, 6), sched(2, 3, "2026-01-01", null, 4)] }, new Map([[2, 1], [3, 1]]));
    expect(r.schedules).toHaveLength(1);
    expect(r.schedules[0]).toMatchObject({ jiraUserId: 1, hoursPerDay: 6 });
  });
});
