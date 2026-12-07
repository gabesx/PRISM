import { NextRequest, NextResponse } from "next/server";
import { parseYmdRange } from "@/lib/performance/dateRange";
import { loadActorContext } from "@/lib/performance/actor";
import { getCurrentUser, hasPermission, resolveApiRole } from "@/lib/auth";
import {
  defaultStartDate,
  expectedPoints,
  quarterStartFor,
  todayStr,
  workingDays,
} from "@/lib/performance/dates";
import { visibilityLabel } from "@/lib/performance/visibility";
import {
  ADMIN_ONLY_ROLLUP_KEYS,
  ADMIN_ONLY_ROW_KEYS,
  RollupRow,
  attentionSummary,
  estimationBreakdown,
  loadTeamRowsCached,
  applyHealthFilter,
  filterTeamCandidates,
  parseTeamFilters,
  TEAM_HEALTH_FILTERS,
  rollupBy,
  isAdminTeamSortKey,
  isTeamSortKey,
  sortRows,
  summarize,
} from "@/lib/performance/team";
import { CACHE_STORE_NAME, privateCacheControl } from "@/lib/performance/cache";
import { loadTeamConfluence, loadTeamGithub } from "@/lib/performance/teamExtras";
import { getSetting } from "@/lib/settings";
import { syncAgeLabel } from "@/lib/performance/dates";
import { attachConfluenceCounts } from "@/lib/performance/confluence";
import { attachGithubPrCounts } from "@/lib/performance/githubPrCounts";
import { COMPARE_KEYS, deltaOf, previousRange } from "@/lib/performance/periodCompare";

