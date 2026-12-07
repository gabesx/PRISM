import type { PerfConfig } from "./config";
import { cached } from "./cache";
import {
  isConfluenceEnabled,
  loadConfluenceActivityCounts,
  loadConfluencePersonBuckets,
  type ConfluenceCountsByAccount,
} from "./confluence";
import { countMergedPrsByLogin } from "./githubPrCounts";
import { loadScmWindow, type ScmWindow } from "./scmWindow";
import { bucketStart, type Granularity } from "./scmPersonTrends";
import { getSetting } from "./../settings";

// A Map survives a same-process cache hit but not a Redis round-trip (JSON.stringify(new Map()) is "{}"), so the cached shape is a plain array.
type SerializedConfluenceCounts = Array<[string, { created: number; updated: number }]>;

/**
 * Per-account Confluence created/updated counts for the Team breakdown, read from the persisted snapshot. Never rejects: a read failure
 * degrades to zero counts plus a warning. Shared by `/api/performance` and the People trendline so both read the same cache entry.
 */
export async function loadTeamConfluence(
  cfg: PerfConfig,
  startDate: string,
  resolvedEnd: string,
  refresh: boolean,
  endDateKey: string | null = resolvedEnd
): Promise<{ enabled: boolean; counts: ConfluenceCountsByAccount; warning: string | null }> {
  // `_v2`: the cached shape changed from a raw Map to a plain array, so a `_v1` entry must miss.
  const logicalKey = `performance:team_confluence_v2:${startDate}:${endDateKey ?? ""}`;
  const { value } = await cached(logicalKey, cfg.cacheMinutesTeam, refresh, async (): Promise<{ enabled: boolean; counts: SerializedConfluenceCounts; warning: string | null }> => {
    let enabled = false;
    try {
      enabled = await isConfluenceEnabled();
      if (!enabled) return { enabled, counts: [], warning: null };
      const counts = await loadConfluenceActivityCounts(startDate, resolvedEnd);
      return { enabled, counts: [...counts.entries()], warning: null };
    } catch (err) {
      console.warn("Confluence activity read failed:", err);
      return { enabled, counts: [], warning: `Confluence unavailable: ${(err as Error).message}` };
    }
  });
  return { enabled: value.enabled, counts: new Map(value.counts), warning: value.warning };
}

/** The GitHub window and merged-PR counts per login for the Team breakdown (empty when GitHub is off or the read fails). */
export async function loadTeamGithub(
  cfg: PerfConfig,
  startDate: string,
  resolvedEnd: string,
  refresh: boolean
): Promise<{ enabled: boolean; counts: Map<string, number>; window: (ScmWindow & { start: Date; end: Date }) | null }> {
  try {
    if (await getSetting<boolean>("github.enabled")) {
      const scm = await loadScmWindow({ startYmd: startDate, endYmd: resolvedEnd, ttlMinutes: cfg.cacheMinutesTeam, refresh });
      return { enabled: true, counts: countMergedPrsByLogin(scm.value.rows, scm.start, scm.end), window: { ...scm.value, start: scm.start, end: scm.end } };
    }
  } catch (err) {
    console.warn("GitHub PR totals read failed:", err);
  }
  return { enabled: false, counts: new Map(), window: null };
}

type SerializedConfluenceBuckets = Array<[string, { created: [string, number][]; updated: [string, number][] }]>;

/** Per-account weekly/monthly Confluence created/updated counts (the same snapshot table and range as `loadTeamConfluence`). */
export async function loadTeamConfluenceBuckets(
  cfg: PerfConfig,
  startDate: string,
  resolvedEnd: string,
  unit: Granularity,
  refresh: boolean
): Promise<Map<string, { created: Map<string, number>; updated: Map<string, number> }>> {
  const { value } = await cached(`performance:people_trendline_confluence_v1:${startDate}:${resolvedEnd}:${unit}`, cfg.cacheMinutesTeam, refresh, async (): Promise<SerializedConfluenceBuckets> => {
    const { byAccount } = await loadConfluencePersonBuckets(startDate, resolvedEnd, unit, null);
    return [...byAccount.entries()].map(([acc, rec]) => [acc, { created: [...rec.created.entries()], updated: [...rec.updated.entries()] }]);
  });
  return new Map(value.map(([acc, rec]) => [acc, { created: new Map(rec.created), updated: new Map(rec.updated) }]));
}

/** Bucket key (UTC week/month start) of an ISO timestamp, the same keys `loadConfluencePersonBuckets` uses. */
export const bucketOfIso = (iso: string, unit: Granularity): string => bucketStart(new Date(iso), unit);
