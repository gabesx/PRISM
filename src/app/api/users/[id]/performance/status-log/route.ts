import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission, resolveApiRole } from "@/lib/auth";
import {
  expectedPoints,
  formatDuration,
  todayStr,
  workingDays,
} from "@/lib/performance/dates";
import { loadIssuesCached } from "@/lib/performance/issues";
import { loadLeaveDatesByUserId } from "@/lib/performance/leave";
import { buildUserDetail } from "@/lib/performance/userDetail";
import {
  CHANGELOG_ISSUE_CAP,
  getJiraCreds,
  resolveChangelogDurations,
} from "@/lib/performance/jira";
import { CACHE_STORE_NAME, cached } from "@/lib/performance/cache";

// Changelog walks fan out to Jira (up to 100 issues) — long budget.
export const maxDuration = 300;

// PRD §3.5 — per-issue time-in-status detail. Forces changelog-based
// resolution when Jira credentials are configured; otherwise serves the
// stored durations.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const { id } = await ctx.params;
  const jiraUserId = Number(id);
  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);
    const target = Number.isInteger(jiraUserId)
      ? jiraUsers.find((u) => u.id === jiraUserId)
      : undefined;
    if (!target || (visibleIds !== null && !visibleIds.includes(target.id))) {
      return NextResponse.json(
        { success: false, message: "No performance data found for this user." },
        { status: 404 }
      );
    }

    const logicalKey = `performance:user_detail:${user.id}:${target.id}:${startDate}:${endDate ?? ""}:status_log`;
    const refresh = q.get("refresh") === "true";
    const { value, refreshed, version } = await cached(logicalKey, cfg.cacheMinutesUserDetail, refresh, async () => {
      const { issues, mode } = (await loadIssuesCached(cfg, startDate, endDate, refresh)).value;
      const leave = (await loadLeaveDatesByUserId([target.id])).get(target.id);
      const build = buildUserDetail({
        cfg,
        jiraUser: target,
        allIssues: issues,
        workingDays: workingDays(startDate, endDate ?? todayStr(), cfg, leave),
        expectedPoints: expectedPoints(startDate, endDate, cfg, leave),
        leaveDates: leave ?? [],
        division: roster.divisionOf.get(target.id) ?? null,
        mode,
        startDate,
        endDate,
      });
      const detailIssues = (build?.issues ?? []).slice(0, CHANGELOG_ISSUE_CAP);
      const out: Record<string, unknown> = {};

      const creds = await getJiraCreds();
      if (creds) {
        // changelog walk (§6.11 priority 2) — always forced on this endpoint
        const resolved = await resolveChangelogDurations(
          creds,
          detailIssues.map((i) => ({
            issueKey: i.issue_key,
            createdIso: i.created_date ? `${i.created_date}T00:00:00Z` : null,
            fallbackSeconds: i.in_progress_duration_seconds,
          })),
          cfg
        );
        for (const issue of detailIssues) {
          const r = resolved.get(issue.issue_key);
          const seconds = r?.inProgressSeconds ?? issue.in_progress_duration_seconds;
          out[issue.issue_key] = {
            in_progress_duration_seconds: seconds,
            in_progress_duration: formatDuration(seconds),
            status_log: r?.statusLog ?? [],
          };
        }
      } else {
        for (const issue of detailIssues) {
          out[issue.issue_key] = {
            in_progress_duration_seconds: issue.in_progress_duration_seconds,
            in_progress_duration: issue.in_progress_duration,
            status_log: issue.status_log,
          };
        }
      }
      return out;
    });

    return NextResponse.json({
      success: true,
      role: resolveApiRole(user),
      refreshed,
      data: { issues: value },
      cache: { store: CACHE_STORE_NAME, version },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("Status log failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load performance data. Please try again." },
      { status: 500 }
    );
  }
}
