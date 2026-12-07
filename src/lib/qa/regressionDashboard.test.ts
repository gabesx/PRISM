import { describe, expect, it } from "vitest";
import {
  computeKpis, csvCell, entriesToCsv, filterEntries, filterOptions, flattenEntries, formatWindow, initials, NO_FILTERS, pageWindow, paginate, pickBaseline, sortEntries,
  type DashLine, type DashRow,
} from "./regressionDashboard";

const line = (o: Partial<DashLine> = {}): DashLine => ({
  release: "2026.10.4", squad: "Payments", platformLabel: "iOS & Android", dates: ["2026-11-12", "2026-11-13", "2026-11-14"], totalDays: 3, iosHours: 11.5, iosExecutor: "Sarah Chen",
  androidHours: 12.5, androidExecutor: "Marcus Vance", averageHours: 12, reduction: 36.84, baselineHours: 19, passed: 24, total: 25, passRate: 0.96, year: "2026", ...o,
});
const row = (key: string, lines: DashLine[], o: Partial<DashLine> = {}): DashRow => ({ ...line({ squad: "All", ...o }), key, lines });
const rows = [
  row("a", [line(), line({ squad: "Checkout", iosHours: null, androidHours: null, averageHours: null, reduction: null, passRate: 0.5, passed: 1, total: 2 })]),
  row("b", [line({ release: "2025.12.2", squad: "Core App", year: "2025", averageHours: 16.5, reduction: 13.2, androidHours: null })], { release: "2025.12.2", year: "2025" }),
  row("c", [], { release: "2026.09.1", squad: "Onboarding", year: null, dates: ["2026-10-05"], total: 0, passRate: 0, iosHours: null, androidHours: null, averageHours: null, reduction: null }),
];
const entries = flattenEntries(rows);

describe("formatWindow", () => {
  it("formats single days, same-month ranges, and ranges across months and years", () => {
    expect(formatWindow(["2026-11-20"])).toBe("20 Nov 2026");
    expect(formatWindow(["2026-11-12", "2026-11-14"])).toBe("12–14 Nov 2026");
    expect(formatWindow(["2026-10-28", "2026-11-02"])).toBe("28 Oct – 02 Nov 2026");
    expect(formatWindow(["2025-12-30", "2026-01-02"])).toBe("30 Dec 2025 – 02 Jan 2026");
    expect(formatWindow(["2026-11-14", "2026-11-12"])).toBe("12–14 Nov 2026");
  });
  it("copes with no dates and unparseable ones", () => {
    expect(formatWindow([])).toBe("—");
    expect(formatWindow(["soon"])).toBe("soon");
  });
});

describe("initials", () => {
  it("takes first and last name, or two letters of one name", () => {
    expect([initials("Sarah Chen"), initials("Liam O'Connor"), initials("Prince"), initials("  "), initials(null)]).toEqual(["SC", "LO", "PR", "?", "?"]);
  });
});

describe("flattenEntries", () => {
  it("makes one entry per squad line, or one for a release without lines, with stable unique ids", () => {
    expect(entries.map((e) => `${e.release}/${e.squad}`)).toEqual(["2026.10.4/Payments", "2026.10.4/Checkout", "2025.12.2/Core App", "2026.09.1/Onboarding"]);
    expect(new Set(entries.map((e) => e.id)).size).toBe(entries.length);
  });
  it("derives status, window, year and pass percent", () => {
    expect(entries[0]).toMatchObject({ status: "complete", windowText: "12–14 Nov 2026", passRatePct: 96 });
    expect(entries[1]).toMatchObject({ status: "in_progress", passRatePct: 50 });
    expect(entries[3]).toMatchObject({ year: "2026", passRatePct: null }); // year from the first date; no tests, so no rate
  });
});

