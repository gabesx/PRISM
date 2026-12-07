import { NextResponse } from "next/server";
import type { User } from "@prisma/client";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import type { BugBudgetFilterParams } from "./bugBudgetDomain";

/** Everyone who may use the Performance app may read the Bug Budget (Momus: view_analytics). */
export async function requireBugBudgetViewer(): Promise<{ user: User } | { response: NextResponse }> {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) return { response: NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 }) };
  return { user };
}

export const bbJson = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export function paramsFromUrl(url: URL): BugBudgetFilterParams {
  const sp = url.searchParams;
  const get = (k: string) => sp.get(k) ?? undefined;
  return {
    project: get("project"), status: get("status"), reporter: get("reporter"), year: get("year"), quarter: get("quarter"), issue_type: get("issue_type"),
    status_category: get("status_category") as BugBudgetFilterParams["status_category"], not_done: get("not_done"),
    issue_type_group: get("issue_type_group") as BugBudgetFilterParams["issue_type_group"], assignee: get("assignee"),
    ac_related: get("ac_related") as BugBudgetFilterParams["ac_related"], date_from: get("date_from"), date_to: get("date_to"), age_min: get("age_min"),
    age_max: get("age_max"), open_critical_major: get("open_critical_major"), show_all: get("show_all"), include_all_projects: get("include_all_projects"),
    sort: get("sort"), direction: get("direction") as BugBudgetFilterParams["direction"], per_page: get("per_page"), page: get("page"), q: get("q"),
  };
}

/** Summary year: "all" / empty -> null; otherwise an integer 2020..2030 (Momus's rule), else an error message. */
export function parseSummaryYear(v: string | null): number | null | { error: string } {
  if (!v || v === "all") return null;
  const y = Number(v);
  return Number.isInteger(y) && y >= 2020 && y <= 2030 ? y : { error: "year must be between 2020 and 2030" };
}
