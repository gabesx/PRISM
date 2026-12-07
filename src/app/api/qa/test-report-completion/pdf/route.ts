import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { hitRateLimit } from "@/lib/rateLimit";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { APP_TIMEZONE, todayStr } from "@/lib/performance/dates";
import { loadPdfBrand } from "@/lib/performance/pdf/brand";
import { buildReportPdf, type PdfDefects } from "@/lib/performance/pdf/reportPdf";
import { loadDefectData } from "@/lib/performance/testReportDefectsLoad";
import { readReport } from "@/lib/performance/testReportSections";

export const maxDuration = 60;

const REQUESTS_PER_MINUTE = 6;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,19}$/;

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "report";

/**
 * One report as a PDF: `?id=7` (downloads) or `?id=7&inline=1` (shows in the browser tab, for the preview). It is built from the report as saved right now. The Jira defect counts in section 7 are read
 * live at this moment (and the PDF says so); if Jira data cannot be read the PDF still downloads and says that instead.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const id = Number(req.nextUrl.searchParams.get("id"));
  if (!Number.isSafeInteger(id) || id < 1) {
    return NextResponse.json({ success: false, message: "id must be a report id." }, { status: 422 });
  }
  const budget = await hitRateLimit(`trc-pdf:${user.id}`, REQUESTS_PER_MINUTE, 60);
  if (!budget.allowed) {
    return NextResponse.json(
      { success: false, message: "Too many PDF downloads. Please wait a moment." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } }
    );
  }

  const row = await prisma.testReport.findUnique({ where: { id } });
  if (!row) return NextResponse.json({ success: false, message: "Report not found." }, { status: 404 });

  const report = readReport(row.report);
  const epicKeys = report.defects.epics.map((e) => e.key);
  const projectKey = row.projectKey.trim().toUpperCase();
  let defects: PdfDefects;
  if (epicKeys.length === 0 && !PROJECT_KEY.test(projectKey)) {
    defects = { state: "unavailable", reason: "This report has no epics and no project key, so there is nothing to count." };
  } else {
    try {
      const result = await loadDefectData({ epicKeys, projectKey, types: report.defects.types, start: report.defects.start, end: report.defects.end });
      defects = result.ok ? { state: "ok", data: result.data, fetchedAt: new Date() } : { state: "error", message: result.message, at: new Date() };
    } catch (error) {
      console.error("[trc-pdf] defect metrics failed:", error);
      defects = { state: "error", message: "The Jira data could not be read.", at: new Date() };
    }
  }

  let result;
  try {
    result = await buildReportPdf({ row, brand: await loadPdfBrand(), defects, generatedAt: new Date(), timeZone: APP_TIMEZONE });
  } catch (error) {
    console.error("[trc-pdf] build failed:", error);
    return NextResponse.json({ success: false, message: "The PDF could not be generated." }, { status: 500 });
  }

  const notes: string[] = [];
  if (result.unsupported.count > 0) {
    notes.push(`${result.unsupported.count} character${result.unsupported.count === 1 ? "" : "s"} could not be drawn with the PDF fonts and appear as U+XXXX codes (${result.unsupported.description}).`);
  }
  if (defects.state === "error") notes.push("The Jira defect counts could not be retrieved, so section 7 says so instead of showing them.");

  const disposition = req.nextUrl.searchParams.get("inline") === "1" ? "inline" : "attachment";
  const headers: Record<string, string> = {
    "Content-Type": "application/pdf",
    "Content-Disposition": `${disposition}; filename="test-completion-report-${slug(`${row.projectKey} ${row.release}`)}-${todayStr()}.pdf"`,
    "Cache-Control": "no-store",
    "X-Pdf-Pages": String(result.pageCount),
    "X-Pdf-Defects": defects.state,
  };
  // Header values must be plain ASCII.
  if (notes.length > 0) headers["X-Download-Notice"] = notes.join(" ").replace(/[^\x20-\x7E]/g, "?");
  return new NextResponse(Buffer.from(result.bytes), { status: 200, headers });
}
