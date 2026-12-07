import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { hitRateLimit } from "@/lib/rateLimit";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { todayStr } from "@/lib/performance/dates";
import { ISSUE_LIST_CAP, ISSUE_METRICS, NO_EPIC_KEY, resolveRange, selectIssues, type IssueMetric } from "@/lib/performance/testReportDefects";
import { loadBugRows } from "@/lib/performance/testReportDefectsLoad";
import { ISSUE_KEY, readReport } from "@/lib/performance/testReportSections";

const REQUESTS_PER_MINUTE = 60;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,19}$/;
const SEVERITY_MAX = 60;

/**
 * The issues behind one number in the report's by-epic or by-severity table: `?id=7&metric=open&epic=CSE-83` or
 * `&severity=Critical`. The scope (epics, types, dates) comes from the saved report, never from the browser, and the rule is the
 * one that produced the number, so the list has as many rows as the number that was clicked. At most 500 are returned.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const params = req.nextUrl.searchParams;
  const id = Number(params.get("id"));
  const metric = params.get("metric") ?? "";
  const epic = params.get("epic");
  const severity = params.get("severity");
  if (!Number.isSafeInteger(id) || id < 1) return NextResponse.json({ success: false, message: "id must be a report id." }, { status: 422 });
  if (!(ISSUE_METRICS as readonly string[]).includes(metric)) {
    return NextResponse.json({ success: false, message: `metric must be one of ${ISSUE_METRICS.join(", ")}.` }, { status: 422 });
  }
  if (epic !== null && epic !== NO_EPIC_KEY && !ISSUE_KEY.test(epic.toUpperCase())) {
    return NextResponse.json({ success: false, message: "epic must be a Jira key." }, { status: 422 });
  }
  if (severity !== null && (!severity.trim() || severity.length > SEVERITY_MAX)) {
    return NextResponse.json({ success: false, message: "severity is not valid." }, { status: 422 });
  }

  const budget = await hitRateLimit(`trc-issues:${user.id}`, REQUESTS_PER_MINUTE, 60);
  if (!budget.allowed) {
    return NextResponse.json(
      { success: false, message: "Too many requests. Please slow down." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } }
    );
  }

  const row = await prisma.testReport.findUnique({ where: { id }, select: { projectKey: true, report: true } });
  if (!row) return NextResponse.json({ success: false, message: "Report not found." }, { status: 404 });
  const { defects } = readReport(row.report);
  const epicKeys = defects.epics.map((e) => e.key);
  const projectKey = row.projectKey.trim().toUpperCase();
  if (epicKeys.length === 0 && !PROJECT_KEY.test(projectKey)) {
    return NextResponse.json({ success: false, message: "This report has no epics and no project key." }, { status: 422 });
  }

  const rows = await loadBugRows({ epicKeys, projectKey, types: defects.types });
  if (!rows.ok) return NextResponse.json({ success: false, message: rows.message }, { status: rows.status });
  const range = resolveRange(rows.bugs, defects.start, defects.end, todayStr());
  if (!range) return NextResponse.json({ success: false, message: "The report's date range is not valid." }, { status: 422 });

  const all = selectIssues(rows.bugs, range.end, {
    metric: metric as IssueMetric,
    epicKey: epic === null ? undefined : epic === NO_EPIC_KEY ? NO_EPIC_KEY : epic.toUpperCase(),
    severity: severity === null ? undefined : severity.trim(),
  });
  return NextResponse.json({ success: true, total: all.length, capped: all.length > ISSUE_LIST_CAP, issues: all.slice(0, ISSUE_LIST_CAP), asOf: range.end });
}
