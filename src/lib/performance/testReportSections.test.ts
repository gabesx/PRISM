import { describe, expect, it } from "vitest";
import { EMPTY_REPORT, LIMITS, parsePastedRows, parseReport, prepareForSave, readReport } from "./testReportSections";

const full = () => ({
  testLead: " Dewi ",
  reportDate: "2026-11-01",
  overallStatus: "Conditional Pass",
  deviations: ["  Usability overran ", "", "Accessibility took longer"],
  evaluation: ["Scenario testing done"],
  blockers: "Fixes were slow.",
  progress: { note: "Faster later", points: [{ date: "2026-01-10", planned: 20, run: 15 }, { date: "2026-01-03", planned: 5, run: 2 }] },
  defects: { start: "2026-01-01", end: "2026-02-01", note: "Peak in January", types: "both", epics: [{ key: "abc-12", summary: "Checkout" }] },
  risks: {
    note: "",
    points: [{ date: "2026-01-03", high: 1, medium: 2, low: 3 }],
    residual: [{ id: "R10", risk: "Does not work on all platforms" }],
    added: [{ id: "NR1", risk: "iOS" }],
    clientNote: "Client is aware.",
  },
  deliverables: "Archived in the cloud.",
  assets: ["Regression suite"],
  lessons: ["Agree fix turnaround"],
  signoffs: [{ name: "Budi", role: "Product owner", decision: "Approved", date: "2026-11-02" }],
});

describe("parseReport", () => {
  it("accepts a full document, trims text, drops blank items and sorts points by date", () => {
    const out = parseReport(full());
    expect(out?.testLead).toBe("Dewi");
    expect(out?.deviations).toEqual(["Usability overran", "Accessibility took longer"]);
    expect(out?.progress.points.map((p) => p.date)).toEqual(["2026-01-03", "2026-01-10"]);
    expect(out?.overallStatus).toBe("Conditional Pass");
    expect(out?.defects.epics).toEqual([{ key: "ABC-12", summary: "Checkout" }]);
  });

  it("defaults the defect scope to both types and no epics, and validates it", () => {
    expect(parseReport({ defects: { note: "x" } })?.defects).toMatchObject({ types: "both", epics: [] });
    const d = (defects: Record<string, unknown>) => ({ ...full(), defects: { start: "", end: "", note: "", ...defects } });
    expect(parseReport(d({ types: "all" }))).toBeNull();
    expect(parseReport(d({ epics: [{ key: "not a key", summary: "" }] }))).toBeNull();
    expect(parseReport(d({ epics: [{ key: "ABC-1", summary: "" }, { key: "abc-1", summary: "" }] }))).toBeNull();
    expect(parseReport(d({ epics: Array.from({ length: LIMITS.epicCount + 1 }, (_, i) => ({ key: `ABC-${i + 1}`, summary: "" })) }))).toBeNull();
    expect(parseReport(d({ epics: Array.from({ length: LIMITS.epicCount }, (_, i) => ({ key: `ABC-${i + 1}`, summary: "" })) }))).not.toBeNull();
  });

  it("accepts an empty object as an empty report", () => {
    expect(parseReport({})).toEqual(EMPTY_REPORT);
  });

  it("rejects non-objects, bad statuses and bad decisions", () => {
    expect(parseReport(null)).toBeNull();
    expect(parseReport([])).toBeNull();
    expect(parseReport({ ...full(), overallStatus: "Maybe" })).toBeNull();
    expect(parseReport({ ...full(), signoffs: [{ name: "A", decision: "Yes" }] })).toBeNull();
  });

  it("rejects bad dates, negative or fractional counts, and a reversed defect range", () => {
    expect(parseReport({ ...full(), reportDate: "2026-13-01" })).toBeNull();
    expect(parseReport({ ...full(), progress: { points: [{ date: "2026-01-01", planned: -1, run: 0 }] } })).toBeNull();
    expect(parseReport({ ...full(), progress: { points: [{ date: "2026-01-01", planned: 1.5, run: 0 }] } })).toBeNull();
    expect(parseReport({ ...full(), progress: { points: [{ date: "", planned: 1, run: 0 }] } })).toBeNull();
    expect(parseReport({ ...full(), defects: { start: "2026-02-01", end: "2026-01-01", note: "" } })).toBeNull();
  });

  it("rejects a sign-off without a name and a risk row with neither id nor text", () => {
    expect(parseReport({ ...full(), signoffs: [{ name: " ", role: "", decision: "Pending", date: "" }] })).toBeNull();
    expect(parseReport({ ...full(), risks: { residual: [{ id: "", risk: "" }] } })).toBeNull();
  });

  it("enforces list, text and row caps", () => {
    expect(parseReport({ ...full(), deviations: Array.from({ length: LIMITS.itemCount + 1 }, () => "x") })).toBeNull();
    expect(parseReport({ ...full(), deviations: ["x".repeat(LIMITS.itemLength + 1)] })).toBeNull();
    expect(parseReport({ ...full(), blockers: "x".repeat(LIMITS.textLength + 1) })).toBeNull();
    const many = Array.from({ length: LIMITS.pointCount + 1 }, () => ({ date: "2026-01-01", planned: 1, run: 1 }));
    expect(parseReport({ ...full(), progress: { points: many } })).toBeNull();
  });

  it("rejects values of the wrong type instead of coercing them", () => {
    expect(parseReport({ ...full(), blockers: 5 })).toBeNull();
    expect(parseReport({ ...full(), assets: "one" })).toBeNull();
    expect(parseReport({ ...full(), progress: { points: [{ date: "2026-01-01", planned: "3", run: 0 }] } })).toBeNull();
  });
});

