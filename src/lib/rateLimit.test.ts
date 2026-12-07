import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearRateLimit, hitRateLimit, resetRateLimitMemory } from "@/lib/rateLimit";

// No UPSTASH_* env vars in test, so this exercises the in-memory path — the
// same one production uses when Redis is unconfigured or failing.

beforeEach(() => {
  resetRateLimitMemory();
  vi.useRealTimers();
});

describe("hitRateLimit", () => {
  it("allows attempts up to the limit and blocks past it", async () => {
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await hitRateLimit("k", 3, 60));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.count)).toEqual([1, 2, 3, 4]);
  });

  it("counts each key separately", async () => {
    await hitRateLimit("a", 1, 60);
    expect((await hitRateLimit("a", 1, 60)).allowed).toBe(false);
    expect((await hitRateLimit("b", 1, 60)).allowed).toBe(true);
  });

  it("reports the retry window", async () => {
    expect((await hitRateLimit("k", 1, 900)).retryAfterSeconds).toBe(900);
  });

  it("resets once the window elapses", async () => {
    vi.useFakeTimers();
    await hitRateLimit("k", 1, 60);
    expect((await hitRateLimit("k", 1, 60)).allowed).toBe(false);

    vi.advanceTimersByTime(61_000);
    const after = await hitRateLimit("k", 1, 60);
    expect(after.allowed).toBe(true);
    expect(after.count).toBe(1); // fresh window, not a continuation
  });

  it("does not reset early inside the window", async () => {
    vi.useFakeTimers();
    await hitRateLimit("k", 1, 60);
    vi.advanceTimersByTime(59_000);
    expect((await hitRateLimit("k", 1, 60)).allowed).toBe(false);
  });
});

describe("clearRateLimit", () => {
  it("drops the counter so the next attempt starts fresh", async () => {
    await hitRateLimit("k", 1, 60);
    expect((await hitRateLimit("k", 1, 60)).allowed).toBe(false);

    await clearRateLimit("k");
    expect((await hitRateLimit("k", 1, 60)).allowed).toBe(true);
  });

  it("is harmless on a key that was never hit", async () => {
    await expect(clearRateLimit("never")).resolves.toBeUndefined();
  });
});
