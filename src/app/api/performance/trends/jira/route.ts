import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { parseYmdRange, previousWindowStart } from "@/lib/performance/dateRange";
import { loadIssuesCached } from "@/lib/performance/issues";
import {
  buildJiraPersonThroughput,
  rankJiraPersonTrendRows,
  serializeJiraPersonBuckets,
} from "@/lib/performance/jiraPersonTrends";
import { type Granularity } from "@/lib/performance/scmPersonTrends";
import { loadActorContext } from "@/lib/performance/actor";
import { parseDivisions } from "@/lib/performance/trendsScope";
import { CACHE_STORE_NAME, cached, privateCacheControl } from "@/lib/performance/cache";

export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  if (!canViewEngineeringSections(user.role)) {
    return NextResponse.json({ success: false, message: "You don't have access to trends." }, { status: 403 });
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q, { endDefaultsToToday: true });
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;
  const granularity: Granularity = q.get("granularity") === "month" ? "month" : "week";
  const divisions = parseDivisions(q.get("divisions"));

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);

    // Base visibility, then narrow by the optional department filter.
    let allowedIds: Set<number> | null = visibleIds === null ? null : new Set(visibleIds);
    if (divisions !== null) {
      const inDivisions = new Set(
        jiraUsers
          .filter((u) => divisions.has((roster.divisionOf.get(u.id) ?? "").toLowerCase()))
          .map((u) => u.id)
      );
      allowedIds =
        allowedIds === null ? inDivisions : new Set([...allowedIds].filter((id) => inDivisions.has(id)));
    }
    const visibleSet = allowedIds;

    const prevStart = previousWindowStart(startDate, endDate);

    // No visibility scope (or division filter) in the key — a person's own
    // throughput never changes with who's viewing, only which of them a given
    // actor may see, so it's applied after the cache read instead (§5, same
    // pattern as the Team route and the main Trends route).
    // `_v2`: the cached shape changed from ranked/named rows to raw per-person
    // buckets keyed by id, so a `_v1` entry must miss rather than be read as
    // the new shape (its rows have no `.id`/`.points`/`.tasks`).
    const refresh = q.get("refresh") === "true";
    const logicalKey = `performance:trends:jira-person_v2:${startDate}:${endDate}:${granularity}`;

    const { value: serialized, refreshed, version } = await cached(
      logicalKey,
      cfg.cacheMinutesTeam,
      refresh,
      async () => {
        const { issues } = (await loadIssuesCached(cfg, prevStart, endDate, refresh)).value;
        return serializeJiraPersonBuckets(
          buildJiraPersonThroughput({ cfg, issues, granularity, visibleIds: null })
        );
      }
    );

    const rows = rankJiraPersonTrendRows({
      serialized,
      nameOf: new Map(jiraUsers.map((u) => [u.id, u.name])),
      divisionOf: roster.divisionOf,
      visibleSet,
      startDate,
      endDate,
      prevStart,
      granularity,
    });

    return NextResponse.json(
      {
        success: true,
        granularity,
        period: { start_date: startDate, end_date: endDate },
        rows,
        refreshed,
        cache: { store: CACHE_STORE_NAME, version },
      },
      { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesTeam) } }
    );
  } catch (error) {
    console.error("Jira person trends failed:", error);
    return NextResponse.json({ success: false, message: "Failed to load Jira trends." }, { status: 500 });
  }
}
