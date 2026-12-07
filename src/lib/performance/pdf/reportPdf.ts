import { LineCapStyle, rgb, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import type { ReportRow } from "../testReportCsv";
import type { DefectData } from "../testReportDefectsLoad";
import { reviewStatusOf, type ReviewStatus } from "../testReportListParams";
import { formatYmd } from "../formatDates";
import { effortTotals, normalizeEffort, normalizeTestTypes } from "../testReportTestingPerformed";
import { releaseState } from "../testReportRelease";
import { openRisks, readReport, type ReportSections } from "../testReportSections";
import { A4, COLORS, MARGIN, PdfBuilder } from "./layout";
import { wrapText, type FontStyle } from "./text";

export type PdfBrand = { appName: string; logo: { bytes: Uint8Array; kind: "png" | "jpg" } | null };

/** How the Jira numbers in section 7 were obtained for this export. They are always read live, never from the saved report. */
export type PdfDefects =
  | { state: "ok"; data: DefectData; fetchedAt: Date }
  | { state: "error"; message: string; at: Date }
  | { state: "unavailable"; reason: string };

export type ReportPdfInput = { row: ReportRow; brand: PdfBrand; defects: PdfDefects; generatedAt: Date; timeZone: string };
export type ReportPdfResult = {
  bytes: Uint8Array;
  pageCount: number;
  /** Where each numbered section starts (1-based page), as printed in the table of contents. */
  sections: { label: string; page: number }[];
  unsupported: { count: number; description: string };
};

const SECTION_TITLES = [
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
] as const;

const EPIC_ROWS_SHOWN = 60;
/** Room a chart with its title and legend needs, so its section bar moves to the next page with it. */
const CHART_ROOM = 215;

const STATUS_STYLE: Record<ReviewStatus, { fill: RGB; text: RGB }> = {
  Approved: { fill: rgb(0.85, 0.95, 0.89), text: rgb(0.08, 0.5, 0.24) },
  "In Review": { fill: rgb(0.87, 0.92, 0.99), text: rgb(0.11, 0.3, 0.85) },
  Draft: { fill: rgb(1, 0.95, 0.8), text: rgb(0.6, 0.35, 0.02) },
  Rejected: { fill: rgb(0.99, 0.88, 0.88), text: rgb(0.73, 0.11, 0.11) },
};

const TEST_STATUS_COLOR: Record<string, RGB> = {
  Completed: COLORS.okGreen,
  "In Progress": COLORS.blue,
  Blocked: COLORS.red,
  "Not Started": COLORS.muted,
};

const CRITERION_COLOR: Record<string, RGB> = {
  Met: COLORS.okGreen,
  "Partially met": COLORS.amber,
  "Not met": COLORS.red,
};

const DECISION_COLOR: Record<string, RGB> = {
  Approved: COLORS.okGreen,
  "Approved with conditions": COLORS.amber,
  Rejected: COLORS.red,
  Pending: COLORS.muted,
};

export { formatYmd };

const formatDateTime = (d: Date, timeZone: string) =>
  `${d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone })} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone })} (${timeZone})`;

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []);
const dash = (v: string | number | null | undefined) => (v === null || v === undefined || v === "" ? "—" : String(v));

type Ctx = { b: PdfBuilder; row: ReportRow; report: ReportSections; logo: PDFImage | null; brand: PdfBrand; input: ReportPdfInput };

function drawBrandMark(ctx: Ctx, page: PDFPage, x: number, yTop: number, height: number, nameSize: number) {
  const { b, logo, brand } = ctx;
  let cx = x;
  if (logo) {
    const scale = Math.min(height / logo.height, 120 / logo.width);
    const w = logo.width * scale;
    const h = logo.height * scale;
    page.drawImage(logo, { x: cx, y: A4.h - (yTop + (height + h) / 2), width: w, height: h });
    cx += w + 8;
  } else {
    // Text fallback: a green disc with the first letter, like the approved design's mark.
    page.drawCircle({ x: cx + height / 2, y: A4.h - (yTop + height / 2), size: height / 2, color: COLORS.green });
    const letter = (brand.appName.trim()[0] ?? "P").toUpperCase();
    const lw = b.single(letter, "bold", height * 0.6).width;
    b.line(page, b.single(letter, "bold", height * 0.6), cx + (height - lw) / 2, yTop + height * 0.2, height * 0.6, { color: COLORS.white });
    cx += height + 8;
  }
  b.line(page, b.fit(brand.appName, "bold", nameSize, 200), cx, yTop + (height - nameSize * 1.38) / 2, nameSize, { color: COLORS.navy });
}

