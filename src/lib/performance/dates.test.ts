import { describe, expect, it } from "vitest";
import {
  enumerateInclusiveYmd,
  expectedPoints,
  defaultJiraSyncStartDate,
  formatDuration,
  MAX_LEAVE_RANGE_DAYS,
  syncAgeHours,
  syncAgeLabel,
  WORKING_DAY_SECONDS,
  workingDays,
} from "@/lib/performance/dates";

const noHolidays = { useIndonesianHolidays: false, indonesianHolidays: [] as string[] };

describe("enumerateInclusiveYmd", () => {
  it("includes both ends", () => {
    expect(enumerateInclusiveYmd("2026-01-05", "2026-01-07")).toEqual([
      "2026-01-05",
      "2026-01-06",
      "2026-01-07",
    ]);
  });

  it("returns empty when end is before start", () => {
    expect(enumerateInclusiveYmd("2026-01-10", "2026-01-01")).toEqual([]);
  });

  it("stays within the leave-range cap used by the admin API", () => {
    expect(MAX_LEAVE_RANGE_DAYS).toBe(90);
  });
});

describe("workingDays", () => {
  it("counts weekdays only", () => {
    // Mon 2026-01-05 … Fri 2026-01-09
    expect(workingDays("2026-01-05", "2026-01-09", noHolidays)).toBe(5);
  });

  it("returns 0 when end is before start", () => {
    expect(workingDays("2026-01-10", "2026-01-01", noHolidays)).toBe(0);
  });

  it("excludes configured Indonesian holidays when enabled", () => {
    const withHolidays = {
      useIndonesianHolidays: true,
      indonesianHolidays: ["2026-01-01"],
    };
    // Thu Jan 1 (holiday) + Fri Jan 2 → 1 working day
    expect(workingDays("2026-01-01", "2026-01-02", withHolidays)).toBe(1);
    expect(workingDays("2026-01-01", "2026-01-02", noHolidays)).toBe(2);
  });

  it("does not subtract a leave date that is already a weekend", () => {
    const cfg = { useIndonesianHolidays: false, indonesianHolidays: [] as string[] };
    // Sat 2026-01-10
    expect(workingDays("2026-01-05", "2026-01-11", cfg, ["2026-01-10"])).toBe(5);
  });

  it("does not subtract a leave date that is already a public holiday", () => {
    const cfg = {
      useIndonesianHolidays: true,
      indonesianHolidays: ["2026-01-06"],
    };
    // Mon–Fri minus Tue holiday; leave on that Tuesday is a no-op
    expect(workingDays("2026-01-05", "2026-01-09", cfg, ["2026-01-06"])).toBe(4);
    expect(expectedPoints("2026-01-05", "2026-01-09", cfg, ["2026-01-06"])).toBe(40);
  });

  it("subtracts a weekday leave that is not a holiday", () => {
    const cfg = { useIndonesianHolidays: false, indonesianHolidays: [] as string[] };
    // Mon–Fri minus Wednesday leave → 4 days → 40 SP
    expect(workingDays("2026-01-05", "2026-01-09", cfg, ["2026-01-07"])).toBe(4);
    expect(expectedPoints("2026-01-05", "2026-01-09", { ...cfg, expectedSpPerWeek: 50 }, ["2026-01-07"])).toBe(40);
  });
});

