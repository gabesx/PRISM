import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Real PostgreSQL 17, throwaway database only. The file runs with the database's time zone set to Jakarta (UTC+7) to show that
// flow expiry does not depend on it (timestamps are written from the application clock and converted to UTC explicitly).
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the OIDC flow database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}
process.env.SETTINGS_ENCRYPTION_KEY = "flows-db-test-encryption-key-0123456789";
const dbName = new URL(url).pathname.slice(1);
const admin = new PrismaClient({ datasourceUrl: url });
await admin.$executeRawUnsafe(`ALTER DATABASE "${dbName}" SET timezone = 'Asia/Jakarta'`);

const { prisma } = await import("@/lib/db");
const { BINDER_PATTERN, STATE_PATTERN, consumeFlow, createFlow, purgeOidcFlows } = await import("./flows");
const { FLOW_TTL_MS } = await import("./googleConfig");

const tag = randomBytes(3).toString("hex");
const T0 = new Date("2026-11-02T08:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
let userId: number;
const made: number[] = [];

const fresh = (over: Partial<Parameters<typeof createFlow>[0]> = {}) => ({
  intent: "test" as const,
  state: randomBytes(32).toString("base64url"),
  nonce: randomBytes(32).toString("base64url"),
  codeVerifier: randomBytes(32).toString("base64url"),
  binder: randomBytes(32).toString("base64url"),
  configFingerprint: "a".repeat(64),
  userId,
  sessionId: null,
  nextPath: "/settings",
  ...over,
});

beforeAll(async () => {
  const [{ timezone }] = await prisma.$queryRaw<{ timezone: string }[]>`SELECT current_setting('TimeZone') AS timezone`;
  expect(timezone).toBe("Asia/Jakarta");
  userId = (await prisma.user.create({ data: { name: `flow-${tag}`, email: `flow-${tag}@example.test`, passwordHash: "x", role: "admin" } })).id;
  made.push(userId);
});
afterAll(async () => {
  await prisma.oidcFlow.deleteMany();
  await prisma.user.deleteMany({ where: { id: { in: made } } });
  await prisma.$disconnect();
  await admin.$executeRawUnsafe(`ALTER DATABASE "${dbName}" RESET timezone`);
  await admin.$disconnect();
});
beforeEach(() => prisma.oidcFlow.deleteMany());

describe("a flow is consumed once, atomically", () => {
  it("returns the flow's values, with the verifier decrypted, and marks it used", async () => {
    const f = fresh();
    await createFlow(f, T0);
    const got = await consumeFlow({ state: f.state, binder: f.binder }, at(5));
    expect(got).toMatchObject({ intent: "test", nonce: f.nonce, codeVerifier: f.codeVerifier, configFingerprint: f.configFingerprint, userId, nextPath: "/settings" });
    expect((await prisma.oidcFlow.findFirstOrThrow()).consumedAt?.toISOString()).toBe(at(5).toISOString());
  });

  it("a second callback with the same state and binder gets nothing (replay)", async () => {
    const f = fresh();
    await createFlow(f, T0);
    expect(await consumeFlow({ state: f.state, binder: f.binder }, at(1))).not.toBeNull();
    expect(await consumeFlow({ state: f.state, binder: f.binder }, at(2))).toBeNull();
  });

  it("40 simultaneous callbacks for one flow: exactly one gets it", async () => {
    const f = fresh();
    await createFlow(f, T0);
    const results = await Promise.all(Array.from({ length: 40 }, () => consumeFlow({ state: f.state, binder: f.binder }, at(1))));
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect((await prisma.oidcFlow.findFirstOrThrow()).consumedAt).not.toBeNull();
  });

  it("many flows consumed at once each go to exactly one caller (no cross-talk)", async () => {
    const flows = Array.from({ length: 20 }, () => fresh());
    for (const f of flows) await createFlow({ ...f, userId: null }, T0);
    const results = await Promise.all(flows.flatMap((f) => [consumeFlow({ state: f.state, binder: f.binder }, at(1)), consumeFlow({ state: f.state, binder: f.binder }, at(1))]));
    expect(results.filter((r) => r !== null)).toHaveLength(20);
    expect(new Set(results.filter((r) => r !== null).map((r) => r!.nonce)).size).toBe(20);
  });
});

describe("bound to the browser that started it", () => {
  it("the right state with the wrong binder gets nothing, and does NOT burn the legitimate flow", async () => {
    const f = fresh();
    await createFlow(f, T0);
    expect(await consumeFlow({ state: f.state, binder: randomBytes(32).toString("base64url") }, at(1))).toBeNull();
    expect((await prisma.oidcFlow.findFirstOrThrow()).consumedAt).toBeNull();
    expect(await consumeFlow({ state: f.state, binder: f.binder }, at(2))).not.toBeNull(); // the real browser can still finish
  });

  it("the right binder with another flow's state gets nothing", async () => {
    const a = fresh(), b = fresh();
    await createFlow(a, T0);
    await createFlow(b, T0);
    expect(await consumeFlow({ state: a.state, binder: b.binder }, at(1))).toBeNull();
    expect(await consumeFlow({ state: b.state, binder: a.binder }, at(1))).toBeNull();
    expect(await prisma.oidcFlow.count({ where: { consumedAt: null } })).toBe(2);
  });

  it("a made-up state, an empty binder and malformed values all get nothing, without touching the table", async () => {
    const f = fresh();
    await createFlow(f, T0);
    for (const [state, binder] of [["x".repeat(30), f.binder], [f.state, ""], ["", ""], ["short", "short"], ["a b".repeat(10), f.binder], [f.state, `${f.binder}!`], ["'; DROP TABLE oidc_flows;--", f.binder]]) {
      expect(await consumeFlow({ state, binder }, at(1)), `${state.slice(0, 12)} / ${binder.slice(0, 12)}`).toBeNull();
    }
    expect(await prisma.oidcFlow.count({ where: { consumedAt: null } })).toBe(1);
  });

  it("the patterns the callback checks match what the code generates", () => {
    for (let i = 0; i < 100; i++) {
      expect(STATE_PATTERN.test(randomBytes(32).toString("base64url"))).toBe(true);
      expect(BINDER_PATTERN.test(randomBytes(32).toString("base64url"))).toBe(true);
    }
  });
});

describe("short-lived", () => {
  it("is refused at and after its expiry, accepted just before it", async () => {
    const f = fresh();
    await createFlow(f, T0);
    const ttl = FLOW_TTL_MS / 1000;
    expect(await consumeFlow({ state: f.state, binder: f.binder }, at(ttl))).toBeNull(); // exactly at expiry
    expect(await consumeFlow({ state: f.state, binder: f.binder }, at(ttl + 60))).toBeNull();
    expect(await consumeFlow({ state: f.state, binder: f.binder }, at(ttl - 1))).not.toBeNull();
  });

  it("an expired flow is not consumed (its row stays unconsumed until purged)", async () => {
    const f = fresh();
    await createFlow(f, T0);
    await consumeFlow({ state: f.state, binder: f.binder }, at(FLOW_TTL_MS / 1000 + 1));
    expect((await prisma.oidcFlow.findFirstOrThrow()).consumedAt).toBeNull();
  });

  it("the database itself refuses a flow that lives more than 15 minutes, or ends before it starts", async () => {
    const base = { id: "11111111-2222-4333-8444-555555555555", intent: "test", stateHash: "a".repeat(64), nonce: "n", codeVerifierEnc: "x", binderHash: "b".repeat(64), configFingerprint: "c".repeat(64), nextPath: "/settings", createdAt: T0 };
    await expect(prisma.oidcFlow.create({ data: { ...base, expiresAt: at(16 * 60) } })).rejects.toThrow(/oidc_flows_lifetime_check/);
    await expect(prisma.oidcFlow.create({ data: { ...base, expiresAt: at(0) } })).rejects.toThrow(/oidc_flows_lifetime_check/);
    await expect(prisma.oidcFlow.create({ data: { ...base, expiresAt: at(15 * 60 + 1) } })).rejects.toThrow(/oidc_flows_lifetime_check/);
    await expect(prisma.oidcFlow.create({ data: { ...base, intent: "admin", expiresAt: at(60) } })).rejects.toThrow(/oidc_flows_intent_check/);
    await prisma.oidcFlow.create({ data: { ...base, expiresAt: at(15 * 60) } }); // exactly 15 minutes is allowed
  });

  it("works whatever time zone the database is in (this file runs in UTC+7)", async () => {
    const f = fresh();
    await createFlow(f, T0);
    const row = await prisma.oidcFlow.findFirstOrThrow();
    expect(row.createdAt.toISOString()).toBe(T0.toISOString());
    expect(row.expiresAt.toISOString()).toBe(at(FLOW_TTL_MS / 1000).toISOString());
    expect(await consumeFlow({ state: f.state, binder: f.binder }, at(60))).not.toBeNull();
  });
});

describe("what is stored", () => {
  it("only a hash of the state and of the binder, and the verifier only encrypted: no secret is in the table", async () => {
    const f = fresh();
    await createFlow(f, T0);
    const row = JSON.stringify(await prisma.oidcFlow.findFirstOrThrow());
    for (const secret of [f.state, f.binder, f.codeVerifier]) expect(row).not.toContain(secret);
    expect(row).toContain('"codeVerifierEnc":"enc:v1:');
  });

  it("refuses to start a flow when encryption is not configured, rather than store the verifier in the clear", async () => {
    const key = process.env.SETTINGS_ENCRYPTION_KEY;
    delete process.env.SETTINGS_ENCRYPTION_KEY;
    try {
      await expect(createFlow(fresh(), T0)).rejects.toMatchObject({ name: "OidcUnavailableError" });
      expect(await prisma.oidcFlow.count()).toBe(0);
    } finally {
      process.env.SETTINGS_ENCRYPTION_KEY = key;
    }
  });

  it("a flow whose verifier can no longer be decrypted (the key changed) is spent and unusable", async () => {
    const f = fresh();
    await createFlow(f, T0);
    const key = process.env.SETTINGS_ENCRYPTION_KEY;
    process.env.SETTINGS_ENCRYPTION_KEY = "a-different-encryption-key-0123456789";
    try {
      expect(await consumeFlow({ state: f.state, binder: f.binder }, at(1))).toBeNull();
    } finally {
      process.env.SETTINGS_ENCRYPTION_KEY = key;
    }
    expect((await prisma.oidcFlow.findFirstOrThrow()).consumedAt).not.toBeNull();
    expect(await consumeFlow({ state: f.state, binder: f.binder }, at(2))).toBeNull();
  });
});

describe("bounded storage", () => {
  it("a user can hold at most 5 unfinished flows: starting more discards the oldest", async () => {
    const flows: ReturnType<typeof fresh>[] = [];
    for (let i = 0; i < 9; i++) {
      const f = fresh();
      flows.push(f);
      await createFlow(f, at(i));
    }
    expect(await prisma.oidcFlow.count({ where: { userId } })).toBe(5);
    expect(await consumeFlow({ state: flows[0].state, binder: flows[0].binder }, at(10))).toBeNull(); // the oldest were discarded
    expect(await consumeFlow({ state: flows[8].state, binder: flows[8].binder }, at(10))).not.toBeNull();
  });

  it("the purge removes flows that can never matter again and keeps live ones", async () => {
    const old = fresh(), used = fresh(), live = fresh(), recent = fresh();
    await createFlow(old, at(-3 * 3600));
    await createFlow(used, at(-3 * 3600));
    await consumeFlow({ state: used.state, binder: used.binder }, at(-3 * 3600 + 30));
    await createFlow(live, at(0));
    await createFlow(recent, at(-30 * 60));
    expect(await purgeOidcFlows(at(30))).toBe(2);
    expect((await prisma.oidcFlow.findMany()).map((r) => r.nonce).sort()).toEqual([live.nonce, recent.nonce].sort());
  });
});