/** "Released · 30 Oct 2026", "Scheduled · …" or "Not released", judged on the day the PDF is exported. */
export function releaseStatusText(row: ReportRow, now: Date, timeZone: string): string {
  const released = row.releasedOn ? row.releasedOn.toISOString().slice(0, 10) : null;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const state = releaseState(released, today);
  if (state.kind === "not_released") return "Not released";
  return `${state.kind === "released" ? "Released" : "Scheduled"} \u00b7 ${formatYmd(state.date)}`;
}

function drawCover(ctx: Ctx, status: ReviewStatus) {
  const { b, row, report, input } = ctx;
  const page = b.addPage();
  // Soft background shape and the navy wave with the green edge, as in the approved design.
  page.drawSvgPath("M 0 560 C 160 540 340 470 595.28 300 L 595.28 700 L 0 700 Z", { x: 0, y: A4.h, color: rgb(0.953, 0.965, 0.984) });
  page.drawSvgPath("M 0 690 C 110 688 230 700 335 732 L 595.28 640 L 595.28 841.89 L 0 841.89 Z", { x: 0, y: A4.h, color: COLORS.navy });
  page.drawSvgPath("M 335 732 L 595.28 640 L 595.28 622 L 342 716 Z", { x: 0, y: A4.h, color: COLORS.green });

  drawBrandMark(ctx, page, 56, 46, 36, 20);
  page.drawLine({ start: { x: 400, y: A4.h - 50 }, end: { x: 400, y: A4.h - 74 }, thickness: 0.8, color: COLORS.rule });
  b.text(page, "CONFIDENTIAL", 414, 54, 8.5, { color: COLORS.slate, style: "bold" });

  b.text(page, "Test Completion Report", 56, 190, 33, { style: "bold", color: COLORS.navy });

  const reportDate = report.reportDate || (row.updatedAt instanceof Date ? row.updatedAt.toISOString().slice(0, 10) : "");
  const rows: [string, string][] = [
    ["Project", dash(row.projectKey)],
    ["Release", dash(row.release)],
    ["Squad", dash(row.squad)],
    ["Report Date", dash(formatYmd(reportDate))],
    ["Release Status", releaseStatusText(row, input.generatedAt, input.timeZone)],
  ];
  let y = 290;
  const labelX = 66;
  const valueX = 214;
  const lineEnd = 470;
  const rowH = 38;
  for (const [label, value] of rows) {
    b.text(page, label, labelX, y, 11, { style: "bold", color: COLORS.text });
    b.text(page, ":", valueX - 18, y, 11, { color: COLORS.text });
    // A long release name wraps under itself instead of running off the page.
    const lines = ctxWrap(b, value, 11, lineEnd - valueX);
    lines.forEach((line, i) => b.line(page, line, valueX, y + i * 15, 11, { color: COLORS.text }));
    const used = Math.max(rowH, lines.length * 15 + 14);
    b.hline(page, labelX, lineEnd, y + used - 9, COLORS.ruleSoft, 0.6);
    y += used;
  }
  b.text(page, "Status", labelX, y, 11, { style: "bold" });
  b.text(page, ":", valueX - 18, y, 11);
  const style = STATUS_STYLE[status];
  const pillW = b.single(status, "bold", 10.5).width + 26;
  b.rect(page, valueX, y - 4, pillW, 22, { fill: style.fill, radius: 11 });
  b.line(page, b.single(status, "bold", 10.5), valueX + 13, y - 4 + 4.2, 10.5, { color: style.text });
  b.hline(page, labelX, lineEnd, y + 29, COLORS.ruleSoft, 0.6);

  const note = `Generated ${formatDateTime(input.generatedAt, input.timeZone)} from the report as saved. Jira defect metrics in section 7 are retrieved live when the PDF is exported; this is not an approved or archived snapshot.`;
  ctxWrap(b, note, 8, lineEnd - labelX, "italic").forEach((line, i) => b.line(page, line, labelX, y + 52 + i * 11.5, 8, { color: COLORS.muted }));

  b.text(page, "Quality Assurance", 56, 752, 13, { style: "bold", color: COLORS.white });
  b.text(page, ctx.brand.appName, 56, 773, 11, { color: rgb(0.85, 0.9, 0.96) });
}

