import { describe, expect, it } from "vitest";
import { DEFAULT_WORKING_PREFS, WORKING_PREFS_KEY, parseWorkingPrefs, serializeWorkingPrefs } from "./workingHoursPrefs";
import { DEFAULT_OFFICE_WINDOW, skipDaysOf, hoursFlag, localMinuteOfDay, parseTimeOfDay, parseWindow, segmentHours, weekdaySegments, WORKING_PRESETS, type Interval } from "./workingHours";

const JKT = "Asia/Jakarta"; // UTC+7, no clock change
const at = (s: string): number => Date.parse(s);
const iv = (from: string, to: string): Interval[] => [[at(from), at(to)]];
const mins = (segs: ReadonlyArray<readonly [number, number, string]>) => segs.map(([a, b]) => [a, b]);
const hrs = (i: Interval[], id: "0817" | "0918", lunch: boolean, tz = JKT) => segmentHours(weekdaySegments(i, tz), WORKING_PRESETS[id], lunch);

describe("weekdaySegments", () => {
  // 2026-03-16 is a Monday.
  it("a stretch inside one day is one segment in local minutes", () => {
    expect(mins(weekdaySegments(iv("2026-03-16T09:30:00+07:00", "2026-03-16T18:00:00+07:00"), JKT))).toEqual([[570, 1080]]);
  });
  it("a stretch over a night becomes the evening of one day and the morning of the next", () => {
    expect(mins(weekdaySegments(iv("2026-03-16T16:00:00+07:00", "2026-03-17T10:00:00+07:00"), JKT))).toEqual([[960, 1440], [0, 600]]);
  });
  it("drops the weekend: Friday 16:00 to Monday 10:00 keeps only Friday evening and Monday morning", () => {
    expect(mins(weekdaySegments(iv("2026-03-20T16:00:00+07:00", "2026-03-23T10:00:00+07:00"), JKT))).toEqual([[960, 1440], [0, 600]]);
  });
  it("judges the local day, not the UTC day", () => {
    expect(mins(weekdaySegments(iv("2026-03-13T18:00:00Z", "2026-03-14T10:00:00Z"), JKT))).toEqual([]); // Saturday 01:00-17:00 Jakarta
    expect(mins(weekdaySegments(iv("2026-03-16T02:00:00Z", "2026-03-16T05:00:00Z"), JKT))).toEqual([[540, 720]]); // Monday 09:00-12:00 Jakarta
  });
  it("ignores empty or reversed intervals", () => {
    expect(mins(weekdaySegments([[5, 5], [10, 2]], JKT))).toEqual([]);
  });
  it("is right across a clock change (Europe/Berlin, 2026-03-29)", () => {
    const BER = "Europe/Berlin";
    // Fri 2026-03-27 is UTC+1: 09:00 local = 08:00Z. Mon 2026-03-30 is UTC+2: 09:00 local = 07:00Z.
    expect(mins(weekdaySegments(iv("2026-03-27T08:00:00Z", "2026-03-27T17:00:00Z"), BER))).toEqual([[540, 1080]]);
    expect(mins(weekdaySegments(iv("2026-03-30T07:00:00Z", "2026-03-30T16:00:00Z"), BER))).toEqual([[540, 1080]]);
  });
});

describe("segmentHours (presets, as before)", () => {
  it("counts only the part inside the window", () => {
    const day = iv("2026-03-16T09:00:00+07:00", "2026-03-16T18:00:00+07:00");
    expect(hrs(day, "0817", false)).toBe(8);
    expect(hrs(day, "0918", false)).toBe(9);
  });
  it("takes the 12:00-13:00 lunch hour out on request", () => {
    const day = iv("2026-03-16T09:00:00+07:00", "2026-03-16T18:00:00+07:00");
    expect(hrs(day, "0817", true)).toBe(7);
    expect(hrs(day, "0918", true)).toBe(8);
    const lunchOnly = iv("2026-03-16T12:15:00+07:00", "2026-03-16T12:45:00+07:00");
    expect(hrs(lunchOnly, "0817", true)).toBe(0);
    expect(hrs(lunchOnly, "0817", false)).toBe(0.5);
  });
  it("skips the night and the weekend", () => {
    expect(hrs(iv("2026-03-16T16:00:00+07:00", "2026-03-17T10:00:00+07:00"), "0817", false)).toBe(3);
    expect(hrs(iv("2026-03-20T16:00:00+07:00", "2026-03-23T10:00:00+07:00"), "0817", false)).toBe(3);
    expect(hrs(iv("2026-03-16T19:00:00+07:00", "2026-03-17T07:00:00+07:00"), "0817", false)).toBe(0);
    expect(hrs(iv("2026-03-21T09:00:00+07:00", "2026-03-22T17:00:00+07:00"), "0817", false)).toBe(0);
  });
  it("adds several intervals and a full working week", () => {
    const two: Interval[] = [[at("2026-03-16T08:00:00+07:00"), at("2026-03-16T10:00:00+07:00")], [at("2026-03-18T14:00:00+07:00"), at("2026-03-18T15:30:00+07:00")]];
    expect(hrs(two, "0817", false)).toBe(3.5);
    expect(hrs(iv("2026-03-16T00:00:00+07:00", "2026-03-21T00:00:00+07:00"), "0817", true)).toBe(5 * 8);
  });
});

