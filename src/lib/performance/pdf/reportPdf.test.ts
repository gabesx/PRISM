import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildDefectTrend, buildEpicRows, buildSeverityRows, type BugRow } from "../testReportDefects";
import type { ReportRow } from "../testReportCsv";
import { buildReportPdf, formatYmd, releaseStatusText, type PdfDefects, type ReportPdfInput } from "./reportPdf";

const cp = (...codes: number[]) => String.fromCodePoint(...codes);
const long = "Pengujian fungsional telah dilaksanakan sesuai rencana namun beberapa skenario regresi tertunda. ".repeat(12);

const bugs: BugRow[] = Array.from({ length: 60 }, (_, i) => ({
  created: new Date(Date.UTC(2026, 0, 1 + (i % 40))).toISOString().slice(0, 10),
  resolved: i % 3 === 0 ? null : new Date(Date.UTC(2026, 0, 10 + (i % 40))).toISOString().slice(0, 10),
  severity: "Major",
  kind: i % 2 ? "bug" : "defect",
  epicKey: `CSE-${100 + (i % 5)}`,
  epicLabel: `Epic ${i % 5}`,
  key: `CSE-${i}`,
  summary: "x",
  status: "Done",
}));
const range = { start: "2026-01-01", end: "2026-03-01", clamped: false };
const okDefects: PdfDefects = {
  state: "ok",
  fetchedAt: new Date("2026-11-01T13:50:00Z"),
  data: {
    scope: "epics",
    range,
    types: "both",
    typeNames: ["Bug", "Defect"],
    totalItems: bugs.length,
    trend: buildDefectTrend(bugs, range.start, range.end)!,
    epics: buildEpicRows(bugs, range.end),
    severities: buildSeverityRows(bugs, range.end),
    emptyEpics: [],
    tickets: [],
  },
};

const row = (over: Partial<ReportRow> = {}): ReportRow => ({
  projectKey: "CSE",
  release: "Checkout Release 2.1",
  year: 2026,
  squad: "Upstream",
  sourceUrl: null,
  inScope: ["Checkout"],
  outOfScope: [],
  testTypes: [{ name: "Functional", description: "", environment: "", status: "Completed" }],
  effort: [{ activity: "Testing", planned: 3, actual: 4.5 }],
  effortNote: null,
  report: {
    testLead: "Dewi",
    reportDate: "2026-02-27",
    deviations: [long],
    progress: { points: Array.from({ length: 30 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), planned: i * 10, run: i * 9 })) },
    defects: { start: "", end: "", note: "Analysis text", types: "both", epics: [{ key: "CSE-100", summary: "Epic 0" }] },
    risks: { points: [{ date: "2026-01-05", high: 2, medium: 3, low: 4 }], residual: [{ id: "R1", risk: "Platforms" }] },
    signoffs: [{ name: "Budi", role: "PO", decision: "Approved", date: "2026-02-27" }],
  },
  updatedAt: new Date("2026-02-28T05:00:00Z"),
  ...over,
});

const input = (over: Partial<ReportPdfInput> = {}): ReportPdfInput => ({
  row: row(),
  brand: { appName: "Acme Quality", logo: null },
  defects: okDefects,
  generatedAt: new Date("2026-11-01T13:50:00Z"),
  timeZone: "Asia/Jakarta",
  ...over,
});

/** How many image objects the PDF holds. */
async function countImages(bytes: Uint8Array): Promise<number> {
  const pdf = await PDFDocument.load(bytes);
  let n = 0;
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream && obj.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")) n += 1;
  }
  return n;
}