/** The same wrapping as the body text, for the cover, where text is placed by hand. */
const ctxWrap = (b: PdfBuilder, text: string, size: number, width: number, style: FontStyle = "regular") =>
  wrapText(text, style, size, width, b.fonts, b.warnings);

function drawToc(ctx: Ctx, page: PDFPage) {
  const { b } = ctx;
  b.text(page, "Table of Contents", 56, 112, 24, { style: "bold", color: COLORS.navy });
  let y = 178;
  for (const entry of b.toc) {
    const pageNo = String(entry.page);
    const labelW = b.single(entry.label, "regular", 11).width;
    const numW = b.single(pageNo, "regular", 11).width;
    const right = A4.w - MARGIN.x - 12;
    b.text(page, entry.label, 62, y, 11, { color: COLORS.text });
    b.text(page, pageNo, right - numW, y, 11, { color: COLORS.text });
    page.drawLine({
      start: { x: 62 + labelW + 8, y: A4.h - (y + 11) },
      end: { x: right - numW - 8, y: A4.h - (y + 11) },
      thickness: 0.7,
      color: COLORS.muted,
      dashArray: [0.6, 3],
      lineCap: LineCapStyle.Round,
    });
    y += 30;
  }
}

function drawHeaderFooter(ctx: Ctx, page: PDFPage, pageNo: number, total: number) {
  const { b, row, brand } = ctx;
  drawBrandMark(ctx, page, MARGIN.x, 30, 24, 12);
  const right = A4.w - MARGIN.x;
  b.line(page, b.single("Test Completion Report", "bold", 8.5), right - b.single("Test Completion Report", "bold", 8.5).width, 30, 8.5, { color: COLORS.navy });
  const sub = b.fit(`${row.projectKey || "—"}  |  ${row.release}`, "regular", 8, 250);
  b.line(page, sub, right - sub.width, 43, 8, { color: COLORS.muted });
  b.hline(page, MARGIN.x, right, 66, rgb(0.55, 0.66, 0.82), 1);

  const footY = A4.h - 46;
  b.hline(page, MARGIN.x, right, footY, COLORS.rule, 0.6);
  const year = ctx.input.generatedAt.getUTCFullYear();
  b.text(page, `© ${year} ${brand.appName}. All rights reserved.`, MARGIN.x, footY + 8, 7.8, { color: COLORS.muted });
  const label = `Page ${pageNo} of ${total}`;
  b.line(page, b.single(label, "regular", 7.8), right - b.single(label, "regular", 7.8).width, footY + 8, 7.8, { color: COLORS.muted });
}

function listOrNothing(b: PdfBuilder, items: string[]) {
  if (items.length === 0) b.muted("Nothing recorded.");
  else b.bullets(items);
}

function sectionScope(ctx: Ctx) {
  const { b, row } = ctx;
  b.sectionBar(SECTION_TITLES[0]);
  const inScope = strings(row.inScope);
  const outScope = strings(row.outOfScope);
  b.table({
    header: false,
    labelColumn: true,
    columns: [
      { header: "", width: 0.24 },
      { header: "", width: 0.76 },
    ],
    rows: [
      ["Project", dash(row.projectKey)],
      ["Release", dash(row.release)],
      ["Squad", dash(row.squad)],
      ["Year", dash(row.year)],
      ...(row.sourceUrl ? [["Source", row.sourceUrl]] : []),
      ["In-scope Items", inScope.length > 0 ? { bullets: inScope } : "—"],
      ["Out-of-scope Items", outScope.length > 0 ? { bullets: outScope } : "—"],
    ].map(([label, value]) => [{ text: label as string, bold: true }, value as never]),
  });
}

function sectionTesting(ctx: Ctx) {
  const { b, row } = ctx;
  b.sectionBar(SECTION_TITLES[1], 90);
  const types = normalizeTestTypes(row.testTypes) ?? [];
  const effort = normalizeEffort(row.effort) ?? [];
  if (types.length === 0) b.muted("No test levels or types recorded.");
  else {
    b.table({
      columns: [
        { header: "Test Level / Type", width: 0.27 },
        { header: "Description & Target", width: 0.35 },
        { header: "Environment", width: 0.18 },
        { header: "Execution Status", width: 0.2 },
      ],
      rows: types.map((t) => [t.name, dash(t.description), dash(t.environment), { text: t.status, bold: true, color: TEST_STATUS_COLOR[t.status] }]),
    });
  }
  if (effort.length === 0) b.muted("No effort recorded.");
  else {
    const totals = effortTotals(effort);
    b.table({
      columns: [
        { header: "Activity", width: 0.56 },
        { header: "Planned Effort (days)", width: 0.22, align: "right" },
        { header: "Actual Effort (days)", width: 0.22, align: "right" },
      ],
      rows: effort.map((e) => [e.activity, e.planned, e.actual]),
      total: ["Total days effort", totals.planned, totals.actual],
    });
  }
  if (row.effortNote) b.paragraph(`Note: ${row.effortNote}`, { style: "italic", color: COLORS.slate });
}

