import { gzipSync, gunzipSync } from "node:zlib";
import { Redis } from "@upstash/redis";
import { getCacheVersion } from "@/lib/settings";

// PRD §9 — read-through cache with a global version prefix.
//
// Two layers:
//   L1: per-process memory — free, but dies with the serverless instance.
//   L2: Upstash Redis (REST) — shared across instances/regions, so one
//       instance's expensive build serves everyone. Enabled when the
//       UPSTASH_REDIS_REST_* (or Vercel Marketplace KV_REST_API_*) env vars
//       exist; otherwise the cache is memory-only (local dev default).
// Redis failures degrade to a rebuild instead of erroring — the cache is an
// optimization, never a dependency.

const redisUrl = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const redis =
  redisUrl && redisToken ? new Redis({ url: redisUrl, token: redisToken }) : null;

export const CACHE_STORE_NAME = redis ? "redis" : "memory";

const memory = new Map<string, { expiresAt: number; value: unknown }>();
// Concurrent misses for the same key (dashboard + events on one page load)
// share one `build()` so they cannot each re-read Postgres.
const inflight = new Map<string, Promise<CacheOutcome<unknown>>>();
// L1 entries hydrated from Redis get a short TTL so a `refresh=true` rebuild
// done by another instance propagates within a minute.
const L1_FROM_REDIS_TTL_MS = 60_000;

function sweepMemory(currentVersion: number): void {
  if (memory.size <= 500) return;
  const now = Date.now();
  for (const [k, v] of memory) {
    if (v.expiresAt <= now || !k.startsWith(`v${currentVersion}:`)) memory.delete(k);
  }
}

export type CacheOutcome<T> = { value: T; refreshed: boolean; version: number };

// Upstash REST requests are capped around ~1 MB; stay well under it so a big
// issue set degrades to a deliberate, logged skip instead of a failed SET
// that reads (from the warn text alone) like any other transient error.
export const REDIS_VALUE_SIZE_CAP_BYTES = 800_000;

const GZIP_MARKER = "__cache_gz" as const;
type GzipEnvelope = { [GZIP_MARKER]: 1; d: string };

export function cacheValueByteSize(value: unknown): number | null {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).length;
  } catch {
    return null; // circular/non-serializable — let redis.set's own error handling take it
  }
}

function isGzipEnvelope(value: unknown): value is GzipEnvelope {
  if (!value || typeof value !== "object") return false;
  const rec = value as Record<string, unknown>;
  return rec[GZIP_MARKER] === 1 && typeof rec.d === "string";
}

function gzipEnvelope(json: string): GzipEnvelope {
  return { [GZIP_MARKER]: 1, d: gzipSync(Buffer.from(json, "utf8"), { level: 6 }).toString("base64") };
}

function unzipEnvelope(env: GzipEnvelope): unknown {
  return JSON.parse(gunzipSync(Buffer.from(env.d, "base64")).toString("utf8"));
}

export type RedisStorePlan =
  | { action: "skip"; rawBytes: number; storedBytes: null; compressed: false }
  | { action: "set"; rawBytes: number; storedBytes: number; compressed: boolean };

/**
 * Decide whether a value can go in Redis without raising the 800 KB cap.
 * Over-cap values are gzipped; if the envelope still exceeds the cap we skip
 * Redis (L1 memory still serves this isolate).
 */
export function planRedisStore(value: unknown): RedisStorePlan | { action: "unknown"; rawBytes: null; storedBytes: null; compressed: false } {
  const rawBytes = cacheValueByteSize(value);
  if (rawBytes === null) {
    return { action: "unknown", rawBytes: null, storedBytes: null, compressed: false };
  }
  if (rawBytes <= REDIS_VALUE_SIZE_CAP_BYTES) {
    return { action: "set", rawBytes, storedBytes: rawBytes, compressed: false };
  }
  try {
    const env = gzipEnvelope(JSON.stringify(value));
    const storedBytes = cacheValueByteSize(env);
    if (storedBytes !== null && storedBytes <= REDIS_VALUE_SIZE_CAP_BYTES) {
      return { action: "set", rawBytes, storedBytes, compressed: true };
    }
    return { action: "skip", rawBytes, storedBytes: null, compressed: false };
  } catch {
    return { action: "skip", rawBytes, storedBytes: null, compressed: false };
  }
}

