import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission, resolveApiRole } from "@/lib/auth";
import { expectedPoints, todayStr, workingDays } from "@/lib/performance/dates";
import { loadIssuesCached } from "@/lib/performance/issues";
import { loadLeaveDatesByUserId } from "@/lib/performance/leave";
import { isSelfJiraUser } from "@/lib/performance/visibility";
import { applyInProgressResolutions, buildUserDetail } from "@/lib/performance/userDetail";
import { ADMIN_ONLY_ROW_KEYS } from "@/lib/performance/team";
import {
  CHANGELOG_ISSUE_CAP,
  getJiraCreds,
  resolveChangelogDurations,
} from "@/lib/performance/jira";
import { CACHE_STORE_NAME, cached } from "@/lib/performance/cache";

// Slow when the changelog flag is on (Jira fan-out inside the cached build).
export const maxDuration = 300;

const NOT_FOUND = { success: false, message: "No performance data found for this user." };
const PER_PAGE_MODES = ["50", "100", "200", "all"];

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const isAdmin = user.role === "admin";

  const { id } = await ctx.params;
  const jiraUserId = Number(id);
  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);
    const page = Math.max(1, Number(q.get("page")) || 1);
    const perPageMode = PER_PAGE_MODES.includes(q.get("per_page") ?? "")
      ? (q.get("per_page") as string)
      : String(cfg.userIssuesPerPage);
    const search = (q.get("search") ?? "").slice(0, 255).trim().toLowerCase();
    const refresh = q.get("refresh") === "true";

    const target = Number.isInteger(jiraUserId)
      ? jiraUsers.find((u) => u.id === jiraUserId)
      : undefined;

    // §2.4/§3.3 — missing, out-of-scope, and zero-throughput are all 404
    if (!target || (visibleIds !== null && !visibleIds.includes(target.id) && !(await isSelfJiraUser(user, target.id)))) {
      return NextResponse.json(NOT_FOUND, { status: 404 });
    }

    const logicalKey = `performance:user_detail:${user.id}:${target.id}:${startDate}:${endDate ?? ""}`;
    const { value: build, refreshed, version } = await cached(
      logicalKey,
      cfg.cacheMinutesUserDetail,
      refresh,
      async () => {
        const { issues, mode } = (await loadIssuesCached(cfg, startDate, endDate, refresh)).value;
        const resolvedEnd = endDate ?? todayStr();
        const leave = (await loadLeaveDatesByUserId([target.id])).get(target.id);
        const detail = buildUserDetail({
          cfg,
          jiraUser: target,
          allIssues: issues,
          workingDays: workingDays(startDate, resolvedEnd, cfg, leave),
          expectedPoints: expectedPoints(startDate, endDate, cfg, leave),
          leaveDates: leave ?? [],
          division: roster.divisionOf.get(target.id) ?? null,
          mode,
          startDate,
          endDate,
        });
        // §6.11 priority 2 — changelog walk when the flag is on (slow; cached)
        if (detail && cfg.useJiraChangelogInProgress) {
          const creds = await getJiraCreds();
          if (creds) {
            const items = detail.issues.slice(0, CHANGELOG_ISSUE_CAP).map((i) => ({
              issueKey: i.issue_key,
              createdIso: i.created_date ? `${i.created_date}T00:00:00Z` : null,
              fallbackSeconds: i.in_progress_duration_seconds,
            }));
            const resolved = await resolveChangelogDurations(creds, items, cfg);
            applyInProgressResolutions(detail, resolved);
          }
        }
        return detail;
      }
    );

    if (!build) return NextResponse.json(NOT_FOUND, { status: 404 });

    // search + pagination applied post-cache (§3.3)
    let issues = build.issues;
    if (search) {
      issues = issues.filter((i) =>
        [i.issue_key, i.summary, i.status, i.type]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(search)
      );
    }
    const total = issues.length;
    const perPage = perPageMode === "all" ? Math.max(total, 1) : Number(perPageMode);
    const lastPage = Math.max(1, Math.ceil(total / perPage));
    const currentPage = Math.min(page, lastPage);
    const pageIssues = issues.slice((currentPage - 1) * perPage, currentPage * perPage);

    // §2.3 — strip admin-only keys for non-admins, mirroring the Team route.
    const quality: Record<string, unknown> = { ...build.quality };
    if (!isAdmin) {
      for (const key of ADMIN_ONLY_ROW_KEYS) delete quality[key];
    }

    return NextResponse.json({
      success: true,
      role: resolveApiRole(user),
      show_admin_columns: isAdmin,
      refreshed,
      data: {
        user: build.user,
        throughput_scope: build.throughput_scope,
        metrics: build.metrics,
        quality,
        issues: pageIssues,
        pagination: {
          current_page: currentPage,
          per_page: perPageMode === "all" ? total : perPage,
          per_page_mode: perPageMode,
          total,
          last_page: lastPage,
          from: total === 0 ? null : (currentPage - 1) * perPage + 1,
          to: total === 0 ? null : Math.min(currentPage * perPage, total),
        },
      },
      cache: { store: CACHE_STORE_NAME, version },
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error("User performance detail failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load performance data. Please try again." },
      { status: 500 }
    );
  }
}
