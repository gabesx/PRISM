import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// The unlock command's logic against real tables. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the unlock database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const { UnlockError, unlockAccount, unlockAddress } = await import("./throttleUnlock");
const { hitThrottle, throttleKeyHash } = await import("./authThrottle");

const tag = randomBytes(3).toString("hex");
const op = { osUser: "mini-admin", host: "mac-mini.local" };
const REASON = "locked out after a typo, verified in person";
const T0 = new Date();
let victim: { id: number; email: string };
const made: number[] = [];
const count = async (scope: string, subject: string) => (await prisma.authThrottle.findUnique({ where: { keyHash: throttleKeyHash(scope, subject) } }))?.count ?? 0;

beforeAll(async () => {
  const u = await prisma.user.create({ data: { name: `unlock-${tag}`, email: `unlock-${tag}@example.test`, passwordHash: "x", role: "manager" } });
  made.push(u.id);
  victim = { id: u.id, email: u.email };
});
afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { action: "auth.throttle_unlocked" } });
  await prisma.user.deleteMany({ where: { id: { in: made } } });
  await prisma.authThrottle.deleteMany();
  await prisma.$disconnect();
});
beforeEach(() => prisma.authThrottle.deleteMany());

describe("unlocking on real tables", () => {
  it("clears one account's counter and leaves every other counter exactly as it was", async () => {
    for (let i = 0; i < 7; i++) await hitThrottle("login:email", victim.email, 5, 900, T0);
    for (let i = 0; i < 7; i++) await hitThrottle("login:email", `other-${tag}@example.test`, 5, 900, T0);
    for (let i = 0; i < 30; i++) await hitThrottle("login:ip", "203.0.113.9", 20, 900, T0);
    await hitThrottle("login:ip", "unidentified", 20, 900, T0);
    const before = await prisma.authThrottle.count();
    expect(await unlockAccount(victim.email.toUpperCase(), op, REASON)).toEqual({ subjectType: "account", cleared: true });
    expect(await prisma.authThrottle.count()).toBe(before - 1); // exactly one row
    expect(await count("login:email", victim.email)).toBe(0);
    expect(await count("login:email", `other-${tag}@example.test`)).toBe(7);
    expect(await count("login:ip", "203.0.113.9")).toBe(30);
    expect(await count("login:ip", "unidentified")).toBe(1);
  });

  it("clears one address's budget and nothing else", async () => {
    for (let i = 0; i < 30; i++) await hitThrottle("login:ip", "203.0.113.9", 20, 900, T0);
    for (let i = 0; i < 30; i++) await hitThrottle("login:ip", "198.51.100.4", 20, 900, T0);
    await unlockAddress("203.0.113.9", op, REASON);
    expect(await count("login:ip", "203.0.113.9")).toBe(0);
    expect(await count("login:ip", "198.51.100.4")).toBe(30);
  });

  it("the shared 'unidentified' budget and anything that is not one valid address cannot be cleared, so nothing changes", async () => {
    for (let i = 0; i < 25; i++) await hitThrottle("login:ip", "unidentified", 20, 900, T0);
    await hitThrottle("login:ip", "203.0.113.9", 20, 900, T0);
    const before = await prisma.authThrottle.count();
    for (const bad of ["unidentified", "*", "all", "203.0.113.0/24", "203.0.113.*", "", "not an ip"]) {
      await expect(unlockAddress(bad, op, REASON), bad).rejects.toBeInstanceOf(UnlockError);
    }
    expect(await prisma.authThrottle.count()).toBe(before);
    expect(await count("login:ip", "unidentified")).toBe(25);
  });

  it("every unlock is audited with the operating-system user, the subject, the reason and the outcome (in the unified security history)", async () => {
    await prisma.auditLog.deleteMany({ where: { action: "auth.throttle_unlocked" } });
    for (let i = 0; i < 6; i++) await hitThrottle("login:email", victim.email, 5, 900, T0);
    await unlockAccount(victim.email, op, REASON);
    await unlockAccount(victim.email, op, REASON); // nothing left to clear: still audited
    await unlockAddress("203.0.113.9", op, REASON);
    const { listSecurityEvents } = await import("@/lib/audit/security");
    const events = (await listSecurityEvents({ limit: 20 })).filter((e) => e.action === "auth.throttle_unlocked").reverse();
    expect(events.map((e) => (e.details as { outcome: string }).outcome)).toEqual(["cleared", "nothing_to_clear", "nothing_to_clear"]);
    expect(events[0].details).toMatchObject({ subjectType: "account", subject: `user:${victim.id}`, operatingSystemUser: "mini-admin", host: "mac-mini.local", reason: REASON });
    expect(events[0].actorId).toBeNull();
    expect(JSON.stringify(events)).not.toContain("203.0.113.9"); // an address is audited as a hash
  });

  it("a rejected request (bad subject or no reason) writes neither a deletion nor an audit row", async () => {
    await prisma.auditLog.deleteMany({ where: { action: "auth.throttle_unlocked" } });
    for (let i = 0; i < 6; i++) await hitThrottle("login:email", victim.email, 5, 900, T0);
    await expect(unlockAccount(victim.email, op, "short")).rejects.toMatchObject({ code: "invalid_reason" });
    await expect(unlockAccount("nope", op, REASON)).rejects.toMatchObject({ code: "invalid_subject" });
    expect(await count("login:email", victim.email)).toBe(6);
    expect(await prisma.auditLog.count({ where: { action: "auth.throttle_unlocked" } })).toBe(0);
  });

  it("the deletion and its audit row commit together: if the audit cannot be written the counter is NOT cleared", async () => {
    for (let i = 0; i < 6; i++) await hitThrottle("login:email", victim.email, 5, 900, T0);
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION refuse_unlock_audit() RETURNS trigger AS $$ BEGIN IF NEW.action = 'auth.throttle_unlocked' THEN RAISE EXCEPTION 'audit refused'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER refuse_unlock_audit BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION refuse_unlock_audit()`);
    try {
      await expect(unlockAccount(victim.email, op, REASON)).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER refuse_unlock_audit ON audit_logs`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION refuse_unlock_audit()`);
    }
    expect(await count("login:email", victim.email)).toBe(6); // an unaudited unlock never happens
  });

  it("an unlocked account can sign in again from the next attempt: its counter starts from scratch, the address's does not", async () => {
    for (let i = 0; i < 6; i++) await hitThrottle("login:email", victim.email, 5, 900, T0);
    for (let i = 0; i < 6; i++) await hitThrottle("login:ip", "203.0.113.9", 20, 900, T0);
    await unlockAccount(victim.email, op, REASON);
    expect((await hitThrottle("login:email", victim.email, 5, 900, T0)).count).toBe(1);
    expect((await hitThrottle("login:ip", "203.0.113.9", 20, 900, T0)).count).toBe(7);
  });
});
