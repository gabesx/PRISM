import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewLeaderboard } from "@/lib/nav";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { localDateStr, todayStr } from "@/lib/performance/dates";
import { isQaUser, loadIssuesCached } from "@/lib/performance/issues";
import { applyHealthFilter, filterTeamCandidates, loadTeamRowsCached, parseTeamFilters, TEAM_HEALTH_FILTERS } from "@/lib/performance/team";
import { aggregateTrendline, buildPeopleTrendline, type PersonTrendInput } from "@/lib/performance/peopleTrendlineData";
import { pickGranularity } from "@/lib/performance/peopleTrendline";
import { loadTeamConfluence, loadTeamConfluenceBuckets, loadTeamGithub } from "@/lib/performance/teamExtras";
import { mergedPrsByLoginBucket } from "@/lib/performance/githubPrCounts";
import { bucketStart } from "@/lib/performance/scmPersonTrends";
import { privateCacheControl } from "@/lib/performance/cache";
import { getSetting } from "@/lib/settings";

// Live-JQL mode queries Jira for the whole period on cache misses.
export const maxDuration = 120;

/**
 * Completed points / tasks per person per week or month for the people Team breakdown lists. Admin and manager only (the same roles as
 * the leaderboard), enforced here and not only in the UI. Takes the same filters as `/api/performance` (start_date, end_date, tribe,
 * squad, search, health) and returns EVERY person that matches them, not one page, so the chart never silently drops someone.
 * Built on the Team route's own rows (`loadTeamRowsCached`), issue set and credit rule, so the figures reconcile with the table.
 */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || !canViewLeaderboard(user.role)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;
  const refresh = q.get("refresh") === "true";
  const healthRaw = q.get("health");
  // The health filter is admin-only on the Team route; managers never have one.
  const health = user.role === "admin" && healthRaw && TEAM_HEALTH_FILTERS.includes(healthRaw) ? healthRaw : null;
  // `group=squad|tribe` = the Squads / Tribes view (anything else = people). Like the table's rollups, a group view ignores the health filter.
  const groupRaw = q.get("group");
  const group: "people" | "squad" | "tribe" = groupRaw === "squad" || groupRaw === "tribe" ? groupRaw : "people";

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);
    const filters = parseTeamFilters(q);
    const candidates = filterTeamCandidates(jiraUsers, filters);
    const { value: build } = await loadTeamRowsCached(cfg, { startDate, endDate, ...filters, candidates, divisionOf: roster.divisionOf, refresh });
    const visibleRows = visibleIds === null ? build.rows : build.rows.filter((r) => visibleIds.includes(r.user_id));
    const rows = group === "people" ? applyHealthFilter(visibleRows, health) : visibleRows;

    const resolvedEnd = endDate ?? todayStr();
    const unit = pickGranularity(startDate, resolvedEnd);
    const { value: issueSet } = await loadIssuesCached(cfg, startDate, endDate, false);
    const userById = new Map(jiraUsers.map((u) => [u.id, u]));
    const toYmd = (iso: string | null | undefined) => {
      const t = iso ? Date.parse(iso) : NaN;
      return Number.isNaN(t) ? null : localDateStr(new Date(t));
    };
    const jiraThrough = toYmd((await getSetting<string>("performance.last_sync_at")) || null);

    // Confluence and GitHub: the same loaders the Team breakdown uses (teamExtras.ts), so a table column and its trendline read the same data.
    // A source that is off or unreadable is left out of the response instead of being shown as zeros.
    const confluence = await loadTeamConfluence(cfg, startDate, resolvedEnd, refresh, endDate);
    let confluenceBuckets = null;
    if (confluence.enabled && !confluence.warning) {
      try {
        confluenceBuckets = await loadTeamConfluenceBuckets(cfg, startDate, resolvedEnd, unit, refresh);
      } catch (err) {
        console.warn("People trendline: Confluence buckets failed:", err);
      }
    }
    const confluenceThrough = confluenceBuckets ? toYmd((await getSetting<string>("confluence.last_sync_at")) || null) : null;
    const github = await loadTeamGithub(cfg, startDate, resolvedEnd, refresh);
    const githubBuckets = github.window ? mergedPrsByLoginBucket(github.window.rows, github.window.start, github.window.end, (iso) => bucketStart(new Date(iso), unit)) : null;

    const people: PersonTrendInput[] = rows
      .map((r) => {
        const ju = userById.get(r.user_id);
        const login = (roster.githubLoginOf.get(r.user_id) ?? "").trim().toLowerCase();
        const account = ju?.jiraAccountId ?? null;
        return {
          user_id: r.user_id,
          name: r.name,
          role: r.role,
          tribe: r.tribe,
          squad: r.squad,
          isQa: isQaUser(r.role, ju?.role ?? null, cfg),
          jiraAccountId: account,
          githubLogin: login || null,
          // The same figures the table shows for these columns (Confluence and GitHub are attached to the table rows the same way).
          table: {
            completed_points: r.completed_point,
            completed_tasks: r.completed_task,
            assigned_points: r.total_point,
            assigned_tasks: r.total_task,
            defects: r.defect_count ?? 0,
            bugs: r.bug_count ?? 0,
            ...(confluenceBuckets ? { confluence_created: account ? (confluence.counts.get(account)?.created ?? 0) : 0, confluence_updated: account ? (confluence.counts.get(account)?.updated ?? 0) : 0 } : {}),
            ...(githubBuckets ? { github_prs: login ? (github.counts.get(login) ?? 0) : 0 } : {}),
          },
        };
      })
      .sort((a, b) => (b.table.completed_points ?? 0) - (a.table.completed_points ?? 0) || a.name.localeCompare(b.name));

    const perPerson = buildPeopleTrendline({
      cfg,
      issues: issueSet.issues,
      start: startDate,
      end: resolvedEnd,
      today: todayStr(),
      people,
      sources: {
        jira: { through: jiraThrough },
        confluence: { through: confluenceThrough, byAccount: confluenceBuckets },
        github: {
          through: toYmd(github.window?.syncedAt?.toISOString()),
          // The Team table reads the same row-capped window, so its GitHub figure drops the oldest rows too; those weeks are unknown, not zero.
          from: github.window?.truncation?.truncated ? (github.window.truncation.oldest_retained?.slice(0, 10) ?? null) : null,
          byLogin: githubBuckets,
        },
      },
    });
    const trend = group === "people" ? perPerson : aggregateTrendline(perPerson, group);

    return NextResponse.json(
      {
        success: true,
        period: { start_date: startDate, end_date: resolvedEnd },
        synced_through: jiraThrough,
        ...trend,
        group,
        meta: { people: trend.people.length },
      },
      { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesTeam) } }
    );
  } catch (error) {
    console.error("People trendline failed:", error);
    return NextResponse.json({ success: false, message: "Failed to load the people trendline." }, { status: 500 });
  }
}
