import { Redis } from "@upstash/redis";

/**
 * Fixed-window counter for abuse-prone endpoints (login).
 *
 * Mirrors the cache module's storage choice: Upstash Redis when configured,
 * per-process memory otherwise. Unlike the cache, a Redis failure here must NOT
 * degrade to "allow" silently forever — but it also must not lock everyone out
 * of the app, so a failed Redis call falls back to the in-memory counter, which
 * still throttles a single instance.
 *
 * Fixed-window, not sliding: an attacker can burst 2× the limit across a window
 * boundary. That is an accepted trade for a counter with one round trip and no
 * background sweep — it still turns unlimited online guessing into a handful of
 * attempts per minute.
 */

const redisUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const redis =
  redisUrl && redisToken ? new Redis({ url: redisUrl, token: redisToken }) : null;

const memory = new Map<string, { count: number; resetAt: number }>();

/** Which store the limits are counted in right now: shared Redis, or this server instance's memory only. */
export const rateLimitBackend = (): "redis" | "memory" => (redis ? "redis" : "memory");

let warnedNoRedis = false;
function warnIfUnshared(): void {
  if (redis || warnedNoRedis || process.env.NODE_ENV !== "production") return;
  warnedNoRedis = true;
  console.warn(
    "[rateLimit] Upstash Redis is not configured (UPSTASH_REDIS_REST_URL/_TOKEN or KV_REST_API_URL/_TOKEN): rate limits are counted per server " +
      "instance, so on a multi-instance deployment the real limits are higher than configured."
  );
}

function sweepMemory(now: number): void {
  if (memory.size <= 5000) return;
  for (const [k, v] of memory) if (v.resetAt <= now) memory.delete(k);
}

function hitMemory(key: string, windowMs: number, now: number): number {
  const existing = memory.get(key);
  if (!existing || existing.resetAt <= now) {
    memory.set(key, { count: 1, resetAt: now + windowMs });
    sweepMemory(now);
    return 1;
  }
  existing.count += 1;
  return existing.count;
}

export type RateLimitResult = {
  allowed: boolean;
  /** Attempts used in the current window. */
  count: number;
  /** Seconds until the window resets — for the Retry-After header. */
  retryAfterSeconds: number;
};

/**
 * Count one attempt against `key` and report whether it is within `limit`.
 * Call only on *failed* attempts so a busy legitimate user is never throttled.
 */
export async function hitRateLimit(
  key: string,
  limit: number,
  windowSeconds: number
): Promise<RateLimitResult> {
  warnIfUnshared();
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  const namespaced = `ratelimit:${key}`;

  let count: number;
  if (redis) {
    try {
      count = await redis.incr(namespaced);
      // Only the first hit in a window sets the TTL, so the window is fixed
      // rather than sliding forward on every attempt.
      if (count === 1) await redis.expire(namespaced, windowSeconds);
    } catch (error) {
      console.warn("[rateLimit] Redis failed: this instance is counting in memory only, so limits are per instance until Redis recovers:", error);
      count = hitMemory(namespaced, windowMs, now);
    }
  } else {
    count = hitMemory(namespaced, windowMs, now);
  }

  return {
    allowed: count <= limit,
    count,
    retryAfterSeconds: windowSeconds,
  };
}

/** Drop a key's counter — call after a successful attempt. */
export async function clearRateLimit(key: string): Promise<void> {
  const namespaced = `ratelimit:${key}`;
  memory.delete(namespaced);
  if (redis) {
    try {
      await redis.del(namespaced);
    } catch {
      // best effort — the window will expire on its own
    }
  }
}

/** Test seam: drop all in-memory counters. */
export function resetRateLimitMemory(): void {
  memory.clear();
}
