import { getSetting } from "@/lib/settings";
import type { ActorContext } from "./actor";
import { scmScopeFor } from "./scmScope";
import {
  commitDailyFromWindow,
  loadScmWindow,
  toDashboardRow,
} from "./scmWindow";
import { inclusiveUtcRange } from "./dateRange";
import {
  buildScmDashboardPayload,
  type ScmDashboardPayload,
} from "./scmDashboard";
import type { ScmTruncation } from "./scmRowCap";

/**
 * The SCM Dashboard read path: shared window + §2.4 scoping + payload build.
 *
 * Lives here rather than in the route so the person BFF can serve the same
 * payload without a second HTTP round-trip (and without a second
 * `loadActorContext`). The route is now just auth + date parsing on top.
 *
 * Commit daily totals are part of the shared SCM window cache, so a dashboard
 * request no longer runs a Postgres GROUP BY when that window is already warm
 * (Events and Dashboard share it).
 */

export async function loadScmDashboard(args: {
  /** Resolved (or in-flight) actor context — awaited alongside the queries. */
  actor: ActorContext | Promise<ActorContext>;
  start: Date;
  end: Date;
  startYmd?: string;
  endYmd?: string;
  division?: string | null;
  personId?: number | null;
  refresh?: boolean;
}): Promise<ScmDashboardPayload & { truncation: ScmTruncation; refreshed: boolean; cacheVersion: number }> {
  const division = args.division ?? null;
  const personId = args.personId ?? null;
  const refresh = args.refresh ?? false;
  const actorCtx = await args.actor;
  const startYmd = args.startYmd ?? args.start.toISOString().slice(0, 10);
  const endYmd = args.endYmd ?? args.end.toISOString().slice(0, 10);
  const { start, end } = inclusiveUtcRange(startYmd, endYmd);

  const { value: window, refreshed, version } = await loadScmWindow({
    startYmd,
    endYmd,
    ttlMinutes: actorCtx.cfg.cacheMinutesTeam,
    refresh,
  });

  const rows = window.rows.map(toDashboardRow);
  const openPrs = window.openPrs.map(toDashboardRow);

  // PRD §2.4 — narrow the roster to the people this actor may see before it is
  // used for anything: it drives the filter dropdowns, the commit rollup, and
  // the row attribution below. Applied here, per request, against the shared
  // unscoped read above.
  const scope = scmScopeFor(window.allRoster, actorCtx.visibleIds, actorCtx.roster.memberIdOf);
  const roster = scope.members;

  const stalePrDays = Math.max(1, Math.round(Number(await getSetting("scm.stale_pr_days")) || 3));

  let commitLogins: Set<string> | null = scope.logins;
  if (division || personId) {
    commitLogins = new Set(
      roster
        .filter((m) => (!division || m.division === division) && (!personId || m.id === personId))
        .map((m) => (m.githubLogin ?? "").trim().toLowerCase())
        .filter(Boolean)
    );
  }

  const commitDaily = commitDailyFromWindow(window.commits, commitLogins);

  const payload = buildScmDashboardPayload({
    rows,
    start,
    end,
    roster,
    division,
    personId,
    syncedAt: window.syncedAt,
    commitDaily,
    openPrs,
    stalePrDays,
    visibleLogins: scope.logins,
  });

  return {
    ...payload,
    truncation: {
      ...window.truncation,
      truncated: window.truncation.truncated || window.openPrTruncation.truncated,
    },
    refreshed,
    cacheVersion: version,
  };
}
