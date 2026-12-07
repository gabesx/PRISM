/**
 * TCMS test evidence for Quality Coverage, read through the shared TCMS client and kept in the shared read-through cache. Server-side only.
 *
 * What it reads: the test case list, the test run list (te-tcms PAGINATES this one: it is read page by page against the response's own `meta`, and
 * anything it could not list is reported as incomplete, never silently dropped), and the detail of each run that can hold results (te-tcms has no bulk results endpoint, so this is
 * one request per run, capped, never one per page view or per requirement). What it keeps: a small normalised snapshot (no titles, no steps, no comments)
 * built by the pure model in lib/quality/testcoverage/tcmsEvidence.ts.
 *
 * Caching. The snapshot is cached with `cached()` from lib/performance/cache: memory in this process and, when UPSTASH_REDIS_REST_* is configured, Redis
 * shared across instances. TCMS data is not viewer-specific, so the cache holds it UNSCOPED; viewer scoping happens afterwards, in the caller, when the
 * snapshot is matched to the requirements the viewer may see. A failed read is never cached. Three more rules keep Quality Coverage from depending on TCMS:
 *   - last good copy: if TCMS is unreachable the last snapshot this process built is served, marked stale with its age, instead of an error;
 *   - failure memory: after a failed build no further attempt is made for FAILURE_PAUSE_MS, so an outage cannot cost every page view a timeout;
 *   - deadline: a cold build that is still running after WAIT_MS is not waited for ("warming"); it keeps running and the next view finds it in the cache.
 */
import { createHash } from "node:crypto";
import { cached, CACHE_STORE_NAME } from "@/lib/performance/cache";
import { resolveTcmsClient } from "./connection";
import type { TcmsApiFailure } from "./client";
import { buildEvidence, selectRunsToRead, type Freshness, type LoadResult, type RawCase, type RawRun, type RawRunDetail, type TcmsEvidenceSnapshot } from "@/lib/quality/testcoverage/tcmsEvidence";

export const TTL_MINUTES = 15;
export const WAIT_MS = 8_000;
export const FAILURE_PAUSE_MS = 60_000;
/** A manual refresh inside this window of the last build is ignored, so the button cannot be used to hammer TCMS. */
export const REFRESH_FLOOR_MS = 60_000;

export type { Freshness };
export type TcmsEvidenceResult = LoadResult;

class BuildFailed extends Error {
  constructor(readonly reason: TcmsApiFailure) {
    super(`TCMS evidence build failed: ${reason}`);
  }
}

type Memo = { lastGood: { snapshot: TcmsEvidenceSnapshot; baseUrl: string } | null; failure: { reason: TcmsApiFailure; at: number } | null };
const memo: Memo = { lastGood: null, failure: null };

/** For tests. */
export function resetTcmsEvidenceMemo(): void {
  memo.lastGood = null;
  memo.failure = null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Coerce what te-tcms returned, dropping rows that do not have the fields the model relies on: a changed TCMS loses rows, it does not break the page. */
const toCases = (rows: unknown[]): RawCase[] => rows.flatMap((r) => (isObject(r) && int(r.id) !== null ? [{ id: int(r.id) as number, jiraKey: str(r.jiraKey), labels: str(r.labels) }] : []));
const toRuns = (rows: unknown[]): RawRun[] => rows.flatMap((r) => (isObject(r) && int(r.id) !== null && typeof r.status === "string" ? [{ id: int(r.id) as number, status: r.status, deletedAt: str(r.deletedAt), startedAt: str(r.startedAt), completedAt: str(r.completedAt), updatedAt: str(r.updatedAt), createdAt: str(r.createdAt) }] : []));
function toDetail(d: unknown): RawRunDetail | null {
  if (!isObject(d) || int(d.id) === null || typeof d.status !== "string" || !Array.isArray(d.cases)) return null;
  const cases = d.cases.flatMap((c) => (isObject(c) && int(c.testCaseId) !== null && typeof c.status === "string" ? [{ testCaseId: int(c.testCaseId) as number, status: c.status }] : []));
  return { id: int(d.id) as number, status: d.status, deletedAt: str(d.deletedAt), startedAt: str(d.startedAt), completedAt: str(d.completedAt), updatedAt: str(d.updatedAt), createdAt: str(d.createdAt), cases };
}

export const RUN_PAGE_SIZE = 100;
export const MAX_RUN_PAGES = 20;

type Client = Extract<Awaited<ReturnType<typeof resolveTcmsClient>>, { ok: true }>["client"];

/** Every run TCMS will list, or null when the first page fails. Pages 2..n are read against meta.totalPages; a page that fails leaves the list short of meta.total, which the snapshot reports. */
async function listRuns(client: Client): Promise<{ runs: RawRun[]; total: number | null } | null> {
  const first = await client.get<unknown[]>("testRuns", { query: { page: 1, pageSize: RUN_PAGE_SIZE } });
  if (!first.ok) return null;
  const byId = new Map<number, RawRun>();
  for (const r of toRuns(first.data)) byId.set(r.id, r);
  const total = int(first.meta?.total) ?? (first.meta?.total === 0 ? 0 : null);
  const pages = Math.min(int(first.meta?.totalPages) ?? 1, MAX_RUN_PAGES);
  const rest = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, i) => client.get<unknown[]>("testRuns", { query: { page: i + 2, pageSize: RUN_PAGE_SIZE } })));
  // A run created while paging shifts the offsets and can repeat one: the map keeps each id once.
  for (const res of rest) if (res.ok) for (const r of toRuns(res.data)) byId.set(r.id, r);
  return { runs: [...byId.values()], total };
}