describe("segmentHours with a custom window", () => {
  const day = weekdaySegments(iv("2026-03-16T07:00:00+07:00", "2026-03-16T21:00:00+07:00"), JKT); // 07:00-21:00
  it("counts exactly the chosen start-end, minutes included", () => {
    expect(segmentHours(day, { startMin: 8 * 60 + 30, endMin: 17 * 60 + 45 }, false)).toBe(9.25);
    expect(segmentHours(day, { startMin: 10 * 60, endMin: 11 * 60 }, false)).toBe(1);
  });
  it("a window before, after or around lunch removes only the lunch overlap", () => {
    expect(segmentHours(day, { startMin: 6 * 60, endMin: 11 * 60 }, true)).toBe(4); // 07-11, no lunch inside
    expect(segmentHours(day, { startMin: 14 * 60, endMin: 20 * 60 }, true)).toBe(6); // 14-20, no lunch inside
    expect(segmentHours(day, { startMin: 11 * 60, endMin: 14 * 60 }, true)).toBe(2); // 11-12 + 13-14
    expect(segmentHours(day, { startMin: 12 * 60 + 15, endMin: 12 * 60 + 45 }, true)).toBe(0); // wholly inside lunch
  });
  it("a late window counts evening work that the presets skip", () => {
    expect(segmentHours(day, { startMin: 17 * 60, endMin: 22 * 60 }, false)).toBe(4); // 17:00-21:00
  });
  it("matches the preset windows exactly", () => {
    expect(segmentHours(day, WORKING_PRESETS["0817"], false)).toBe(segmentHours(day, { startMin: 480, endMin: 1020 }, false));
  });
});

describe("time-of-day helpers", () => {
  it("parses HH:MM and rejects the rest", () => {
    expect(parseTimeOfDay("08:30")).toBe(510);
    expect(parseTimeOfDay("8:05")).toBe(485);
    expect(parseTimeOfDay("23:59")).toBe(1439);
    for (const bad of ["", "24:00", "12:60", "1230", "ab:cd", "12:5"]) expect(parseTimeOfDay(bad)).toBeNull();
  });
  it("a window needs start before end", () => {
    expect(parseWindow("08:30", "17:15")).toEqual({ startMin: 510, endMin: 1035 });
    expect(parseWindow("17:00", "08:00")).toBeNull();
    expect(parseWindow("09:00", "09:00")).toBeNull();
    expect(parseWindow("", "09:00")).toBeNull();
  });
  it("reads the local wall clock of an instant", () => {
    expect(localMinuteOfDay(at("2026-03-16T10:00:00Z"), JKT)).toBe(17 * 60); // 17:00 Jakarta
    expect(localMinuteOfDay(at("2026-03-16T17:30:00Z"), JKT)).toBe(30); // 00:30 the next day in Jakarta
    expect(localMinuteOfDay(at("2026-03-16T00:00:00+07:00"), JKT)).toBe(0);
  });
  it("flags a move before the window, at/after its end, and not inside", () => {
    expect(hoursFlag(7 * 60 + 59, DEFAULT_OFFICE_WINDOW)).toBe("before");
    expect(hoursFlag(8 * 60, DEFAULT_OFFICE_WINDOW)).toBeNull();
    expect(hoursFlag(16 * 60 + 59, DEFAULT_OFFICE_WINDOW)).toBeNull();
    expect(hoursFlag(17 * 60, DEFAULT_OFFICE_WINDOW)).toBe("after");
    expect(hoursFlag(23 * 60, DEFAULT_OFFICE_WINDOW)).toBe("after");
  });
});

describe("weekdaySegments carries the local day", () => {
  it("tags each segment with its YYYY-MM-DD in the zone, across midnight and the year end", () => {
    expect(weekdaySegments(iv("2026-12-31T16:00:00+07:00", "2027-01-01T10:00:00+07:00"), JKT)).toEqual([[960, 1440, "2026-12-31"], [0, 600, "2027-01-01"]]);
  });
});