// Live-JQL mode queries Jira for the whole period on cache misses.
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance")) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const isAdmin = user.role === "admin";

  const q = req.nextUrl.searchParams;
  const range = parseYmdRange(q);
  if (!range.ok) return range.response;
  const { startDate, endDate } = range;

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);
    const page = Math.max(1, Number(q.get("page")) || 1);
    const perPage = Math.min(50, Math.max(1, Number(q.get("per_page")) || cfg.listPerPage));
    const { search, tribe, squad } = parseTeamFilters(q);
    let sort = q.get("sort") ?? "name";
    if (!isTeamSortKey(sort)) sort = "name";
    let sortDir: "asc" | "desc" = q.get("sort_dir") === "desc" ? "desc" : "asc";
    // §2.3 — admin-only sorts silently fall back for non-admins
    if (!isAdmin && isAdminTeamSortKey(sort)) {
      sort = "name";
      sortDir = "asc";
    }
    const healthRaw = q.get("health");
    const health = isAdmin && healthRaw && TEAM_HEALTH_FILTERS.includes(healthRaw) ? healthRaw : null;
    const refresh = q.get("refresh") === "true";

    const visibleUsers =
      visibleIds === null ? jiraUsers : jiraUsers.filter((u) => visibleIds.includes(u.id));

    // Search/tribe/squad narrow which users the *build* computes rows for — a
    // materially different query, so they stay part of the cache key below.
    // Visibility scope does not narrow the build at all here: it never
    // changes any row's data, only which of the already-built rows this
    // particular actor may see, so it's applied after the cache read
    // instead (see `allRows` below) — one build now serves every actor's
    // scope for the same filters/date range, instead of one cache entry
    // per distinct visibility scope (§2.4 §5).
    const candidates = filterTeamCandidates(jiraUsers, { search, tribe, squad });

    // Shared with export/leaderboard for the same (start, end, search, tribe,
    // squad) — Team used to key its own build `_v3` (Confluence baked in),
    // which never shared with export/leaderboard's unversioned key for the
    // same inputs despite computing the same rows underneath.
    const { value: build, refreshed, version } = await loadTeamRowsCached(cfg, {
      startDate,
      endDate,
      search,
      tribe,
      squad,
      candidates,
      divisionOf: roster.divisionOf,
      refresh,
    });

    // Confluence and GitHub live beside the shared rows build, each under its own cache key (see teamExtras.ts), so a filter change never
    // redoes the live scans and a reader without them (export/leaderboard) does not depend on them being reachable.
    const resolvedEnd = endDate ?? todayStr();
    const confluence = await loadTeamConfluence(cfg, startDate, resolvedEnd, refresh, endDate);
    const confluenceEnabled = confluence.enabled;
    const confluenceWarning = confluence.warning;
    let teamRows = confluenceEnabled ? attachConfluenceCounts(build.rows, confluence.counts) : build.rows;
    const prCounts = (await loadTeamGithub(cfg, startDate, resolvedEnd, refresh)).counts;
    teamRows = attachGithubPrCounts(teamRows, prCounts, roster.githubLoginOf);

    const wd = workingDays(startDate, resolvedEnd, cfg);
    const expected = expectedPoints(startDate, endDate, cfg);

    // Processing order (§3.1): rows → summary + health_counts → health filter → sort → paginate
    // The cached build above covers every actor regardless of visibility scope
    // (search/tribe/squad already narrowed it); §2.4 scoping is applied here,
    // after the cache read, so it never affects what got cached.
    const allRows =
      visibleIds === null ? teamRows : teamRows.filter((r) => visibleIds.includes(r.user_id));
    const summary = summarize(allRows);
    const healthCounts = {
      red: allRows.filter((r) => r.kpi_state === "red").length,
      yellow: allRows.filter((r) => r.kpi_state === "yellow").length,
      green: allRows.filter((r) => r.kpi_state === "green").length,
    };
    // Attention strip — built over the full set, like health_counts, so it never
    // reflects only the current page. Reads kpi_state/utilization_status, both
    // admin-only (§2.3), so non-admins get null.
    const attention = isAdmin && cfg.showAttentionSummary ? attentionSummary(allRows, cfg) : null;
    const filtered = applyHealthFilter(allRows, health);
    const sorted = sortRows(filtered, sort, sortDir);
    const total = sorted.length;
    const lastPage = Math.max(1, Math.ceil(total / perPage));
    const currentPage = Math.min(page, lastPage);
    const pageRows = sorted.slice((currentPage - 1) * perPage, currentPage * perPage);

    // §2.3 — strip admin-only keys for non-admins (removed, not nulled)
    const dataRows = pageRows.map((r) => {
      const copy: Record<string, unknown> = { ...r };
      if (!isAdmin) {
        for (const key of ADMIN_ONLY_ROW_KEYS) delete copy[key];
      }
      if (!confluenceEnabled) {
        delete copy.confluence_created;
        delete copy.confluence_updated;
      }
      return copy;
    });
    const summaryOut: Record<string, unknown> = { ...summary };
    if (!isAdmin) {
      delete summaryOut.avg_score;
      delete summaryOut.avg_carry_over_rate;
    }

    // Opt-in (`compare=previous`): one more cached build for the window just before this one, same filters and
    // the same visibility scope, summarised the same way. Admin-only fields stay stripped for non-admins.
    const prevRange = q.get("compare") === "previous" ? previousRange(startDate, resolvedEnd) : null;
    let comparison: Record<string, unknown> | null = null;
    if (prevRange) {
      try {
        const { value: prevBuild } = await loadTeamRowsCached(cfg, {
          startDate: prevRange.start,
          endDate: prevRange.end,
          search,
          tribe,
          squad,
          candidates,
          divisionOf: roster.divisionOf,
          refresh: false,
        });
        const prevRows =
          visibleIds === null ? prevBuild.rows : prevBuild.rows.filter((r) => visibleIds.includes(r.user_id));
        const prevSummary = summarize(prevRows) as unknown as Record<string, number>;
        const curSummary = summary as unknown as Record<string, number>;
        const deltas: Record<string, unknown> = {};
        for (const key of COMPARE_KEYS) {
          if (!isAdmin && (key === "avg_score" || key === "avg_carry_over_rate")) continue;
          deltas[key] = deltaOf(curSummary[key], prevSummary[key]);
        }
        comparison = {
          start_date: prevRange.start,
          end_date: prevRange.end,
          member_count: prevRows.length,
          deltas,
        };
      } catch (err) {
        console.warn("Previous-period comparison failed:", err);
      }
    }

    // Squad/tribe rollups over the full filtered set (pre-health-filter, like
    // summary). Admin-only aggregates stripped for non-admins, mirroring §2.3.
    const stripRollups = (list: RollupRow[]) =>
      isAdmin
        ? list
        : list.map((r) => {
            const copy: Record<string, unknown> = { ...r };
            for (const key of ADMIN_ONLY_ROLLUP_KEYS) delete copy[key];
            return copy;
          });
    const rollups = {
      squads: stripRollups(rollupBy(allRows, "squad")),
      tribes: stripRollups(rollupBy(allRows, "tribe")),
    };

    // §3.6 empty-state meta
    let emptyReason: string | null = null;
    let emptyMessage: string | null = null;
    if (allRows.length === 0) {
      const latest = build.latestCreatedDate;
      if (latest && latest < startDate) {
        emptyReason = "stale_local_data";
        emptyMessage = `Your range starts after the newest synced task (${latest}). Try ${quarterStartFor(latest)} → ${latest}.`;
      } else if (jiraUsers.length === 0) {
        emptyReason = "no_jira_users";
        emptyMessage = "No Jira users in the reporting tables yet — run a sync/backfill.";
      } else if (visibleIds !== null && visibleIds.length === 0 && roster.memberCount === 0 && visibilityLabel(user).mode === "unrestricted") {
        // No scope of their own and nobody on the roster: nothing is hidden from them, there is simply nobody to show yet.
        emptyReason = "roster_empty";
        emptyMessage = "The squad roster is empty, so there is nobody to show yet. Ask an admin to import the roster (Settings → Team Roster).";
      } else if (visibleIds !== null && visibleIds.length === 0) {
        emptyReason = "scope_empty";
        emptyMessage = "Your visibility scope matches nobody. Ask an admin to fix your visibility settings.";
      } else if (visibleIds !== null && visibleUsers.length === 0) {
        emptyReason = "scope_no_match";
        emptyMessage = "Your visibility scope matches no current users — check squad/tribe mappings.";
      } else if (build.issuesInPeriod === 0) {
        emptyReason = "no_issues_in_period";
        emptyMessage = "No issues in this period. Try widening the date range.";
      } else {
        emptyReason = "no_activity";
        emptyMessage = "No activity found for this period. Try widening the date range.";
      }
    }

    const vis = visibilityLabel(user);
    const latest = build.latestCreatedDate;
    // Freshness of the underlying Jira sync — distinct from when this response
    // was rendered. A quarter chart built from three-day-old data still looks
    // authoritative, so the header has to say when the data last moved.
    const lastSyncAt = (await getSetting<string>("performance.last_sync_at")) || null;

    return NextResponse.json({
      success: true,
      role: resolveApiRole(user),
      show_admin_columns: isAdmin,
      refreshed,
      period: {
        start_date: startDate,
        end_date: resolvedEnd,
        working_days: wd,
        expected_points: expected,
        data_coverage: {
          mode: build.mode,
          latest_created_date: latest,
          suggested_start_date: latest ? quarterStartFor(latest) : null,
          suggested_end_date: latest,
          period_has_local_data: latest != null && startDate <= latest,
        },
      },
      summary: summaryOut,
      comparison,
      sync: { at: lastSyncAt, label: syncAgeLabel(lastSyncAt) },
      rollups,
      data: dataRows,
      meta: {
        empty_reason: emptyReason,
        message: emptyMessage,
        jira_user_count: emptyReason ? jiraUsers.length : null,
        visible_jira_user_count: emptyReason ? (visibleIds === null ? null : visibleUsers.length) : null,
        visibility_mode: emptyReason ? vis.mode : null,
        visibility_label: emptyReason ? vis.label : null,
        issues_in_period: emptyReason ? build.issuesInPeriod : null,
        pagination: {
          current_page: currentPage,
          per_page: perPage,
          total,
          last_page: lastPage,
          from: total === 0 ? null : (currentPage - 1) * perPage + 1,
          to: total === 0 ? null : Math.min(currentPage * perPage, total),
        },
        filter_options: {
          tribes: [...new Set(visibleUsers.map((u) => u.tribe).filter(Boolean))].sort(),
          squads: [...new Set(visibleUsers.map((u) => u.squad).filter(Boolean))].sort(),
        },
        summary_scope: "team",
        health_filter: health,
        health_counts: isAdmin ? healthCounts : null,
        attention,
        estimation_breakdown: isAdmin ? estimationBreakdown(allRows) : null,
        default_start_date: defaultStartDate(),
        confluence_enabled: confluenceEnabled,
        confluence_warning: confluenceEnabled ? confluenceWarning : null,
      },
      cache: { store: CACHE_STORE_NAME, version },
      timestamp: new Date().toISOString(),
    }, { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesTeam) } });
  } catch (error) {
    console.error("Performance team list failed:", error);
    return NextResponse.json(
      { success: false, message: "Failed to load performance data. Please try again." },
      { status: 500 }
    );
  }
}
