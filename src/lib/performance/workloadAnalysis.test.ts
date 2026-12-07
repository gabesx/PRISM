import { describe, expect, it, vi } from "vitest";
import {
  workHoursRows,
  rowSide,
  workSummary,
  NO_PARENT_KEY,
  computeAnalysis,
  monthsInFilter,
  defaultTemplate,
  emptyProfile,
  projectEntriesKey,
  projectRowHours,
  projectRowsForPerson,
  sanitizeProfile,
  sanitizeProjectEntries,
  sanitizeSectionRows,
  sanitizeTemplate,
  sectionSubtotal,
  yearRange,
  issueProgressHours,
  moveHoursFlag,
  officeWindowOf,
  rowProgressHours,
  windowOf,
} from "./workloadAnalysis";

let seq = 0;
const issue = (over: Partial<Parameters<typeof projectRowsForPerson>[0][number]> = {}) => ({
  issueKey: `AF-${++seq}`,
  summary: "Do the thing",
  statusName: "In Progress",
  typeName: "Task",
  assigneeId: 1,
  excluded: false,
  parentKey: "E-1",
  parentSummary: "Epic One",
  storyPoint: 3,
  estimatedStoryPoint: null,
  ...over,
});

describe("projectRowsForPerson", () => {
  it("counts issues whose In Progress is unknown (incomplete history, no figure) apart from real zeros, and keeps figures that exist", () => {
    const [row] = projectRowsForPerson(
      [
        issue({ issueKey: "U-1", inProgressSeconds: null, inProgressQuality: "incomplete" }), // unknown
        issue({ issueKey: "U-2", inProgressSeconds: 0, inProgressQuality: "verified_zero" }), // a real zero
        issue({ issueKey: "U-3", inProgressSeconds: 7200, inProgressQuality: "calculated" }),
        issue({ issueKey: "U-4", inProgressSeconds: 1800, inProgressQuality: "incomplete" }), // stored figure exists: shown, not "unknown"
        issue({ issueKey: "U-5", inProgressSeconds: null }), // no history was consulted: unchanged behaviour
      ],
      1
    );
    expect(row.inProgressUnknown).toBe(1);
    expect(row.inProgressHours).toBe(2.5);
    const byKey = Object.fromEntries(row.issues.map((i) => [i.key, i]));
    expect(byKey["U-1"]).toMatchObject({ inProgressHours: 0, inProgressQuality: "incomplete" });
    expect(byKey["U-2"]).toMatchObject({ inProgressHours: 0, inProgressQuality: "verified_zero" });
    expect(byKey["U-5"].inProgressQuality).toBeUndefined();
  });

  it("groups the person's issues by parent summary with summed story points, in alphabetical order", () => {
    const rows = projectRowsForPerson(
      [
        issue({ storyPoint: 3 }),
        issue({ parentKey: "E-9", storyPoint: 5 }), // same summary, another key: merges
        issue({ parentKey: "E-2", parentSummary: "Epic Two", storyPoint: 2 }),
        issue({ assigneeId: 2 }),
      ],
      1
    );
    expect(rows.map(({ key, summary, issueCount, storyPoints }) => ({ key, summary, issueCount, storyPoints }))).toEqual([
      { key: "Epic One", summary: "Epic One", issueCount: 2, storyPoints: 8 },
      { key: "Epic Two", summary: "Epic Two", issueCount: 1, storyPoints: 2 },
    ]);
  });

  it("lists each epic's issues for that person only, biggest points first", () => {
    const rows = projectRowsForPerson(
      [
        issue({ issueKey: "AF-1", summary: " Small ", storyPoint: 1, statusName: "Done" }),
        issue({ issueKey: "AF-2", summary: "Big", storyPoint: 8, typeName: "Story" }),
        issue({ issueKey: "AF-3", summary: "Other person's", storyPoint: 5, assigneeId: 2 }),
        issue({ issueKey: "AF-4", summary: "Excluded", storyPoint: 5, excluded: true }),
      ],
      1
    );
    expect(rows[0].issues).toEqual([
      { key: "AF-2", summary: "Big", type: "Story", status: "In Progress", storyPoints: 8, inProgressHours: 0 },
      { key: "AF-1", summary: "Small", type: "Task", status: "Done", storyPoints: 1, inProgressHours: 0 },
    ]);
    expect(rows[0].issueCount).toBe(rows[0].issues.length);
  });

  it("sums each epic's In Progress hours from the issues' seconds", () => {
    const rows = projectRowsForPerson(
      [issue({ inProgressSeconds: 5400 }), issue({ inProgressSeconds: 7200 }), issue({ inProgressSeconds: null })],
      1
    );
    expect(rows[0].inProgressHours).toBe(3.5);
    expect(rows[0].issues.map((i) => i.inProgressHours).sort()).toEqual([0, 1.5, 2]);
  });

  it("uses the larger of actual and estimated points, and treats missing as 0", () => {
    const rows = projectRowsForPerson(
      [issue({ storyPoint: 2, estimatedStoryPoint: 5 }), issue({ storyPoint: null, estimatedStoryPoint: null })],
      1
    );
    expect(rows[0].storyPoints).toBe(5);
  });

  it("falls back to the parent key, then to one no-epic row; skips excluded issues", () => {
    const rows = projectRowsForPerson(
      [
        issue({ parentSummary: null, parentKey: "E-7" }),
        issue({ parentSummary: "  ", parentKey: null }),
        issue({ parentSummary: null, parentKey: null }),
        issue({ excluded: true }),
      ],
      1
    );
    expect(rows.map((r) => [r.key, r.issueCount])).toEqual([
      ["E-7", 1],
      [NO_PARENT_KEY, 2],
    ]);
  });

  it("sorts by name whatever the busyness, ignoring case, with numbers in numeric order", () => {
    const rows = projectRowsForPerson(
      [
        issue({ parentSummary: "b busy" }), issue({ parentSummary: "b busy", issueKey: "AF-2" }), issue({ parentSummary: "b busy", issueKey: "AF-3" }),
        issue({ parentSummary: "Phase 10" }), issue({ parentSummary: "Phase 2" }), issue({ parentSummary: "A" }), issue({ parentSummary: "[Phase 1] Coins" }),
      ],
      1
    );
    expect(rows.map((r) => r.key)).toEqual(["[Phase 1] Coins", "A", "b busy", "Phase 2", "Phase 10"]);
  });

  it("returns nothing for someone with no issues", () => {
    expect(projectRowsForPerson([issue()], 99)).toEqual([]);
    expect(projectRowsForPerson([issue()], 99)).toEqual([]);
  });
});

describe("yearRange", () => {
  it("is open-ended for the current year and closed for past years", () => {
    expect(yearRange(2026, "2026-10-25")).toEqual({ startDate: "2026-01-01", endDate: null });
    expect(yearRange(2025, "2026-10-25")).toEqual({ startDate: "2025-01-01", endDate: "2025-12-31" });
  });
});

describe("sanitizeProfile", () => {
  it("keeps only known string fields, trimmed and capped", () => {
    const p = sanitizeProfile({ departemen: "  PTDD ", jabatan: 5, level: "4B", extra: "x", remark: "r".repeat(600) });
    expect(p).toEqual({ ...emptyProfile(), departemen: "PTDD", level: "4B", remark: "r".repeat(500) });
  });

  it("returns an empty profile for junk input", () => {
    expect(sanitizeProfile(null)).toEqual(emptyProfile());
    expect(sanitizeProfile("nope")).toEqual(emptyProfile());
  });
});

describe("sanitizeTemplate", () => {
  it("falls back to the defaults for missing or junk input", () => {
    expect(sanitizeTemplate(undefined)).toEqual(defaultTemplate());
    expect(sanitizeTemplate({ sections: "x", workHoursPerMonth: "abc", hoursPerStoryPoint: "abc" })).toEqual(defaultTemplate());
  });

  it("applies valid edits, clamps numbers, and ignores unknown section ids", () => {
    const t = sanitizeTemplate({
      workHoursPerMonth: 160,
      hoursPerStoryPoint: 0.8,
      sections: [
        { id: "daily", title: "  DAILY CORE ", frequency: 20, rows: 999, subtotalLabel: "" },
        { id: "bogus", title: "nope", frequency: 1, rows: 1 },
      ],
    });
    const daily = t.sections.find((s) => s.id === "daily")!;
    expect(t.workHoursPerMonth).toBe(160);
    expect(t.hoursPerStoryPoint).toBe(0.8);
    expect(daily).toMatchObject({ title: "DAILY CORE", frequency: 20, rows: 50 });
    expect(daily.subtotalLabel).toBe(defaultTemplate().sections[0].subtotalLabel);
    expect(t.sections.map((s) => s.id)).toEqual(defaultTemplate().sections.map((s) => s.id));
  });

  it("defaults to 1 story point = 1 hour and clamps the factor", () => {
    expect(defaultTemplate().hoursPerStoryPoint).toBe(1);
    expect(sanitizeTemplate({ hoursPerStoryPoint: 99999 }).hoursPerStoryPoint).toBe(1000);
    expect(sanitizeTemplate({ hoursPerStoryPoint: -3 }).hoursPerStoryPoint).toBe(0);
  });
});

