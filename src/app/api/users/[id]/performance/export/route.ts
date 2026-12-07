import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { expectedPoints, todayStr, workingDays } from "@/lib/performance/dates";
import { loadIssuesCached } from "@/lib/performance/issues";
import { loadLeaveDatesByUserId } from "@/lib/performance/leave";
import { applyInProgressResolutions, buildUserDetail } from "@/lib/performance/userDetail";
import {
  CHANGELOG_ISSUE_CAP,
  getJiraCreds,
  resolveChangelogDurations,
} from "@/lib/performance/jira";
import { cached } from "@/lib/performance/cache";
import { csvAttachment, toCsv } from "@/lib/performance/csv";

export const maxDuration = 300;

const NOT_FOUND = { success: false, message: "No performance data found for this user." };

// Issue columns for CSV — skip nested status_log.
const ISSUE_COLUMNS = [
  "issue_key",
  "summary",
  "type",
  "status",
  "workflow",
  "classification",
  "story_point",
  "estimated_story_point",
  "effective_story_point",
  "sprint",
  "sprint_count",
  "created_date",
  "updated_date",
  "actual_start",
  "actual_end",
  "resolution_date",
  "duration",
  "in_progress_duration",
  "assignee",
  "engineer",
  "tester",
  "owner",
] as const;

// Phase 4 — per-user issue CSV. Same scope/search as the detail route; all matching issues.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const { id } = await ctx.params;
  const jiraUserId = Number(id);
  const q = req.nextUrl.searchParams;
  const format = (q.get("format") ?? "csv").toLowerCase();
  if (format !== "csv") {
    return NextResponse.json({ success: false, message: "`format` must be csv." }, { status: 422 });
  }

  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);
    const search = (q.get("search") ?? "").slice(0, 255).trim().toLowerCase();
    const refresh = q.get("refresh") === "true";

    const target = Number.isInteger(jiraUserId)
      ? jiraUsers.find((u) => u.id === jiraUserId)
      : undefined;

    if (!target || (visibleIds !== null && !visibleIds.includes(target.id))) {
      return NextResponse.json(NOT_FOUND, { status: 404 });
    }

    const logicalKey = `performance:user_detail:${user.id}:${target.id}:${startDate}:${endDate ?? ""}`;
    const { value: build } = await cached(logicalKey, cfg.cacheMinutesUserDetail, refresh, async () => {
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
    });

    if (!build) return NextResponse.json(NOT_FOUND, { status: 404 });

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

    const headers = [...ISSUE_COLUMNS];
    const rows = issues.map((i) => {
      const copy: Record<string, unknown> = {};
      for (const h of headers) copy[h] = i[h];
      return copy;
    });

    const safeName = target.name.replace(/[^\w.-]+/g, "_").slice(0, 40);
    const endLabel = endDate ?? "open";
    const filename = `performance-${safeName}_${startDate}_${endLabel}.csv`;
    return csvAttachment(filename, toCsv(headers, rows));
  } catch (error) {
    console.error("Performance user export failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to export issues. Please try again." },
      { status: 500 }
    );
  }
}
