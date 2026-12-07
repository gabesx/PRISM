import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { throttleStep, type ThrottleState } from "@/lib/throttleModel";

// Real PostgreSQL, throwaway database only. The whole file runs with the database's time zone set to Jakarta (UTC+7), to
// prove the throttle and the sessions do not depend on it: timestamps are written from the application clock and converted
// to UTC wall-clock explicitly.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the throttle database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}
const dbName = new URL(url).pathname.slice(1);
const admin = new PrismaClient({ datasourceUrl: url });
await admin.$executeRawUnsafe(`ALTER DATABASE "${dbName}" SET timezone = 'Asia/Jakarta'`);

const { prisma } = await import("@/lib/db");
const { clearThrottle, hitThrottle, purgeThrottle, refundThrottle, throttleKeyHash, THROTTLE_RETENTION_SECONDS } = await import("./authThrottle");
const { refundStep } = await import("@/lib/throttleModel");

const tag = randomBytes(4).toString("hex");
const T0 = new Date("2026-11-02T08:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const scope = `test-${tag}`;

beforeAll(async () => {
  const [{ timezone }] = await prisma.$queryRaw<{ timezone: string }[]>`SELECT current_setting('TimeZone') AS timezone`;
  expect(timezone).toBe("Asia/Jakarta"); // the setting really applied to this connection
});
afterAll(async () => {
  await prisma.authThrottle.deleteMany();
  await prisma.$disconnect();
  await admin.$executeRawUnsafe(`ALTER DATABASE "${dbName}" RESET timezone`);
  await admin.$disconnect();
});
beforeEach(() => prisma.authThrottle.deleteMany());

describe("atomic counting under concurrency", () => {
  it("200 simultaneous attempts are counted exactly: every count from 1 to 200 appears once, 50 are allowed", async () => {
    const results = await Promise.all(Array.from({ length: 200 }, () => hitThrottle(scope, "burst", 50, 900, T0)));
    const counts = results.map((r) => r.count).sort((a, b) => a - b);
    expect(counts).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
    expect(results.filter((r) => r.allowed)).toHaveLength(50);
    const row = await prisma.authThrottle.findUniqueOrThrow({ where: { keyHash: throttleKeyHash(scope, "burst") } });
    expect(row.count).toBe(200);
  });

  it("attempts racing across a window boundary open exactly one new window (no lost counts, no double reset)", async () => {
    await hitThrottle(scope, "edge", 5, 900, T0);
    await hitThrottle(scope, "edge", 5, 900, at(10));
    const results = await Promise.all(Array.from({ length: 30 }, () => hitThrottle(scope, "edge", 5, 900, at(901))));
    expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    const row = await prisma.authThrottle.findUniqueOrThrow({ where: { keyHash: throttleKeyHash(scope, "edge") } });
    expect(row.windowStart.toISOString()).toBe(at(901).toISOString());
    expect(row.count).toBe(30);
  });

  it("different keys never interfere", async () => {
    await Promise.all(Array.from({ length: 60 }, (_, i) => hitThrottle(scope, `k${i % 6}`, 100, 900, T0)));
    const rows = await prisma.authThrottle.findMany();
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => r.count === 10)).toBe(true);
  });
});

describe("the SQL does what the rule says", () => {
  it("agrees with throttleStep over a long sequence that crosses several windows", async () => {
    let model: ThrottleState | null = null;
    const offsets = [0, 1, 2, 300, 899, 900, 901, 905, 1500, 1801, 1802, 1803, 2700, 2701, 2701, 5000];
    for (const s of offsets) {
      model = throttleStep(model, at(s), 900);
      const got = await hitThrottle(scope, "model", 3, 900, at(s));
      expect(got.count, `at +${s}s`).toBe(model.count);
      const row = await prisma.authThrottle.findUniqueOrThrow({ where: { keyHash: throttleKeyHash(scope, "model") } });
      expect(row.windowStart.toISOString(), `window at +${s}s`).toBe(model.windowStart.toISOString());
      expect(got.allowed).toBe(model.count <= 3);
    }
  });

  it("is independent of the database's time zone (this whole file runs in UTC+7)", async () => {
    await hitThrottle(scope, "tz", 5, 900, T0);
    const row = await prisma.authThrottle.findUniqueOrThrow({ where: { keyHash: throttleKeyHash(scope, "tz") } });
    expect(row.windowStart.toISOString()).toBe(T0.toISOString()); // stored and read back as UTC, not shifted by seven hours
    expect((await hitThrottle(scope, "tz", 5, 900, at(899))).count).toBe(2); // still the same window
    expect((await hitThrottle(scope, "tz", 5, 900, at(900))).count).toBe(1); // exactly at the end, a new one
  });

  it("reports how long until the window resets", async () => {
    await hitThrottle(scope, "retry", 1, 900, T0);
    expect((await hitThrottle(scope, "retry", 1, 900, at(100))).retryAfterSeconds).toBe(800);
  });
});

