import type { TeamRow } from "./team";
import { prisma, syncDb } from "@/lib/db";
import { mapPooled } from "@/lib/dbPool";
import { getSetting, setSetting } from "@/lib/settings";
import type { JiraCreds } from "./jira";
import { jiraFetch } from "./jira";
import { bucketStart, type Granularity } from "./scmPersonTrends";

export type ConfluencePageHit = {
  id: string;
  title?: string | null;
  webui?: string | null; // path relative to the /wiki context, e.g. "/spaces/…/pages/123"
  creatorAccountId: string | null;
  lastUpdaterAccountId: string | null;
  createdDate?: string | null; // ISO — for time-bucketing the trend
  updatedWhen?: string | null; // ISO — for time-bucketing the trend
};

export type ConfluenceCountsByAccount = Map<string, { created: number; updated: number }>;

export function buildConfluenceCql(
  kind: "created" | "lastmodified",
  startDate: string,
  endDate: string
): string {
  // ` 23:59` on the end bound so the last day is included (CQL treats a bare
  // date as midnight, which would drop everything written that day).
  return `type = page AND ${kind} >= "${startDate}" AND ${kind} <= "${endDate} 23:59"`;
}

function bump(map: ConfluenceCountsByAccount, accountId: string, field: "created" | "updated") {
  const cur = map.get(accountId) ?? { created: 0, updated: 0 };
  cur[field] += 1;
  map.set(accountId, cur);
}

export function aggregateConfluenceCounts(
  createdPages: ConfluencePageHit[],
  updatedPages: ConfluencePageHit[]
): ConfluenceCountsByAccount {
  const map: ConfluenceCountsByAccount = new Map();
  const seenCreated = new Set<string>();
  for (const p of createdPages) {
    if (!p.id || seenCreated.has(p.id)) continue;
    seenCreated.add(p.id);
    if (p.creatorAccountId) bump(map, p.creatorAccountId, "created");
  }
  const seenUpdated = new Set<string>();
  for (const p of updatedPages) {
    if (!p.id || seenUpdated.has(p.id)) continue;
    seenUpdated.add(p.id);
    if (p.lastUpdaterAccountId) bump(map, p.lastUpdaterAccountId, "updated");
  }
  return map;
}

export function attachConfluenceCounts(
  rows: TeamRow[],
  counts: ConfluenceCountsByAccount
): TeamRow[] {
  return rows.map((r) => {
    const c = r.display_id ? counts.get(r.display_id) : undefined;
    return {
      ...r,
      confluence_created: c?.created ?? 0,
      confluence_updated: c?.updated ?? 0,
    };
  });
}

export type AtlassianSiteCreds = JiraCreds;

export const CONFLUENCE_PAGE_SIZE = 50;
export const CONFLUENCE_MAX_PAGES = 40;

export async function isConfluenceEnabled(): Promise<boolean> {
  return Boolean(await getSetting<boolean>("confluence.enabled"));
}

/** Site URL + email + token from Jira settings keys; ignores jira.enabled. */
export async function getAtlassianSiteCreds(): Promise<AtlassianSiteCreds | null> {
  const url = String((await getSetting<string>("jira.url")) ?? "").replace(/\/+$/, "");
  const email = String((await getSetting<string>("jira.username")) ?? "").trim();
  const token = String((await getSetting<string>("jira.api_token")) ?? "").trim();
  if (!url || !email || !token) return null;
  return { url, email, token };
}

export async function testConfluenceConnection(creds: AtlassianSiteCreds): Promise<string> {
  const res = await jiraFetch(creds, "/wiki/rest/api/user/current");
  if (!res.ok) throw new Error(`Confluence responded ${res.status}`);
  const me = await res.json();
  return me.displayName ?? me.publicName ?? me.accountId ?? "connected";
}

export type ConfluenceSearchJson = {
  results?: Array<{
    id?: string;
    title?: string;
    history?: {
      createdDate?: string;
      createdBy?: { accountId?: string };
      lastUpdated?: { when?: string; by?: { accountId?: string } };
    };
    version?: { when?: string; by?: { accountId?: string } };
    _links?: { webui?: string };
  }>;
  size?: number;
  limit?: number;
  start?: number;
  _links?: { next?: string };
};

