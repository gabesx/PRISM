import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { hitRateLimit } from "@/lib/rateLimit";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { isValidDateStr } from "@/lib/performance/dates";
import { isAtlassianSiteUrl } from "@/lib/performance/atlassianUrl";
import { loadDefectData } from "@/lib/performance/testReportDefectsLoad";
import { DEFECT_TYPES, ISSUE_KEY, LIMITS, type DefectTypes } from "@/lib/performance/testReportSections";
import { getSetting } from "@/lib/settings";

const REQUESTS_PER_MINUTE = 20;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,19}$/;

/**
 * Bugs and defects for a Test Completion Report, in one of two scopes: the chosen epics (`epics=ABC-1,ABC-2`), or a whole
 * Jira project (`project_key`) when no epic is chosen. An item belongs to an epic when its own parent is that epic, or
 * (a defect sub-task under a story, task or test execution) when its parent's parent is.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const params = req.nextUrl.searchParams;
  const projectKey = (params.get("project_key") ?? "").trim().toUpperCase();
  const epicKeys = [...new Set((params.get("epics") ?? "").split(",").map((k) => k.trim().toUpperCase()).filter(Boolean))];
  const types = params.get("types") ?? "both";
  const start = params.get("start") ?? "";
  const end = params.get("end") ?? "";

  if (epicKeys.length > LIMITS.epicCount || epicKeys.some((k) => !ISSUE_KEY.test(k))) {
    return NextResponse.json({ success: false, message: `Pick up to ${LIMITS.epicCount} epics, by Jira key.` }, { status: 422 });
  }
  if (epicKeys.length === 0 && !PROJECT_KEY.test(projectKey)) {
    return NextResponse.json({ success: false, message: "Pick at least one epic, or save Scope with a project key." }, { status: 422 });
  }
  if (!(DEFECT_TYPES as readonly string[]).includes(types)) {
    return NextResponse.json({ success: false, message: "types must be both, bug or defect." }, { status: 422 });
  }
  if ((start && !isValidDateStr(start)) || (end && !isValidDateStr(end))) {
    return NextResponse.json({ success: false, message: "Dates must be real dates." }, { status: 422 });
  }
  if (start && end && end < start) {
    return NextResponse.json({ success: false, message: "The end date must be on or after the start date." }, { status: 422 });
  }

  const budget = await hitRateLimit(`trc-defects:${user.id}`, REQUESTS_PER_MINUTE, 60);
  if (!budget.allowed) {
    return NextResponse.json(
      { success: false, message: "Too many requests. Please slow down." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } }
    );
  }

  const result = await loadDefectData({ epicKeys, projectKey, types: types as DefectTypes, start, end });
  if (!result.ok) {
    return NextResponse.json({ success: false, message: result.message }, { status: result.status });
  }
  const site = String((await getSetting<string>("jira.url")) ?? "").trim().replace(/\/+$/, "");
  return NextResponse.json({ success: true, ...result.data, jiraBaseUrl: isAtlassianSiteUrl(site) ? new URL(site).origin : null });
}
