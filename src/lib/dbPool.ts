import { cpus } from "node:os";

/**
 * How wide a bulk job may fan out over the database.
 *
 * Prisma serves every query from a fixed pool (`connection_limit` on
 * DATABASE_URL — 10 on the Supabase transaction pooler, see .env.example) and
 * parks anything beyond it in a queue with a `pool_timeout` deadline (20s).
 *
 * Fanning a sync out wider than the pool therefore buys nothing: the surplus
 * writes only sit in the queue. What it does cost is every *other* query in
 * the process — including the single `user.findFirst()` behind
 * `getCurrentUser()` — which queues behind the batch and, once a sync runs
 * long enough, dies with P2024 "Timed out fetching a new connection from the
 * connection pool" on a page that itself does almost no database work.
 *
 * Per-call-site caps alone do not compose: two bulk jobs running at once (a
 * cron Jira sync and a hand-triggered SCM sync, say) each take their share and
 * together saturate the pool again. So the budget the operator set on
 * DATABASE_URL is instead *partitioned* into two pools — one for request
 * traffic, a smaller one for background jobs (see db.ts). Total connections to
 * Postgres are unchanged; a sync now physically cannot hold a connection a
 * page render needs, however many syncs run at once.
 */

/** Prisma's own default when `connection_limit` is absent from the URL. */
function defaultPoolSize(): number {
  return Math.max(1, cpus().length) * 2 + 1;
}

export function resolveDbPoolSize(databaseUrl: string | undefined = process.env.DATABASE_URL): number {
  const match = databaseUrl ? /[?&]connection_limit=(\d+)/i.exec(databaseUrl) : null;
  const parsed = match ? Number(match[1]) : Number.NaN;
  return Number.isInteger(parsed) && parsed > 0 ? parsed : defaultPoolSize();
}

/**
 * Split the configured budget into a request pool and a background-job pool.
 *
 * `sync: 0` means "too small to divide" — below four connections there is no
 * split that leaves both sides usable, so background work shares the request
 * client and the per-call-site cap below is the only guard.
 */
export function partitionDbPool(
  poolSize: number = resolveDbPoolSize(),
  override: string | undefined = process.env.SYNC_DB_CONNECTION_LIMIT
): { request: number; sync: number } {
  if (poolSize < 4) return { request: poolSize, sync: 0 };
  // Background jobs get ~30% by default: they are batch work whose wall time
  // nobody waits on, while every connection they hold is one a page render
  // could have used. Raise SYNC_DB_CONNECTION_LIMIT to trade page-latency
  // headroom back for sync throughput; it can never take the whole budget.
  const asked = Number(override);
  const sync = Number.isInteger(asked) && asked > 0 ? asked : Math.round(poolSize * 0.3);
  return { request: poolSize - Math.min(sync, poolSize - 1), sync: Math.min(sync, poolSize - 1) };
}

const partition = partitionDbPool();
export const REQUEST_POOL_SIZE = partition.request;
export const SYNC_POOL_SIZE = partition.sync;

/**
 * How wide one bulk job may fan out. With a dedicated pool that is the whole
 * of it — reserving headroom inside a pool nothing else draws from would only
 * slow the job down. Sharing the request pool (tiny budgets), it is half, so
 * page renders still have somewhere to go.
 */
export function bulkWriteConcurrency(poolSize: number = resolveDbPoolSize()): number {
  const { sync } = partitionDbPool(poolSize);
  return sync > 0 ? sync : Math.max(1, Math.floor(poolSize / 2));
}

export const DB_BULK_CONCURRENCY = bulkWriteConcurrency();

/** The same URL with `connection_limit` forced to `limit`. */
export function withConnectionLimit(databaseUrl: string | undefined, limit: number): string | undefined {
  if (!databaseUrl) return databaseUrl;
  const stripped = databaseUrl.replace(/([?&])connection_limit=\d+&?/gi, (_m, sep: string) =>
    _m.endsWith("&") ? sep : sep === "?" ? "?" : ""
  );
  const sep = stripped.includes("?") ? (stripped.endsWith("?") ? "" : "&") : "?";
  return `${stripped}${sep}connection_limit=${limit}`;
}

async function drain<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
  limit: number,
  settle: boolean
): Promise<PromiseSettledResult<R>[]> {
  const out = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  let failed = false;
  let firstError: unknown = null;

  const workerCount = Math.min(Math.max(1, Math.floor(limit)), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    for (;;) {
      if (failed && !settle) return;
      const i = next++;
      if (i >= items.length) return;
      try {
        out[i] = { status: "fulfilled", value: await fn(items[i], i) };
      } catch (reason) {
        out[i] = { status: "rejected", reason };
        if (!settle) {
          if (!failed) {
            failed = true;
            firstError = reason;
          }
          return;
        }
      }
    }
  });

  await Promise.all(workers);
  if (failed && !settle) throw firstError;
  return out;
}

/**
 * `Promise.all(items.map(fn))` with the fan-out capped at the pool's share.
 * Results keep input order; the first rejection is rethrown once the
 * already-started calls have settled (Promise.all doesn't cancel either).
 */
export async function mapPooled<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
  limit: number = DB_BULK_CONCURRENCY
): Promise<R[]> {
  const results = await drain(items, fn, limit, false);
  return results.map((r) => (r as PromiseFulfilledResult<R>).value);
}

/** `Promise.allSettled` shape, same cap — for jobs that isolate per-row failures. */
export function mapPooledSettled<T, R>(
  items: readonly T[],
  fn: (item: T, index: number) => Promise<R>,
  limit: number = DB_BULK_CONCURRENCY
): Promise<PromiseSettledResult<R>[]> {
  return drain(items, fn, limit, true);
}