describe("readReport", () => {
  it("returns the empty report for the column default and for stored data that no longer validates", () => {
    expect(readReport({})).toEqual(EMPTY_REPORT);
    expect(readReport(null)).toEqual(EMPTY_REPORT);
    expect(readReport({ overallStatus: "Maybe" })).toEqual(EMPTY_REPORT);
  });

  it("returns a valid stored document", () => {
    expect(readReport(full()).testLead).toBe("Dewi");
  });
});

describe("parsePastedRows", () => {
  it("reads tab, comma and semicolon separated rows and skips a header and bad lines", () => {
    const out = parsePastedRows("date,planned,run\n2026-01-01\t5\t3\n2026-01-02, 8, 6\nnot a row\n\n2026-01-03;9;7;extra", 3);
    expect(out.rows).toEqual([
      ["2026-01-01", "5", "3"],
      ["2026-01-02", "8", "6"],
      ["2026-01-03", "9", "7"],
    ]);
    expect(out.skipped).toBe(2);
  });

  it("skips rows with too few columns", () => {
    expect(parsePastedRows("2026-01-01,5", 3)).toEqual({ rows: [], skipped: 1 });
  });
});

describe("prepareForSave", () => {
  it("drops unfilled rows so one blank row cannot fail the whole save", () => {
    const draft = {
      ...EMPTY_REPORT,
      progress: { note: "", points: [{ date: "", planned: 0, run: 0 }, { date: "2026-01-01", planned: 1, run: 1 }] },
      risks: {
        ...EMPTY_REPORT.risks,
        points: [{ date: "", high: 0, medium: 0, low: 0 }],
        residual: [{ id: " ", risk: "" }, { id: "R1", risk: "" }],
        added: [{ id: "", risk: "iOS" }],
      },
      signoffs: [{ name: "  ", role: "PO", decision: "Pending" as const, date: "" }, { name: "Budi", role: "", decision: "Approved" as const, date: "" }],
    };
    const out = prepareForSave(draft);
    expect(out.progress.points).toHaveLength(1);
    expect(out.risks.points).toHaveLength(0);
    expect(out.risks.residual).toEqual([{ id: "R1", risk: "" }]);
    expect(out.risks.added).toHaveLength(1);
    expect(out.signoffs.map((s) => s.name)).toEqual(["Budi"]);
    expect(parseReport(out)).not.toBeNull();
  });
});

describe("exit criteria", () => {
  const crit = { criterion: " No critical defects ", target: "0", actual: "1", result: "Not met" };
  it("are optional, so an older document still validates", () => {
    expect(parseReport(full())?.exitCriteria).toEqual([]);
    expect(EMPTY_REPORT.exitCriteria).toEqual([]);
  });
  it("accepts rows, trims them and defaults a missing result to not assessed", () => {
    const out = parseReport({ ...full(), exitCriteria: [crit, { criterion: "Smoke" }] });
    expect(out?.exitCriteria).toEqual([
      { criterion: "No critical defects", target: "0", actual: "1", result: "Not met" },
      { criterion: "Smoke", target: "", actual: "", result: "" },
    ]);
  });
  it("rejects a row with no criterion, a bad result, wrong types and too many rows", () => {
    expect(parseReport({ ...full(), exitCriteria: [{ criterion: "", target: "1" }] })).toBeNull();
    expect(parseReport({ ...full(), exitCriteria: [{ criterion: "x", result: "Maybe" }] })).toBeNull();
    expect(parseReport({ ...full(), exitCriteria: [{ criterion: "x", target: 5 }] })).toBeNull();
    expect(parseReport({ ...full(), exitCriteria: "x" })).toBeNull();
    expect(parseReport({ ...full(), exitCriteria: Array.from({ length: LIMITS.rowCount + 1 }, () => ({ criterion: "x" })) })).toBeNull();
  });
  it("drops blank rows the user added but never filled in when saving", () => {
    const draft = { ...EMPTY_REPORT, exitCriteria: [{ criterion: "  ", target: "1", actual: "", result: "" as const }, { criterion: "Kept", target: "", actual: "", result: "Met" as const }] };
    expect(prepareForSave(draft).exitCriteria.map((c) => c.criterion)).toEqual(["Kept"]);
  });
});