function logRedisStore(key: string, plan: Exclude<ReturnType<typeof planRedisStore>, { action: "unknown" }>): void {
  const stored = plan.action === "set";
  const line =
    `[cache] redis SET key=${key} rawBytes=${plan.rawBytes} storedBytes=${plan.storedBytes ?? "n/a"} ` +
    `stored=${stored} compressed=${plan.compressed}`;
  if (stored) console.info(line);
  else console.warn(`${line} — over the ${REDIS_VALUE_SIZE_CAP_BYTES}-byte cap (serving from memory only)`);
}

function reviveRedisValue<T>(remote: T): T {
  return (isGzipEnvelope(remote) ? unzipEnvelope(remote) : remote) as T;
}

async function cachedUncoalesced<T>(
  logicalKey: string,
  ttlMinutes: number,
  refresh: boolean,
  build: () => Promise<T>
): Promise<CacheOutcome<T>> {
  const version = await getCacheVersion();
  const key = `v${version}:${logicalKey}`;
  const ttlMs = ttlMinutes * 60_000;

  if (!refresh && ttlMinutes > 0) {
    const hit = memory.get(key);
    if (hit && hit.expiresAt > Date.now()) {
      return { value: hit.value as T, refreshed: false, version };
    }
    if (redis) {
      try {
        const remote = await redis.get<T>(key);
        if (remote !== null && remote !== undefined) {
          const value = reviveRedisValue(remote);
          memory.set(key, {
            expiresAt: Date.now() + Math.min(ttlMs, L1_FROM_REDIS_TTL_MS),
            value,
          });
          return { value, refreshed: false, version };
        }
      } catch (error) {
        console.warn("[cache] redis get failed — rebuilding:", error);
      }
    }
  }

  const value = await build();
  if (ttlMinutes > 0) {
    memory.set(key, { expiresAt: Date.now() + ttlMs, value });
    sweepMemory(version);
    if (redis) {
      const plan = planRedisStore(value);
      if (plan.action === "unknown") {
        try {
          await redis.set(key, value, { ex: ttlMinutes * 60 });
          console.info(`[cache] redis SET key=${key} rawBytes=unknown storedBytes=unknown stored=true compressed=false`);
        } catch (error) {
          console.warn("[cache] redis set failed — serving from memory only:", error);
        }
      } else {
        logRedisStore(key, plan);
        if (plan.action === "set") {
          try {
            const toStore = plan.compressed ? gzipEnvelope(JSON.stringify(value)) : value;
            await redis.set(key, toStore, { ex: ttlMinutes * 60 });
          } catch (error) {
            console.warn("[cache] redis set failed — serving from memory only:", error);
          }
        }
      }
    }
  }
  return { value, refreshed: true, version };
}

export async function cached<T>(
  logicalKey: string,
  ttlMinutes: number,
  refresh: boolean,
  build: () => Promise<T>
): Promise<CacheOutcome<T>> {
  const coalesceKey = `${logicalKey}:ttl${ttlMinutes}:r${refresh ? 1 : 0}`;
  const existing = inflight.get(coalesceKey);
  if (existing) return existing as Promise<CacheOutcome<T>>;
  const pending = cachedUncoalesced(logicalKey, ttlMinutes, refresh, build).finally(() => {
    inflight.delete(coalesceKey);
  });
  inflight.set(coalesceKey, pending);
  return pending;
}

/**
 * `Cache-Control` for a GET response that is visibility-scoped per session
 * cookie (§2.4). Always `private, no-store`: `private` alone only keeps a
 * shared/public cache (a CDN, a proxy) from storing it — a browser's own
 * HTTP cache is keyed by URL, not by cookie, so a `max-age` here let one
 * signed-in browser replay a *different* session's response for the same
 * URL (e.g. an admin's unscoped payload served back to a manager who signs
 * in afterward on the same machine, before the window expired), without the
 * request ever reaching the scoped server code. `ttlMinutes` is accepted for
 * call-site symmetry with `cached()`, but no longer changes the header — the
 * real caching win already happens server-side via `cached()`; this only
 * ever skipped a network round-trip, at the cost of that leak.
 */
export function privateCacheControl(ttlMinutes: number): string {
  void ttlMinutes;
  return "private, no-store";
}