describe("persistence, privacy and retention", () => {
  it("counters survive a restart: a brand-new connection sees them", async () => {
    await Promise.all(Array.from({ length: 4 }, () => hitThrottle(scope, "persist", 10, 900, T0)));
    const restarted = new PrismaClient({ datasourceUrl: url }); // what a restarted server would open
    const row = await restarted.authThrottle.findUniqueOrThrow({ where: { keyHash: throttleKeyHash(scope, "persist") } });
    await restarted.$disconnect();
    expect(row.count).toBe(4);
    expect((await hitThrottle(scope, "persist", 4, 900, at(5))).allowed).toBe(false); // the fifth is over the limit of 4
  });

  it("the table holds hashes only: no email address or IP address anywhere in it", async () => {
    await hitThrottle("login:email", "victim@example.com", 5, 900, T0);
    await hitThrottle("login:ip", "203.0.113.77", 5, 900, T0);
    const dump = JSON.stringify(await prisma.authThrottle.findMany());
    expect(dump).not.toContain("victim@example.com");
    expect(dump).not.toContain("203.0.113.77");
    expect(dump).toContain(throttleKeyHash("login:email", "victim@example.com"));
  });

  it("clearing a subject removes only that subject", async () => {
    await hitThrottle(scope, "keep", 5, 900, T0);
    await hitThrottle(scope, "drop", 5, 900, T0);
    await clearThrottle(scope, ["drop"]);
    expect((await prisma.authThrottle.findMany()).map((r) => r.keyHash)).toEqual([throttleKeyHash(scope, "keep")]);
  });

  it("purge removes counters older than the retention period and keeps recent ones", async () => {
    await hitThrottle(scope, "old", 5, 900, new Date(T0.getTime() - (THROTTLE_RETENTION_SECONDS + 60) * 1000));
    await hitThrottle(scope, "recent", 5, 900, new Date(T0.getTime() - 600 * 1000));
    expect(await purgeThrottle(T0)).toBe(1);
    expect((await prisma.authThrottle.findMany()).map((r) => r.keyHash)).toEqual([throttleKeyHash(scope, "recent")]);
  });

  it("rejects a count below 1 (the table's own check)", async () => {
    await expect(prisma.$executeRaw`INSERT INTO auth_throttle (key_hash, window_start, count) VALUES (${"f".repeat(64)}, now(), 0)`).rejects.toThrow(/auth_throttle_count_check/);
  });
});

describe("refunds on real tables", () => {
  it("many simultaneous attempts, each followed by its own refund, leave exactly the failures that were never refunded", async () => {
    for (let i = 0; i < 7; i++) await hitThrottle(scope, "mix", 1000, 900, T0); // seven attempts that stay counted
    await Promise.all(
      Array.from({ length: 120 }, async () => {
        const r = await hitThrottle(scope, "mix", 1000, 900, at(1));
        await refundThrottle(scope, "mix", r.windowStart);
      })
    );
    const row = await prisma.authThrottle.findUniqueOrThrow({ where: { keyHash: throttleKeyHash(scope, "mix") } });
    expect(row.count).toBe(7);
  });

  it("agrees with refundStep, including removing a counter that reaches zero", async () => {
    const r = await hitThrottle(scope, "zero", 5, 900, T0);
    await refundThrottle(scope, "zero", r.windowStart);
    expect(await prisma.authThrottle.findUnique({ where: { keyHash: throttleKeyHash(scope, "zero") } })).toBeNull();
    expect(refundStep({ windowStart: T0, count: 1 }, T0)).toBeNull();
    const a = await hitThrottle(scope, "two", 5, 900, T0);
    await hitThrottle(scope, "two", 5, 900, at(1));
    await refundThrottle(scope, "two", a.windowStart);
    expect((await prisma.authThrottle.findUniqueOrThrow({ where: { keyHash: throttleKeyHash(scope, "two") } })).count).toBe(1);
  });

  it("a refund for an old window never reduces the window that replaced it", async () => {
    const old = await hitThrottle(scope, "win", 5, 900, T0);
    await hitThrottle(scope, "win", 5, 900, at(901));
    await hitThrottle(scope, "win", 5, 900, at(902));
    await refundThrottle(scope, "win", old.windowStart);
    expect((await prisma.authThrottle.findUniqueOrThrow({ where: { keyHash: throttleKeyHash(scope, "win") } })).count).toBe(2);
  });
});