async function build(client: Client, now: Date): Promise<TcmsEvidenceSnapshot> {
  // The client allows three requests in flight and queues the rest, so firing them all at once is safe and does not exceed that cap.
  const [casesRes, listed] = await Promise.all([client.get<unknown[]>("testCases"), listRuns(client)]);
  if (!casesRes.ok) throw new BuildFailed(casesRes.reason);
  const cases = toCases(casesRes.data);
  if (!listed) return buildEvidence({ cases, runList: null, details: [], unreadable: 0, now });
  const runList = listed.runs;
  const toRead = selectRunsToRead(runList);
  const reads = await Promise.all(toRead.map((r) => client.get<unknown>("testRun", { id: r.id })));
  const details: RawRunDetail[] = [];
  let unreadable = 0;
  for (const res of reads) {
    const d = res.ok ? toDetail(res.data) : null;
    if (d) details.push(d);
    else unreadable++;
  }
  return buildEvidence({ cases, runList, details, unreadable, runsTotal: listed.total, now });
}

const ageOf = (snapshot: TcmsEvidenceSnapshot, now: number): number => Math.max(0, Math.round((now - Date.parse(snapshot.fetchedAt)) / 1000));

/** `refresh` asks for a rebuild; it is honoured at most once per REFRESH_FLOOR_MS. `now` and `waitMs` exist for tests. */
export async function loadTcmsEvidence(opts: { refresh?: boolean; now?: () => number; waitMs?: number } = {}): Promise<TcmsEvidenceResult> {
  const clock = opts.now ?? Date.now;
  const conn = await resolveTcmsClient();
  if (!conn.ok) return { ok: false, reason: conn.reason };
  const store: Freshness["cacheStore"] = CACHE_STORE_NAME === "redis" ? "redis" : "memory";

  const fallback = (reason: TcmsApiFailure): TcmsEvidenceResult => {
    const g = memo.lastGood;
    if (!g || g.baseUrl !== conn.baseUrl) return { ok: false, reason };
    return { ok: true, snapshot: g.snapshot, freshness: { fetchedAt: g.snapshot.fetchedAt, ageSeconds: ageOf(g.snapshot, clock()), source: "last_good", stale: true, cacheStore: store, failure: reason } };
  };

  // After a failure, do not try again for a while: the client's own cool-down is short and a timeout costs the whole wait.
  if (memo.failure && clock() - memo.failure.at < FAILURE_PAUSE_MS) return fallback(memo.failure.reason);

  const lastGoodAge = memo.lastGood ? clock() - Date.parse(memo.lastGood.snapshot.fetchedAt) : Infinity;
  const refresh = !!opts.refresh && lastGoodAge >= REFRESH_FLOOR_MS;
  // The whole address, hashed: a truncated prefix let two different TCMS paths share one entry.
  const baseKey = `tcms-evidence:${createHash("sha256").update(conn.baseUrl).digest("hex").slice(0, 24)}`;

  const pending = cached<TcmsEvidenceSnapshot>(baseKey, TTL_MINUTES, refresh, () => build(conn.client, new Date(clock())));
  const waitMs = opts.waitMs ?? WAIT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"warming">((resolve) => { timer = setTimeout(() => resolve("warming"), waitMs); });
  try {
    const first = await Promise.race([pending, deadline]);
    if (first === "warming") {
      // Keep the build running (the cache stores it when it finishes) but make sure its failure is remembered and never unhandled.
      pending.then((o) => { memo.lastGood = { snapshot: o.value, baseUrl: conn.baseUrl }; memo.failure = null; }, (e) => { if (e instanceof BuildFailed) memo.failure = { reason: e.reason, at: clock() }; });
      return memo.lastGood && memo.lastGood.baseUrl === conn.baseUrl ? fallback("timeout") : { ok: false, reason: "warming" };
    }
    memo.lastGood = { snapshot: first.value, baseUrl: conn.baseUrl };
    memo.failure = null;
    const age = ageOf(first.value, clock());
    return { ok: true, snapshot: first.value, freshness: { fetchedAt: first.value.fetchedAt, ageSeconds: age, source: first.refreshed ? "live" : "cache", stale: false, cacheStore: store, failure: null } };
  } catch (e) {
    const reason: TcmsApiFailure = e instanceof BuildFailed ? e.reason : "error";
    if (!(e instanceof BuildFailed)) console.warn("[tcms-evidence] unexpected failure while building the snapshot");
    memo.failure = { reason, at: clock() };
    return fallback(reason);
  } finally {
    clearTimeout(timer);
  }
}