describe("sanitizeProjectEntries", () => {
  it("keeps clean hour/remark pairs and drops empty or junk entries", () => {
    const out = sanitizeProjectEntries({
      "Epic One": { hour: "8", remark: "  Feb - Mid April " },
      "Epic Two": { hour: null, remark: "" },
      "Epic Three": { hour: -5 },
      "Epic Four": { hour: "abc", remark: "note" },
      "Epic Five": "nope",
      "": { hour: 1 },
    });
    expect(out).toEqual({
      "Epic One": { hour: 8, remark: "Feb - Mid April" },
      "Epic Three": { hour: 0, remark: "" },
      "Epic Four": { hour: null, remark: "note" },
    });
  });

  it("caps hours, rounds to 2 decimals, allows long epic names; non-objects give {}", () => {
    const long = "x".repeat(250);
    expect(sanitizeProjectEntries({ a: { hour: 99999 }, b: { hour: 1.239 }, [long]: { hour: 1 } })).toEqual({
      a: { hour: 10000, remark: "" },
      b: { hour: 1.24, remark: "" },
      [long]: { hour: 1, remark: "" },
    });
    expect(sanitizeProjectEntries(null)).toEqual({});
    expect(sanitizeProjectEntries([1, 2])).toEqual({});
  });

  it("keys per person and year", () => {
    expect(projectEntriesKey(7, 2026)).toBe("workload_analysis.project.7.2026");
  });
});

describe("sanitizeSectionRows", () => {
  it("keeps positions, trims, drops trailing blanks, and ignores unknown or project sections", () => {
    const out = sanitizeSectionRows({
      daily: [{ text: " Standup ", hour: "0.5", remark: "" }, {}, { text: "Review", hour: 1 }, {}, null],
      project: [{ text: "nope", hour: 5 }],
      bogus: [{ text: "x" }],
    });
    expect(out).toEqual({
      daily: [
        { text: "Standup", hour: 0.5, remark: "", source: "manual" },
        { text: "", hour: null, remark: "", source: "manual" },
        { text: "Review", hour: 1, remark: "", source: "manual" },
      ],
    });
  });

  it("returns {} for junk", () => {
    expect(sanitizeSectionRows(null)).toEqual({});
    expect(sanitizeSectionRows({ daily: "x" })).toEqual({});
  });
});

describe("sectionSubtotal (the sheet's formulas, 12-month filter)", () => {
  const f = Object.fromEntries(defaultTemplate().sections.map((s) => [s.id, s]));

  it("daily / weekly / monthly are sum × frequency", () => {
    expect(sectionSubtotal(f.daily, 3)).toBe(66); // × 22
    expect(sectionSubtotal(f.weekly, 5)).toBe(20); // × 4
    expect(sectionSubtotal(f.monthly, 7.5)).toBe(7.5); // × 1
  });

  it("quarter / semester / year / project are (sum × frequency) ÷ months", () => {
    expect(sectionSubtotal(f.quarter, 30)).toBe(10); // 30 × 4 / 12
    expect(sectionSubtotal(f.semester, 60)).toBe(10); // 60 × 2 / 12
    expect(sectionSubtotal(f.year, 24)).toBe(2); // 24 × 1 / 12
    expect(sectionSubtotal(f.project, 817)).toBe(68.1); // the sheet: 817 h -> 68.1
  });

  it("follows an edited frequency and month count, and never divides by zero", () => {
    expect(sectionSubtotal({ id: "daily", frequency: 20 }, 2)).toBe(40);
    expect(sectionSubtotal(f.project, 12, 6)).toBe(2);
    expect(sectionSubtotal(f.project, 12, 0)).toBe(12);
  });
});

describe("projectRowHours", () => {
  const row = { key: "A", summary: "A", issueCount: 1, storyPoints: 5, issues: [] };
  it("is story points × hours per point unless an override is typed", () => {
    expect(projectRowHours(row, {}, 1)).toBe(5);
    expect(projectRowHours(row, {}, 0.8)).toBe(4);
    expect(projectRowHours(row, { A: { hour: 12, remark: "" } }, 1)).toBe(12);
    expect(projectRowHours(row, { A: { hour: null, remark: "note" } }, 1)).toBe(5);
  });
});

describe("computeAnalysis", () => {
  it("rolls every section into total man hours and man power needed", () => {
    const template = defaultTemplate();
    const totals = computeAnalysis({
      template,
      sectionRows: {
        daily: [{ text: "Standup", hour: 1, remark: "" }, { text: "Review", hour: 2, remark: "" }], // 3 × 22 = 66
        weekly: [{ text: "Planning", hour: 2, remark: "" }], // 2 × 4 = 8
        quarter: [{ text: "OKR", hour: 6, remark: "" }], // 6 × 4 / 12 = 2
      },
      projectRows: [
        { key: "A", summary: "A", issueCount: 2, storyPoints: 20, issues: [] },
        { key: "B", summary: "B", issueCount: 1, storyPoints: 16, issues: [] },
      ], // 36 h × 1 / 12 = 3
      projectEntries: {},
    });
    const byId = Object.fromEntries(totals.sections.map((s) => [s.id, s.subtotal]));
    expect(byId).toMatchObject({ daily: 66, weekly: 8, monthly: 0, quarter: 2, semester: 0, year: 0, project: 3 });
    expect(totals.totalManHours).toBe(79);
    expect(totals.manPower).toBe(0.45); // 79 / 176
  });

  it("is all zeros with no data", () => {
    const t = computeAnalysis({ template: defaultTemplate(), sectionRows: {}, projectRows: [], projectEntries: {} });
    expect(t.totalManHours).toBe(0);
    expect(t.manPower).toBe(0);
  });
});

describe("Profile.useCalendar", () => {
  it("is off by default and only an explicit true turns it on", () => {
    expect(emptyProfile().useCalendar).toBe(false);
    expect(sanitizeProfile({ useCalendar: true }).useCalendar).toBe(true);
    for (const v of ["true", 1, "yes", null, undefined]) {
      expect(sanitizeProfile({ useCalendar: v }).useCalendar).toBe(false);
    }
  });
});

describe("SectionRow.source", () => {
  it("keeps calendar-sourced rows and treats anything else as manual", () => {
    const out = sanitizeSectionRows({
      daily: [
        { text: "A", hour: 1, source: "calendar" },
        { text: "B", hour: 1, source: "bogus" },
        { text: "C", hour: 1 },
      ],
    });
    expect(out.daily.map((r) => r.source)).toEqual(["calendar", "manual", "manual"]);
  });
});

import {
  buildAnalysisCsvRows,
  employmentDatesValid,
  profileFromRow,
  profileToRow,
} from "./workloadAnalysis";
import { rowsToCsv } from "./csvText";

describe("employment dates on the profile", () => {
  it("keeps valid YYYY-MM-DD dates and blanks anything else", () => {
    expect(sanitizeProfile({ firstJoin: " 2025-12-01 ", resignDate: "2026-02-30" })).toMatchObject({
      firstJoin: "2025-12-01",
      resignDate: "",
    });
    expect(sanitizeProfile({ firstJoin: 20251201, resignDate: "soon" })).toMatchObject({ firstJoin: "", resignDate: "" });
    expect(emptyProfile()).toMatchObject({ firstJoin: "", resignDate: "" });
  });

  it("maps to DATE columns and back without shifting the day", () => {
    const row = profileToRow({ ...emptyProfile(), firstJoin: "2025-12-01", resignDate: "" });
    expect(row.firstJoin).toEqual(new Date("2025-12-01T00:00:00.000Z"));
    expect(row.resignDate).toBeNull();
    expect(profileFromRow(row)).toMatchObject({ firstJoin: "2025-12-01", resignDate: "" });
    expect(profileFromRow(null)).toEqual(emptyProfile());
  });

  it("rejects resigning before joining", () => {
    expect(employmentDatesValid({ firstJoin: "2025-12-01", resignDate: "2025-11-30" })).toBe(false);
    expect(employmentDatesValid({ firstJoin: "2025-12-01", resignDate: "2025-12-01" })).toBe(true);
    expect(employmentDatesValid({ firstJoin: "", resignDate: "2025-11-30" })).toBe(true);
    expect(employmentDatesValid({ firstJoin: "2025-12-01", resignDate: "" })).toBe(true);
  });
});

describe("buildAnalysisCsvRows / rowsToCsv", () => {
  const template = defaultTemplate();
  const base = {
    personName: "Aziz",
    year: 2026,
    profile: { ...emptyProfile(), departemen: "PTDD", jabatan: "SQS", level: "4B", firstJoin: "2025-12-01", remark: "First Join", creator: "E", verifier: "AI", approver: "R" },
    template,
    sectionRows: { daily: [{ text: "Standup", hour: 1, remark: "Weekdays" }] },
    projectRows: [{ key: "TMS", summary: "TMS", issueCount: 2, storyPoints: 24, issues: [] }],
    projectEntries: { TMS: { hour: null, remark: "Feb - Mid April" } },
  };

  it("lays the form out in sheet order with the screen's numbers", () => {
    const rows = buildAnalysisCsvRows(base);
    expect(rows[0]).toEqual(["ANALISA BEBAN KERJA"]);
    expect(rows).toContainEqual(["4. First Join", "2025-12-01"]);
    expect(rows).toContainEqual(["5. Resign Date", ""]);
    expect(rows).toContainEqual(["NO", "Detail Job Description", "Hour", "Remarks"]);
    expect(rows).toContainEqual([1, "Standup", 1, "Weekdays"]);
    expect(rows).toContainEqual(["DAILY - SUB TOTAL HOURS PER MONTH", "", 22, ""]); // 1 h × 22
    expect(rows).toContainEqual([1, "TMS", 24, "Feb - Mid April"]); // 24 SP × 1 h
    expect(rows).toContainEqual(["PROJECT - SUB TOTAL HOURS PER MONTH", "", 2, ""]); // 24 / 12
    expect(rows).toContainEqual(["TOTAL MAN HOURS PER MONTH", "", 24, "First Join"]);
    expect(rows).toContainEqual(["TOTAL WORK HOURS PER MONTH", "", 176]);
    expect(rows).toContainEqual(["TOTAL MAN POWER NEEDED", "", "0.14"]);
    expect(rows.slice(-3)).toEqual([
      ["Dibuat oleh.", "Diverifikasi oleh.", "Disetujui oleh."],
      ["E", "AI", "R"],
      ["Not acknowledged", "Not acknowledged", "Not acknowledged"],
    ]);
  });

  it("emits every section's blank rows, as the paper form has", () => {
    const rows = buildAnalysisCsvRows({ ...base, sectionRows: {}, projectRows: [], projectEntries: {} });
    const numbered = rows.filter((r) => typeof r[0] === "number").length;
    expect(numbered).toBe(template.sections.reduce((n, s) => n + s.rows, 0));
  });

  it("writes Excel-safe CSV: BOM, CRLF, quoting, and defused formulas", () => {
    const csv = rowsToCsv([["a,b", '"q"', "=HYPERLINK(1)"], [1, null, undefined]]);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain('"a,b","""q""",\'=HYPERLINK(1)\r\n1,,\r\n');
  });
});