describe("expectedPoints (per-week capacity × working days ÷ 5)", () => {
  it("yields the weekly value for one full working week (default 50)", () => {
    // Mon–Fri Jan 5–9 2026 = 5 working days → 50 × 5/5
    expect(expectedPoints("2026-01-05", "2026-01-09", noHolidays)).toBe(50);
  });

  it("scales linearly with weeks — two weeks is twice the weekly value", () => {
    // Mon Jan 5 – Fri Jan 16 2026 = 10 working days → 50 × 10/5
    expect(expectedPoints("2026-01-05", "2026-01-16", noHolidays)).toBe(100);
  });

  it("uses the configured per-week value", () => {
    const cfg = { ...noHolidays, expectedSpPerWeek: 30 };
    expect(expectedPoints("2026-01-05", "2026-01-09", cfg)).toBe(30);
  });

  it("pro-rates a partial week by working days", () => {
    // Mon–Wed Jan 5–7 = 3 working days → 50 × 3/5 = 30
    expect(expectedPoints("2026-01-05", "2026-01-07", noHolidays)).toBe(30);
  });

  it("drops holidays from the working-day count when enabled", () => {
    const cfg = { useIndonesianHolidays: true, indonesianHolidays: ["2026-01-06"] };
    // Mon–Fri minus Tue holiday = 4 working days → 50 × 4/5 = 40
    expect(expectedPoints("2026-01-05", "2026-01-09", cfg)).toBe(40);
  });
});

describe("syncAgeLabel", () => {
  const now = new Date("2026-08-17T12:00:00Z");

  it("says so when a sync has never run", () => {
    expect(syncAgeLabel(null, now)).toBe("No sync yet");
    expect(syncAgeLabel(undefined, now)).toBe("No sync yet");
    expect(syncAgeLabel("not a date", now)).toBe("No sync yet");
  });

  it("counts down through days, hours, then minutes", () => {
    expect(syncAgeLabel("2026-08-14T12:00:00Z", now)).toBe("3d ago");
    expect(syncAgeLabel("2026-08-17T07:00:00Z", now)).toBe("5h ago");
    expect(syncAgeLabel("2026-08-17T11:48:00Z", now)).toBe("12m ago");
  });

  it("never rounds a fresh sync down to zero", () => {
    expect(syncAgeLabel("2026-08-17T11:59:59Z", now)).toBe("1m ago");
  });

  it("does not report a negative age from a clock skew", () => {
    expect(syncAgeLabel("2026-08-17T12:05:00Z", now)).toBe("just now");
  });

  it("accepts a Date as well as an ISO string", () => {
    expect(syncAgeLabel(new Date("2026-08-16T12:00:00Z"), now)).toBe("1d ago");
  });
});

describe("syncAgeHours", () => {
  const now = new Date("2026-08-17T12:00:00Z");

  it("is null when no sync is recorded", () => {
    expect(syncAgeHours(null, now)).toBeNull();
  });

  it("measures the gap the header thresholds compare against", () => {
    expect(syncAgeHours("2026-08-16T00:00:00Z", now)).toBe(36);
    expect(syncAgeHours("2026-08-17T12:00:00Z", now)).toBe(0);
  });
});

describe("defaultJiraSyncStartDate", () => {
  it("is 14 Jakarta calendar days before today, not the semester start", () => {
    // 2026-08-29 11:00 WIB
    expect(defaultJiraSyncStartDate(new Date("2026-08-29T04:00:00Z"))).toBe("2026-08-15");
  });

  it("follows the Jakarta date across the UTC dateline", () => {
    // 2026-08-29 00:00 WIB = 2026-08-28 17:00 UTC
    expect(defaultJiraSyncStartDate(new Date("2026-08-28T17:00:00Z"))).toBe("2026-08-15");
  });
});

describe("formatDuration", () => {
  it("uses 24h days in wall mode (default)", () => {
    expect(formatDuration(86400)).toBe("1d");
    expect(formatDuration(3600)).toBe("1h");
    expect(formatDuration(51 * 60)).toBe("51m");
  });

  it("never uses days in hours mode", () => {
    expect(formatDuration(86400, "hours")).toBe("24h");
    expect(formatDuration(8 * 3600, "hours")).toBe("8h");
  });

  it("uses 8h working days in working_days mode", () => {
    expect(formatDuration(WORKING_DAY_SECONDS, "working_days")).toBe("1d");
    expect(formatDuration(86400, "working_days")).toBe("3d");
    expect(formatDuration(4 * 3600, "working_days")).toBe("4h");
  });
});
