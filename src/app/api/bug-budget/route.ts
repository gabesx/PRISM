import { NextRequest } from "next/server";
import { getPerfConfig } from "@/lib/performance/config";
import { bbJson, paramsFromUrl, requireBugBudgetViewer } from "@/lib/performance/bugBudgetApi";
import { loadBugBudgetRows, typeGroupsOf } from "@/lib/performance/bugBudgetData";
import { MESSAGES, activeFilterCountOf, applyFilters, computeStats, extractFilterOptions, parseBugBudgetFilters, sortRows } from "@/lib/performance/bugBudgetDomain";

/** Dashboard data: filtered rows + stats + pagination + filter options (Momus: GET /api/bug-budget). */
export async function GET(req: NextRequest) {
  const gate = await requireBugBudgetViewer();
  if ("response" in gate) return gate.response;
  try {
    const cfg = await getPerfConfig();
    const groups = typeGroupsOf(cfg);
    const parsed = parseBugBudgetFilters(paramsFromUrl(req.nextUrl), groups);
    const nowIso = new Date().toISOString();
    const { rows: all, excludedDeleted } = await loadBugBudgetRows(cfg, { nowIso });
    const filtered = sortRows(applyFilters(all, parsed), parsed);
    const total = filtered.length;
    const start = (parsed.page - 1) * parsed.perPage;
    const from = total === 0 ? 0 : start + 1;
    return bbJson({
      success: true,
      stats: computeStats(filtered, nowIso, groups),
      issues: filtered.slice(start, start + parsed.perPage),
      pagination: { page: parsed.page, per_page: parsed.perPage, total, from, to: Math.min(parsed.page * parsed.perPage, total), last_page: Math.max(1, Math.ceil(total / parsed.perPage)) },
      per_page_capped: parsed.perPageCapped,
      notice: parsed.perPageCapped ? MESSAGES.M03 : null,
      jira_browse_base: cfg.jiraUrl ? `${cfg.jiraUrl.replace(/\/+$/, "")}/browse` : "",
      active_filter_count: activeFilterCountOf(parsed),
      database_total: all.length,
      excluded_deleted: excludedDeleted,
      filter_options: extractFilterOptions(all),
    });
  } catch (error) {
    console.error("Bug budget list failed:", error);
    return bbJson({ success: false, message: "Failed to load bug budget data" }, 500);
  }
}