import { addSectionRow, MAX_ROWS_PER_SECTION } from "./workloadAnalysis";

describe("addSectionRow", () => {
  const blank = { text: "", hour: null, remark: "" };

  it("adds one blank row after what is on screen, padding short lists", () => {
    // The sheet shows 6 daily rows; only 2 are typed. The new row is the 7th.
    const out = addSectionRow({ daily: [{ text: "A", hour: 1, remark: "" }, { text: "B", hour: 2, remark: "" }] }, "daily", 6);
    expect(out.daily).toHaveLength(7);
    expect(out.daily.slice(0, 2).map((r) => r.text)).toEqual(["A", "B"]);
    expect(out.daily.slice(2)).toEqual(Array(5).fill(blank));
  });

  it("appends after already-extended lists and starts empty sections", () => {
    const seven = Array.from({ length: 8 }, (_, i) => ({ text: `t${i}`, hour: 1, remark: "" }));
    expect(addSectionRow({ weekly: seven }, "weekly", 8).weekly).toHaveLength(9);
    expect(addSectionRow({}, "quarter", 3).quarter).toHaveLength(4);
  });

  it("does not touch other sections or the input, and stops at the row limit", () => {
    const input = { daily: [{ text: "A", hour: 1, remark: "" }], weekly: [{ text: "W", hour: 1, remark: "" }] };
    const out = addSectionRow(input, "daily", 6);
    expect(out.weekly).toBe(input.weekly);
    expect(input.daily).toHaveLength(1);
    expect(addSectionRow({}, "daily", MAX_ROWS_PER_SECTION).daily).toHaveLength(MAX_ROWS_PER_SECTION);
  });

  it("an added row only persists once it has content: extra rows survive a save, blank ones are trimmed", () => {
    const filled = addSectionRow({}, "daily", 6);
    filled.daily[6] = { text: "New standup", hour: 0.5, remark: "" };
    expect(sanitizeSectionRows(filled).daily).toHaveLength(7); // blanks 0..5 kept so the 7th keeps its place
    expect(sanitizeSectionRows(addSectionRow({}, "daily", 6))).toEqual({}); // nothing typed: nothing saved
  });

  it("the CSV and the sub total include rows beyond the sheet's blank ones", () => {
    const template = defaultTemplate();
    const rows = addSectionRow({}, "daily", template.sections[0].rows);
    rows.daily[template.sections[0].rows] = { text: "Extra", hour: 2, remark: "" };
    const csv = buildAnalysisCsvRows({
      personName: "A", year: 2026, profile: emptyProfile(), template, sectionRows: rows, projectRows: [], projectEntries: {},
    });
    expect(csv).toContainEqual([template.sections[0].rows + 1, "Extra", 2, ""]);
    expect(csv).toContainEqual(["DAILY - SUB TOTAL HOURS PER MONTH", "", 44, ""]); // 2 h × 22
  });
});

import { formatAckDate, sanitizeAcks } from "./workloadAnalysis";

describe("sign-off ticks", () => {
  it("keeps well-formed ticks for the three roles and drops everything else", () => {
    expect(
      sanitizeAcks({
        creator: { at: "2026-10-25T08:00:00.000Z", by: " Emile " },
        verifier: { at: "not a date", by: "x" },
        approver: "yes",
        bogus: { at: "2026-10-25T08:00:00.000Z", by: "x" },
      })
    ).toEqual({ creator: { at: "2026-10-25T08:00:00.000Z", by: "Emile" } });
    expect(sanitizeAcks(null)).toEqual({});
    expect(sanitizeAcks([1])).toEqual({});
  });

  it("formats the tick date in the app's calendar day", () => {
    // 17:30 UTC on the 25th is already the 26th in Jakarta (UTC+7).
    expect(formatAckDate("2026-10-25T17:30:00.000Z")).toBe("26 Oct 2026");
    expect(formatAckDate("2026-10-25T08:00:00.000Z")).toBe("25 Oct 2026");
  });

  it("puts each signatory's tick in the CSV, under their name", () => {
    const rows = buildAnalysisCsvRows({
      personName: "A",
      year: 2026,
      profile: { ...emptyProfile(), creator: "Emile", verifier: "AI", approver: "R" },
      template: defaultTemplate(),
      sectionRows: {},
      projectRows: [],
      projectEntries: {},
      acks: { creator: { at: "2026-10-25T08:00:00.000Z", by: "Emile" } },
    });
    expect(rows.at(-1)).toEqual(["Acknowledged 25 Oct 2026 by Emile", "Not acknowledged", "Not acknowledged"]);
    expect(rows.at(-2)).toEqual(["Emile", "AI", "R"]);
  });
});

import { hoursPerStoryPointFor } from "./workloadAnalysis";

describe("story-point scale by year", () => {
  const t = (over: Partial<ReturnType<typeof defaultTemplate>> = {}) => ({ ...defaultTemplate(), ...over });

  it("uses the current scale for every year when there are no earlier rules", () => {
    expect(hoursPerStoryPointFor(t(), 2020)).toBe(1);
    expect(hoursPerStoryPointFor(t({ hoursPerStoryPoint: 0.8 }), 2026)).toBe(0.8);
    expect(hoursPerStoryPointFor(t(), undefined)).toBe(1);
  });

  it("applies an earlier scale through its year and the current one after", () => {
    const tpl = t({ storyPointEras: [{ throughYear: 2024, hours: 5 }] });
    expect(hoursPerStoryPointFor(tpl, 2023)).toBe(5);
    expect(hoursPerStoryPointFor(tpl, 2024)).toBe(5);
    expect(hoursPerStoryPointFor(tpl, 2025)).toBe(1);
    expect(hoursPerStoryPointFor(tpl, 2026)).toBe(1);
  });

  it("picks the right era when there are several, whatever order they were added in", () => {
    const tpl = t({ storyPointEras: [{ throughYear: 2024, hours: 5 }, { throughYear: 2022, hours: 8 }] });
    expect(hoursPerStoryPointFor(tpl, 2021)).toBe(8);
    expect(hoursPerStoryPointFor(tpl, 2022)).toBe(8);
    expect(hoursPerStoryPointFor(tpl, 2023)).toBe(5);
    expect(hoursPerStoryPointFor(tpl, 2025)).toBe(1);
  });

  it("cleans the stored rules: valid years and hours only, one per year, sorted", () => {
    const out = sanitizeTemplate({
      storyPointEras: [
        { throughYear: 2024, hours: "5" },
        { throughYear: 2022, hours: 8 },
        { throughYear: 2024, hours: 6 }, // same year again: the later one wins
        { throughYear: 1990, hours: 1 }, // out of range
        { throughYear: 2023, hours: "" }, // no hours
        { throughYear: "x", hours: 2 },
        "junk",
        { throughYear: 2021, hours: 99999 }, // capped
      ],
    });
    expect(out.storyPointEras).toEqual([
      { throughYear: 2021, hours: 1000 },
      { throughYear: 2022, hours: 8 },
      { throughYear: 2024, hours: 6 },
    ]);
    expect(sanitizeTemplate({ storyPointEras: "nope" }).storyPointEras).toEqual([]);
  });

  it("the project hours, sub total and CSV follow the form's year", () => {
    const template = t({ storyPointEras: [{ throughYear: 2024, hours: 5 }] });
    const row = { key: "TMS", summary: "TMS", issueCount: 1, storyPoints: 12, issues: [] };
    // 12 SP: 2024 at 5 h = 60 h -> 60 / 12 = 5 per month; 2026 at 1 h = 12 h -> 1 per month.
    const sub = (year: number) =>
      computeAnalysis({ template, sectionRows: {}, projectRows: [row], projectEntries: {}, year, totalMonths: 12 }).sections.find((s) => s.id === "project")!.subtotal;
    expect(sub(2024)).toBe(5);
    expect(sub(2026)).toBe(1);
    const csv = (year: number) =>
      buildAnalysisCsvRows({ personName: "A", year, profile: emptyProfile(), template, sectionRows: {}, projectRows: [row], projectEntries: {} });
    expect(csv(2024)).toContainEqual([1, "TMS", 60, ""]);
    expect(csv(2026)).toContainEqual([1, "TMS", 12, ""]);
  });

  it("a typed hour override still wins over any scale", () => {
    const template = t({ storyPointEras: [{ throughYear: 2024, hours: 5 }] });
    const row = { key: "TMS", summary: "TMS", issueCount: 1, storyPoints: 12, issues: [] };
    const totals = computeAnalysis({ template, sectionRows: {}, projectRows: [row], projectEntries: { TMS: { hour: 24, remark: "" } }, year: 2024 });
    expect(totals.sections.find((s) => s.id === "project")!.hoursSum).toBe(24);
  });
});

