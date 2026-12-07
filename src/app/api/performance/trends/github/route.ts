import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { prisma } from "@/lib/db";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { isBotActor } from "@/lib/scm/firstReviewAt";
import {
  buildScmPersonRowsFromCounts,
  fetchScmPersonCounts,
  reviveScmPersonCounts,
  serializeScmPersonCounts,
  type Granularity,
} from "@/lib/performance/scmPersonTrends";
import { loadActorContext } from "@/lib/performance/actor";
import { parseDivisions } from "@/lib/performance/trendsScope";
import { CACHE_STORE_NAME, cached, privateCacheControl } from "@/lib/performance/cache";

// Parses PR metadata for reviewers, so it can pull a lot of PR rows on a miss.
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
  const excludeBots = q.get("exclude_bots") === "1" || q.get("exclude_bots") === "true";
  const divisions = parseDivisions(q.get("divisions"));

  try {
    const [{ cfg, jiraUsers, roster, visibleIds }, squadRoster] = await Promise.all([
      loadActorContext(user),
      prisma.squadRosterMember.findMany({
        select: { name: true, division: true, githubLogin: true, jiraAccountId: true },
      }),
    ]);

    // Person-level scope: map each *visible* person to their own GitHub login
    // (jira account id → roster github login). Honors the visibility assignment
    // (Settings → Visibility / Squad) and the optional department filter.
    // Unrestricted + no department filter → null = all GitHub activity.
    const loginByAccount = new Map<string, string>();
    for (const m of squadRoster) {
      if (m.jiraAccountId && m.githubLogin) loginByAccount.set(m.jiraAccountId, m.githubLogin.trim().toLowerCase());
    }
    const visibleSet = visibleIds === null ? null : new Set(visibleIds);
    let visibleLogins: Set<string> | null = null;
    if (visibleSet !== null || divisions !== null) {
      const allowed = jiraUsers.filter(
        (u) =>
          (visibleSet === null || visibleSet.has(u.id)) &&
          (divisions === null || divisions.has((roster.divisionOf.get(u.id) ?? "").toLowerCase()))
      );
      visibleLogins = new Set(
        allowed
          .map((u) => (u.jiraAccountId ? loginByAccount.get(u.jiraAccountId) : undefined))
          .filter((x): x is string => Boolean(x))
      );
    }

    const rosterForTrends = squadRoster
      .filter((m): m is typeof m & { githubLogin: string } => Boolean(m.githubLogin))
      .map((m) => ({ login: m.githubLogin.trim().toLowerCase(), name: m.name, division: m.division }));

    // No visibility scope in the key — a login's own activity counts never
    // change with who's viewing, only which of them a given actor may see, so
    // it's applied after the cache read instead (§5, same pattern as the Team
    // route). `excludeBots` stays out of the key too: it only drops rows from
    // the already-cached counts, client-request-cheap either way. New key name
    // (`github-person`, was `github`): the cached shape changed too, and a
    // fresh name means a `github`-prefixed entry from before this fix can
    // never be misread as the new one.
    const refresh = q.get("refresh") === "true";
    const logicalKey = `performance:trends:github-person:${startDate}:${endDate}:${granularity}`;
    const start = new Date(`${startDate}T00:00:00.000Z`);
    const end = new Date(`${endDate}T23:59:59.999Z`);

    const { value: serialized, refreshed, version } = await cached(
      logicalKey,
      cfg.cacheMinutesTeam,
      refresh,
      async () => serializeScmPersonCounts(await fetchScmPersonCounts(start, end, granularity))
    );

    const people = buildScmPersonRowsFromCounts({
      perLogin: reviveScmPersonCounts(serialized),
      start,
      end,
      granularity,
      roster: rosterForTrends,
      visibleLogins,
    });
    // Generic per-person table shape (key/name/sub/mapped/metrics).
    const rows = people
      .filter((p) => !excludeBots || !isBotActor({ login: p.login }))
      .map((p) => ({
        key: p.login,
        name: p.name,
        sub: p.division,
        mapped: p.mapped,
        metrics: {
          prs_merged: p.prs_merged,
          commits: p.commits,
          tasks_closed: p.tasks_closed,
          reviews: p.reviews,
          comments: p.comments,
        },
      }));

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
    console.error("GitHub person trends failed:", error);
    return NextResponse.json({ success: false, message: "Failed to load GitHub trends." }, { status: 500 });
  }
}
