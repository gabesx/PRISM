import { describe, expect, it, vi } from "vitest";
import { buildGroupForm, resignStatusOf } from "./workloadProjects";
import { defaultTemplate, emptyProfile, monthsInFilter, projectRowHours, projectRowsForPerson, workHoursRows, workSummary } from "./workloadAnalysis";

// 2025 is a whole past year, so every number is the same whenever the tests run.
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 10, 15));

const issue = (over: Record<string, unknown> = {}) => ({
  issueKey: "AF-1", summary: "s", statusName: "Done", typeName: "Task", assigneeId: 1, excluded: false,
  parentKey: "E-1", parentSummary: "Checkout", storyPoint: 12, estimatedStoryPoint: null, ...over,
});
const members = [{ id: 1, name: "Aziz" }, { id: 2, name: "Bella" }];
const template = defaultTemplate();
const YEAR = 2025;
const TODAY = "2026-11-15";
const holidays = ["2025-01-01", "2025-08-18"];
const profiles = new Map([[1, emptyProfile()], [2, { ...emptyProfile(), firstJoin: "2025-07-01" }]]); // Bella joined in July
const base = { members, profiles, entriesByPerson: new Map(), template, year: YEAR, today: TODAY, holidays, leaveDatesByPerson: new Map([[1, ["2025-03-03", "2025-03-04"]]]) };
const issues = [issue(), issue({ issueKey: "AF-2", storyPoint: 30 }), issue({ issueKey: "AF-3", assigneeId: 2, storyPoint: 40 }), issue({ issueKey: "AF-4", assigneeId: 2, parentSummary: "Alpha", storyPoint: 10 })];

/** One member's own figures, worked out the way their Person form does. */
function own(id: number) {
  const profile = profiles.get(id)!;
  const rows = projectRowsForPerson(issues, id);
  const hours = rows.reduce((s, r) => s + projectRowHours(r, {}, template.hoursPerStoryPoint), 0);
  const summary = workSummary({ year: YEAR, today: TODAY, firstJoin: profile.firstJoin, resignDate: profile.resignDate, holidays, leaveDates: base.leaveDatesByPerson.get(id) ?? [] });
  return workHoursRows({ ...summary, hoursTaken: hours }, monthsInFilter(YEAR, new Date(), "running", profile));
}