import { isEmployedInYear, sanitizeStandardItems, standardItemsFor } from "./workloadAnalysis";

describe("standard recurring items", () => {
  const item = (over: Record<string, unknown> = {}) => ({ id: "one-on-one", sectionId: "monthly", text: "1-on-1", hour: 1, remark: "", ...over });

  it("keeps complete items for the typed sections and drops the rest", () => {
    const out = sanitizeStandardItems([
      item(),
      item({ id: "appraisal", sectionId: "year", text: " Performance appraisal ", hour: "2.5", remark: " HR cycle " }),
      item({ id: "no-text", text: "  " }),
      item({ id: "no-hours", hour: "" }),
      item({ id: "bad-section", sectionId: "project" }),
      item({ id: "bogus-section", sectionId: "hourly" }),
      "junk",
    ]);
    expect(out).toEqual([
      { id: "one-on-one", sectionId: "monthly", text: "1-on-1", hour: 1, remark: "" },
      { id: "appraisal", sectionId: "year", text: "Performance appraisal", hour: 2.5, remark: "HR cycle" },
    ]);
    expect(sanitizeStandardItems("nope")).toEqual([]);
  });

  it("keeps ids unique, makes one up when missing, and caps the list", () => {
    const dupes = sanitizeStandardItems([item({ id: "a" }), item({ id: "a", text: "Other" }), item({ id: "bad id!" })]);
    expect(new Set(dupes.map((d) => d.id)).size).toBe(3);
    expect(sanitizeStandardItems(Array.from({ length: 60 }, (_, i) => item({ id: `i${i}`, text: `t${i}` })))).toHaveLength(30);
  });

  it("is part of the template and round-trips through it", () => {
    expect(defaultTemplate().standardItems).toEqual([]);
    expect(sanitizeTemplate({ standardItems: [item()] }).standardItems).toHaveLength(1);
    expect(sanitizeTemplate({ standardItems: "x" }).standardItems).toEqual([]);
  });

  it("applies for the years between joining and resigning, inclusive of part years", () => {
    const p = (firstJoin: string, resignDate: string) => ({ firstJoin, resignDate });
    expect(isEmployedInYear(p("2025-12-01", ""), 2024)).toBe(false); // not yet here
    expect(isEmployedInYear(p("2025-12-01", ""), 2025)).toBe(true); // joined in December
    expect(isEmployedInYear(p("2025-12-01", ""), 2030)).toBe(true); // still here
    expect(isEmployedInYear(p("2024-03-01", "2025-06-30"), 2025)).toBe(true);
    expect(isEmployedInYear(p("2024-03-01", "2025-06-30"), 2026)).toBe(false); // already left
    expect(isEmployedInYear(p("2024-03-01", "2025-01-01"), 2025)).toBe(true); // left on day one
    expect(isEmployedInYear(p("", ""), 1999)).toBe(true); // no dates: always
  });

  it("gives the items only while employed", () => {
    const tpl = { standardItems: [item() as never] };
    expect(standardItemsFor(tpl, { firstJoin: "2026-07-14", resignDate: "" }, 2025)).toEqual([]);
    expect(standardItemsFor(tpl, { firstJoin: "2026-07-14", resignDate: "" }, 2026)).toHaveLength(1);
    expect(standardItemsFor(tpl, { firstJoin: "", resignDate: "" }, undefined)).toHaveLength(1);
  });

  it("counts toward each section's hours and sub total, ahead of typed rows, and shows in the CSV", () => {
    const template = { ...defaultTemplate(), standardItems: sanitizeStandardItems([item(), item({ id: "d", sectionId: "daily", text: "Standup", hour: 0.5 })]) };
    const standardItems = template.standardItems;
    const sectionRows = { monthly: [{ text: "Review", hour: 2, remark: "" }] };
    const totals = computeAnalysis({ template, sectionRows, projectRows: [], projectEntries: {}, standardItems });
    const by = Object.fromEntries(totals.sections.map((s) => [s.id, s]));
    expect(by.monthly).toMatchObject({ hoursSum: 3, subtotal: 3 }); // 1 + 2, x1
    expect(by.daily).toMatchObject({ hoursSum: 0.5, subtotal: 11 }); // 0.5 x 22
    const rows = buildAnalysisCsvRows({ personName: "A", year: 2026, profile: emptyProfile(), template, sectionRows, projectRows: [], projectEntries: {}, standardItems });
    expect(rows).toContainEqual([1, "1-on-1", 1, "Standard"]);
    expect(rows).toContainEqual([2, "Review", 2, ""]); // typed rows number on after the standard ones
    expect(rows).toContainEqual(["MONTHLY - SUB TOTAL HOURS PER MONTH", "", 3, ""]);
  });
});

import { ackSurvivesLink, ackedRolesOf, describeRoleChanges, resolveAcksForRoleChanges, contentFingerprint, acksForYear, canAckAs, formContentChanged, namesMatch, formFingerprint, noSignatoryUsers, planSignatoryUsers, resolveSignatoryUser, signatoryLinkChanged, sanitizeAcksByYear, selfAssignmentAllowed, signatoryIdsFromRow } from "./workloadAnalysis";

describe("sign-offs per year", () => {
  const tick = { at: "2026-10-25T08:00:00.000Z", by: "Emile" };

  it("reads the per-year shape and drops years with nothing in them", () => {
    expect(sanitizeAcksByYear({ "2026": { creator: tick }, "2025": {}, "20x": { creator: tick } })).toEqual({ "2026": { creator: tick } });
    expect(acksForYear({ "2026": { creator: tick } }, 2026)).toEqual({ creator: tick });
    expect(acksForYear({ "2026": { creator: tick } }, 2025)).toEqual({});
    expect(sanitizeAcksByYear(null)).toEqual({});
  });

  it("reads the first version's flat ticks as belonging to the year they were ticked in", () => {
    const flat = { creator: tick, approver: { at: "2025-12-30T20:00:00.000Z", by: "R" } };
    // 20:00 UTC on 30 Dec is already 31 Dec in Jakarta, still 2025
    expect(sanitizeAcksByYear(flat)).toEqual({ "2026": { creator: tick }, "2025": { approver: flat.approver } });
    // 17:30 UTC on 31 Dec is 1 Jan in Jakarta: the next year
    expect(sanitizeAcksByYear({ creator: { at: "2025-12-31T17:30:00.000Z", by: "E" } })).toEqual({ "2026": { creator: { at: "2025-12-31T17:30:00.000Z", by: "E" } } });
  });
});

describe("who may tick a signatory box", () => {
  it("matches a user to a typed name by whole words, and never on a name under 3 letters", () => {
    expect(namesMatch("Emile Francois", "Emile")).toBe(true);
    expect(namesMatch("Emile", "emile  FRANCOIS")).toBe(true);
    expect(namesMatch("Rizky Darmawan", "Rizky Darmawan")).toBe(true);
    expect(namesMatch("Emile Francois", "Rizky Darmawan")).toBe(false);
    expect(namesMatch("Alice Tan", "Ali")).toBe(false); // a prefix is not a word match
    expect(namesMatch("Al Capone", "AI")).toBe(false); // "AI" is too short to identify anyone
    expect(namesMatch("", "Emile")).toBe(false);
  });

  it("lets an admin tick any box and anyone else only a box linked to their own id", () => {
    const emile = { id: 42, isAdmin: false };
    expect(canAckAs(emile, 42)).toBe(true);
    expect(canAckAs(emile, 9)).toBe(false);
    expect(canAckAs(emile, null)).toBe(false); // unlinked: admin-only, whatever the typed name says
    expect(canAckAs({ id: 1, isAdmin: true }, null)).toBe(true);
  });
});

