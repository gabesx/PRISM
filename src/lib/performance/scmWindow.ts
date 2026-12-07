import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { cached, type CacheOutcome } from "./cache";
import { inclusiveUtcRange } from "./dateRange";
import { compactScmMetadata, type ScmCompactMeta } from "./scmMeta";
import { previousPeriod, type RosterFilterMember, type ScmDashboardRow } from "./scmDashboard";
import { applyRowCap, takeWithProbe, SCM_OPEN_PR_CAP, SCM_ROW_CAP, type ScmTruncation } from "./scmRowCap";
import { authorInScope } from "./scmScope";
import type { CommitAggregate, EventsActivityRow } from "./events";

/**
 * Shared SCM window for the GitHub Dashboard and Events reads.
 *
 * One cache key per requested Y-m-d range. The Postgres window is the previous
 * equally-sized period through the inclusive end of the requested end date, so
 * dashboard deltas and events summaries derive from the same rows. Events
 * callers must still filter to the requested [start, end] — `buildEventsSummary`
 * increments `totalEvents` for every row it is given.
 *
 * Visibility is applied after the cache read, never in the key.
 */

export const SCM_WINDOW_CACHE_PREFIX = "performance:scm_window_v1";

const activitySelect = {
  kind: true,
  state: true,
  title: true,
  url: true,
  authorName: true,
  authorHandle: true,
  occurredAt: true,
  metadata: true,
  repositoryId: true,
  repository: { select: { fullName: true } },
} as const;

export type ScmWindowRow = {
  kind: string;
  state: string | null;
  title: string | null;
  url: string | null;
  authorName: string | null;
  authorHandle: string | null;
  occurredAt: string;
  metadata: ScmCompactMeta | null;
  repositoryId: number | null;
  repositoryFullName: string | null;
};

export type ScmWindowCommit = {
  login: string | null;
  repositoryId: number | null;
  day: string;
  count: number;
  lastAt: string | null;
};

export type ScmWindowRosterMember = RosterFilterMember;

type CachedScmWindow = {
  rows: ScmWindowRow[];
  openPrs: ScmWindowRow[];
  commits: ScmWindowCommit[];
  allRoster: ScmWindowRosterMember[];
  truncation: ScmTruncation;
  openPrTruncation: ScmTruncation;
  syncedAt: string | null;
};

export type ScmWindow = {
  rows: ScmWindowRow[];
  openPrs: ScmWindowRow[];
  commits: ScmWindowCommit[];
  allRoster: ScmWindowRosterMember[];
  truncation: ScmTruncation;
  openPrTruncation: ScmTruncation;
  syncedAt: Date | null;
  start: Date;
  end: Date;
  fetchStart: Date;
};

function toWindowRow(r: {
  kind: string;
  state: string | null;
  title: string | null;
  url: string | null;
  authorName?: string | null;
  authorHandle: string | null;
  occurredAt: Date;
  metadata: string | null;
  repositoryId?: number | null;
  repository?: { fullName: string | null } | null;
}): ScmWindowRow {
  return {
    kind: r.kind,
    state: r.state,
    title: r.title,
    url: r.url,
    authorName: r.authorName ?? null,
    authorHandle: r.authorHandle,
    occurredAt: r.occurredAt.toISOString(),
    metadata: compactScmMetadata(r.metadata),
    repositoryId: r.repositoryId ?? null,
    repositoryFullName: r.repository?.fullName ?? null,
  };
}

function dayYmd(value: Date | string): string {
  const d = value instanceof Date ? value : new Date(value);
  return d.toISOString().slice(0, 10);
}

async function loadCommitWindow(startInclusive: Date, endInclusive: Date): Promise<ScmWindowCommit[]> {
  const rows = await prisma.$queryRaw<
    Array<{ login: string | null; repositoryId: number | null; day: Date; count: number; lastAt: Date | null }>
  >(Prisma.sql`
    SELECT lower(author_handle) AS login,
           repository_id AS "repositoryId",
           date_trunc('day', occurred_at) AS day,
           count(*)::int AS count,
           max(occurred_at) AS "lastAt"
    FROM scm_activities
    WHERE kind = 'commit'
      AND occurred_at >= ${startInclusive} AND occurred_at <= ${endInclusive}
    GROUP BY 1, 2, 3
  `);
  return rows.map((r) => ({
    login: r.login ? r.login.trim().toLowerCase() : null,
    repositoryId: r.repositoryId,
    day: dayYmd(r.day),
    count: Number(r.count),
    lastAt: r.lastAt ? new Date(r.lastAt).toISOString() : null,
  }));
}

export function scmWindowCacheKey(startYmd: string, endYmd: string): string {
  return `${SCM_WINDOW_CACHE_PREFIX}:${startYmd}:${endYmd}`;
}

