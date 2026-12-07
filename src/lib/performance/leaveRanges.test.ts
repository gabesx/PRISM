import { describe, expect, it } from "vitest";
import {
  filterAndSortLeaveRanges,
  groupLeaveRanges,
  hasLeaveFilter,
  type LeaveRange,
  MAX_LEAVE_NOTE,
  normalizeLeaveFields,
  parseLeaveReason,
  type LeaveDayRow,
} from "@/lib/performance/leaveRanges";

function day(over: Partial<LeaveDayRow> & Pick<LeaveDayRow, "id" | "onDate">): LeaveDayRow {
  return {
    jiraUserId: 1,
    name: "Alice",
    reason: "sick",
    otherNote: "",
    ...over,
  };
}

describe("parseLeaveReason", () => {
  it("accepts the four stored values", () => {
    expect(parseLeaveReason("annual")).toBe("annual");
    expect(parseLeaveReason("sick")).toBe("sick");
    expect(parseLeaveReason("maternity")).toBe("maternity");
    expect(parseLeaveReason("other")).toBe("other");
  });

  it("rejects unknown or missing values", () => {
    expect(parseLeaveReason("On leave")).toBeNull();
    expect(parseLeaveReason("")).toBeNull();
    expect(parseLeaveReason(null)).toBeNull();
  });
});

describe("normalizeLeaveFields", () => {
  it("requires a trimmed other note", () => {
    expect(normalizeLeaveFields("other", "  flu  ")).toEqual({ otherNote: "flu" });
    expect(normalizeLeaveFields("other", "   ").error).toMatch(/required/i);
    expect(normalizeLeaveFields("other", undefined).error).toMatch(/required/i);
  });

  it("keeps a trimmed note for sick leave", () => {
    expect(normalizeLeaveFields("sick", "  flu  ")).toEqual({ otherNote: "flu" });
  });

  it("allows an empty note for annual leave", () => {
    expect(normalizeLeaveFields("annual", "   ")).toEqual({ otherNote: "" });
  });

  it(`rejects notes longer than ${MAX_LEAVE_NOTE} characters`, () => {
    expect(normalizeLeaveFields("other", "x".repeat(MAX_LEAVE_NOTE + 1)).error).toMatch(/80/);
  });
});

describe("groupLeaveRanges", () => {
  it("merges consecutive same-person same-reason days", () => {
    const ranges = groupLeaveRanges([
      day({ id: 1, onDate: "2026-01-05" }),
      day({ id: 2, onDate: "2026-01-07" }),
      day({ id: 3, onDate: "2026-01-06" }),
    ]);
    expect(ranges).toHaveLength(1);
    expect(ranges[0]).toMatchObject({
      jiraUserId: 1,
      startDate: "2026-01-05",
      endDate: "2026-01-07",
      reason: "sick",
      calendarDays: 3,
      dayIds: [1, 3, 2],
    });
  });

  it("splits on a calendar gap", () => {
    const ranges = groupLeaveRanges([
      day({ id: 1, onDate: "2026-01-05" }),
      day({ id: 2, onDate: "2026-01-06" }),
      day({ id: 3, onDate: "2026-01-09" }),
    ]);
    expect(ranges.map((r) => [r.startDate, r.endDate])).toEqual([
      ["2026-01-05", "2026-01-06"],
      ["2026-01-09", "2026-01-09"],
    ]);
  });

  it("splits when reason or person changes", () => {
    const ranges = groupLeaveRanges([
      day({ id: 1, onDate: "2026-01-05", reason: "sick" }),
      day({ id: 2, onDate: "2026-01-06", reason: "annual" }),
      day({ id: 3, onDate: "2026-01-07", jiraUserId: 2, name: "Bob", reason: "annual" }),
    ]);
    expect(ranges).toHaveLength(3);
  });

  it("splits when the other note changes", () => {
    const ranges = groupLeaveRanges([
      day({ id: 1, onDate: "2026-01-05", reason: "other", otherNote: "a" }),
      day({ id: 2, onDate: "2026-01-06", reason: "other", otherNote: "b" }),
    ]);
    expect(ranges).toHaveLength(2);
  });
});

describe("filterAndSortLeaveRanges", () => {
  const r = (name: string, startDate: string, endDate: string, reason: LeaveRange["reason"] = "annual"): LeaveRange => ({ jiraUserId: 1, name, startDate, endDate, reason, otherNote: "", dayIds: [], calendarDays: 1 });
  const all = [r("Bima", "2026-03-10", "2026-03-10"), r("Ayu", "2026-10-13", "2026-10-13", "sick"), r("Citra", "2026-08-17", "2026-11-02", "maternity"), r("Ayu", "2026-03-10", "2026-03-12")];
  it("orders latest first, then later end date, then name", () => {
    expect(filterAndSortLeaveRanges(all, {}).map((x) => `${x.name} ${x.startDate} ${x.endDate}`)).toEqual([
      "Ayu 2026-10-13 2026-10-13",
      "Citra 2026-08-17 2026-11-02",
      "Ayu 2026-03-10 2026-03-12",
      "Bima 2026-03-10 2026-03-10",
    ]);
  });
  it("filters by person, reason and overlapping dates, all together", () => {
    expect(filterAndSortLeaveRanges(all, { query: " ayu " })).toHaveLength(2);
    expect(filterAndSortLeaveRanges(all, { reason: "sick" }).map((x) => x.name)).toEqual(["Ayu"]);
    expect(filterAndSortLeaveRanges(all, { reason: "all" })).toHaveLength(4);
    // A range overlaps the window when it ends on/after "from" and starts on/before "to": the long maternity range matches October.
    expect(filterAndSortLeaveRanges(all, { from: "2026-10-01", to: "2026-10-31" }).map((x) => x.name)).toEqual(["Ayu", "Citra"]);
    expect(filterAndSortLeaveRanges(all, { from: "2026-11-03" })).toHaveLength(0);
    expect(filterAndSortLeaveRanges(all, { to: "2026-03-10", reason: "annual" }).map((x) => x.name)).toEqual(["Ayu", "Bima"]);
  });
  it("does not change the input and reports whether a filter is active", () => {
    const copy = [...all];
    filterAndSortLeaveRanges(all, { query: "a" });
    expect(all).toEqual(copy);
    expect(hasLeaveFilter({})).toBe(false);
    expect(hasLeaveFilter({ query: "  ", reason: "all" })).toBe(false);
    expect(hasLeaveFilter({ reason: "sick" })).toBe(true);
    expect(hasLeaveFilter({ to: "2026-01-01" })).toBe(true);
  });
});
