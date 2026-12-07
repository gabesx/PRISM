import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import { COUNT_CAP, refundStep, throttleStep } from "@/lib/throttleModel";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { clearThrottle, hitThrottle, purgeThrottle, refundThrottle, throttleKeyHash, THROTTLE_RETENTION_SECONDS } = await import("./authThrottle");

const T0 = new Date("2026-11-02T08:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
beforeEach(() => db.reset());

describe("throttleStep (the rule)", () => {
  it("opens a window on the first attempt and counts inside it", () => {
    const first = throttleStep(null, T0, 900);
    expect(first).toEqual({ windowStart: T0, count: 1 });
    expect(throttleStep(first, at(10), 900)).toEqual({ windowStart: T0, count: 2 });
  });
  it("starts a fresh window once the old one has ended (fixed window)", () => {
    const s = { windowStart: T0, count: 9 };
    expect(throttleStep(s, at(899), 900).count).toBe(10);
    expect(throttleStep(s, at(900), 900)).toEqual({ windowStart: at(900), count: 1 });
  });
  it("never grows without bound inside one window", () => {
    expect(throttleStep({ windowStart: T0, count: COUNT_CAP }, at(1), 900).count).toBe(COUNT_CAP);
  });
});

describe("hitThrottle", () => {
  it("allows up to the limit and then blocks, counting blocked attempts too", async () => {
    const results = [];
    for (let i = 0; i < 7; i++) results.push(await hitThrottle("login:email", "a@b.c", 5, 900, at(i)));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, true, true, false, false]);
    expect(results[6].count).toBe(7);
  });

  it("tells the caller how long until the window resets", async () => {
    await hitThrottle("s", "k", 1, 900, T0);
    const blocked = await hitThrottle("s", "k", 1, 900, at(100));
    expect(blocked).toMatchObject({ allowed: false, retryAfterSeconds: 800 });
  });

  it("a new window restores the budget", async () => {
    for (let i = 0; i < 6; i++) await hitThrottle("s", "k", 5, 900, at(i));
    expect((await hitThrottle("s", "k", 5, 900, at(901))).allowed).toBe(true);
  });

  it("scopes and subjects are independent budgets (email and IP never stand in for each other)", async () => {
    for (let i = 0; i < 6; i++) await hitThrottle("login:email", "a@b.c", 5, 900, at(i));
    expect((await hitThrottle("login:email", "other@b.c", 5, 900, at(7))).allowed).toBe(true);
    expect((await hitThrottle("login:ip", "a@b.c", 5, 900, at(7))).allowed).toBe(true);
  });

  it("stores only a hash of the key: no email address or IP reaches the database", async () => {
    await hitThrottle("login:email", "victim@example.com", 5, 900, T0);
    await hitThrottle("login:ip", "203.0.113.9", 5, 900, T0);
    const sent = JSON.stringify(db.calls.map((c) => c.args.slice(1)));
    expect(sent).not.toContain("victim@example.com");
    expect(sent).not.toContain("203.0.113.9");
    expect(throttleKeyHash("login:email", "victim@example.com")).toMatch(/^[0-9a-f]{64}$/);
    expect(throttleKeyHash("login:email", "a")).not.toBe(throttleKeyHash("login:ip", "a"));
  });

  it("clearThrottle forgets a subject's counter", async () => {
    for (let i = 0; i < 6; i++) await hitThrottle("login:email", "a@b.c", 5, 900, at(i));
    await clearThrottle("login:email", ["a@b.c"]);
    expect((await hitThrottle("login:email", "a@b.c", 5, 900, at(10))).count).toBe(1);
  });
});

describe("retention", () => {
  it("purges counters older than two hours (the longest configurable window is one)", async () => {
    db.on("authThrottle.deleteMany", ({ where }: { where: { windowStart: { lt: Date } } }) => ({ count: where.windowStart.lt.getTime() === at(-THROTTLE_RETENTION_SECONDS).getTime() ? 3 : 0 }));
    expect(await purgeThrottle(T0)).toBe(3);
    expect(THROTTLE_RETENTION_SECONDS).toBe(7200);
  });
});

describe("refundStep (the rule)", () => {
  const w = T0;
  it("gives back exactly one, inside the same window", () => {
    expect(refundStep({ windowStart: w, count: 5 }, w)).toEqual({ windowStart: w, count: 4 });
  });
  it("removes a counter that reaches zero (the table requires at least 1)", () => {
    expect(refundStep({ windowStart: w, count: 1 }, w)).toBeNull();
  });
  it("leaves a different window alone: a refund must not reduce a window opened after the attempt it belongs to", () => {
    const newer = { windowStart: at(900), count: 3 };
    expect(refundStep(newer, w)).toEqual(newer);
  });
  it("no counter, nothing to give back", () => expect(refundStep(null, w)).toBeNull());
});

describe("refundThrottle", () => {
  it("a success gives back its own attempt and nothing else: the failures stay counted", async () => {
    for (let i = 0; i < 4; i++) await hitThrottle("login:ip", "1.2.3.4", 20, 900, at(i)); // four failures
    const success = await hitThrottle("login:ip", "1.2.3.4", 20, 900, at(5));
    expect(success.count).toBe(5);
    await refundThrottle("login:ip", "1.2.3.4", success.windowStart);
    expect((await hitThrottle("login:ip", "1.2.3.4", 20, 900, at(6))).count).toBe(5); // 4 failures + this attempt
  });

  it("is not a reset: refunding many times removes one attempt each, never the accumulated failures", async () => {
    for (let i = 0; i < 10; i++) await hitThrottle("login:ip", "5.6.7.8", 20, 900, at(i));
    const a = await hitThrottle("login:ip", "5.6.7.8", 20, 900, at(11));
    await refundThrottle("login:ip", "5.6.7.8", a.windowStart);
    await refundThrottle("login:ip", "5.6.7.8", a.windowStart);
    expect((await hitThrottle("login:ip", "5.6.7.8", 20, 900, at(12))).count).toBeGreaterThanOrEqual(9);
  });

  it("does not touch a window that opened after the attempt", async () => {
    const old = await hitThrottle("s", "k", 5, 900, T0);
    await hitThrottle("s", "k", 5, 900, at(901)); // new window, count 1
    await hitThrottle("s", "k", 5, 900, at(902)); // count 2
    await refundThrottle("s", "k", old.windowStart);
    expect((await hitThrottle("s", "k", 5, 900, at(903))).count).toBe(3);
  });
});
