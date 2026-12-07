import { NextRequest, NextResponse } from "next/server";
import { getPerfConfig } from "@/lib/performance/config";
import { paramsFromUrl, requireBugBudgetViewer } from "@/lib/performance/bugBudgetApi";
import { loadBugBudgetRows, loadSummaryConfig, typeGroupsOf } from "@/lib/performance/bugBudgetData";
import { applyFilters, buildBugBudgetCsv, csvExportFilename, parseBugBudgetFilters, sortRows } from "@/lib/performance/bugBudgetDomain";

/** CSV of the FULL filtered set (not one page), with the computed Bug Cost; the same rows the dashboard shows (Momus: GET /api/bug-budget/export/csv). */
export async function GET(req: NextRequest) {
  const gate = await requireBugBudgetViewer();
  if ("response" in gate) return gate.response;
  try {
    const cfg = await getPerfConfig();
    const parsed = parseBugBudgetFilters(paramsFromUrl(req.nextUrl), typeGroupsOf(cfg));
    const [{ rows }, config] = await Promise.all([loadBugBudgetRows(cfg), loadSummaryConfig()]);
    const csv = buildBugBudgetCsv(sortRows(applyFilters(rows, parsed), parsed), config.multipliers);
    return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${csvExportFilename()}"`, "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Bug budget CSV export failed:", error);
    return NextResponse.json({ success: false, message: "Failed to export" }, { status: 500 });
  }
}
