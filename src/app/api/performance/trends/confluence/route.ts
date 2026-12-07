import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { canViewEngineeringSections } from "@/lib/nav";
import { parseYmdRange } from "@/lib/performance/dateRange";
import {
  getAtlassianSiteCreds,
  isConfluenceEnabled,
  loadConfluencePersonBuckets,
  type ConfluencePageItem,
} from "@/lib/performance/confluence";

// JSON-safe form of `ConfluencePersonBuckets` (Map<string, {created: Map, updated: Map}>)
// for round-tripping through `cached()`.
type SerializedPersonBuckets = Array<{
  account: string;
  created: [string, number][];
  updated: [string, number][];
}>;
import {
  bucketStart,
  enumerateBuckets,
  metricFromBuckets,
  type Granularity,
} from "@/lib/performance/scmPersonTrends";
import { loadActorContext } from "@/lib/performance/actor";
import { parseDivisions } from "@/lib/performance/trendsScope";
import { CACHE_STORE_NAME, cached, privateCacheControl } from "@/lib/performance/cache";

// Live Confluence CQL — paginates, so give it room (bounded internally to 45s).
export const maxDuration = 120;

function prevStartStr(start: string, end: string): string {
  const s = Date.parse(`${start}T00:00:00Z`);
  const e = Date.parse(`${end}T00:00:00Z`);
  return new Date(s - (e - s) - 86_400_000).toISOString().slice(0, 10);
}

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

  if (!(await isConfluenceEnabled())) {
    return NextResponse.json({ success: true, enabled: false, granularity, rows: [] });
  }
  const creds = await getAtlassianSiteCreds();
  if (!creds) {
    return NextResponse.json({ success: true, enabled: true, configured: false, granularity, rows: [] });
  }

  try {
    const { cfg, jiraUsers, roster, visibleIds } = await loadActorContext(user);

    // The people the actor may see, narrowed by the optional department filter,
    // → account id → name/division. Unrestricted + no filter → count everyone.
    const allowed = jiraUsers.filter(
      (u) =>
        (visibleIds === null || visibleIds.includes(u.id)) &&
        (divisions === null || divisions.has((roster.divisionOf.get(u.id) ?? "").toLowerCase()))
    );
    const nameByAccount = new Map<string, string>();
    const divByAccount = new Map<string, string | null>();
    for (const u of allowed) {
      if (!u.jiraAccountId) continue;
      nameByAccount.set(u.jiraAccountId, u.name);
      divByAccount.set(u.jiraAccountId, roster.divisionOf.get(u.id) ?? null);
    }
    const visibleAccountIds =
      visibleIds === null && divisions === null ? null : new Set([...nameByAccount.keys()]);

    const prevStart = prevStartStr(startDate, endDate);
    const startKey = bucketStart(new Date(`${startDate}T00:00:00Z`), granularity);
    const prevStartKey = bucketStart(new Date(`${prevStart}T00:00:00Z`), granularity);
    const currentBuckets = enumerateBuckets(
      new Date(`${startDate}T00:00:00Z`),
      new Date(`${endDate}T00:00:00Z`),
      granularity
    );

    // No visibility scope (or division filter) in the key — a page's own
    // author never changes with who's viewing, only which accounts a given
    // actor may see, so it's applied after the cache read instead (§5, same
    // pattern as the Team route). The persisted read is unscoped by account
    // already (only bounded by date); caching it that way lets up to 30
    // differently-scoped actors share one read for the same window.
    // `_v2`: the cached shape changed from `{ rows, warning }` to
    // `{ accounts, pages, warning }`, so a `_v1` entry must miss rather than
    // be read as the new shape (`.accounts`/`.pages` would be undefined).
    const refresh = q.get("refresh") === "true";
    const logicalKey = `performance:trends:confluence-person_v2:${startDate}:${endDate}:${granularity}`;

    const { value: cachedBuckets, refreshed, version } = await cached(
      logicalKey,
      cfg.cacheMinutesTeam,
      refresh,
      async () => {
        // Read the prev+current span so the %delta has a baseline. Unscoped —
        // every account, not just this actor's visible set.
        const { byAccount, pagesByAccount } = await loadConfluencePersonBuckets(
          prevStart,
          endDate,
          granularity,
          null
        );
        const accounts: SerializedPersonBuckets = [...byAccount.entries()].map(([account, rec]) => ({
          account,
          created: [...rec.created.entries()],
          updated: [...rec.updated.entries()],
        }));
        const pages = [...pagesByAccount.entries()].map(([account, rec]) => ({
          account,
          created: rec.created,
          updated: rec.updated,
        }));
        return { accounts, pages, warning: null as string | null };
      }
    );

    // PRD §2.4 — narrow to this actor's visibility scope, per request, against
    // the shared unscoped scan above.
    const pagesByAccount = new Map(cachedBuckets.pages.map((p) => [p.account, p]));
    const toUrl = (webui: string | null) => (webui ? `${creds.url}/wiki${webui}` : null);
    // Match the drill-down list to the displayed count: same current-window buckets.
    const currentPeriods = new Set(currentBuckets);
    const inCurrent = (iso: string | null) =>
      Boolean(iso) && currentPeriods.has(bucketStart(new Date(iso!), granularity));
    const rows = cachedBuckets.accounts
      .filter((acc) => visibleAccountIds === null || visibleAccountIds.has(acc.account))
      .map((acc) => {
        const created = metricFromBuckets(new Map(acc.created), currentBuckets, prevStartKey, startKey);
        const updated = metricFromBuckets(new Map(acc.updated), currentBuckets, prevStartKey, startKey);
        // The counts are current-window; scope the drill-down list to match.
        const p = pagesByAccount.get(acc.account);
        const mapPages = (items: ConfluencePageItem[] = []) =>
          items
            .filter((it) => inCurrent(it.date))
            .map((it) => ({ id: it.id, title: it.title, url: toUrl(it.webui), date: it.date }));
        return {
          key: acc.account,
          name: nameByAccount.get(acc.account) ?? "Unknown",
          sub: divByAccount.get(acc.account) ?? null,
          mapped: nameByAccount.has(acc.account),
          metrics: { created, updated },
          pages: { created: mapPages(p?.created), updated: mapPages(p?.updated) },
          total: created.value + updated.value,
        };
      })
      .filter((r) => r.total > 0)
      .sort((a, b) => b.total - a.total)
      .slice(0, 100);
    const value = { rows, warning: cachedBuckets.warning };

    return NextResponse.json(
      {
        success: true,
        enabled: true,
        configured: true,
        granularity,
        period: { start_date: startDate, end_date: endDate },
        rows: value.rows,
        warning: value.warning,
        refreshed,
        cache: { store: CACHE_STORE_NAME, version },
      },
      { headers: { "Cache-Control": privateCacheControl(cfg.cacheMinutesTeam) } }
    );
  } catch (error) {
    console.error("Confluence trends failed:", error);
    return NextResponse.json({ success: false, message: "Failed to load Confluence trends." }, { status: 500 });
  }
}