function sectionProgress(ctx: Ctx) {
  const { b, report } = ctx;
  const points = report.progress.points;
  b.sectionBar(SECTION_TITLES[5], points.length > 0 ? CHART_ROOM : 70);
  if (points.length === 0) b.muted("No test progress recorded.");
  else {
    b.chart("Planned vs Run Tests", [
      { name: "Planned", color: COLORS.blue, points: points.map((p) => ({ date: p.date, value: p.planned })) },
      { name: "Run", color: COLORS.red, points: points.map((p) => ({ date: p.date, value: p.run })) },
    ]);
    const last = points[points.length - 1];
    b.paragraph(`Latest row (${formatYmd(last.date)}): ${last.run} tests run of ${last.planned} planned.`, { color: COLORS.slate });
    b.table({
      columns: [
        { header: "Date", width: 0.4 },
        { header: "Planned (cumulative)", width: 0.3, align: "right" },
        { header: "Run (cumulative)", width: 0.3, align: "right" },
      ],
      rows: points.map((p) => [formatYmd(p.date), p.planned, p.run]),
    });
  }
  if (report.progress.note) b.paragraph(report.progress.note);
}

function sectionDefects(ctx: Ctx) {
  const { b, report, row, input } = ctx;
  b.sectionBar(SECTION_TITLES[6], 130);
  const d = report.defects;
  const typeLabel = d.types === "both" ? "bugs and defects" : d.types === "bug" ? "bugs only" : "defects only";
  const scope = d.epics.length > 0 ? `${d.epics.length} ${d.epics.length === 1 ? "epic" : "epics"}: ${d.epics.map((e) => (e.summary ? `${e.key} (${e.summary})` : e.key)).join(", ")}` : `all of ${row.projectKey || "the project"}`;
  b.paragraph(`Scope: ${scope}. Counting ${typeLabel}.`, { color: COLORS.slate });

  const defects = input.defects;
  if (defects.state === "ok") {
    b.callout(
      `These counts were retrieved live from Jira on ${formatDateTime(defects.fetchedAt, input.timeZone)}, when this PDF was exported. They are not saved with the report and can differ in a later export.`,
      "info",
      "Live Jira data"
    );
    const { data } = defects;
    if (data.range.clamped) b.paragraph(`The earliest item is older than the chart limit, so the chart starts at ${formatYmd(data.range.start)}; earlier items count as already open or closed.`, { style: "italic", color: COLORS.muted });
    if (data.totalItems === 0) b.muted("No bugs or defects found in this scope.");
    else {
      b.chart("Bugs and Defects: Opened, Closed and Still Open", [
        { name: "Opened (cumulative)", color: COLORS.blue, points: data.trend.points.map((p) => ({ date: p.date, value: p.opened })) },
        { name: "Closed (cumulative)", color: rgb(0.09, 0.64, 0.29), points: data.trend.points.map((p) => ({ date: p.date, value: p.closed })) },
        { name: "Open", color: COLORS.red, points: data.trend.points.map((p) => ({ date: p.date, value: p.open })) },
      ]);
      b.statCards([
        { label: "Opened", value: String(data.trend.totalOpened) },
        { label: "Closed", value: String(data.trend.totalClosed) },
        { label: "Still open at the end", value: String(data.trend.stillOpen) },
        { label: `Peak open on ${formatYmd(data.trend.maxOpen.date)}`, value: String(data.trend.maxOpen.value) },
      ]);
      if (data.trend.openBySeverity.length > 0) {
        b.paragraph(`Still open by severity: ${data.trend.openBySeverity.map((s) => `${s.count} ${s.severity}`).join(", ")}.`, { color: COLORS.slate });
      }
      b.subheading("By epic");
      const shown = data.epics.slice(0, EPIC_ROWS_SHOWN);
      b.table({
        columns: [
          { header: "Epic", width: 0.37 },
          { header: "Bugs", width: 0.09, align: "right" },
          { header: "Defects", width: 0.11, align: "right" },
          { header: "Total", width: 0.09, align: "right" },
          { header: "Closed", width: 0.1, align: "right" },
          { header: "Still open", width: 0.12, align: "right" },
          { header: "% closed", width: 0.12, align: "right" },
        ],
        rows: shown.map((e) => [
          e.label,
          e.bugs,
          e.defects,
          { text: String(e.total), bold: true },
          e.closed,
          { text: String(e.open), bold: e.open > 0, color: e.open > 0 ? COLORS.red : COLORS.muted },
          e.closedPct === null ? "—" : `${e.closedPct}%`,
        ]),
      });
      if (data.epics.length > shown.length) b.paragraph(`Showing ${shown.length} of ${data.epics.length} epics, most still-open first.`, { style: "italic", color: COLORS.muted });
      if (data.emptyEpics.length > 0) b.paragraph(`Nothing found under ${data.emptyEpics.join(", ")} for these types.`, { style: "italic", color: COLORS.muted });
      b.paragraph(`Counted from ${data.totalItems} Jira ${data.totalItems === 1 ? "issue" : "issues"} of type ${data.typeNames.join(", ")}, ${formatYmd(data.range.start)} to ${formatYmd(data.range.end)}. An item is closed on its resolution date.`, { size: 8, style: "italic", color: COLORS.muted });
    }
  } else if (defects.state === "error") {
    b.callout(`The Jira defect counts could not be retrieved when this PDF was exported (${formatDateTime(defects.at, input.timeZone)}): ${defects.message} The analysis below is the saved text.`, "warn", "Jira data unavailable");
  } else {
    b.callout(`${defects.reason} Pick epics in section 7 of the report, or save Scope with a project key, and export again to include the live Jira counts.`, "warn", "No Jira scope");
  }
  if (d.note) {
    b.subheading("Analysis");
    b.paragraph(d.note);
  }
}

