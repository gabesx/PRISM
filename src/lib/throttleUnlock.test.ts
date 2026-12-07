import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { UnlockError, unlockAccount, unlockAddress } = await import("./throttleUnlock");
const { hitThrottle, throttleKeyHash } = await import("./authThrottle");

const op = { osUser: "mini-admin", host: "mac-mini.local" };
const REASON = "locked out after a typo, verified in person";
const audit = () => db.calls.filter((c) => c.key === "auditLog.create").map((c) => (c.args[0] as { data: Record<string, string | null> }).data);
const deletes = () => db.calls.filter((c) => c.key === "authThrottle.deleteMany").map((c) => (c.args[0] as { where: { keyHash: string } }).where.keyHash);

beforeEach(() => {
  db.reset();
  db.on("user.findFirst", (a: { where: { email: string } }) => (a.where.email === "ana@x.test" ? { id: 12 } : null));
  db.on("auditLog.create", {});
});

describe("unlocking one account", () => {
  it("clears exactly that account's counter, and nothing else", async () => {
    for (let i = 0; i < 6; i++) await hitThrottle("login:email", "ana@x.test", 5, 900);
    for (let i = 0; i < 6; i++) await hitThrottle("login:email", "bob@x.test", 5, 900);
    for (let i = 0; i < 25; i++) await hitThrottle("login:ip", "203.0.113.9", 20, 900);
    expect(await unlockAccount("  ANA@x.test ", op, REASON)).toEqual({ subjectType: "account", cleared: true });
    expect(deletes()).toEqual([throttleKeyHash("login:email", "ana@x.test")]); // one key
    expect((await hitThrottle("login:email", "ana@x.test", 5, 900)).count).toBe(1);
    expect((await hitThrottle("login:email", "bob@x.test", 5, 900)).count).toBe(7); // another account untouched
    expect((await hitThrottle("login:ip", "203.0.113.9", 20, 900)).count).toBe(26); // the address budget untouched
  });

  it("audits who, what, why and the outcome; the account by id, an unknown one by hash", async () => {
    await unlockAccount("ana@x.test", op, REASON);
    await unlockAccount("ghost@x.test", op, REASON);
    const [known, unknown] = audit();
    expect(known).toMatchObject({ action: "auth.throttle_unlocked", category: "security", userId: null, resourceType: "account", resourceId: "12" });
    expect(JSON.parse(known.details as string)).toMatchObject({ subjectType: "account", subject: "user:12", operatingSystemUser: "mini-admin", host: "mac-mini.local", reason: REASON, outcome: "nothing_to_clear" });
    expect(JSON.parse(unknown.details as string).subject).toMatch(/^unknown:[0-9a-f]{12}$/);
    expect(JSON.stringify(audit())).not.toContain("ghost@x.test");
  });

  it("writes the deletion and the audit row in one transaction", async () => {
    await unlockAccount("ana@x.test", op, REASON);
    expect(db.callKeys()).toContain("$transaction");
  });

  it.each(["", "   ", "not an email", "a@"])("rejects %j as a subject (and writes nothing)", async (bad) => {
    await expect(unlockAccount(bad, op, REASON)).rejects.toMatchObject({ code: "invalid_subject" });
    expect(db.callKeys()).not.toContain("authThrottle.deleteMany");
  });
});

describe("unlocking one address", () => {
  it("clears that one address's budget and nothing else; the audit holds a hash, not the address", async () => {
    for (let i = 0; i < 25; i++) await hitThrottle("login:ip", "203.0.113.9", 20, 900);
    for (let i = 0; i < 25; i++) await hitThrottle("login:ip", "198.51.100.4", 20, 900);
    expect(await unlockAddress("203.0.113.9", op, REASON)).toEqual({ subjectType: "address", cleared: true });
    expect((await hitThrottle("login:ip", "203.0.113.9", 20, 900)).count).toBe(1);
    expect((await hitThrottle("login:ip", "198.51.100.4", 20, 900)).count).toBe(26);
    expect(JSON.stringify(audit())).not.toContain("203.0.113.9");
    expect(JSON.parse(audit()[0].details as string)).toMatchObject({ subjectType: "address", reason: REASON, outcome: "cleared" });
  });

  it("an IPv6 address is cleared as its /64 bucket, the same one the counter uses", async () => {
    await unlockAddress("2001:db8:1:2:aaaa:bbbb:cccc:dddd", op, REASON);
    expect(deletes()).toEqual([throttleKeyHash("login:ip", "2001:0db8:0001:0002::/64")]);
  });

  it("refuses the shared 'unidentified' budget: clearing it would hand everyone a fresh budget", async () => {
    await expect(unlockAddress("unidentified", op, REASON)).rejects.toMatchObject({ code: "refused_shared_budget" });
    await expect(unlockAddress(" UNIDENTIFIED ", op, REASON)).rejects.toMatchObject({ code: "refused_shared_budget" });
    expect(db.callKeys()).not.toContain("authThrottle.deleteMany");
  });

  it.each(["", "*", "all", "10.0.0.0/8", "203.0.113.*", "999.1.1.1", "203.0.113.9, 198.51.100.4"])("refuses %j: one valid address only, no ranges, wildcards or lists", async (bad) => {
    await expect(unlockAddress(bad, op, REASON)).rejects.toBeInstanceOf(UnlockError);
    expect(db.callKeys()).not.toContain("authThrottle.deleteMany");
  });
});

describe("a reason is mandatory", () => {
  it.each(["", "short", "          ", "\u0000\u0001\u0002 tiny"])("rejects %j", async (reason) => {
    await expect(unlockAccount("ana@x.test", op, reason)).rejects.toMatchObject({ code: "invalid_reason" });
    await expect(unlockAddress("203.0.113.9", op, reason)).rejects.toMatchObject({ code: "invalid_reason" });
    expect(db.callKeys()).not.toContain("authThrottle.deleteMany");
  });
  it("is bounded and stripped of control characters before it is written", async () => {
    await unlockAccount("ana@x.test", op, `${"x".repeat(500)}\nsecond line`);
    expect((JSON.parse(audit()[0].details as string).reason as string).length).toBeLessThanOrEqual(200);
    await unlockAccount("ana@x.test", op, "line one\nline two is long enough");
    expect(JSON.parse(audit()[1].details as string).reason).not.toMatch(/\n/);
  });
});
