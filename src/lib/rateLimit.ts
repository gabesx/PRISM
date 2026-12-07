/**
 * Fixed-window counter for abuse-prone endpoints (bad webhook signatures, the manual connection check).
 *
 * Counted in this server instance's memory. PRISM runs as one instance behind the catalogue, which also rate-limits; if you run several
 * instances the real limits are higher than configured (each instance counts on its own).
 *
 * Fixed-window, not sliding: a burst of 2x the limit across a window boundary is an accepted trade for a counter with no background job.
 */

const memory = new Map<string, { count: number; resetAt: number }>();

function sweepMemory(now: number): void {
  if (memory.size <= 5000) return;
  for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
}

export type RateLimitResult = {
  allowed: boolean;
  /** Attempts used in the current window. */
  count: number;
  /** Seconds until the window resets, for the Retry-After header. */
  retryAfterSeconds: number;
};

/**
 * Count one attempt against `key` and report whether it is within `limit`.
 * Call only on *failed* attempts so a busy legitimate user is never throttled.
 */
export async function hitRateLimit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
  const now = Date.now();
  const namespaced = `ratelimit:${key}`;
  const existing = memory.get(namespaced);
  let count: number;
  if (!existing || existing.resetAt <= now) {
    memory.set(namespaced, { count: 1, resetAt: now + windowSeconds * 1000 });
    sweepMemory(now);
    count = 1;
  } else {
    existing.count += 1;
    count = existing.count;
  }
  return { allowed: count <= limit, count, retryAfterSeconds: windowSeconds };
}

/** Drop a key's counter. */
export async function clearRateLimit(key: string): Promise<void> {
  memory.delete(`ratelimit:${key}`);
}

/** Test seam: drop all in-memory counters. */
export function resetRateLimitMemory(): void {
  memory.clear();
}
