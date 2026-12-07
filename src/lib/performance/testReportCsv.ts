import { effortTotals, normalizeEffort, normalizeTestTypes } from "./testReportTestingPerformed";
import { todayStr } from "./dates";
import { RELEASE_STATE_LABELS, releaseVersion, reviewStatusOf } from "./testReportListParams";
import { readChecklist, releaseState } from "./testReportRelease";
import { openRisks, readReport } from "./testReportSections";
import { rowsToCsv } from "./csvText";

type Cell = string | number | null | undefined;

export type ReportRow = {
  projectKey: string;
  release: string;
  year: number | null;
  squad: string;
  sourceUrl: string | null;
  inScope: unknown;
  outOfScope: unknown;
  testTypes: unknown;
  effort: unknown;
  effortNote: string | null;
  report: unknown;
  updatedAt: Date;
  /** The release date and checklist (their own columns). Optional so a row without them still exports. */
  releasedOn?: Date | null;
  releaseChecklist?: unknown;
};

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);

/**
 * One report as a CSV, section by section, for the download icon on a row. It holds what is saved with the report.
 * The defect counts and the epic table are computed live from Jira when section 7 is opened, so they are not in it;
 * the section lists the epics and dates it covers instead. Formula-looking text is defused by the CSV writer.
 */
export function reportToCsv(row: ReportRow): string {
  const report = readReport(row.report);
  const types = normalizeTestTypes(row.testTypes) ?? [];
  const effort = normalizeEffort(row.effort) ?? [];
  const totals = effortTotals(effort);
  const status = reviewStatusOf(report.signoffs.map((s) => s.decision));
  const lines: Cell[][] = [];
  const section = (title: string) => lines.push([], [title]);
  const list = (label: string, items: string[]) => items.forEach((item, i) => lines.push([i === 0 ? label : "", item]));

  lines.push(["Test Completion Report"]);
  lines.push(["Report title", row.release]);
  lines.push(["Project", row.projectKey]);
  lines.push(["Squad", row.squad]);
  lines.push(["Release", releaseVersion(row.release)]);
  lines.push(["Year", row.year]);
  lines.push(["Status", status]);
  const releasedYmd = row.releasedOn ? row.releasedOn.toISOString().slice(0, 10) : "";
  lines.push(["Release status", RELEASE_STATE_LABELS[releaseState(releasedYmd || null, todayStr()).kind]]);
  lines.push(["Release date", releasedYmd]);
  lines.push(["Overall test status", report.overallStatus || "Not set"]);
  lines.push(["Test lead", report.testLead]);
  lines.push(["Report date", report.reportDate]);
  lines.push(["Source link", row.sourceUrl]);
  lines.push(["Last updated", row.updatedAt.toISOString().slice(0, 10)]);

  section("Release checklist");
  readChecklist(row.releaseChecklist).forEach((item) => lines.push([item.done ? "[x]" : "[ ]", item.label]));

  section("1. Scope");
  list("In scope", strings(row.inScope));
  list("Out of scope", strings(row.outOfScope));

  section("2. Testing Performed");
  lines.push(["Test level / type", "Description & target", "Environment", "Execution status"]);
  types.forEach((t) => lines.push([t.name, t.description, t.environment, t.status]));
  lines.push([]);
  lines.push(["Activity", "Planned effort (days)", "Actual effort (days)"]);
  effort.forEach((e) => lines.push([e.activity, e.planned, e.actual]));
  lines.push(["Total days effort", totals.planned, totals.actual]);
  if (row.effortNote) lines.push(["Note", row.effortNote]);

  section("3. Deviations from Planned Testing");
  list("", report.deviations);
  section("4. Test Completion Evaluation");
  if (report.exitCriteria.length > 0) {
    lines.push(["Exit criterion", "Target", "Actual", "Result"]);
    report.exitCriteria.forEach((c) => lines.push([c.criterion, c.target, c.actual, c.result || "Not assessed"]));
  }
  list("Notes", report.evaluation);
  section("5. Factors that Blocked Progress");
  if (report.blockers) lines.push([report.blockers]);

  section("6. Test Measures & Progress");
  lines.push(["Date", "Planned (cumulative)", "Run (cumulative)"]);
  report.progress.points.forEach((p) => lines.push([p.date, p.planned, p.run]));
  if (report.progress.note) lines.push(["Commentary", report.progress.note]);

  section("7. Defect Trend & Analysis");
  lines.push(["Count", report.defects.types === "both" ? "Bugs and defects" : report.defects.types === "bug" ? "Bugs only" : "Defects only"]);
  lines.push(["From", report.defects.start || "Earliest item"]);
  lines.push(["To", report.defects.end || "Today"]);
  report.defects.epics.forEach((e, i) => lines.push([i === 0 ? "Epics in scope" : "", e.key, e.summary]));
  if (report.defects.epics.length === 0) lines.push(["Epics in scope", `All of ${row.projectKey || "the project"}`]);
  lines.push(["Counts", "Computed live from Jira when the report is opened; not saved in the report"]);
  if (report.defects.note) lines.push(["Analysis", report.defects.note]);

  section("8. Risk Trend & Residual Risks");
  lines.push(["Date", "High open", "Medium open", "Low open", "Total open"]);
  report.risks.points.forEach((p) => lines.push([p.date, p.high, p.medium, p.low, openRisks(p)]));
  if (report.risks.note) lines.push(["Commentary", report.risks.note]);
  lines.push([]);
  lines.push(["Residual risks", "Id", "Product risk"]);
  report.risks.residual.forEach((r) => lines.push(["", r.id, r.risk]));
  lines.push(["New risks", "Id", "Product risk"]);
  report.risks.added.forEach((r) => lines.push(["", r.id, r.risk]));
  if (report.risks.clientNote) lines.push(["Stakeholder note", report.risks.clientNote]);

  section("9. Test Deliverables");
  if (report.deliverables) lines.push([report.deliverables]);
  section("10. Reusable Test Assets");
  list("", report.assets);
  section("11. Lessons Learned");
  list("", report.lessons);

  section("12. Sign-off & Approvals");
  lines.push(["Name", "Role", "Decision", "Date"]);
  report.signoffs.forEach((s) => lines.push([s.name, s.role, s.decision, s.date]));

  return rowsToCsv(lines);
}
