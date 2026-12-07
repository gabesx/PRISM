import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { authorInScope, scmScopeFor } from "@/lib/performance/scmScope";
import { buildEventsSummary, buildUserDetail } from "@/lib/performance/events";
import {
  commitAggregatesFromWindow,
  loadScmWindow,
  toEventsRow,
  windowRowInRange,
} from "@/lib/performance/scmWindow";
import { CACHE_STORE_NAME, privateCacheControl } from "@/lib/performance/cache";

// GitHub activity load can span a wide window on cache misses.
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewEngineeringSections(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q, { endDefaultsToToday: true });
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;
  const login = (q.get("login") ?? "").trim().toLowerCase() || null;
  const refresh = q.get("refresh") === "true";

  try {
    // Actor context is resolved up front (cheap); the visibility scope is
    // applied *after* the cache read below, not baked into the key — a
    // person's own SCM rows never change with who's viewing, only which of
    // them a given actor may see, so up to 30 differently-scoped actors now
    // share one cached read instead of each re-querying the same window (§5).
    // `login` stays out of the key for the same reason it always was: it only
    // picks which person's drill-down to compute from the cached dataset.
    const actorCtx = await loadActorContext(user);
    const { value: window, refreshed, version, start, end } = await loadScmWindow({
      startYmd: startDate,
      endYmd: endDate,
      ttlMinutes: actorCtx.cfg.cacheMinutesTeam,
      refresh,
    });

    // The shared window includes the previous period (dashboard deltas). Events
    // metrics are the requested day range only — `buildEventsSummary` counts
    // every row it is given, so previous-period rows must be dropped first.
    const activityRows = window.rows.filter((r) => windowRowInRange(r, start, end)).map(toEventsRow);

    const scope = scmScopeFor(window.allRoster, actorCtx.visibleIds, actorCtx.roster.memberIdOf);
    const roster = scope.members;
    const scopedActivityRows = activityRows.filter((r) => authorInScope(r.authorHandle, scope.logins));
    const scopedCommits = commitAggregatesFromWindow(window.commits, startDate, endDate, scope.logins);

    const detailLogin = login && authorInScope(login, scope.logins) ? login : null;
    const detail = detailLogin
      ? buildUserDetail({ rows: scopedActivityRows, commits: scopedCommits, login: detailLogin, end })
      : null;

    const cacheControl = privateCacheControl(actorCtx.cfg.cacheMinutesTeam);
    if (login) {
      return NextResponse.json(
        {
          success: true,
          detail,
          refreshed,
          cache: { store: CACHE_STORE_NAME, version },
        },
        { headers: { "Cache-Control": cacheControl } }
      );
    }

    const summary = buildEventsSummary({
      rows: scopedActivityRows,
      commits: scopedCommits,
      roster,
      start,
      end,
    });

    return NextResponse.json(
      {
        success: true,
        period: { start_date: startDate, end_date: endDate },
        sync: { at: window.syncedAt ? window.syncedAt.toISOString() : null },
        summary,
        detail,
        meta: {
          empty_reason: summary.length === 0 ? (window.syncedAt ? "no_activity" : "no_sync") : null,
          unmapped_count: summary.filter((p) => !p.mapped).length,
        },
        truncation: window.truncation,
        refreshed,
        cache: { store: CACHE_STORE_NAME, version },
      },
      { headers: { "Cache-Control": cacheControl } }
    );
  } catch (error) {
    console.error("Performance events failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load events data. Please try again." },
      { status: 500 }
    );
  }
}
