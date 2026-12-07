import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * What the sign-in and QA limits do with and without a shared Redis, using a fake Upstash client so no network
 * is involved. Each "instance" is a fresh copy of the module, as two serverless instances would be.
 */

const store = new Map<string, number>();
let redisDown = false;
vi.mock("@upstash/redis", () => ({
  Redis: class {
    async incr(key: string) {
      if (redisDown) throw new Error("connect ECONNREFUSED");
      store.set(key, (store.get(key) ?? 0) + 1);
      return store.get(key)!;
    }
    async expire() {
      if (redisDown) throw new Error("connect ECONNREFUSED");
      return 1;
    }
    async del(key: string) {
      store.delete(key);
      return 1;
    }
  },
}));

async function instance(env: Record<string, string>) {
  vi.resetModules();
  for (const k of ["UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "KV_REST_API_URL", "KV_REST_API_TOKEN"]) vi.stubEnv(k, "");
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return import("@/lib/rateLimit");
}
const configured = { UPSTASH_REDIS_REST_URL: "https://redis.test", UPSTASH_REDIS_REST_TOKEN: "t" };

beforeEach(() => {
  store.clear();
  redisDown = false;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("with Upstash configured", () => {
  it("is shared: attempts on two instances count together, so the sixth attempt overall is refused", async () => {
    const a = await instance(configured);
    const b = await instance(configured);
    expect(a.rateLimitBackend()).toBe("redis");
    const results = [];
    for (let i = 0; i < 6; i++) results.push((await (i % 2 === 0 ? a : b).hitRateLimit("login:email:x", 5, 900)).allowed);
    expect(results).toEqual([true, true, true, true, true, false]);
  });

  it("also accepts the Vercel Marketplace variable names", async () => {
    const m = await instance({ KV_REST_API_URL: "https://redis.test", KV_REST_API_TOKEN: "t" });
    expect(m.rateLimitBackend()).toBe("redis");
  });

  it("a clear on one instance clears for the other", async () => {
    const a = await instance(configured);
    const b = await instance(configured);
    await a.hitRateLimit("k", 1, 60);
    expect((await b.hitRateLimit("k", 1, 60)).allowed).toBe(false);
    await b.clearRateLimit("k");
    expect((await a.hitRateLimit("k", 1, 60)).allowed).toBe(true);
  });

  it("when Redis fails it says so, keeps limiting in this instance's memory, and does not lock anyone out", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const a = await instance(configured);
    redisDown = true;
    const results = [];
    for (let i = 0; i < 4; i++) results.push((await a.hitRateLimit("k", 3, 60)).allowed);
    expect(results).toEqual([true, true, true, false]); // still limited, per instance
    expect(warn.mock.calls[0][0]).toMatch(/Redis failed: this instance is counting in memory only/);
    redisDown = false;
    expect((await a.hitRateLimit("fresh", 3, 60)).allowed).toBe(true); // recovers by itself
  });
});

describe("without Upstash", () => {
  it("is per instance: the same six attempts spread over two instances are never refused", async () => {
    const a = await instance({});
    const b = await instance({});
    expect(a.rateLimitBackend()).toBe("memory");
    const results = [];
    for (let i = 0; i < 6; i++) results.push((await (i % 2 === 0 ? a : b).hitRateLimit("login:email:x", 5, 900)).allowed);
    expect(results.every(Boolean)).toBe(true);
  });

  it("warns once in production that limits are not shared, and never in development", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const prod = await instance({ NODE_ENV: "production" });
    await prod.hitRateLimit("a", 5, 60);
    await prod.hitRateLimit("b", 5, 60);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/Upstash Redis is not configured.*per server instance/);
    warn.mockClear();
    const dev = await instance({ NODE_ENV: "development" });
    await dev.hitRateLimit("a", 5, 60);
    expect(warn).not.toHaveBeenCalled();
  });

  it("does not warn when Redis is configured", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const prod = await instance({ NODE_ENV: "production", ...configured });
    await prod.hitRateLimit("a", 5, 60);
    expect(warn).not.toHaveBeenCalled();
  });
});