describe("signatory links", () => {
  const users = [
    { id: 42, name: "Emile Francois" },
    { id: 9, name: "Rizky Darmawan" },
    { id: 7, name: "Dewi Lestari" },
    { id: 8, name: "Dewi Lestari Putri" },
    { id: 5, name: "Budi" },
  ];

  it("resolves a typed name to exactly one user, preferring an exact full name", () => {
    expect(resolveSignatoryUser("rizky  darmawan", users)).toBe(9);
    expect(resolveSignatoryUser("Rizky", users)).toBe(9);
    expect(resolveSignatoryUser("Dewi Lestari", users)).toBe(7); // exact beats the longer name that also contains it
    expect(resolveSignatoryUser("Dewi", users)).toBeNull(); // ambiguous
    expect(resolveSignatoryUser("AI", users)).toBeNull();
    expect(resolveSignatoryUser("", users)).toBeNull();
    expect(resolveSignatoryUser("Budi", [...users, { id: 6, name: "Budi" }])).toBeNull(); // two exact matches
  });

  it("allows self-assignment only for an admin, or as Creator on one's own form", () => {
    expect(selfAssignmentAllowed("approver", { isAdmin: false, isOwnForm: true })).toBe(false);
    expect(selfAssignmentAllowed("verifier", { isAdmin: false, isOwnForm: true })).toBe(false);
    expect(selfAssignmentAllowed("creator", { isAdmin: false, isOwnForm: false })).toBe(false);
    expect(selfAssignmentAllowed("creator", { isAdmin: false, isOwnForm: true })).toBe(true);
    expect(selfAssignmentAllowed("approver", { isAdmin: true, isOwnForm: false })).toBe(true);
  });

  it("reads the three id columns, treating anything else as unlinked", () => {
    expect(signatoryIdsFromRow({ creatorUserId: 1, verifierUserId: "2", approverUserId: null })).toEqual({ creator: 1, verifier: null, approver: null });
    expect(signatoryIdsFromRow(null)).toEqual(noSignatoryUsers());
  });

  describe("planSignatoryUsers", () => {
    const names = (over: Partial<Record<"creator" | "verifier" | "approver", string>> = {}) => ({ creator: "", verifier: "", approver: "", ...over });
    const base = { editor: { id: 42, isAdmin: false }, isOwnForm: false, users, current: { names: names(), ids: noSignatoryUsers() } };

    it("refuses naming yourself, with the reason", () => {
      expect(planSignatoryUsers({ ...base, next: names({ approver: "Emile Francois" }) })).toEqual({ ok: false, role: "approver", reason: "self" });
    });

    it("refuses the form's own person as Verifier or Approver, but not as Creator, unless admin", () => {
      const subjectUserIds = new Set([9]);
      expect(planSignatoryUsers({ ...base, next: names({ verifier: "Rizky" }), subjectUserIds })).toEqual({ ok: false, role: "verifier", reason: "subject" });
      expect(planSignatoryUsers({ ...base, next: names({ approver: "Rizky" }), subjectUserIds })).toEqual({ ok: false, role: "approver", reason: "subject" });
      expect(planSignatoryUsers({ ...base, next: names({ creator: "Rizky" }), subjectUserIds })).toEqual({ ok: true, ids: { creator: 9, verifier: null, approver: null } });
      expect(planSignatoryUsers({ ...base, editor: { id: 1, isAdmin: true }, next: names({ approver: "Rizky" }), subjectUserIds }).ok).toBe(true);
    });

    it("does not re-check a signatory the save leaves unchanged, even if they are the editor or the form's person", () => {
      const current = { names: names({ approver: "Emile Francois" }), ids: { creator: null, verifier: null, approver: 42 } };
      expect(planSignatoryUsers({ ...base, current, next: names({ approver: "Emile Francois" }), subjectUserIds: new Set([42]) })).toEqual({ ok: true, ids: current.ids });
    });

    it("an admin re-links an unlinked box, or one whose account is gone, but a non-admin never does", () => {
      const current = { names: names({ approver: "Rizky Darmawan", verifier: "Dewi Lestari" }), ids: { creator: null, verifier: 55, approver: null } };
      const next = names({ approver: "Rizky Darmawan", verifier: "Dewi Lestari" });
      expect(planSignatoryUsers({ ...base, editor: { id: 1, isAdmin: true }, current, next })).toEqual({ ok: true, ids: { creator: null, verifier: 7, approver: 9 } });
      expect(planSignatoryUsers({ ...base, current, next })).toEqual({ ok: true, ids: { creator: null, verifier: 55, approver: null } });
    });
  });

  describe("acknowledged boxes and assignment changes", () => {
    const names = (over: Partial<Record<"creator" | "verifier" | "approver", string>> = {}) => ({ creator: "", verifier: "", approver: "", ...over });
    const ids = (over: Partial<Record<"creator" | "verifier" | "approver", number | null>> = {}) => ({ ...noSignatoryUsers(), ...over });
    const T = (over: Record<string, unknown> = {}) => ({ at: "2026-10-25T08:00:00.000Z", by: "Rizky Darmawan", ...over });
    const VER = "a".repeat(20);

    it("a non-admin cannot replace or remove an acknowledged signatory; an admin can; an un-acked box is free", () => {
      const base = { editor: { id: 42, isAdmin: false }, isOwnForm: false, users, current: { names: names({ approver: "Rizky Darmawan" }), ids: ids({ approver: 9 }) }, ackedRoles: new Set(["approver" as const]) };
      expect(planSignatoryUsers({ ...base, next: names({ approver: "Dewi Lestari" }) })).toEqual({ ok: false, role: "approver", reason: "acknowledged" });
      expect(planSignatoryUsers({ ...base, next: names() })).toEqual({ ok: false, role: "approver", reason: "acknowledged" });
      expect(planSignatoryUsers({ ...base, next: names({ approver: "Rizky Darmawan" }) }).ok).toBe(true); // unchanged
      expect(planSignatoryUsers({ ...base, next: names({ approver: "Rizky Darmawan", verifier: "Dewi Lestari" }) }).ok).toBe(true); // another box
      expect(planSignatoryUsers({ ...base, editor: { id: 1, isAdmin: true }, next: names({ approver: "Dewi Lestari" }) }).ok).toBe(true);
    });

    it("ackedRolesOf lists roles with a tick in any year", () => {
      expect([...ackedRolesOf({ "2025": { approver: T() }, "2026": { creator: T() } })].sort()).toEqual(["approver", "creator"]);
      expect(ackedRolesOf({}).size).toBe(0);
    });

    it("describeRoleChanges names each kind of change, and ignores an untouched box", () => {
      const before = { names: names({ creator: "A", verifier: "B", approver: "C" }), ids: ids({ creator: 1, verifier: null, approver: 3 }) };
      const after = { names: names({ creator: "A", verifier: "B", approver: "" }), ids: ids({ creator: 1, verifier: 2, approver: null }) };
      expect(describeRoleChanges(before, after)).toEqual([
        { role: "verifier", kind: "linked", previousUserId: null, nextUserId: 2 },
        { role: "approver", kind: "removed", previousUserId: 3, nextUserId: null },
      ]);
      expect(describeRoleChanges({ names: names(), ids: ids() }, { names: names({ creator: "A" }), ids: ids({ creator: 1 }) })[0].kind).toBe("assigned");
      expect(describeRoleChanges({ names: names({ creator: "A" }), ids: ids({ creator: 1 }) }, { names: names({ creator: "Z" }), ids: ids({ creator: 5 }) })[0].kind).toBe("replaced");
      expect(describeRoleChanges({ names: names({ creator: "A" }), ids: ids({ creator: 1 }) }, { names: names({ creator: "A" }), ids: ids({ creator: 5 }) })[0].kind).toBe("relinked");
      expect(describeRoleChanges({ names: names({ creator: "A" }), ids: ids({ creator: 1 }) }, { names: names({ creator: "A" }), ids: ids({ creator: 1 }) })).toEqual([]);
    });

    it("ackSurvivesLink: only a recorded actor id equal to the linked user, on unchanged content", () => {
      expect(ackSurvivesLink(T({ byUserId: 9, contentVersion: VER }), 9, VER)).toEqual({ keep: true, reason: "matched" });
      expect(ackSurvivesLink(T({ byUserId: 1, contentVersion: VER }), 9, VER)).toEqual({ keep: false, reason: "actor_mismatch" });
      expect(ackSurvivesLink(T({ by: "Rizky Darmawan" }), 9, VER)).toEqual({ keep: false, reason: "actor_unknown" }); // a name is not proof
      expect(ackSurvivesLink(T({ byUserId: 9 }), 9, VER)).toEqual({ keep: false, reason: "version_unknown" });
      expect(ackSurvivesLink(T({ byUserId: 9, contentVersion: VER }), 9, null)).toEqual({ keep: false, reason: "content_version_unavailable" });
      expect(ackSurvivesLink(T({ byUserId: 9, contentVersion: VER }), 9, "b".repeat(20))).toEqual({ keep: false, reason: "version_changed" });
    });

    it("resolveAcksForRoleChanges: reassignment clears every year, a link keeps only what survives, evidence says why", () => {
      const acks = { "2025": { approver: T({ byUserId: 9, contentVersion: VER }), creator: T({ byUserId: 1 }) }, "2026": { approver: T({ byUserId: 9, contentVersion: VER }) } };
      const replaced = resolveAcksForRoleChanges(acks, [{ role: "approver", kind: "replaced", previousUserId: 9, nextUserId: 10 }], () => VER);
      expect(replaced.acks).toEqual({ "2025": { creator: T({ byUserId: 1 }) } }); // 2026 had only the approver, so the year goes
      expect(replaced.removed.map((e) => `${e.year}:${e.reason}`)).toEqual(["2025:assignment_changed", "2026:assignment_changed"]);
      const linked = resolveAcksForRoleChanges(acks, [{ role: "approver", kind: "linked", previousUserId: null, nextUserId: 9 }], (y) => (y === 2025 ? VER : "c".repeat(20)));
      expect(linked.kept.map((e) => e.year)).toEqual([2025]);
      expect(linked.removed.map((e) => `${e.year}:${e.reason}`)).toEqual(["2026:version_changed"]);
      expect(linked.acks["2025"].approver).toBeDefined();
      expect(acks["2026"].approver).toBeDefined(); // the input is not mutated
    });

    it("contentFingerprint ignores signatory links", () => {
      const profile = { ...emptyProfile(), approver: "R" };
      expect(contentFingerprint({ profile, entries: {}, rows: {} })).toBe(contentFingerprint({ profile, entries: {}, rows: {} }));
    });
  });

  it("signatoryLinkChanged: a replaced or removed link counts, linking a blank one does not", () => {
    const none = noSignatoryUsers();
    expect(signatoryLinkChanged({ ...none, approver: 9 }, { ...none, approver: 10 })).toBe(true);
    expect(signatoryLinkChanged({ ...none, approver: 9 }, none)).toBe(true);
    expect(signatoryLinkChanged(none, { ...none, approver: 9 })).toBe(false);
    expect(signatoryLinkChanged({ ...none, approver: 9 }, { ...none, approver: 9 })).toBe(false);
  });

  it("formFingerprint changes with a link even when every typed name is identical", () => {
    const profile = { ...emptyProfile(), approver: "Rizky Darmawan" };
    const a = formFingerprint({ profile, entries: {}, rows: {}, signatoryUserIds: { ...noSignatoryUsers(), approver: 9 } });
    const b = formFingerprint({ profile, entries: {}, rows: {}, signatoryUserIds: { ...noSignatoryUsers(), approver: 10 } });
    expect(a).not.toBe(b);
    expect(formFingerprint({ profile, entries: {}, rows: {}, signatoryUserIds: { ...noSignatoryUsers(), approver: 9 } })).toBe(a);
  });

  it("keeps the user id on a tick, and drops a malformed one", () => {
    const at = "2026-10-25T08:00:00.000Z";
    expect(sanitizeAcks({ creator: { at, by: "E", byUserId: 42 }, approver: { at, by: "R", byUserId: "x" } })).toEqual({
      creator: { at, by: "E", byUserId: 42 },
      approver: { at, by: "R" },
    });
  });
});