describe("buildReportPdf", () => {
  it("produces a valid multi-page PDF carrying the application name, with a cover and a contents page", async () => {
    const out = await buildReportPdf(input());
    expect(Buffer.from(out.bytes.slice(0, 5)).toString()).toBe("%PDF-");
    const pdf = await PDFDocument.load(out.bytes);
    expect(pdf.getPageCount()).toBe(out.pageCount);
    expect(out.pageCount).toBeGreaterThanOrEqual(4);
    expect(pdf.getAuthor()).toBe("Acme Quality");
    expect(pdf.getTitle()).toContain("CSE");
    for (const page of pdf.getPages()) expect(page.getSize()).toEqual({ width: 595.28, height: 841.89 });
  });

  it("lists all twelve sections in order, numbered, starting after the cover and contents pages", async () => {
    const out = await buildReportPdf(input());
    expect(out.sections.map((s) => s.label)).toEqual([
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
    const pages = out.sections.map((s) => s.page);
    expect(pages[0]).toBe(3);
    expect(pages).toEqual([...pages].sort((a, b) => a - b));
    expect(pages[pages.length - 1]).toBeLessThanOrEqual(out.pageCount);
  });

  it("still builds when almost nothing is saved, and when there is no Jira scope", async () => {
    const out = await buildReportPdf(
      input({
        row: row({ squad: "", year: null, inScope: [], testTypes: [], effort: [], report: {} }),
        defects: { state: "unavailable", reason: "No epics and no project key." },
      })
    );
    expect(out.sections).toHaveLength(12);
    expect(out.unsupported.count).toBe(0);
  });

  it("still builds, saying so, when the Jira counts failed", async () => {
    const out = await buildReportPdf(input({ defects: { state: "error", message: "Timeout.", at: new Date() } }));
    expect(out.sections).toHaveLength(12);
  });

  it("builds with a PNG logo embedded, and falls back to the text mark when the logo is unreadable", async () => {
    // 1x1 PNG
    const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
    const withLogo = await buildReportPdf(input({ brand: { appName: "Acme", logo: { bytes: png, kind: "png" } } }));
    const broken = await buildReportPdf(input({ brand: { appName: "Acme", logo: { bytes: new Uint8Array([1, 2, 3]), kind: "png" } } }));
    // The logo is embedded once and reused on the cover and every page header (a PNG with transparency is stored as a picture
    // plus its mask, so one or two objects, never one per page).
    const images = await countImages(withLogo.bytes);
    expect(images).toBeGreaterThanOrEqual(1);
    expect(images).toBeLessThanOrEqual(2);
    expect(await countImages(broken.bytes)).toBe(0);
    expect(broken.sections).toHaveLength(12);
  });

  it("draws Cyrillic, Greek and Latin Extended text with nothing reported as unsupported", async () => {
    const out = await buildReportPdf(input({ row: row({ report: { deviations: ["\u0422\u0435\u0441\u0442 \u0436\u0443\u0440\u043d\u0430\u043b\u0430, \u0141\u00f3d\u017a, \u03a9\u03bc\u03ad\u03b3\u03b1"] } }) }));
    expect(out.unsupported.count).toBe(0);
    const pdf = await PDFDocument.load(out.bytes);
    expect(pdf.getPageCount()).toBe(out.pageCount);
  });

  it("reports characters the fonts cannot draw instead of dropping or replacing them silently", async () => {
    const out = await buildReportPdf(input({ row: row({ report: { deviations: [`smile ${cp(0x1f600)} and ${cp(0x4e2d)}`] } }) }));
    expect(out.unsupported.count).toBe(2);
    expect(out.unsupported.description).toContain("U+1F600");
    expect(out.unsupported.description).toContain("U+4E2D");
  });

  it("draws Indonesian text, math symbols and check marks with nothing reported as unsupported", async () => {
    const out = await buildReportPdf(
      input({ row: row({ report: { deviations: [`Cakupan pengujian ${cp(0x2265)} 95% ${cp(0x2192)} selesai ${cp(0x2713)}, margin ${cp(0x00b1)}2%, caf${cp(0x00e9)}`] } }) })
    );
    expect(out.unsupported.count).toBe(0);
  });

  it("paginates a long report: more content means more pages, and the contents page numbers stay inside the document", async () => {
    const small = await buildReportPdf(input({ row: row({ report: {} }), defects: { state: "unavailable", reason: "x" } }));
    const big = await buildReportPdf(input());
    expect(big.pageCount).toBeGreaterThan(small.pageCount);
    for (const s of big.sections) expect(s.page).toBeLessThanOrEqual(big.pageCount);
  });
});

describe("formatYmd", () => {
  it("formats a Y-m-d date like the rest of the app and leaves blank blank", () => {
    expect(formatYmd("2026-11-01")).toBe("Nov 01, 2026");
    expect(formatYmd("")).toBe("");
  });
});

describe("release status on the cover", () => {
  const now = new Date("2026-11-01T13:50:00Z");
  it("says released, scheduled or not released, judged on the export day in the report's time zone", () => {
    expect(releaseStatusText(row({ releasedOn: new Date("2026-10-30T00:00:00Z") }), now, "Asia/Jakarta")).toBe(`Released \u00b7 ${formatYmd("2026-10-30")}`);
    expect(releaseStatusText(row({ releasedOn: new Date("2026-11-01T00:00:00Z") }), now, "Asia/Jakarta")).toMatch(/^Released/);
    expect(releaseStatusText(row({ releasedOn: new Date("2026-11-20T00:00:00Z") }), now, "Asia/Jakarta")).toBe(`Scheduled \u00b7 ${formatYmd("2026-11-20")}`);
    expect(releaseStatusText(row({ releasedOn: null }), now, "Asia/Jakarta")).toBe("Not released");
    expect(releaseStatusText(row(), now, "Asia/Jakarta")).toBe("Not released");
  });
  it("builds with each state and with exit criteria in section 4", async () => {
    const criteria = [
      { criterion: "No open critical defects", target: "0", actual: "0", result: "Met" },
      { criterion: "Regression pass rate", target: "95%", actual: "91%", result: "Not met" },
      { criterion: "Smoke test", target: "", actual: "", result: "" },
    ];
    for (const releasedOn of [null, new Date("2026-10-30T00:00:00Z"), new Date("2026-12-01T00:00:00Z")]) {
      const out = await buildReportPdf(input({ row: row({ releasedOn, report: { ...row().report as object, exitCriteria: criteria } }) }));
      expect(out.sections).toHaveLength(12);
      expect(out.unsupported.count).toBe(0);
    }
  });
});