export function parseConfluenceSearchPage(json: ConfluenceSearchJson): ConfluencePageHit[] {
  const out: ConfluencePageHit[] = [];
  for (const r of json.results ?? []) {
    if (!r.id) continue;
    const creatorAccountId = r.history?.createdBy?.accountId ?? null;
    const lastUpdaterAccountId =
      r.version?.by?.accountId ?? r.history?.lastUpdated?.by?.accountId ?? null;
    const createdDate = r.history?.createdDate ?? null;
    const updatedWhen = r.version?.when ?? r.history?.lastUpdated?.when ?? null;
    out.push({
      id: r.id,
      title: r.title ?? null,
      webui: r._links?.webui ?? null,
      creatorAccountId,
      lastUpdaterAccountId,
      createdDate,
      updatedWhen,
    });
  }
  return out;
}

const CONFLUENCE_SEARCH_EXPAND = "history.createdBy,history.lastUpdated,version";

export function confluenceSearchFirstPath(cql: string): string {
  const qs = new URLSearchParams({
    cql,
    limit: String(CONFLUENCE_PAGE_SIZE),
    expand: CONFLUENCE_SEARCH_EXPAND,
  });
  return `/wiki/rest/api/content/search?${qs}`;
}

/**
 * Normalize `_links.next` into a path we can hand back to `jiraFetch`. Atlassian
 * returns it relative to the Confluence context (`/rest/api/content/search?...`),
 * so the `/wiki` prefix has to be added back.
 */
export function confluenceNextPath(json: ConfluenceSearchJson): string | null {
  const next = json._links?.next;
  if (!next) return null;
  const path = next.startsWith("http") ? new URL(next).pathname + new URL(next).search : next;
  if (!path.startsWith("/")) return null;
  return path.startsWith("/wiki") ? path : `/wiki${path}`;
}

async function searchAllPages(
  creds: AtlassianSiteCreds,
  cql: string
): Promise<{ hits: ConfluencePageHit[]; truncated: boolean }> {
  const hits: ConfluencePageHit[] = [];
  let path: string | null = confluenceSearchFirstPath(cql);

  for (let page = 0; page < CONFLUENCE_MAX_PAGES; page++) {
    const res = await jiraFetch(creds, path);
    if (!res.ok) throw new Error(`Confluence search failed (${res.status})`);
    const json = (await res.json()) as ConfluenceSearchJson;
    hits.push(...parseConfluenceSearchPage(json));
    path = confluenceNextPath(json);
    if (!path) return { hits, truncated: false };
  }
  // Cap reached with a next link still dangling — results are incomplete.
  return { hits, truncated: true };
}

/** Whole-fetch budget so Confluence pagination can never eat the route's 120s. */
export const CONFLUENCE_TOTAL_BUDGET_MS = 45_000;

function withBudget<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([work, budget]).finally(() => clearTimeout(timer));
}

// --- Time-bucketed trend (one scan per query, bucketed by page date) ---

export type ConfluencePersonBuckets = Map<
  string,
  { created: Map<string, number>; updated: Map<string, number> }
>;

// A single page for the per-person drill-down list behind the Created/Updated cells.
export type ConfluencePageItem = {
  id: string;
  title: string;
  webui: string | null; // relative to the /wiki context
  date: string | null; // ISO
};

export type ConfluencePersonPages = Map<
  string,
  { created: ConfluencePageItem[]; updated: ConfluencePageItem[] }
>;

// Keep each person's drill-down list bounded — the modal is a scannable list.
const CONFLUENCE_PAGES_PER_KIND_CAP = 200;

// --- Persisted snapshot sync (egress audit follow-up) ---
// Team/Trends/People used to hit live CQL on every cache miss (§ audit F5,
// medium-term "Persist Confluence locally"). This snapshots each page's
// *current* creator/created-date and last-updater/lastmodified-date into
// confluence_page_activity during the daily sync — matching the "last-touched"
// semantics the v1 design doc already commits to (no edit-history capture),
// so the read path below can serve Team/Trends/People from Postgres instead.

const CONFLUENCE_LAST_SYNC_KEY = "confluence.last_sync_at";
// Mirrors sync.ts's INCREMENTAL_OVERLAP_MINUTES — re-scan a few minutes before
// the last sync so a page touched right at the boundary isn't missed.
const CONFLUENCE_SYNC_OVERLAP_MINUTES = 15;

/** CQL date literal for the incremental lower bound, "YYYY-MM-DD HH:mm". */
function confluenceSyncCutoff(lastSyncAt: string): string {
  const since = new Date(new Date(lastSyncAt).getTime() - CONFLUENCE_SYNC_OVERLAP_MINUTES * 60_000);
  return since.toISOString().slice(0, 16).replace("T", " ");
}

export type ConfluenceSyncResult = { scanned: number; upserted: number; truncated: boolean };

/**
 * Scan pages touched since the last sync (or every page, on first run) and
 * upsert their current state. Does not fetch/require Jira credentials beyond
 * what `creds` already carries — call site owns the enabled/configured gate.
 */
