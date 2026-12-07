import { describe, expect, it } from "vitest";
import { reportToCsv, type ReportRow } from "./testReportCsv";

const row = (over: Partial<ReportRow> = {}): ReportRow => ({
  projectKey: "CSE",
  release: "Checkout Release 2.1",
  year: 2026,
  squad: "Upstream",
  sourceUrl: "https://example.atlassian.net/browse/CSE-83",
  inScope: ["Checkout", "Refunds"],
  outOfScope: ["Native apps"],
  testTypes: [{ name: "Functional", description: "Flows", environment: "Staging", status: "Completed" }],
  effort: [{ activity: "Testing", planned: 5, actual: 7.5 }],
  effortNote: "Padded for retests",
  report: {
    testLead: "Dewi",
    reportDate: "2026-02-27",
    overallStatus: "Conditional Pass",
    deviations: ["Usability overran"],
    progress: { note: "Faster later", points: [{ date: "2026-01-10", planned: 20, run: 15 }] },
    defects: { start: "2026-01-01", end: "2026-02-01", note: "Peaked in January", types: "both", epics: [{ key: "CSE-83", summary: "CSA" }] },
    risks: { points: [{ date: "2026-01-10", high: 1, medium: 2, low: 3 }], residual: [{ id: "R10", risk: "Platforms" }], added: [{ id: "NR1", risk: "iOS" }] },
    signoffs: [{ name: "Budi", role: "PO", decision: "Approved", date: "2026-02-27" }, { name: "Sari", role: "EM", decision: "Pending", date: "" }],
  },
  updatedAt: new Date("2026-02-28T05:00:00Z"),
  ...over,
});

const lines = (csv: string) => csv.replace(/^﻿/, "").split("\r\n");

describe("reportToCsv", () => {
  it("starts with a BOM and the report's details, including the derived status and the parsed release", () => {
    const csv = reportToCsv(row());
    expect(csv.startsWith("﻿")).toBe(true);
    const out = lines(csv);
    expect(out).toContain("Report title,Checkout Release 2.1");
    expect(out).toContain("Release,2.1");
    expect(out).toContain("Status,In Review");
    expect(out).toContain("Overall test status,Conditional Pass");
    expect(out).toContain("Test lead,Dewi");
  });

  it("includes whether the release has shipped and the checklist, with ticks", () => {
    const out = lines(reportToCsv(row({ releasedOn: new Date("2020-01-15T00:00:00Z"), releaseChecklist: [{ label: "Deployed", done: true }, { label: "Notified", done: false }] })));
    expect(out).toContain("Release status,Released");
    expect(out).toContain("Release date,2020-01-15");
    expect(out).toContain("[x],Deployed");
    expect(out).toContain("[ ],Notified");
    const scheduled = lines(reportToCsv(row({ releasedOn: new Date("2999-01-01T00:00:00Z") })));
    expect(scheduled).toContain("Release status,Scheduled");
    const none = lines(reportToCsv(row()));
    expect(none).toContain("Release status,Not released");
    expect(none).toContain("Release date,");
    expect(none).toContain("[ ],Test report signed off"); // nothing saved yet: the default checklist, all unticked
  });

  it("writes every numbered section in order", () => {
    const text = lines(reportToCsv(row()));
    const titles = text.filter((l) => /^\d+\. /.test(l));
    expect(titles).toEqual([
      "1. Scope",
      "2. Testing Performed",
      "3. Deviations from Planned Testing",
      "4. Test Completion Evaluation",
      "5. Factors that Blocked Progress",
      "6. Test Measures & Progress",
      "7. Defect Trend & Analysis",
      "8. Risk Trend & Residual Risks",
      "9. Test Deliverables",
      "10. Reusable Test Assets",
      "11. Lessons Learned",
      "12. Sign-off & Approvals",
    ]);
  });

  it("includes the tables, totals and sign-offs", () => {
    const out = lines(reportToCsv(row()));
    expect(out).toContain("Functional,Flows,Staging,Completed");
    expect(out).toContain("Total days effort,5,7.5");
    expect(out).toContain("2026-01-10,20,15");
    expect(out).toContain("2026-01-10,1,2,3,6");
    expect(out).toContain("Budi,PO,Approved,2026-02-27");
    expect(out).toContain("Epics in scope,CSE-83,CSA");
    expect(out.some((l) => l.startsWith("Counts,Computed live from Jira"))).toBe(true);
  });

  it("copes with an old report that has nothing saved beyond scope", () => {
    const csv = reportToCsv(row({ report: {}, testTypes: [], effort: [], sourceUrl: null, effortNote: null, year: null, squad: "" }));
    const out = lines(csv);
    expect(out).toContain("Status,Draft");
    expect(out).toContain("Overall test status,Not set");
    expect(out).toContain("Epics in scope,All of CSE");
  });

  it("defuses spreadsheet formulas in typed text", () => {
    const csv = reportToCsv(row({ release: "=cmd|' /C calc'!A0 Release 1.0", inScope: ["+SUM(1,1)"] }));
    expect(csv).toContain("'=cmd");
    expect(csv).toContain("'+SUM(1,1)");
  });
});

describe("exit criteria in the CSV", () => {
  it("prints a table under section 4 and keeps the notes", () => {
    const out = lines(
      reportToCsv(
        row({
          report: {
            ...(row().report as object),
            evaluation: ["Scenario testing done"],
            exitCriteria: [
              { criterion: "No critical defects", target: "0", actual: "1", result: "Not met" },
              { criterion: "Smoke", target: "", actual: "", result: "" },
            ],
          },
        })
      )
    );
    const at = out.indexOf("4. Test Completion Evaluation");
    expect(out.slice(at + 1, at + 5)).toEqual([
      "Exit criterion,Target,Actual,Result",
      "No critical defects,0,1,Not met",
      "Smoke,,,Not assessed",
      "Notes,Scenario testing done",
    ]);
  });
});

