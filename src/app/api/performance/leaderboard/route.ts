import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission, resolveApiRole } from "@/lib/auth";
import { canViewLeaderboard } from "@/lib/nav";
import { todayStr } from "@/lib/performance/dates";
import { loadTeamRowsCached } from "@/lib/performance/team";
import { buildLeaderboard } from "@/lib/performance/leaderboard";
import { CACHE_STORE_NAME, privateCacheControl } from "@/lib/performance/cache";

export const maxDuration = 120;

// Phase 3 — Leaderboard / Quality. Admin + manager only; visibility scope still applies.
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  if (!canViewLeaderboard(user.role)) {
    return NextResponse.json(
      { success: false, message: "Leaderboard access requires an admin or manager role." },
      { status: 403 }
    );
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;
  const refresh = q.get("refresh") === "true";

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);

    // No visibility scope in the key — a person's own row never changes with
    // who's viewing, only whether a given actor may see it, so the scope is
    // applied after the cache read instead (§2.4 §5). No search/tribe/squad
    // filters on this route, so this shares the same cache entry as GET
    // /api/performance and /export whenever both are unfiltered.
    const { value: build, refreshed, version } = await loadTeamRowsCached(cfg, {
      startDate,
      endDate,
      candidates: jiraUsers,
      divisionOf: roster.divisionOf,
      refresh,
    });

    const rows =
      visibleIds === null ? build.rows : build.rows.filter((r) => visibleIds.includes(r.user_id));
    const board = buildLeaderboard({
      rows,
      cfg,
      divisionOf: roster.divisionOf,
    });

    return NextResponse.json({
      success: true,
      role: resolveApiRole(user),
      refreshed,
      period: {
        start_date: startDate,
        end_date: endDate ?? todayStr(),
      },
      bug_budget_per_squad: cfg.bugBudgetPerSquad,
      ...board,
      meta: {
        member_count: rows.length,
        empty: rows.length === 0,
      },
      cache: { store: CACHE_STORE_NAME, version },
      timestamp: new Date().toISOString(),
    }, { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesTeam) } });
  } catch (error) {
    console.error("Performance leaderboard failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load leaderboard. Please try again." },
      { status: 500 }
    );
  }
}