export async function syncConfluenceActivity(
  creds: AtlassianSiteCreds,
  lastSyncAt: string | null
): Promise<ConfluenceSyncResult> {
  // `order by lastmodified desc`: without an explicit order, Confluence's
  // search API has no guaranteed default (observed: an arbitrary mix, not
  // newest-first) — so when the CONFLUENCE_MAX_PAGES cap truncates a large
  // wiki's first-ever sync, it was dropping recent pages as readily as old
  // ones. Ordering newest-first means a truncation always drops the oldest
  // pages, which is the only direction that doesn't cost this app's actual
  // use case (recent activity metrics).
  const cql = lastSyncAt
    ? `type = page AND lastmodified >= "${confluenceSyncCutoff(lastSyncAt)}" order by lastmodified desc`
    : "type = page order by lastmodified desc";
  // Same cap/budget the live-read path already shipped with (and already
  // surfaced a truncation warning for on a large wiki) — persisting doesn't
  // change that accepted limitation, it only moves the read off the hot path.
  const { hits, truncated } = await withBudget(searchAllPages(creds, cql), CONFLUENCE_TOTAL_BUDGET_MS);

  const withId = hits.filter((p): p is ConfluencePageHit & { id: string } => Boolean(p.id));
  await mapPooled(withId, (p) => {
    const fields = {
      title: p.title,
      webui: p.webui,
      creatorAccountId: p.creatorAccountId,
      pageCreatedAt: p.createdDate ? new Date(p.createdDate) : null,
      lastUpdaterAccountId: p.lastUpdaterAccountId,
      pageUpdatedAt: p.updatedWhen ? new Date(p.updatedWhen) : null,
    };
    // The sync pool, not the request pool — this is the one write path in an
    // otherwise read-only module (see db.ts).
    return syncDb().confluencePageActivity.upsert({
      where: { pageId: p.id },
      create: { pageId: p.id, ...fields },
      update: fields,
    });
  });

  if (truncated) {
    // The cap is per-request, not a hard ceiling this sync can page past in
    // one run — same limitation the live-read path already accepted (it
    // showed the same warning to users). A page outside the captured set
    // stays uncaptured going forward (incremental mode only rescans recently
    // touched pages), so this is worth watching, not silently swallowing.
    console.warn(
      `[confluence-sync] truncated after ${CONFLUENCE_MAX_PAGES * CONFLUENCE_PAGE_SIZE} pages — some older/untouched pages may be permanently missing from the snapshot`
    );
  }
  await setSetting(CONFLUENCE_LAST_SYNC_KEY, new Date().toISOString());
  return { scanned: hits.length, upserted: withId.length, truncated };
}

// --- Reads: from the persisted snapshot, no live Confluence call ---

/** Per-account created/updated counts in [startDate, endDate]. */
export async function loadConfluenceActivityCounts(
  startDate: string,
  endDate: string
): Promise<ConfluenceCountsByAccount> {
  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T23:59:59.999Z`);
  const [createdRows, updatedRows] = await Promise.all([
    prisma.confluencePageActivity.groupBy({
      by: ["creatorAccountId"],
      where: { pageCreatedAt: { gte: start, lte: end }, creatorAccountId: { not: null } },
      _count: { _all: true },
    }),
    prisma.confluencePageActivity.groupBy({
      by: ["lastUpdaterAccountId"],
      where: { pageUpdatedAt: { gte: start, lte: end }, lastUpdaterAccountId: { not: null } },
      _count: { _all: true },
    }),
  ]);
  const counts: ConfluenceCountsByAccount = new Map();
  for (const r of createdRows) {
    if (!r.creatorAccountId) continue;
    const cur = counts.get(r.creatorAccountId) ?? { created: 0, updated: 0 };
    cur.created = r._count._all;
    counts.set(r.creatorAccountId, cur);
  }
  for (const r of updatedRows) {
    if (!r.lastUpdaterAccountId) continue;
    const cur = counts.get(r.lastUpdaterAccountId) ?? { created: 0, updated: 0 };
    cur.updated = r._count._all;
    counts.set(r.lastUpdaterAccountId, cur);
  }
  return counts;
}

type SnapshotRow = { pageId: string; title: string | null; webui: string | null };

const byPageDateDesc = (a: ConfluencePageItem, b: ConfluencePageItem) =>
  (a.date ?? "") < (b.date ?? "") ? 1 : (a.date ?? "") > (b.date ?? "") ? -1 : 0;

/**
 * The pages one account created/last-updated in [startDate, endDate].
 * `siteUrl` (jira.url) turns the stored relative `webui` into a full link,
 * matching the live-fetch path's URLs.
 */
export async function loadConfluencePersonPageList(
  startDate: string,
  endDate: string,
  accountId: string,
  siteUrl: string
): Promise<{ created: ConfluencePageItem[]; updated: ConfluencePageItem[] }> {
  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T23:59:59.999Z`);
  const toItem = (row: SnapshotRow, date: string): ConfluencePageItem => ({
    id: row.pageId,
    title: row.title ?? "Untitled",
    webui: row.webui ? `${siteUrl}/wiki${row.webui}` : null,
    date,
  });

  const [createdRows, updatedRows] = await Promise.all([
    prisma.confluencePageActivity.findMany({
      where: { creatorAccountId: accountId, pageCreatedAt: { gte: start, lte: end } },
      select: { pageId: true, title: true, webui: true, pageCreatedAt: true },
    }),
    prisma.confluencePageActivity.findMany({
      where: { lastUpdaterAccountId: accountId, pageUpdatedAt: { gte: start, lte: end } },
      select: { pageId: true, title: true, webui: true, pageUpdatedAt: true },
    }),
  ]);

  return {
    created: createdRows.map((r) => toItem(r, r.pageCreatedAt!.toISOString())).sort(byPageDateDesc),
    updated: updatedRows.map((r) => toItem(r, r.pageUpdatedAt!.toISOString())).sort(byPageDateDesc),
  };
}