function sectionRisks(ctx: Ctx) {
  const { b, report } = ctx;
  const r = report.risks;
  b.sectionBar(SECTION_TITLES[7], r.points.length > 0 ? CHART_ROOM : 70);
  if (r.points.length > 0) {
    b.chart("Risk Trend", [
      { name: "Risks open", color: COLORS.slate, points: r.points.map((p) => ({ date: p.date, value: openRisks(p) })) },
      { name: "High", color: COLORS.red, points: r.points.map((p) => ({ date: p.date, value: p.high })) },
      { name: "Medium", color: COLORS.amber, points: r.points.map((p) => ({ date: p.date, value: p.medium })) },
      { name: "Low", color: COLORS.blue, points: r.points.map((p) => ({ date: p.date, value: p.low })) },
    ]);
    b.table({
      columns: [
        { header: "Date", width: 0.3 },
        { header: "High open", width: 0.175, align: "right" },
        { header: "Medium open", width: 0.175, align: "right" },
        { header: "Low open", width: 0.175, align: "right" },
        { header: "Total open", width: 0.175, align: "right" },
      ],
      rows: r.points.map((p) => [formatYmd(p.date), p.high, p.medium, p.low, openRisks(p)]),
    });
  }
  if (r.note) b.paragraph(r.note);
  const riskTable = (title: string, rows: { id: string; risk: string }[]) => {
    b.subheading(title);
    if (rows.length === 0) b.muted("None recorded.");
    else
      b.table({
        columns: [
          { header: "Id", width: 0.14 },
          { header: "Product Risk", width: 0.86 },
        ],
        rows: rows.map((x) => [dash(x.id), dash(x.risk)]),
      });
  };
  riskTable("Residual risks (still open at release)", r.residual);
  riskTable("New risks (raised during testing)", r.added);
  if (r.clientNote) b.paragraph(r.clientNote, { style: "italic", color: COLORS.slate });
  if (r.points.length === 0 && !r.note && r.residual.length === 0 && r.added.length === 0 && !r.clientNote) b.muted("Nothing recorded.");
}

