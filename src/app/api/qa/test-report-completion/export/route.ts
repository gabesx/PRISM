import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { hitRateLimit } from "@/lib/rateLimit";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { csvAttachment } from "@/lib/performance/csv";
import { rowsToCsv } from "@/lib/performance/csvText";
import { todayStr } from "@/lib/performance/dates";
import { fromSearchParams } from "@/lib/performance/testReportListParams";
import { prisma } from "@/lib/db";
import { RELEASE_STATE_LABELS, releaseVersion } from "@/lib/performance/testReportListParams";
import { reportToCsv } from "@/lib/performance/testReportCsv";
import { queryReportsForExport } from "@/lib/performance/testReportQuery";

const REQUESTS_PER_MINUTE = 10;
const ID_CAP = 500;

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "report";

/**
 * Two CSVs. `?id=7` is that one report in full, section by section (the download icon on a row). Otherwise it is the
 * report index: the current filters and sort, or only the chosen rows (`ids=1,2,3`), with the table's columns.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const budget = await hitRateLimit(`trc-export:${user.id}`, REQUESTS_PER_MINUTE, 60);
  if (!budget.allowed) {
    return NextResponse.json(
      { success: false, message: "Too many exports. Please wait a moment." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } }
    );
  }

  const single = req.nextUrl.searchParams.get("id");
  if (single !== null) {
    const id = Number(single);
    if (!Number.isSafeInteger(id) || id < 1) {
      return NextResponse.json({ success: false, message: "id must be a report id." }, { status: 422 });
    }
    const found = await prisma.testReport.findUnique({ where: { id } });
    if (!found) return NextResponse.json({ success: false, message: "Report not found." }, { status: 404 });
    return csvAttachment(`test-completion-report-${slug(`${found.projectKey} ${found.release}`)}-${todayStr()}.csv`, reportToCsv(found));
  }

  const rawIds = req.nextUrl.searchParams.get("ids");
  let ids: number[] | undefined;
  if (rawIds) {
    ids = rawIds.split(",").map((part) => Number(part));
    if (ids.length > ID_CAP || ids.some((id) => !Number.isSafeInteger(id) || id < 1)) {
      return NextResponse.json({ success: false, message: `ids must be up to ${ID_CAP} report ids.` }, { status: 422 });
    }
  }

  const { rows, capped } = await queryReportsForExport(fromSearchParams(req.nextUrl.searchParams), ids);
  const body = rowsToCsv([
    ["Report title", "Project", "Squad", "Release", "Year", "Status", "Release status", "Release date", "Last updated"],
    ...rows.map((r) => [r.release, r.projectKey, r.squad, releaseVersion(r.release), r.year, r.status, RELEASE_STATE_LABELS[r.releaseState], r.releasedOn, r.updatedAt.slice(0, 10)]),
  ]);
  const response = csvAttachment(`test-completion-reports-${todayStr()}.csv`, body);
  if (capped) response.headers.set("X-Export-Capped", "true");
  return response;
}