export async function loadScmWindow(args: {
  startYmd: string;
  endYmd: string;
  ttlMinutes: number;
  refresh?: boolean;
}): Promise<CacheOutcome<ScmWindow> & { start: Date; end: Date }> {
  const { startYmd, endYmd } = args;
  const refresh = args.refresh ?? false;
  const { start, end } = inclusiveUtcRange(startYmd, endYmd);
  const prev = previousPeriod(start, end);
  const logicalKey = scmWindowCacheKey(startYmd, endYmd);

  const outcome = await cached(logicalKey, args.ttlMinutes, refresh, async (): Promise<CachedScmWindow> => {
    const [rawRows, allRoster, lastActivity, lastSync, rawOpenPrs, commits] = await Promise.all([
      prisma.scmActivity.findMany({
        where: { occurredAt: { gte: prev.start, lte: end }, kind: { not: "commit" } },
        orderBy: { occurredAt: "desc" },
        take: takeWithProbe(SCM_ROW_CAP),
        select: activitySelect,
      }),
      prisma.squadRosterMember.findMany({
        select: { id: true, name: true, division: true, githubLogin: true },
        orderBy: { name: "asc" },
      }),
      prisma.scmActivity.aggregate({ _max: { occurredAt: true } }),
      prisma.scmSyncRun.findFirst({
        where: { status: "success" },
        orderBy: { finishedAt: "desc" },
        select: { finishedAt: true },
      }),
      prisma.scmActivity.findMany({
        where: { kind: { in: ["pr", "mr"] }, state: "open" },
        orderBy: { occurredAt: "desc" },
        take: takeWithProbe(SCM_OPEN_PR_CAP),
        select: activitySelect,
      }),
      loadCommitWindow(prev.start, end),
    ]);

    const { rows, truncation } = applyRowCap(rawRows, SCM_ROW_CAP);
    const { rows: openPrs, truncation: openPrTruncation } = applyRowCap(rawOpenPrs, SCM_OPEN_PR_CAP);
    const syncedAt = lastSync?.finishedAt ?? lastActivity._max.occurredAt ?? null;

    return {
      rows: rows.map(toWindowRow),
      openPrs: openPrs.map(toWindowRow),
      commits,
      allRoster,
      truncation,
      openPrTruncation,
      syncedAt: syncedAt ? syncedAt.toISOString() : null,
    };
  });

  return {
    value: {
      ...outcome.value,
      syncedAt: outcome.value.syncedAt ? new Date(outcome.value.syncedAt) : null,
      start,
      end,
      fetchStart: prev.start,
    },
    refreshed: outcome.refreshed,
    version: outcome.version,
    start,
    end,
  };
}

export function windowRowInRange(row: ScmWindowRow, start: Date, end: Date): boolean {
  const t = new Date(row.occurredAt).getTime();
  return t >= start.getTime() && t <= end.getTime();
}

export function toDashboardRow(row: ScmWindowRow): ScmDashboardRow {
  return {
    kind: row.kind,
    state: row.state,
    title: row.title,
    url: row.url,
    provider: "github",
    authorEmail: null,
    authorName: row.authorName,
    authorHandle: row.authorHandle,
    occurredAt: new Date(row.occurredAt),
    metadata: row.metadata,
    repository: { fullName: row.repositoryFullName },
  };
}

export function toEventsRow(row: ScmWindowRow): EventsActivityRow {
  return {
    kind: row.kind,
    state: row.state,
    title: row.title,
    url: row.url,
    authorHandle: row.authorHandle,
    occurredAt: new Date(row.occurredAt),
    metadata: row.metadata,
    repositoryId: row.repositoryId,
    repositoryFullName: row.repositoryFullName,
  };
}

/** Per-UTC-day commit counts, optionally restricted to a login set (null = all). */
export function commitDailyFromWindow(
  commits: ScmWindowCommit[],
  logins: Set<string> | null
): Map<string, number> {
  if (logins !== null && logins.size === 0) return new Map();
  const map = new Map<string, number>();
  for (const c of commits) {
    if (!authorInScope(c.login, logins)) continue;
    map.set(c.day, (map.get(c.day) ?? 0) + c.count);
  }
  return map;
}

/** Collapse (login, repo, day) rows to Events' (login, repo) aggregates for [start, end]. */
export function commitAggregatesFromWindow(
  commits: ScmWindowCommit[],
  startYmd: string,
  endYmd: string,
  logins: Set<string> | null
): CommitAggregate[] {
  if (logins !== null && logins.size === 0) return [];
  const acc = new Map<string, CommitAggregate>();
  for (const c of commits) {
    if (c.day < startYmd || c.day > endYmd) continue;
    if (!c.login || !authorInScope(c.login, logins)) continue;
    const key = `${c.login}\0${c.repositoryId ?? ""}`;
    const prev = acc.get(key);
    const lastAt = c.lastAt ? new Date(c.lastAt) : null;
    if (!prev) {
      acc.set(key, { login: c.login, repositoryId: c.repositoryId, count: c.count, lastAt });
      continue;
    }
    prev.count += c.count;
    if (lastAt && (!prev.lastAt || lastAt > prev.lastAt)) prev.lastAt = lastAt;
  }
  return [...acc.values()];
}