describe("computeKpis", () => {
  it("averages only what is recorded", () => {
    const k = computeKpis(entries);
    expect(k.count).toBe(4);
    expect(k.releases).toBe(3);
    expect(k.measured).toBe(2);
    expect(k.avgHours).toBeCloseTo(14.25);
    expect(k.deltaHours).toBeCloseTo(4.75);
    expect(k.avgReduction).toBeCloseTo((36.84 + 13.2) / 2);
    expect(k.avgPassRate).toBeCloseTo((96 + 50 + 96) / 3);
  });
  it("is all null for nothing", () => {
    expect(computeKpis([])).toMatchObject({ count: 0, releases: 0, avgHours: null, deltaHours: null, avgReduction: null, avgPassRate: null, avgDays: null });
  });
  it("picks the first baseline, else 19", () => {
    expect(pickBaseline(entries)).toBe(19);
    expect(pickBaseline([])).toBe(19);
    expect(pickBaseline(flattenEntries([row("z", [], { baselineHours: 20 })]))).toBe(20);
  });
});

describe("filter and sort", () => {
  it("filters by text, platform, squad and year", () => {
    expect(filterEntries(entries, { ...NO_FILTERS, q: "check" }).map((e) => e.squad)).toEqual(["Checkout"]);
    expect(filterEntries(entries, { ...NO_FILTERS, q: "2025" }).map((e) => e.squad)).toEqual(["Core App"]);
    expect(filterEntries(entries, { ...NO_FILTERS, platform: "iOS" }).map((e) => e.squad)).toEqual(["Payments", "Core App"]);
    expect(filterEntries(entries, { ...NO_FILTERS, platform: "Android" }).map((e) => e.squad)).toEqual(["Payments"]);
    expect(filterEntries(entries, { ...NO_FILTERS, squad: "Payments", year: "2026" })).toHaveLength(1);
    expect(filterEntries(entries, { ...NO_FILTERS, year: "1999" })).toEqual([]);
  });
  it("lists squads A-Z and years newest first", () => {
    expect(filterOptions(entries)).toEqual({ squads: ["Checkout", "Core App", "Onboarding", "Payments"], years: ["2026", "2025"] });
  });
  it("sorts both ways with missing values last, and numeric release order", () => {
    expect(sortEntries(entries, "averageHours", "asc").map((e) => e.squad)).toEqual(["Payments", "Core App", "Checkout", "Onboarding"]);
    expect(sortEntries(entries, "averageHours", "desc").map((e) => e.squad)).toEqual(["Core App", "Payments", "Checkout", "Onboarding"]);
    expect(sortEntries(entries, null, "asc")).toBe(entries);
    const r = flattenEntries([row("x", [line({ release: "2026.10.12" }), line({ release: "2026.10.4" })])]);
    expect(sortEntries(r, "release", "asc").map((e) => e.release)).toEqual(["2026.10.4", "2026.10.12"]);
  });
});

describe("pagination", () => {
  const items = Array.from({ length: 23 }, (_, i) => i);
  it("slices a page and reports the range", () => {
    expect(paginate(items, 3, 10)).toMatchObject({ page: 3, pageCount: 3, from: 21, to: 23, items: [20, 21, 22] });
    expect(paginate(items, 1, 10)).toMatchObject({ from: 1, to: 10 });
  });
  it("clamps out-of-range and junk pages, and handles empty", () => {
    expect(paginate(items, 99, 10).page).toBe(3);
    expect(paginate(items, -4, 10).page).toBe(1);
    expect(paginate(items, NaN, 10).page).toBe(1);
    expect(paginate([], 1, 10)).toEqual({ page: 1, pageCount: 1, from: 0, to: 0, items: [] });
  });
  it("windows the page numbers", () => {
    expect(pageWindow(1, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(pageWindow(1, 20)).toEqual([1, 2, "gap", 20]);
    expect(pageWindow(10, 20)).toEqual([1, "gap", 9, 10, 11, "gap", 20]);
    expect(pageWindow(20, 20)).toEqual([1, "gap", 19, 20]);
  });
});

describe("CSV", () => {
  it("quotes and neutralises formulas", () => {
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell(-3)).toBe("-3"); // numbers are not text
    expect(csvCell(null)).toBe("");
  });
  it("has a header and a row per entry", () => {
    const csv = entriesToCsv(entries).split("\n");
    expect(csv).toHaveLength(entries.length + 1);
    expect(csv[0].startsWith("Release,Squad,Year,Status")).toBe(true);
    expect(csv[1]).toContain("2026.10.4,Payments,2026,Complete,12–14 Nov 2026,3,11.5,Sarah Chen");
  });
});
