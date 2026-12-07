import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange, previousWindowStart } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission, resolveApiRole } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { syncAgeLabel, todayStr } from "@/lib/performance/dates";
import { isQaUser, issueMatchesUser, loadIssuesCached } from "@/lib/performance/issues";
import {
  aggregateTrendEvents,
  extractTrendEvents,
  type Granularity,
  type QualityEvent,
  type ThroughputEvent,
} from "@/lib/performance/trends";
import {
  buildJiraPersonThroughput,
  rankJiraPersonTrendRows,
  serializeJiraPersonBuckets,
} from "@/lib/performance/jiraPersonTrends";
import { parseDivisions } from "@/lib/performance/trendsScope";
import { CACHE_STORE_NAME, privateCacheControl } from "@/lib/performance/cache";
import { getSetting } from "@/lib/settings";

// Live-JQL mode queries Jira for the whole period on cache misses.
export const maxDuration = 120;

// Trends over time. Gated to engineering leads; the per-user visibility scope
// restricts the data to the people assigned to them. Team trend by default;
// per-person with `jira_user_id`.
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  // Engineering leads (admin/manager/supervisor) may view trends; the visibility
  // scope below restricts non-admins to the people assigned to them.
  if (!canViewEngineeringSections(user.role)) {
    return NextResponse.json(
      { success: false, message: "You don't have access to performance trends." },
      { status: 403 }
    );
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;
  const granularity: Granularity = q.get("granularity") === "week" ? "week" : "month";
  const userIdRaw = q.get("jira_user_id");
  const targetId = userIdRaw != null && userIdRaw !== "" ? Number(userIdRaw) : null;
  const divisions = parseDivisions(q.get("divisions"));

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);
    let visibleUsers =
      visibleIds === null ? jiraUsers : jiraUsers.filter((u) => visibleIds.includes(u.id));
    // Optional department filter (only meaningful for the team scope below).
    if (divisions !== null) {
      visibleUsers = visibleUsers.filter((u) =>
        divisions.has((roster.divisionOf.get(u.id) ?? "").toLowerCase())
      );
    }

    // Attribution predicates, over trend *events* (a lighter shape than the
    // full NormIssue — see extractTrendEvents): throughput by assignee/tester,
    // quality by reporter.
    let creditsThroughput: (e: ThroughputEvent) => boolean;
    let creditsQuality: (e: QualityEvent) => boolean;
    let scope: "team" | "user" = "team";
    let userMeta: { id: number; name: string } | undefined;

    if (targetId != null) {
      const target = Number.isInteger(targetId) ? jiraUsers.find((u) => u.id === targetId) : undefined;
      // out-of-scope / missing → 404, same as the detail route (no enumeration)
      if (!target || (visibleIds !== null && !visibleIds.includes(target.id))) {
        return NextResponse.json({ success: false, message: "No performance data found for this user." }, { status: 404 });
      }
      const isQa = isQaUser(roster.divisionOf.get(target.id) ?? target.role, target.role, cfg);
      const name = target.name.toLowerCase();
      creditsThroughput = (e) => issueMatchesUser(e, target.id, isQa);
      creditsQuality = (e) => e.reporterName != null && e.reporterName.toLowerCase() === name;
      scope = "user";
      userMeta = { id: target.id, name: target.name };
    } else {
      const ids = new Set(visibleUsers.map((u) => u.id));
      const names = new Set(visibleUsers.map((u) => u.name.toLowerCase()));
      creditsThroughput = (e) =>
        (e.assigneeId != null && ids.has(e.assigneeId)) || (e.testerId != null && ids.has(e.testerId));
      creditsQuality = (e) => e.reporterName != null && names.has(e.reporterName.toLowerCase());
    }

    const resolvedEnd = endDate ?? todayStr();
    const refresh = q.get("refresh") === "true";
    const prevStart = previousWindowStart(startDate, resolvedEnd);
    // One issues_raw window covering the previous period + current — shared with
    // `/trends/jira`. Chart events are then filtered to [start, end]; the
    // per-person Jira table uses the same in-memory set (previous-period
    // comparison) so this request does not load overlapping issue windows.
    const loaded = await loadIssuesCached(cfg, prevStart, resolvedEnd, refresh);
    const events = extractTrendEvents({
      cfg,
      issues: loaded.value.issues,
      start: startDate,
      end: resolvedEnd,
    });

    let jiraAllowedIds: Set<number> | null = visibleIds === null ? null : new Set(visibleIds);
    if (divisions !== null) {
      const inDivisions = new Set(
        jiraUsers
          .filter((u) => divisions.has((roster.divisionOf.get(u.id) ?? "").toLowerCase()))
          .map((u) => u.id)
      );
      jiraAllowedIds =
        jiraAllowedIds === null ? inDivisions : new Set([...jiraAllowedIds].filter((id) => inDivisions.has(id)));
    }
    const bucketGranularity = granularity === "week" ? ("week" as const) : ("month" as const);
    const jiraPeople = rankJiraPersonTrendRows({
      serialized: serializeJiraPersonBuckets(
        buildJiraPersonThroughput({
          cfg,
          issues: loaded.value.issues,
          granularity: bucketGranularity,
          visibleIds: null,
        })
      ),
      nameOf: new Map(jiraUsers.map((u) => [u.id, u.name])),
      divisionOf: roster.divisionOf,
      visibleSet: jiraAllowedIds,
      startDate,
      endDate: resolvedEnd,
      prevStart,
      granularity: bucketGranularity,
    });

    const value = aggregateTrendEvents({
      events,
      start: startDate,
      end: resolvedEnd,
      granularity,
      creditsThroughput,
      creditsQuality,
    });

    // Base URL so the drill-down list can link each item back to Jira.
    const jiraUrl = String((await getSetting<string>("jira.url")) ?? "").replace(/\/+$/, "");
    const lastSyncAt = (await getSetting<string>("performance.last_sync_at")) || null;

    return NextResponse.json({
      success: true,
      role: resolveApiRole(user),
      refreshed: loaded.refreshed,
      granularity,
      scope,
      user: userMeta,
      period: { start_date: startDate, end_date: resolvedEnd },
      sync: { at: lastSyncAt, label: syncAgeLabel(lastSyncAt) },
      buckets: value.buckets,
      breakdown: value.breakdown,
      quality_items: value.quality_items,
      jira_base_url: jiraUrl || null,
      quality_meta: { defect_types: cfg.defectIssueTypeNames, bug_types: cfg.bugIssueTypeNames },
      jira_people: jiraPeople,
      cache: { store: CACHE_STORE_NAME, version: loaded.version },
      timestamp: new Date().toISOString(),
    }, { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesTeam) } });
  } catch (error) {
    console.error("Performance trends failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load performance data. Please try again." },
      { status: 500 }
    );
  }
}
