import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redisSet = vi.fn();
const redisGet = vi.fn();

vi.mock("@upstash/redis", () => ({
  Redis: vi.fn().mockImplementation(function RedisMock() {
    return { get: redisGet, set: redisSet };
  }),
}));
vi.mock("@/lib/settings", () => ({ getCacheVersion: vi.fn().mockResolvedValue(1) }));

// `cached()` reads UPSTASH_REDIS_REST_URL/TOKEN at module load to decide
// whether Redis is enabled, so each test re-imports the module after setting
// env — a static top-level import would run before these env vars are set.
describe("cached — Redis size cap", () => {
  beforeEach(() => {
    vi.resetModules();
    redisSet.mockReset();
    redisGet.mockReset().mockResolvedValue(null);
    process.env.UPSTASH_REDIS_REST_URL = "https://example.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = "test-token";
  });

  afterEach(() => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
  });

  it("gzips over-cap compressible values so they still store under the cap", async () => {
    const { cached } = await import("@/lib/performance/cache");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const big = "x".repeat(900_000);

    await cached("big-key", 15, false, async () => big);

    expect(redisSet).toHaveBeenCalledTimes(1);
    const stored = redisSet.mock.calls[0][1] as { __cache_gz?: number };
    expect(stored.__cache_gz).toBe(1);
    expect(info).toHaveBeenCalledWith(expect.stringContaining("stored=true"));
    expect(info).toHaveBeenCalledWith(expect.stringContaining("compressed=true"));
    info.mockRestore();
  });

  it("skips Redis when even the gzip envelope exceeds the cap", async () => {
    const { planRedisStore, REDIS_VALUE_SIZE_CAP_BYTES } = await import("@/lib/performance/cache");
    const { randomBytes } = await import("node:crypto");
    const value = { blob: randomBytes(900_000).toString("base64") };
    const plan = planRedisStore(value);
    expect(plan.action).toBe("skip");
    expect(plan.rawBytes ?? 0).toBeGreaterThan(REDIS_VALUE_SIZE_CAP_BYTES);
  });

  it("revives a gzip envelope from Redis without rebuilding", async () => {
    const { gzipSync } = await import("node:zlib");
    const payload = { hello: "world", n: 42 };
    redisGet.mockResolvedValue({
      __cache_gz: 1,
      d: gzipSync(Buffer.from(JSON.stringify(payload), "utf8")).toString("base64"),
    });
    const { cached } = await import("@/lib/performance/cache");
    const build = vi.fn(async () => ({ hello: "nope", n: 0 }));
    const hit = await cached("gz-hit", 15, false, build);
    expect(build).not.toHaveBeenCalled();
    expect(hit.value).toEqual(payload);
    expect(hit.refreshed).toBe(false);
  });

  it("writes to Redis normally when the value is within the cap", async () => {
    const { cached } = await import("@/lib/performance/cache");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await cached("small-key", 15, false, async () => ({ small: true }));

    expect(redisSet).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(expect.stringContaining("stored=true"));
    info.mockRestore();
  });

  it("coalesces concurrent misses for the same key into one build", async () => {
    const { cached } = await import("@/lib/performance/cache");
    let builds = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const build = async () => {
      builds += 1;
      await gate;
      return { n: builds };
    };
    const a = cached("same-key", 15, false, build);
    const b = cached("same-key", 15, false, build);
    release();
    const [left, right] = await Promise.all([a, b]);
    expect(builds).toBe(1);
    expect(left.value).toEqual(right.value);
  });

  it("never attempts a size check or SET when caching is disabled (ttlMinutes <= 0)", async () => {
    const { cached } = await import("@/lib/performance/cache");

    await cached("no-cache-key", 0, false, async () => "x".repeat(900_000));

    expect(redisSet).not.toHaveBeenCalled();
  });
});

describe("privateCacheControl", () => {
  // Every response using this header is scoped per-actor by session cookie
  // (§2.4), but a browser's own HTTP cache is keyed by URL, not by cookie —
  // `private` only keeps shared caches (a CDN, a proxy) from storing it. A
  // `max-age` here let one signed-in browser replay another session's
  // response for the same URL (e.g. an admin's unscoped dashboard payload
  // served back to a manager who signs in afterward, before the window
  // expires) without a request ever reaching the scoped server code. Always
  // `no-store` regardless of `ttlMinutes` — the real caching win already
  // happens server-side via `cached()`; this only ever skipped a network
  // round-trip, at the cost of leaking cross-session data on a shared browser.
  it("always returns no-store, regardless of ttlMinutes", async () => {
    const { privateCacheControl } = await import("@/lib/performance/cache");

    expect(privateCacheControl(240)).toBe("private, no-store");
    expect(privateCacheControl(15)).toBe("private, no-store");
    expect(privateCacheControl(1)).toBe("private, no-store");
    expect(privateCacheControl(0)).toBe("private, no-store");
    expect(privateCacheControl(-1)).toBe("private, no-store");
  });
});