/**
 * Per-account, per-time-bucket created/updated counts + drill-down page
 * lists. `visibleAccountIds` null = all accounts.
 */
export async function loadConfluencePersonBuckets(
  startDate: string,
  endDate: string,
  granularity: Granularity,
  visibleAccountIds: Set<string> | null
): Promise<{ byAccount: ConfluencePersonBuckets; pagesByAccount: ConfluencePersonPages }> {
  const start = new Date(`${startDate}T00:00:00.000Z`);
  const end = new Date(`${endDate}T23:59:59.999Z`);
  const [createdRows, updatedRows] = await Promise.all([
    prisma.confluencePageActivity.findMany({
      where: { pageCreatedAt: { gte: start, lte: end }, creatorAccountId: { not: null } },
      select: { pageId: true, title: true, webui: true, creatorAccountId: true, pageCreatedAt: true },
    }),
    prisma.confluencePageActivity.findMany({
      where: { pageUpdatedAt: { gte: start, lte: end }, lastUpdaterAccountId: { not: null } },
      select: { pageId: true, title: true, webui: true, lastUpdaterAccountId: true, pageUpdatedAt: true },
    }),
  ]);

  const byAccount: ConfluencePersonBuckets = new Map();
  const ensure = (acc: string) => {
    let rec = byAccount.get(acc);
    if (!rec) {
      rec = { created: new Map(), updated: new Map() };
      byAccount.set(acc, rec);
    }
    return rec;
  };
  const add = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1);

  const pagesByAccount: ConfluencePersonPages = new Map();
  const ensurePages = (acc: string) => {
    let rec = pagesByAccount.get(acc);
    if (!rec) {
      rec = { created: [], updated: [] };
      pagesByAccount.set(acc, rec);
    }
    return rec;
  };
  const pushPage = (list: ConfluencePageItem[], row: SnapshotRow, date: string) => {
    if (list.length >= CONFLUENCE_PAGES_PER_KIND_CAP) return;
    list.push({ id: row.pageId, title: row.title ?? "Untitled", webui: row.webui ?? null, date });
  };

  for (const r of createdRows) {
    if (!r.creatorAccountId || !r.pageCreatedAt) continue;
    if (visibleAccountIds && !visibleAccountIds.has(r.creatorAccountId)) continue;
    const dateIso = r.pageCreatedAt.toISOString();
    add(ensure(r.creatorAccountId).created, bucketStart(r.pageCreatedAt, granularity));
    pushPage(ensurePages(r.creatorAccountId).created, r, dateIso);
  }
  for (const r of updatedRows) {
    if (!r.lastUpdaterAccountId || !r.pageUpdatedAt) continue;
    if (visibleAccountIds && !visibleAccountIds.has(r.lastUpdaterAccountId)) continue;
    const dateIso = r.pageUpdatedAt.toISOString();
    add(ensure(r.lastUpdaterAccountId).updated, bucketStart(r.pageUpdatedAt, granularity));
    pushPage(ensurePages(r.lastUpdaterAccountId).updated, r, dateIso);
  }

  for (const rec of pagesByAccount.values()) {
    rec.created.sort(byPageDateDesc);
    rec.updated.sort(byPageDateDesc);
  }

  return { byAccount, pagesByAccount };
}