describe("formContentChanged", () => {
  const profile = { ...emptyProfile(), departemen: "PTDD", creator: "Emile" };
  const rows = { daily: [{ text: "Standup", hour: 0.25, remark: "", source: "manual" as const }] };
  const entries = { TMS: { hour: 8, remark: "" } };

  it("is false for an identical save, whatever the calendar toggle or a row's source", () => {
    expect(formContentChanged({ profile, entries, rows }, { profile, entries, rows })).toBe(false);
    expect(formContentChanged({ profile, rows }, { profile: { ...profile, useCalendar: true }, rows })).toBe(false);
    expect(formContentChanged({ profile, rows }, { profile, rows: { daily: [{ ...rows.daily[0], source: "calendar" }] } })).toBe(false);
  });

  it("is true when the header, a signatory, a date, a row or a project hour changes", () => {
    expect(formContentChanged({ profile }, { profile: { ...profile, departemen: "QA" } })).toBe(true);
    expect(formContentChanged({ profile }, { profile: { ...profile, approver: "Rizky" } })).toBe(true);
    expect(formContentChanged({ profile }, { profile: { ...profile, firstJoin: "2026-01-01" } })).toBe(true);
    expect(formContentChanged({ profile, rows }, { profile, rows: { daily: [{ ...rows.daily[0], hour: 1 }] } })).toBe(true);
    expect(formContentChanged({ profile, entries }, { profile, entries: { TMS: { hour: 9, remark: "" } } })).toBe(true);
  });

  it("only compares the parts the save carries", () => {
    // a profile-only save says nothing about the year's rows or hours, so they are not 'changed'
    expect(formContentChanged({ profile, entries, rows }, { profile })).toBe(false);
  });
});

describe("skipEmptyRows in the CSV", () => {
  const template = defaultTemplate();
  const args = {
    personName: "A",
    year: 2026,
    profile: emptyProfile(),
    template,
    sectionRows: { daily: [{ text: "Standup", hour: 1, remark: "" }, { text: "", hour: null, remark: "" }, { text: "Review", hour: 2, remark: "" }] },
    projectRows: [{ key: "TMS", summary: "TMS", issueCount: 1, storyPoints: 12, issues: [] }],
    projectEntries: {},
    standardItems: [{ id: "a", sectionId: "daily", text: "1-on-1", hour: 0.5, remark: "" }],
  };
  const numbered = (rows: ReturnType<typeof buildAnalysisCsvRows>) => rows.filter((r) => typeof r[0] === "number");

  it("keeps every blank row by default, as the paper form has", () => {
    const total = template.sections.reduce((n, s) => n + (s.id === "project" ? Math.max(s.rows, 1) : s.id === "daily" ? s.rows + 1 : s.rows), 0);
    expect(numbered(buildAnalysisCsvRows(args))).toHaveLength(total);
  });

  it("drops blank rows and renumbers the rest, keeping standard items, typed rows and epics", () => {
    const rows = numbered(buildAnalysisCsvRows({ ...args, skipEmptyRows: true }));
    expect(rows).toEqual([
      [1, "1-on-1", 0.5, "Standard"],
      [2, "Standup", 1, ""],
      [3, "Review", 2, ""], // the blank typed row between them is gone, numbering closes up
      [1, "TMS", 12, ""],
    ]);
  });

  it("sub totals and totals are the same either way", () => {
    const sub = (skip: boolean) =>
      buildAnalysisCsvRows({ ...args, skipEmptyRows: skip }).filter((r) => typeof r[0] === "string" && String(r[0]).includes("SUB TOTAL") || String(r[0]).startsWith("TOTAL"));
    expect(sub(true)).toEqual(sub(false));
  });
});

import { removeSectionRow, type SectionRows } from "./workloadAnalysis";

// The sub totals divide by the months so far in the current year; pin the clock to a year after the forms' 2026 so those tests mean a full year.
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2027, 0, 15));

describe("removeSectionRow", () => {
  const r = (text: string, hour = 1) => ({ text, hour, remark: "" });

  it("removes the chosen row and moves the rest up, leaving other sections alone", () => {
    const rows = { daily: [r("A"), r("Badminton"), r("C")], weekly: [r("W")] };
    const out = removeSectionRow(rows, "daily", 1);
    expect(out.daily.map((x) => x.text)).toEqual(["A", "C"]);
    expect(out.weekly).toBe(rows.weekly);
    expect(rows.daily).toHaveLength(3); // the input is not mutated
  });

  it("drops a section that ends up empty, and ignores a row that is not there", () => {
    expect(removeSectionRow({ daily: [r("A")] }, "daily", 0)).toEqual({});
    expect(removeSectionRow({ daily: [r("A")] }, "daily", 5)).toEqual({ daily: [r("A")] });
    expect(removeSectionRow({}, "monthly", 0)).toEqual({});
  });

  it("a removal changes the sub total and survives a save (sanitize keeps the remaining rows in order)", () => {
    const template = defaultTemplate();
    const before: SectionRows = { daily: [r("Standup", 0.5), r("Badminton", 2)] };
    const sub = (rows: typeof before) => computeAnalysis({ template, sectionRows: rows, projectRows: [], projectEntries: {} }).sections.find((s) => s.id === "daily")!.subtotal;
    expect(sub(before)).toBe(55); // 2.5 h x 22
    const after = removeSectionRow(before, "daily", 1);
    expect(sub(after)).toBe(11); // 0.5 h x 22
    expect(sanitizeSectionRows(after).daily.map((x) => x.text)).toEqual(["Standup"]);
  });
});

describe("monthsInFilter", () => {
  it("is the months so far for the current year, and 12 for any other", () => {
    const oct = new Date(2026, 9, 26);
    expect(monthsInFilter(2026, oct)).toBe(10);
    expect(monthsInFilter(2025, oct)).toBe(12);
    expect(monthsInFilter(2027, oct)).toBe(12);
    expect(monthsInFilter(undefined, oct)).toBe(12);
    expect(monthsInFilter(2026, new Date(2026, 0, 1))).toBe(1);
    expect(monthsInFilter(2026, oct, "year")).toBe(12);
  });

  it("starts at First Join and stops at Resign Date, prorating part months by days", () => {
    const oct = new Date(2026, 9, 26);
    expect(monthsInFilter(2026, oct, "running", { firstJoin: "2026-07-01" })).toBe(4);
    expect(monthsInFilter(2026, oct, "running", { firstJoin: "2026-07-16" })).toBe(3.5);
    expect(monthsInFilter(2026, oct, "running", { firstJoin: "2024-03-01" })).toBe(10);
    expect(monthsInFilter(2026, oct, "running", { resignDate: "2026-03-31" })).toBe(3);
    expect(monthsInFilter(2026, oct, "running", { firstJoin: "2026-02-01", resignDate: "2026-06-30" })).toBe(5);
    expect(monthsInFilter(2025, oct, "running", { firstJoin: "2025-07-01" })).toBe(6);
    expect(monthsInFilter(2026, oct, "running", { firstJoin: "2026-07-01" , resignDate: "2026-12-31" })).toBe(4);
    expect(monthsInFilter(2026, oct, "year", { firstJoin: "2026-07-01" })).toBe(12);
    expect(monthsInFilter(2026, oct, "running", { firstJoin: "2027-01-01" })).toBe(12);
    expect(monthsInFilter(2026, oct, "running", { firstJoin: "2026-10-31" })).toBe(1);
  });

  it("divides the Project sub total by it", () => {
    const row = { key: "TMS", summary: "TMS", issueCount: 1, storyPoints: 20, issues: [] };
    const sub = (totalMonths?: number) =>
      computeAnalysis({ template: defaultTemplate(), sectionRows: {}, projectRows: [row], projectEntries: {}, totalMonths }).sections.find((s) => s.id === "project")!.subtotal;
    expect(sub(10)).toBe(2);
    expect(sub()).toBe(1.7);
  });
});

describe("standing duties are a rate; only Project follows the months counted", () => {
  const f = Object.fromEntries(defaultTemplate().sections.map((s) => [s.id, s]));
  it("Quarter, Semester and Year ignore the months counted", () => {
    expect(sectionSubtotal(f.quarter, 30, 4)).toBe(10);
    expect(sectionSubtotal(f.semester, 60, 4)).toBe(10);
    expect(sectionSubtotal(f.year, 24, 4)).toBe(2);
    expect(sectionSubtotal(f.daily, 3, 4)).toBe(66);
  });
  it("Project is the sum over the months counted", () => {
    expect(sectionSubtotal(f.project, 40, 4)).toBe(10);
    expect(sectionSubtotal(f.project, 40, 10)).toBe(4);
  });
  it("a July joiner and a veteran with the same duties get the same standing hours", () => {
    const sectionRows = { daily: [{ text: "x", hour: 1, remark: "" }], quarter: [{ text: "y", hour: 8, remark: "" }] };
    const run = (firstJoin: string) =>
      computeAnalysis({ template: defaultTemplate(), sectionRows, projectRows: [], projectEntries: {}, year: 2026, totalMonths: monthsInFilter(2026, new Date(2026, 9, 26), "running", { firstJoin }) });
    expect(run("2026-07-01").totalManHours).toBe(run("2020-01-01").totalManHours);
  });
});

