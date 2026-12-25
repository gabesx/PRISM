import { randomUUID } from "node:crypto";
import { prisma } from "@/lib/db";
import { QUEUE_DEBOUNCE_MS, QUEUE_LEASE_MS, QUEUE_MAX_ATTEMPTS } from "../constants";

// The dirty-pull-request queue. One row per (repository, pull request): any number of events for the same pull request collapse into one
// refresh, which re-reads GitHub, so a delayed, duplicated or out-of-order event can never write stale data. Leased like the webhook inbox.
//
//   enqueue (event, sweep, backfill) --> claim (lease) --> refresh --> complete   (row removed)
//                                           |  \-- failure --> released with a backoff, attempts counted
//                                           \-- worker died: the lease lapses and the next pass takes it over
//
// An event that arrives WHILE a refresh is running must not be lost: enqueue stamps enqueued_at, and completion removes the row only if
// enqueued_at is still what the worker claimed; otherwise the row stays, due immediately, for one more refresh.

export type QueueReason = "webhook" | "checks" | "sweep" | "backfill";
const PRIORITY: Record<QueueReason, number> = { webhook: 1, checks: 2, sweep: 5, backfill: 8 };

export async function enqueue(repositoryId: number, prNumbers: number[], reason: QueueReason, opts: { delayMs?: number; now?: Date } = {}): Promise<number> {
  const numbers = [...new Set(prNumbers.filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (numbers.length === 0) return 0;
  const now = opts.now ?? new Date();
  const due = new Date(now.getTime() + (opts.delayMs ?? (reason === "webhook" || reason === "checks" ? QUEUE_DEBOUNCE_MS : 0)));
  await prisma.$executeRaw`
    INSERT INTO prism_sync_queue (repository_id, pr_number, reason, priority, enqueued_at, available_at)
    SELECT ${repositoryId}, n, ${reason}, ${PRIORITY[reason]}, ${now}, ${due} FROM unnest(${numbers}::int[]) AS n
    ON CONFLICT (repository_id, pr_number) DO UPDATE SET
      reason = CASE WHEN EXCLUDED.priority < prism_sync_queue.priority THEN EXCLUDED.reason ELSE prism_sync_queue.reason END,
      priority = LEAST(prism_sync_queue.priority, EXCLUDED.priority),
      enqueued_at = EXCLUDED.enqueued_at,
      available_at = LEAST(prism_sync_queue.available_at, EXCLUDED.available_at),
      attempts = CASE WHEN prism_sync_queue.attempts >= ${QUEUE_MAX_ATTEMPTS} THEN 0 ELSE prism_sync_queue.attempts END,
      last_error = NULL`;
  return numbers.length;
}

export type QueueItem = { id: number; repositoryId: number; prNumber: number; reason: string; attempts: number; enqueuedAt: Date; leaseToken: string };

/** Take up to `limit` due items under a lease. Items of a repository that is rate-limit paused are left alone. */
export async function claim(limit: number, now: Date = new Date(), leaseMs: number = QUEUE_LEASE_MS): Promise<QueueItem[]> {
  const token = randomUUID();
  const expires = new Date(now.getTime() + leaseMs);
  return prisma.$queryRaw<QueueItem[]>`
    UPDATE prism_sync_queue AS q
       SET lease_token = ${token}, lease_expires_at = ${expires}, attempts = q.attempts + 1
     WHERE q.id IN (
       SELECT i.id FROM prism_sync_queue i
        WHERE i.available_at <= ${now}
          AND (i.lease_token IS NULL OR i.lease_expires_at < ${now})
          AND i.attempts < ${QUEUE_MAX_ATTEMPTS}
          AND NOT EXISTS (SELECT 1 FROM prism_sync_state s WHERE s.repository_id = i.repository_id AND s.paused_until > ${now})
        ORDER BY i.priority, i.available_at, i.id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED)
    RETURNING q.id, q.repository_id AS "repositoryId", q.pr_number AS "prNumber", q.reason, q.attempts, q.enqueued_at AS "enqueuedAt", q.lease_token AS "leaseToken"`;
}

/** Finished. The row goes unless a newer event arrived during the refresh, in which case it stays due now (one more refresh). False if the lease was lost. */
export async function complete(item: QueueItem, now: Date = new Date()): Promise<boolean> {
  const removed = await prisma.prismSyncQueueItem.deleteMany({ where: { id: item.id, leaseToken: item.leaseToken, enqueuedAt: item.enqueuedAt } });
  if (removed.count === 1) return true;
  const kept = await prisma.prismSyncQueueItem.updateMany({ where: { id: item.id, leaseToken: item.leaseToken }, data: { leaseToken: null, leaseExpiresAt: null, availableAt: now, attempts: 0 } });
  return kept.count === 1;
}

/** A failed refresh goes back with a growing delay (30 s, 1 min, 2 min ... at most 1 h); after the last attempt it stays as a dead letter. */
export async function fail(item: QueueItem, code: string, now: Date = new Date()): Promise<boolean> {
  const delay = Math.min(30_000 * 2 ** Math.max(0, item.attempts - 1), 3_600_000);
  const r = await prisma.prismSyncQueueItem.updateMany({
    where: { id: item.id, leaseToken: item.leaseToken },
    data: { leaseToken: null, leaseExpiresAt: null, availableAt: new Date(now.getTime() + delay), lastError: code.slice(0, 60) },
  });
  return r.count === 1;
}

/** Not a failure (GitHub asked us to wait): give the item back, due when the pause ends, without counting the attempt. */
export async function release(item: QueueItem, until: Date): Promise<boolean> {
  const r = await prisma.prismSyncQueueItem.updateMany({
    where: { id: item.id, leaseToken: item.leaseToken },
    data: { leaseToken: null, leaseExpiresAt: null, availableAt: until, attempts: Math.max(0, item.attempts - 1) },
  });
  return r.count === 1;
}

/** Given up on: every attempt used, and no worker still busy with the last one. */
const deadWhere = (now: Date) => ({ attempts: { gte: QUEUE_MAX_ATTEMPTS }, OR: [{ leaseToken: null }, { leaseExpiresAt: { lt: now } }] });

/** Dead letters per repository. */
export async function deadByRepository(now: Date = new Date()): Promise<Map<number, number>> {
  const rows = await prisma.prismSyncQueueItem.groupBy({ by: ["repositoryId"], where: deadWhere(now), _count: { _all: true } });
  return new Map(rows.map((r) => [r.repositoryId, r._count._all]));
}

/** Put the dead letters of one repository (or of all) back in line, due now with all their attempts. Returns how many. */
export async function retryDead(repositoryId: number | null, now: Date = new Date()): Promise<number> {
  const r = await prisma.prismSyncQueueItem.updateMany({ where: { ...deadWhere(now), ...(repositoryId === null ? {} : { repositoryId }) }, data: { attempts: 0, availableAt: now, leaseToken: null, leaseExpiresAt: null, lastError: null } });
  return r.count;
}

export type QueueStats = { pending: number; inFlight: number; dead: number; oldestPendingSeconds: number | null };

export async function stats(now: Date = new Date()): Promise<QueueStats> {
  const [pending, inFlight, dead, oldest] = await Promise.all([
    prisma.prismSyncQueueItem.count({ where: { attempts: { lt: QUEUE_MAX_ATTEMPTS }, OR: [{ leaseToken: null }, { leaseExpiresAt: { lt: now } }] } }),
    prisma.prismSyncQueueItem.count({ where: { leaseToken: { not: null }, leaseExpiresAt: { gte: now } } }),
    prisma.prismSyncQueueItem.count({ where: deadWhere(now) }),
    prisma.prismSyncQueueItem.findFirst({ where: { attempts: { lt: QUEUE_MAX_ATTEMPTS } }, orderBy: { enqueuedAt: "asc" }, select: { enqueuedAt: true } }),
  ]);
  return { pending, inFlight, dead, oldestPendingSeconds: oldest ? Math.max(0, Math.floor((now.getTime() - oldest.enqueuedAt.getTime()) / 1000)) : null };
}

/** Dead letters older than a week are dropped (the next sweep or event re-enqueues the pull request if it still matters). */
export async function pruneDead(now: Date = new Date()): Promise<number> {
  const r = await prisma.prismSyncQueueItem.deleteMany({ where: { attempts: { gte: QUEUE_MAX_ATTEMPTS }, availableAt: { lt: new Date(now.getTime() - 7 * 86_400_000) } } });
  return r.count;
}