function sectionEvaluation(ctx: Ctx) {
  const { b, report } = ctx;
  if (report.exitCriteria.length > 0) {
    b.table({
      columns: [
        { header: "Exit criterion", width: 0.42 },
        { header: "Target", width: 0.18 },
        { header: "Actual", width: 0.18 },
        { header: "Result", width: 0.22 },
      ],
      rows: report.exitCriteria.map((c) => [
        c.criterion,
        dash(c.target),
        dash(c.actual),
        c.result ? { text: c.result, bold: true, color: CRITERION_COLOR[c.result] } : "Not assessed",
      ]),
    });
  }
  if (report.exitCriteria.length === 0 || report.evaluation.length > 0) listOrNothing(b, report.evaluation);
}

function sectionSignoff(ctx: Ctx) {
  const { b, report } = ctx;
  b.sectionBar(SECTION_TITLES[11]);
  b.table({
    header: false,
    labelColumn: true,
    columns: [
      { header: "", width: 0.24 },
      { header: "", width: 0.76 },
    ],
    rows: [
      [{ text: "Test lead", bold: true }, dash(report.testLead)],
      [{ text: "Report date", bold: true }, dash(formatYmd(report.reportDate))],
      [{ text: "Overall test status", bold: true }, report.overallStatus || "Not set"],
    ],
  });
  if (report.signoffs.length === 0) b.muted("No approvers recorded.");
  else {
    b.table({
      columns: [
        { header: "Name", width: 0.28 },
        { header: "Role", width: 0.28 },
        { header: "Decision", width: 0.26 },
        { header: "Date", width: 0.18 },
      ],
      rows: report.signoffs.map((s) => [s.name, dash(s.role), { text: s.decision, bold: true, color: DECISION_COLOR[s.decision] }, dash(formatYmd(s.date))]),
    });
  }
}

/** Build the PDF for one report. Pure apart from reading the fonts and the logo; the caller supplies every piece of data. */
export async function buildReportPdf(input: ReportPdfInput): Promise<ReportPdfResult> {
  const { row, brand } = input;
  const b = await PdfBuilder.create();
  const logo = await b.embedLogo(brand.logo);
  const report = readReport(row.report);
  const ctx: Ctx = { b, row, report, logo, brand, input };
  const status = reviewStatusOf(report.signoffs.map((s) => s.decision));

  drawCover(ctx, status);
  const tocPage = b.addPage();
  b.addPage(); // content starts on page 3

  sectionScope(ctx);
  sectionTesting(ctx);

  b.sectionBar(SECTION_TITLES[2]);
  listOrNothing(b, report.deviations);
  b.sectionBar(SECTION_TITLES[3]);
  sectionEvaluation(ctx);
  b.sectionBar(SECTION_TITLES[4]);
  if (report.blockers) b.paragraph(report.blockers);
  else b.muted("Nothing recorded.");

  sectionProgress(ctx);
  sectionDefects(ctx);
  sectionRisks(ctx);

  b.sectionBar(SECTION_TITLES[8]);
  if (report.deliverables) b.paragraph(report.deliverables);
  else b.muted("Nothing recorded.");
  b.sectionBar(SECTION_TITLES[9]);
  listOrNothing(b, report.assets);
  b.sectionBar(SECTION_TITLES[10]);
  listOrNothing(b, report.lessons);

  sectionSignoff(ctx);

  // Characters none of the PDF's fonts can draw were written as «U+XXXX» in the text. Say so on the last page, too.
  if (b.warnings.count > 0) {
    b.callout(
      `${b.warnings.count} character${b.warnings.count === 1 ? "" : "s"} in this report could not be drawn with the PDF's fonts and ${b.warnings.count === 1 ? "is" : "are"} shown as «U+XXXX» codes in the text: ${b.warnings.describe()}.`,
      "warn",
      "Characters not shown"
    );
  }

  drawToc(ctx, tocPage);
  const total = b.pages.length;
  b.pages.forEach((page, i) => {
    if (i >= 1) drawHeaderFooter(ctx, page, i + 1, total);
  });

  b.doc.setTitle(`Test Completion Report - ${row.projectKey} ${row.release}`.trim());
  b.doc.setAuthor(brand.appName);
  b.doc.setCreator(`${brand.appName} Test Report Completion`);
  b.doc.setProducer("pdf-lib");
  b.doc.setCreationDate(input.generatedAt);
  b.doc.setModificationDate(input.generatedAt);

  return {
    bytes: await b.doc.save(),
    pageCount: total,
    sections: b.toc.map((e) => ({ ...e })),
    unsupported: { count: b.warnings.count, description: b.warnings.describe() },
  };
}