describe("workSummary", () => {
  it("the plan is the whole year: 261 weekdays is 2,088 h, with 16 leave days and the national holidays set aside", () => {
    const s = workSummary({ year: 2025, today: "2026-11-15" });
    expect(s).toMatchObject({ planFrom: "2025-01-01", planTo: "2025-12-31", planMonths: 12, expectedWeekdays: 261, expectedWeekdayHours: 2088, expectedHolidayDays: 0, expectedLeaveDays: 16, expectedLeaveHours: 128, expectedWorkingDays: 245 });
    // working days x 5 h for project works and x 3 h for meetings: together x 8
    expect(s).toMatchObject({ availableHours: 1225, meetingHours: 735 });
    expect(s.availableHours + s.meetingHours + s.expectedHolidayHours + s.expectedLeaveHours).toBe(s.expectedWeekdayHours);
  });

  it("expected public holidays are the national holidays on weekdays in the whole year, taken only those so far", () => {
    // 1 Jan and 17 Feb 2026 are weekdays; 21 Mar 2026 is a Saturday and costs nothing.
    const s = workSummary({ year: 2026, today: "2026-01-31", holidays: ["2026-01-01", "2026-02-17", "2026-03-21"], leaveDates: ["2026-01-05", "2026-01-06", "2026-01-10", "2026-01-01"] });
    expect(s).toMatchObject({ expectedWeekdays: 261, expectedHolidayDays: 2, expectedHolidayHours: 16, expectedWorkingDays: 261 - 2 - 16 });
    // so far: January only, 22 weekdays; 1 holiday; 2 leave days (1 Jan is a holiday, 10 Jan a Saturday)
    expect(s).toMatchObject({ from: "2026-01-01", to: "2026-01-31", weekdays: 22, weekdayHours: 176, holidayDays: 1, holidayHours: 8, leaveDays: 2, leaveHours: 16, realWorkingDays: 19, meetingsTakenHours: 57 });
  });

  it("starts at First Join and ends at the Resign Date; leave is scaled only when employed for part of the year", () => {
    const s = workSummary({ year: 2026, today: "2026-11-15", firstJoin: "2026-03-02", resignDate: "2026-03-13" });
    expect(s).toMatchObject({ planFrom: "2026-03-02", planTo: "2026-03-13", expectedWeekdays: 10, expectedLeaveDays: 1, from: "2026-03-02", to: "2026-03-13", weekdays: 10 });
  });

  it("a Resign Date still ahead does not cut the plan, only today cuts what was taken", () => {
    const s = workSummary({ year: 2026, today: "2026-01-09", resignDate: "2026-12-01" });
    expect(s).toMatchObject({ planTo: "2026-12-01", to: "2026-01-09", weekdays: 7 });
    expect(s.expectedWeekdays).toBeGreaterThan(200);
  });

  it("takes leave and real working days off what was taken, and ignores a holiday on a weekend", () => {
    const s = workSummary({ year: 2026, today: "2026-03-13", firstJoin: "2026-03-02", leaveDates: ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05"] });
    expect(s).toMatchObject({ weekdays: 10, leaveDays: 4, leaveHours: 32, realWorkingDays: 6, meetingsTakenHours: 18 });
    // 3 Jan 2026 is a Saturday.
    expect(workSummary({ year: 2026, today: "2026-01-09", holidays: ["2026-01-03"] })).toMatchObject({ holidayDays: 0, weekdays: 7 });
  });

  it("has a plan but nothing taken before First Join, and neither after the Resign Date", () => {
    const early = workSummary({ year: 2026, today: "2026-06-01", firstJoin: "2026-09-01" });
    expect(early).toMatchObject({ planFrom: "2026-09-01", from: null, weekdays: 0, weekdayHours: 0 });
    expect(early.expectedWeekdayHours).toBeGreaterThan(0);
    expect(workSummary({ year: 2026, today: "2026-06-01", resignDate: "2025-12-31" })).toMatchObject({ planFrom: null, from: null, expectedWeekdayHours: 0, availableHours: 0 });
  });
});

describe("workHoursRows", () => {
  const whole = { ...workSummary({ year: 2025, today: "2026-11-15", holidays: ["2025-01-01", "2025-08-18"], leaveDates: ["2025-03-03", "2025-03-04"] }), hoursTaken: 1700 };

  it("lays the table out as the sheet does, expected against taken", () => {
    const r = workHoursRows(whole, 12);
    expect(r.manChildren.map((x) => [x.id, x.expected, x.taken, x.expectedDays, x.takenDays])).toEqual([
      ["availableChild", 1215, 1700, 243, null],
      ["manTotal", 2088, 2088, 261, 261], // holiday and leave included: every weekday x 8, also shown inside the work hours group
      ["meetings", 729, 771, 243, 257], // real working days: 261 - 2 holidays - 2 leave
      ["manHoliday", 16, 16, 2, 2],
      ["manLeave", 128, 16, 16, 2],
    ]);
    // holiday and leave included: Work Hours Total is every weekday x 8, 261 days; the holiday and leave rows are part of it
    expect(r.workChildren.map((x) => [x.id, x.expected, x.taken, x.expectedDays, x.takenDays])).toEqual([
      ["total", 2088, 2088, 261, 261],
      ["holiday", 16, 16, 2, 2],
      ["leave", 128, 16, 16, 2],
    ]);
    // total work hours per month: 2088 / 12 = 174, over the same 261 days
    expect(r.workHours).toMatchObject({ expected: 174, expectedDays: 261 });
    // holiday and leave excluded: only the 243 working days x 8 = 1944, and with the two rows it adds back up to 2088
    const out = workHoursRows(whole, 12, "excluded");
    expect(out.workChildren.map((x) => [x.id, x.expected, x.expectedDays])).toEqual([["total", 1944, 243], ["holiday", 16, 2], ["leave", 128, 16]]);
    expect(1944 + 16 + 128).toBe(2088);
    expect(out.workHours).toMatchObject({ expected: 162, expectedDays: 243 });
  });

  it("total man hours per month is 174 expected for a whole year, because all four parts add up to the 2,088 h", () => {
    const r = workHoursRows(whole, 12);
    expect(r.manHours.expected).toBe(174); // (1215 + 729 + 16 + 128) / 12
    expect(r.manHours).toMatchObject({ expectedDays: 261, takenDays: 261 }); // every weekday: holiday and leave are part of it
    expect(r.manHours.taken).toBe(208.6); // (1700 + 771 + 16 + 16) / 12
    expect(r.manPower.expected).toBe(1);
    expect(r.manPower.taken).toBe(1.2); // the real man hours 208.6 / the planned work hours 174
    // fewer months running: the same real hours over fewer months; the plan's months do not change
    const six = workHoursRows(whole, 6);
    expect([six.manHours.expected, six.workHours.expected]).toEqual([174, 174]);
    expect(six.manPower.taken).toBe(2.4); // 417.2 / 174
    // the man hours group shows the real side and the work hours group the plan
    expect(["manHours", "meetings", "manLeave", "manPower"].map(rowSide)).toEqual(["taken", "taken", "taken", "taken"]);
    expect(["workHours", "total", "holiday", "leave"].map(rowSide)).toEqual(["expected", "expected", "expected", "expected"]);
  });

  it("holiday and leave excluded: work hours per month from the working days only (weekdays less holidays and leave)", () => {
    // 2026-style year: 261 weekdays, 13 holidays, 16 leave days -> 232 working days = 1,856 h = 154.7 h a month; included stays 174 over 261 days
    const year = workSummary({ year: 2026, today: "2026-12-31", holidays: ["2026-01-01", "2026-01-16", "2026-02-17", "2026-03-19", "2026-04-03", "2026-05-01", "2026-05-14", "2026-05-27", "2026-06-01", "2026-06-16", "2026-08-17", "2026-08-25", "2026-12-25"] });
    expect(year).toMatchObject({ expectedWeekdays: 261, expectedHolidayDays: 13, expectedLeaveDays: 16, expectedWorkingDays: 232 });
    const a = workHoursRows({ ...year, hoursTaken: 1000 }, 12);
    const b = workHoursRows({ ...year, hoursTaken: 1000 }, 12, "excluded");
    expect(a.workHours).toMatchObject({ expected: 174, expectedDays: 261 });
    expect(b.workHours).toMatchObject({ expected: 154.7, expectedDays: 232 });
    expect(a.workChildren[0]).toMatchObject({ id: "total", expected: 2088, expectedDays: 261 });
    expect(b.workChildren[0]).toMatchObject({ id: "total", expected: 1856, expectedDays: 232 });
    // the holiday and leave rows, and the whole man hours group, are the same under both
    expect(b.workChildren.slice(1)).toEqual(a.workChildren.slice(1));
    expect(b.manHours).toEqual(a.manHours);
    // man power follows the work hours it is divided by
    expect(b.manPower.taken).toBeGreaterThan(a.manPower.taken);
  });

  it("public holiday is the same in both columns, even part-way through the year", () => {
    const s = { ...workSummary({ year: 2026, today: "2026-01-31", holidays: ["2026-01-01", "2026-02-17"] }), hoursTaken: 100 };
    const holiday = workHoursRows(s, 1).workChildren.find((x) => x.id === "holiday")!;
    expect(holiday).toMatchObject({ expected: 16, taken: 16, expectedDays: 2, takenDays: 2 }); // 17 Feb has not come yet
  });

  it("a part-year plan is divided by its own months", () => {
    const part = { ...workSummary({ year: 2026, today: "2026-11-15", firstJoin: "2026-07-01" }), hoursTaken: 500 };
    expect(part.planMonths).toBeCloseTo(6.03, 1);
    const r = workHoursRows(part, 4.5);
    expect(r.manPower.expected).toBe(1);
    expect(r.workHours.expected).toBeGreaterThan(165);
    expect(r.workHours.expected).toBeLessThan(180);
  });
});

describe("projectRowsForPerson: when an issue moved into and out of In Progress", () => {
  const first = (over: Parameters<typeof issue>[0]) => projectRowsForPerson([issue(over)], 1)[0].issues[0];

  it("carries both instants and flags weekends in the application time zone (Asia/Jakarta, UTC+7)", () => {
    // 2026-03-14 is a Saturday; 2026-03-16 a Monday.
    const i = first({ inProgressEnteredAt: "2026-03-14T02:00:00.000Z", inProgressLeftAt: "2026-03-16T03:00:00.000Z" });
    expect(i).toMatchObject({ inProgressFrom: "2026-03-14T02:00:00.000Z", inProgressFromWeekend: true, inProgressTo: "2026-03-16T03:00:00.000Z", inProgressToWeekend: false });
  });

  it("judges the weekend by the local calendar day, not the UTC one", () => {
    // Friday 18:00 UTC is already Saturday 01:00 in Jakarta: a weekend entry.
    expect(first({ inProgressEnteredAt: "2026-03-13T18:00:00.000Z" }).inProgressFromWeekend).toBe(true);
    // Sunday 18:00 UTC is already Monday 01:00 in Jakarta: not a weekend exit.
    expect(first({ inProgressLeftAt: "2026-03-15T18:00:00.000Z" }).inProgressToWeekend).toBe(false);
  });

  it("leaves the fields out when the issue never moved, or is still In Progress (no exit)", () => {
    const never = first({});
    expect(never).not.toHaveProperty("inProgressFrom");
    expect(never).not.toHaveProperty("inProgressTo");
    const open = first({ inProgressEnteredAt: "2026-03-17T02:00:00.000Z" });
    expect(open).toMatchObject({ inProgressFrom: "2026-03-17T02:00:00.000Z", inProgressFromWeekend: false });
    expect(open).not.toHaveProperty("inProgressTo");
    expect(open).not.toHaveProperty("inProgressToWeekend");
  });
});

describe("projectRowsForPerson: weekday segments and the minute of each move", () => {
  const first = (over: Parameters<typeof issue>[0]) => projectRowsForPerson([issue(over)], 1)[0].issues[0];
  const J = (iso: string) => Date.parse(iso);

  it("splits the stretches into weekday segments in local minutes, dropping the weekend (Asia/Jakarta)", () => {
    // Fri 2026-03-20 16:00 -> Mon 2026-03-23 10:00 Jakarta
    const i = first({ inProgressIntervals: [[J("2026-03-20T16:00:00+07:00"), J("2026-03-23T10:00:00+07:00")]] });
    expect(i.inProgressWeekdaySegments).toEqual([[960, 1440, "2026-03-20"], [0, 600, "2026-03-23"]]);
  });

  it("is absent when the issue has no stretches", () => {
    expect(first({})).not.toHaveProperty("inProgressWeekdaySegments");
    expect(first({ inProgressIntervals: [] })).not.toHaveProperty("inProgressWeekdaySegments");
  });

  it("carries the local minute of the move in and out, for the before/after-hours flag", () => {
    // 10:00Z = 17:00 Jakarta; 17:30Z on the 16th = 00:30 on the 17th.
    const i = first({ inProgressEnteredAt: "2026-03-16T02:15:00.000Z", inProgressLeftAt: "2026-03-16T10:00:00.000Z" });
    expect(i).toMatchObject({ inProgressFromMinute: 9 * 60 + 15, inProgressToMinute: 17 * 60 });
    expect(first({})).not.toHaveProperty("inProgressFromMinute");
  });
});

describe("issueProgressHours / rowProgressHours: the page's In Progress figure under a mode", () => {
  const J = (iso: string) => Date.parse(iso);
  const mk = (over: Record<string, unknown>) => projectRowsForPerson([issue(over as Parameters<typeof issue>[0])], 1)[0];
  // Mon 2026-03-16 09:00-18:00 Jakarta
  const known = { inProgressSeconds: 10 * 3600, inProgressQuality: "calculated" as const, inProgressIntervals: [[J("2026-03-16T09:00:00+07:00"), J("2026-03-16T18:00:00+07:00")]] as [number, number][] };

  it("leaves out the days in skipDays (holidays) in a working mode, but never touches elapsed", () => {
    const i = mk(known).issues[0]; // Mon 2026-03-16
    const off = new Set(["2026-03-16"]);
    expect(issueProgressHours(i, { mode: "0817", skipLunch: false, skipDays: off })).toBe(0);
    expect(issueProgressHours(i, { mode: "custom", skipLunch: false, custom: { startMin: 540, endMin: 600 }, skipDays: off })).toBe(0);
    expect(issueProgressHours(i, { mode: "elapsed", skipLunch: false, skipDays: off })).toBe(10);
    expect(issueProgressHours(i, { mode: "0817", skipLunch: false, skipDays: new Set(["2026-03-17"]) })).toBe(8);
  });

  it("elapsed is the server figure; the presets and a custom window count their own window", () => {
    const i = mk(known).issues[0];
    expect(issueProgressHours(i)).toBe(10);
    expect(issueProgressHours(i, { mode: "0817", skipLunch: false })).toBe(8);
    expect(issueProgressHours(i, { mode: "0817", skipLunch: true })).toBe(7);
    expect(issueProgressHours(i, { mode: "0918", skipLunch: false })).toBe(9);
    expect(issueProgressHours(i, { mode: "0918", skipLunch: true })).toBe(8);
    expect(issueProgressHours(i, { mode: "custom", skipLunch: false, custom: { startMin: 8 * 60 + 30, endMin: 16 * 60 + 45 } })).toBe(7.75);
    expect(issueProgressHours(i, { mode: "custom", skipLunch: false, custom: { startMin: 17 * 60, endMin: 22 * 60 } })).toBe(1); // after-hours work
  });

  it("a custom window that is not valid yet has no figure (n/a), and a preset is the same as the equivalent custom window", () => {
    const i = mk(known).issues[0];
    expect(issueProgressHours(i, { mode: "custom", skipLunch: false, custom: null })).toBeNull();
    expect(issueProgressHours(i, { mode: "custom", skipLunch: true, custom: { startMin: 480, endMin: 1020 } })).toBe(issueProgressHours(i, { mode: "0817", skipLunch: true }));
  });

  it("unknown history stays unknown in every mode; a known issue with no stretches is a real 0 in a working mode", () => {
    const unknown = mk({ inProgressSeconds: null, inProgressQuality: "incomplete" }).issues[0];
    expect(issueProgressHours(unknown)).toBeNull();
    expect(issueProgressHours(unknown, { mode: "0817", skipLunch: false })).toBeNull();
    const zero = mk({ inProgressSeconds: 0, inProgressQuality: "verified_zero" }).issues[0];
    expect(issueProgressHours(zero, { mode: "0918", skipLunch: true })).toBe(0);
  });

  it("a row's working figure is its issues' working hours added up; elapsed is the row's own sum", () => {
    const a = issue({ ...known, parentSummary: "Epic X", parentKey: "E-X" });
    const b = issue({ inProgressSeconds: 3600, inProgressQuality: "calculated", inProgressIntervals: [[J("2026-03-17T09:00:00+07:00"), J("2026-03-17T10:00:00+07:00")]], parentSummary: "Epic X", parentKey: "E-X" });
    const row = projectRowsForPerson([a, b], 1)[0];
    expect(rowProgressHours(row)).toBe(11); // 10h + 1h elapsed
    expect(rowProgressHours(row, { mode: "0817", skipLunch: false })).toBe(9); // 8h + 1h
    expect(rowProgressHours(row, { mode: "0817", skipLunch: true })).toBe(8); // 7h + 1h
  });
});

describe("the before/after-hours flag", () => {
  it("uses the window being counted, and 08:00-17:00 while counting elapsed time or when a custom window is invalid", () => {
    expect(windowOf({ mode: "elapsed", skipLunch: false })).toBeNull();
    expect(officeWindowOf({ mode: "elapsed", skipLunch: false })).toEqual({ startMin: 480, endMin: 1020 });
    expect(officeWindowOf({ mode: "0918", skipLunch: false })).toMatchObject({ startMin: 540, endMin: 1080 });
    expect(officeWindowOf({ mode: "custom", skipLunch: false, custom: { startMin: 600, endMin: 900 } })).toEqual({ startMin: 600, endMin: 900 });
    expect(officeWindowOf({ mode: "custom", skipLunch: false, custom: null })).toEqual({ startMin: 480, endMin: 1020 });
  });

  it("flags a weekday move before the start or at/after the end, never inside, and never on a weekend (Weekend covers it)", () => {
    const v = { mode: "0817" as const, skipLunch: false };
    expect(moveHoursFlag(7 * 60 + 59, false, v)).toBe("before");
    expect(moveHoursFlag(8 * 60, false, v)).toBeNull();
    expect(moveHoursFlag(17 * 60, false, v)).toBe("after");
    expect(moveHoursFlag(23 * 60, true, v)).toBeNull(); // Saturday night: only the Weekend flag
    expect(moveHoursFlag(undefined, false, v)).toBeNull();
    // the same 17:30 is inside a 09:00-18:00 day
    expect(moveHoursFlag(17 * 60 + 30, false, { mode: "0918", skipLunch: false })).toBeNull();
  });
});
