import { describe, expect, it } from "vitest";
import {
  bulkWriteConcurrency,
  mapPooled,
  mapPooledSettled,
  partitionDbPool,
  resolveDbPoolSize,
  withConnectionLimit,
} from "./dbPool";

const BASE = "postgresql://u:p@host:6543/postgres";

describe("resolveDbPoolSize", () => {
  it("reads connection_limit off the URL", () => {
    expect(resolveDbPoolSize(`${BASE}?pgbouncer=true&connection_limit=10&pool_timeout=20`)).toBe(10);
    expect(resolveDbPoolSize(`${BASE}?connection_limit=3`)).toBe(3);
  });

  it("falls back to Prisma's default when the parameter is absent or junk", () => {
    // Prisma's default is cpus*2+1, so only the "not the literal in the URL"
    // part is assertable here — what matters is that it is a usable size.
    expect(resolveDbPoolSize(`${BASE}?pgbouncer=true`)).toBeGreaterThan(0);
    expect(resolveDbPoolSize(`${BASE}?connection_limit=0`)).toBeGreaterThan(0);
    expect(resolveDbPoolSize(undefined)).toBeGreaterThan(0);
  });
});

describe("partitionDbPool", () => {
  it("carves a background-job pool out of the configured budget", () => {
    expect(partitionDbPool(10)).toEqual({ request: 7, sync: 3 });
    expect(partitionDbPool(17)).toEqual({ request: 12, sync: 5 });
  });

  it("never spends more than the operator configured", () => {
    for (const size of [4, 7, 10, 13, 17, 33]) {
      const { request, sync } = partitionDbPool(size);
      expect(request + sync).toBe(size);
      expect(request).toBeGreaterThan(0);
      expect(sync).toBeGreaterThan(0);
    }
  });

  it("honours SYNC_DB_CONNECTION_LIMIT but never lets it take the whole budget", () => {
    expect(partitionDbPool(10, "5")).toEqual({ request: 5, sync: 5 });
    expect(partitionDbPool(10, "99")).toEqual({ request: 1, sync: 9 });
    expect(partitionDbPool(10, "0")).toEqual({ request: 7, sync: 3 });
    expect(partitionDbPool(10, "junk")).toEqual({ request: 7, sync: 3 });
  });

  it("declines to split a budget too small to divide", () => {
    // sync: 0 means background work shares the request client, and the
    // per-job cap in mapPooled is the only guard.
    for (const size of [1, 2, 3]) {
      expect(partitionDbPool(size)).toEqual({ request: size, sync: 0 });
    }
  });
});

describe("bulkWriteConcurrency", () => {
  it("is the whole sync pool when there is one", () => {
    expect(bulkWriteConcurrency(10)).toBe(3);
    expect(bulkWriteConcurrency(17)).toBe(5);
  });

  it("falls back to half the shared pool when too small to split", () => {
    expect(bulkWriteConcurrency(3)).toBe(1);
  });

  it("never drops below one worker", () => {
    expect(bulkWriteConcurrency(1)).toBe(1);
  });
});

describe("withConnectionLimit", () => {
  it("replaces an existing connection_limit and keeps other parameters", () => {
    expect(withConnectionLimit(`${BASE}?pgbouncer=true&connection_limit=10&pool_timeout=20`, 7)).toBe(
      `${BASE}?pgbouncer=true&pool_timeout=20&connection_limit=7`
    );
  });

  it("adds one when the URL has none", () => {
    expect(withConnectionLimit(`${BASE}?pgbouncer=true`, 3)).toBe(`${BASE}?pgbouncer=true&connection_limit=3`);
    expect(withConnectionLimit(BASE, 3)).toBe(`${BASE}?connection_limit=3`);
  });

  it("passes an absent URL through untouched", () => {
    expect(withConnectionLimit(undefined, 5)).toBeUndefined();
  });
});

/** Records the high-water mark of simultaneously-running calls. */
function tracker() {
  const state = { inFlight: 0, peak: 0 };
  return {
    state,
    run: async <T>(value: T): Promise<T> => {
      state.inFlight++;
      state.peak = Math.max(state.peak, state.inFlight);
      await new Promise((r) => setTimeout(r, 1));
      state.inFlight--;
      return value;
    },
  };
}

describe("mapPooled", () => {
  it("never exceeds the limit and preserves input order", async () => {
    const t = tracker();
    const items = Array.from({ length: 50 }, (_, i) => i);

    const out = await mapPooled(items, (n) => t.run(n * 2), 5);

    expect(out).toEqual(items.map((n) => n * 2));
    expect(t.state.peak).toBe(5);
  });

  it("caps workers at the item count", async () => {
    const t = tracker();
    await mapPooled([1, 2], (n) => t.run(n), 10);
    expect(t.state.peak).toBe(2);
  });

  it("handles an empty list", async () => {
    expect(await mapPooled([], async () => 1, 5)).toEqual([]);
  });

  it("rethrows the first rejection", async () => {
    const boom = new Error("boom");
    await expect(
      mapPooled([1, 2, 3], async (n) => {
        if (n === 2) throw boom;
        return n;
      }, 1)
    ).rejects.toBe(boom);
  });

  it("stops handing out work once a call has failed", async () => {
    const started: number[] = [];
    await expect(
      mapPooled(Array.from({ length: 20 }, (_, i) => i), async (n) => {
        started.push(n);
        if (n === 0) throw new Error("boom");
        return n;
      }, 2)
    ).rejects.toThrow("boom");
    expect(started.length).toBeLessThan(20);
  });
});

describe("mapPooledSettled", () => {
  it("isolates per-item failures and keeps order", async () => {
    const results = await mapPooledSettled([1, 2, 3], async (n) => {
      if (n === 2) throw new Error("bad row");
      return n;
    }, 2);

    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(2);
  });

  it("respects the limit", async () => {
    const t = tracker();
    await mapPooledSettled(Array.from({ length: 30 }, (_, i) => i), (n) => t.run(n), 4);
    expect(t.state.peak).toBe(4);
  });
});