describe("buildGroupForm", () => {
  it("merges an epic across members, in alphabetical order, naming who the hours came from", () => {
    const f = buildGroupForm({ ...base, issues });
    expect(f.projectRows.map((r) => r.summary)).toEqual(["Alpha", "Checkout"]);
    const checkout = f.projectRows.find((r) => r.summary === "Checkout")!;
    expect(checkout).toMatchObject({ issueCount: 3, storyPoints: 82 });
    expect(checkout.issues.map((i) => i.assignee).sort()).toEqual(["Aziz", "Aziz", "Bella"]);
    expect(f.projectEntries.Checkout.hour).toBe(82 * template.hoursPerStoryPoint);
    expect(f.projectEntries.Checkout.remark).toMatch(/^Aziz \d+, Bella \d+$|^Bella \d+, Aziz \d+$/);
  });

  it("man hours add up the members' own per-month figures; the work hours are one person's calendar", () => {
    const f = buildGroupForm({ ...base, issues });
    const [a, b] = [own(1), own(2)];
    // Bella was there for 6 months and Aziz for 12: their per-month rates are what add together.
    expect(monthsInFilter(YEAR, new Date(), "running", profiles.get(2)!)).toBeLessThan(7);
    expect(f.summary.manHours.taken).toBeCloseTo(a.manHours.taken + b.manHours.taken, 1);
    expect(f.summary.manHours.expected).toBeCloseTo(a.manHours.expected + b.manHours.expected, 1);
    // one person's 261 weekdays x 8 / 12, whatever the number of members
    expect(f.summary.workHours).toMatchObject({ expected: 174, expectedDays: 261 });
    expect(f.summary.workChildren.map((c) => [c.id, c.expected, c.expectedDays])).toEqual([["total", 2088, 261], ["holiday", 16, 2], ["leave", 128, 16]]);
    // man power is the people the work needs: the squad's man hours over that one person's work hours; the plan is the 2 members
    expect(f.summary.manPower.taken).toBeCloseTo(f.summary.manHours.taken / 174, 2);
    expect(f.summary.manPower.expected).toBe(2);
    // the parts add up, hours and days
    for (const [i, child] of f.summary.manChildren.entries()) {
      expect(child.taken).toBeCloseTo(a.manChildren[i].taken + b.manChildren[i].taken, 1);
      expect(child.expected).toBeCloseTo(a.manChildren[i].expected + b.manChildren[i].expected, 1);
    }
    // the hours add up but the days do not: they are one person's, never "522 days" for two people
    expect(f.summary.manHours).toMatchObject({ expectedDays: 261 });
    expect(f.summary.manChildren.map((c) => [c.id, c.expectedDays])).toEqual([["availableChild", 243], ["manTotal", 261], ["meetings", 243], ["manHoliday", 2], ["manLeave", 16]]);
    // so far: the members' average, here Aziz's 2 leave days and Bella's none
    expect(f.summary.manChildren.find((c) => c.id === "manLeave")).toMatchObject({ takenDays: 1, taken: 16 }); // the days average to 1; the hours still add up: Aziz's 16 h
    expect(f.summary.manHours.takenDays).toBeCloseTo(((a.manHours.takenDays ?? 0) + (b.manHours.takenDays ?? 0)) / 2, 1);
    expect(f.summary.manHours.takenDays).toBeLessThanOrEqual(261);
  });

  it("the work hours do not grow with the members", () => {
    const solo = buildGroupForm({ ...base, members: [members[0]], issues });
    const two = buildGroupForm({ ...base, issues });
    expect(solo.summary.workHours.expected).toBe(174);
    expect(two.summary.workHours.expected).toBe(174);
    expect(solo.summary.manPower.expected).toBe(1);
    expect(two.members.map((m) => m.name)).toEqual(["Aziz", "Bella"]);
  });

  it("PROJECT - SUB TOTAL HOURS PER MONTH is the squad's hours over 12 months, or the months so far in the current year", () => {
    const f = buildGroupForm({ ...base, issues });
    expect(f.projectHours).toBe(92 * template.hoursPerStoryPoint);
    expect(f.projectMonths).toBe(12); // 2025 is over
    expect(f.projectSubtotal).toBeCloseTo((92 * template.hoursPerStoryPoint) / 12, 1);
    // Bella's July start makes no difference to it: one divisor for everyone
    expect(buildGroupForm({ ...base, members: [members[1]], issues }).projectSubtotal).toBeCloseTo((50 * template.hoursPerStoryPoint) / 12, 1);
    // the current year (the clock says 15 Nov 2026): the months so far, 11
    const now = buildGroupForm({ ...base, year: 2026, today: "2026-11-15", issues });
    expect(now.projectMonths).toBe(11);
    expect(now.projectSubtotal).toBeCloseTo((92 * template.hoursPerStoryPoint) / 11, 1);
    // "Full year (12)" always divides by 12
    expect(buildGroupForm({ ...base, year: 2026, today: "2026-11-15", basis: "year", issues }).projectMonths).toBe(12);
  });

  it("passes the holiday and leave setting through, and leaves out members not employed that year", () => {
    const included = buildGroupForm({ ...base, issues });
    const excluded = buildGroupForm({ ...base, issues, workBasis: "excluded" });
    expect(included.summary.workHours.expected).toBe(174);
    expect(excluded.summary.workHours).toMatchObject({ expected: 162, expectedDays: 243 }); // (261 - 2 holidays - 16 leave) x 8 / 12
    const gone = new Map(profiles).set(2, { ...emptyProfile(), resignDate: "2024-06-30" });
    const f = buildGroupForm({ ...base, profiles: gone, issues });
    expect(f.members.map((m) => m.name)).toEqual(["Aziz"]);
    expect(f.projectRows.map((r) => r.summary)).toEqual(["Checkout"]);
  });

  it("marks who has resigned and who is leaving, against today", () => {
    const withDates = new Map(profiles)
      .set(1, { ...emptyProfile(), resignDate: "2026-03-01" }) // already gone
      .set(2, { ...emptyProfile(), resignDate: "2026-12-14" }); // still ahead
    const f = buildGroupForm({ ...base, year: 2026, today: "2026-11-15", profiles: withDates, issues });
    expect(f.members.map((m) => [m.name, m.resignStatus, m.resignDate])).toEqual([["Aziz", "resigned", "2026-03-01"], ["Bella", "resigning", "2026-12-14"]]);
    const none = buildGroupForm({ ...base, issues });
    expect(none.members.map((m) => m.resignStatus)).toEqual([null, null]);
    expect(resignStatusOf("2026-11-15", "2026-11-15")).toBe("resigned"); // the day itself counts as gone, like the team overview
    expect(resignStatusOf("", "2026-11-15")).toBeNull();
  });

  it("has no man hours or man power for no members", () => {
    const f = buildGroupForm({ ...base, members: [], issues });
    expect(f.projectRows).toEqual([]);
    expect(f.projectSubtotal).toBe(0);
    expect(f.summary.manHours).toMatchObject({ expected: 0, taken: 0 });
    expect(f.summary.manPower).toMatchObject({ expected: 0, taken: 0 });
  });
});
