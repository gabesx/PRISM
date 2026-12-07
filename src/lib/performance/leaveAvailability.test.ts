import { describe, expect, it } from "vitest";
import {
  highestAbsenceDay,
  isNonWorkingColumn,
  leaveCode,
  monthSummary,
  monthYmds,
  weekdayShort,
} from "@/lib/performance/leaveAvailability";
import type { LeaveDayRow } from "@/lib/performance/leaveRanges";

function day(over: Partial<LeaveDayRow> & Pick<LeaveDayRow, "onDate" | "jiraUserId">): LeaveDayRow {
  return {
    id: over.id ?? over.jiraUserId,
    name: over.name ?? `U${over.jiraUserId}`,
    reason: over.reason ?? "annual",
    otherNote: over.otherNote ?? "",
    ...over,
  };
}

describe("monthYmds", () => {
  it("returns 31 days for January and 28 for non-leap February", () => {
    expect(monthYmds(2026, 1)).toHaveLength(31);
    expect(monthYmds(2026, 1)[0]).toBe("2026-01-01");
    expect(monthYmds(2026, 1)[30]).toBe("2026-01-31");
    expect(monthYmds(2026, 2)).toHaveLength(28);
    expect(monthYmds(2026, 4)).toHaveLength(30);
  });
});

describe("weekdayShort", () => {
  it("labels 2026-01-03 as Sat", () => {
    expect(weekdayShort("2026-01-03")).toBe("Sat");
    expect(weekdayShort("2026-01-04")).toBe("Sun");
    expect(weekdayShort("2026-01-05")).toBe("Mon");
  });
});

describe("isNonWorkingColumn", () => {
  it("treats weekends and configured public holidays as off days", () => {
    const holidays = new Set(["2026-01-01", "2026-01-06"]);
    expect(isNonWorkingColumn("2026-01-03", holidays)).toBe(true); // Sat
    expect(isNonWorkingColumn("2026-01-01", holidays)).toBe(true); // Thu holiday
    expect(isNonWorkingColumn("2026-01-05", holidays)).toBe(false); // Mon
    expect(isNonWorkingColumn("2026-01-06", holidays)).toBe(true); // Tue holiday
  });
});

describe("leaveCode", () => {
  it("maps stored reasons to L / SL / ML / O", () => {
    expect(leaveCode("annual")).toBe("L");
    expect(leaveCode("sick")).toBe("SL");
    expect(leaveCode("maternity")).toBe("ML");
    expect(leaveCode("other")).toBe("O");
  });
});

describe("monthSummary", () => {
  it("counts people and days in the selected month only", () => {
    const rows = [
      day({ id: 1, jiraUserId: 1, name: "Annisa", onDate: "2026-01-03", reason: "annual" }),
      day({ id: 2, jiraUserId: 1, name: "Annisa", onDate: "2026-01-04", reason: "annual" }),
      day({ id: 3, jiraUserId: 2, name: "Aziz", onDate: "2026-01-10", reason: "sick" }),
      day({ id: 4, jiraUserId: 3, name: "Hadiya", onDate: "2026-01-15", reason: "maternity" }),
      day({ id: 5, jiraUserId: 3, name: "Hadiya", onDate: "2026-02-01", reason: "maternity" }),
    ];
    const s = monthSummary(rows, 2026, 1);
    expect(s.byReason.annual).toEqual({ people: 1, days: 2 });
    expect(s.byReason.sick).toEqual({ people: 1, days: 1 });
    expect(s.byReason.maternity).toEqual({ people: 1, days: 1 });
    expect(s.totalUnavailableDays).toBe(4);
    expect(s.peopleWithLeave).toBe(3);
  });
});

describe("highestAbsenceDay", () => {
  it("returns the date with the most people away", () => {
    const rows = [
      day({ id: 1, jiraUserId: 1, onDate: "2026-01-10", reason: "annual" }),
      day({ id: 2, jiraUserId: 2, onDate: "2026-01-10", reason: "sick" }),
      day({ id: 3, jiraUserId: 3, onDate: "2026-01-10", reason: "annual" }),
      day({ id: 4, jiraUserId: 4, onDate: "2026-01-10", reason: "annual" }),
      day({ id: 5, jiraUserId: 1, onDate: "2026-01-11", reason: "annual" }),
    ];
    expect(highestAbsenceDay(rows, 2026, 1)).toEqual({ ymd: "2026-01-10", people: 4 });
  });

  it("returns null when nobody is away", () => {
    expect(highestAbsenceDay([], 2026, 1)).toBeNull();
  });
});