describe("public holidays and cuti bersama", () => {
  // Wed 2026-05-27 (Idul Adha, red) and Thu 2026-05-28 (cuti bersama), Fri 2026-05-29 normal.
  const stretch = iv("2026-05-27T08:00:00+07:00", "2026-05-29T17:00:00+07:00");
  const segs = weekdaySegments(stretch, JKT);
  const W = WORKING_PRESETS["0817"];
  const holidays = ["2026-05-27"];
  const cuti = ["2026-05-28"];
  it("counts every weekday while no day is skipped (the earlier behaviour)", () => {
    expect(segmentHours(segs, W, false)).toBe(27);
    expect(segmentHours(segs, W, false, undefined)).toBe(27);
    expect(segmentHours(segs, W, false, new Set())).toBe(27);
  });
  it("leaves a public holiday out", () => {
    expect(segmentHours(segs, W, false, skipDaysOf(holidays, cuti, false))).toBe(18);
  });
  it("leaves the cuti bersama out only when asked, on top of the holidays", () => {
    expect(segmentHours(segs, W, false, skipDaysOf(holidays, cuti, true))).toBe(9);
  });
  it("a date in both lists, or listed twice, is left out once", () => {
    expect(segmentHours(segs, W, false, skipDaysOf(["2026-05-27", "2026-05-27"], ["2026-05-27"], true))).toBe(18);
  });
  it("a holiday on a weekend takes nothing off (the weekend is already dropped)", () => {
    const sat = weekdaySegments(iv("2026-03-20T16:00:00+07:00", "2026-03-23T10:00:00+07:00"), JKT);
    const before = segmentHours(sat, W, false);
    expect(segmentHours(sat, W, false, skipDaysOf(["2026-03-21", "2026-03-22"], [], false))).toBe(before);
  });
  it("combines with lunch and a custom window", () => {
    const skip = skipDaysOf(holidays, cuti, true);
    expect(segmentHours(segs, W, true, skip)).toBe(8);
    expect(segmentHours(segs, { startMin: 600, endMin: 960 }, false, skip)).toBe(6);
  });
  it("skips the right day across the year boundary (Thu 2026-12-31 to Fri 2027-01-01 is a holiday)", () => {
    const s = weekdaySegments(iv("2026-12-31T08:00:00+07:00", "2027-01-01T17:00:00+07:00"), JKT);
    expect(segmentHours(s, W, false)).toBe(18);
    expect(segmentHours(s, W, false, skipDaysOf(["2027-01-01"], [], false))).toBe(9);
    expect(segmentHours(s, W, false, skipDaysOf(["2026-12-31"], [], false))).toBe(9);
  });
  it("a segment with no day (older data) is never skipped", () => {
    expect(segmentHours([[540, 600]] as unknown as Parameters<typeof segmentHours>[0], W, false, new Set(["2026-05-27"]))).toBe(1);
  });
});

describe("remembered working-hours choice", () => {
  const good = { mode: "custom", skipLunch: true, customStart: "07:30", customEnd: "19:15", skipHolidays: false, skipCutiBersama: true };
  it("defaults to elapsed with a 08:00-17:00 custom window and holidays skipped when nothing is stored", () => {
    for (const raw of [null, undefined, ""]) expect(parseWorkingPrefs(raw)).toEqual(DEFAULT_WORKING_PREFS);
    expect(DEFAULT_WORKING_PREFS).toMatchObject({ mode: "elapsed", customStart: "08:00", customEnd: "17:00", skipHolidays: true, skipCutiBersama: false });
  });
  it("round-trips a saved choice", () => {
    expect(parseWorkingPrefs(serializeWorkingPrefs(good as never))).toEqual(good);
  });
  it("keeps every preset", () => {
    for (const mode of ["elapsed", "0817", "0918", "custom"]) expect(parseWorkingPrefs(JSON.stringify({ ...good, mode })).mode).toBe(mode);
  });
  it("falls back per field when a value is invalid", () => {
    const p = parseWorkingPrefs(JSON.stringify({ mode: "weekly", skipLunch: "yes", customStart: "25:00", customEnd: "nope", skipHolidays: 1, skipCutiBersama: null }));
    expect(p).toEqual(DEFAULT_WORKING_PREFS);
    expect(parseWorkingPrefs(JSON.stringify({ ...good, customStart: "9:05" })).customStart).toBe("09:05");
  });
  it("survives corrupt or wrongly shaped storage", () => {
    for (const raw of ["{not json", "null", "[]", "42", '"x"']) expect(parseWorkingPrefs(raw)).toEqual(DEFAULT_WORKING_PREFS);
  });
  it("uses a versioned key", () => {
    expect(WORKING_PREFS_KEY).toMatch(/\.v1$/);
  });
});
