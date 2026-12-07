import { NextRequest } from "next/server";
import { getPerfConfig } from "@/lib/performance/config";
import { bbJson, parseSummaryYear, requireBugBudgetViewer } from "@/lib/performance/bugBudgetApi";
import { loadBugBudgetRows, loadSummaryConfig, typeGroupsOf } from "@/lib/performance/bugBudgetData";
import { buildOpenBugSummary } from "@/lib/performance/bugBudgetDomain";

/** Open Bug Summary: budget status by Jira project (Momus: GET /api/bug-budget/open-bug-summary). Confirmed-deleted issues are excluded. */
export async function GET(req: NextRequest) {
  const gate = await requireBugBudgetViewer();
  if ("response" in gate) return gate.response;
  const year = parseSummaryYear(req.nextUrl.searchParams.get("year"));
  if (year !== null && typeof year === "object") return bbJson({ success: false, message: year.error }, 422);
  const excludeStatuses = req.nextUrl.searchParams.getAll("exclude_status").flatMap((v) => v.split(",")).map((v) => v.trim()).filter(Boolean);
  try {
    const cfg = await getPerfConfig();
    const groups = typeGroupsOf(cfg);
    const [{ rows, excludedDeleted }, config] = await Promise.all([loadBugBudgetRows(cfg, { year }), loadSummaryConfig()]);
    const projects = buildOpenBugSummary(rows, [...new Set(rows.map((r) => r.project))].sort(), config, groups, year, excludeStatuses);
    return bbJson({ success: true, projects, year: year ?? "all", excluded_deleted: excludedDeleted });
  } catch (error) {
    console.error("Bug budget open bug summary failed:", error);
    return bbJson({ success: false, message: "Failed to build open bug summary" }, 500);
  }
}
