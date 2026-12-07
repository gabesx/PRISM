import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { RecoveryError, TEMPORARY_PASSWORD_BYTES, generateTemporaryPassword, inspectRecoveryTarget, recordRecoveryAttempt, resetAdminPassword } = await import("./adminRecovery");
const { verifyPassword } = await import("@/lib/auth");
const { throttleKeyHash } = await import("@/lib/authThrottle");

const operator = { osUser: "mini-admin", host: "mac-mini.local" };
let target: ReturnType<typeof testUser>;
const writes = () => db.callKeys().filter((k) => /\.(update|updateMany|deleteMany|create)$/.test(k));

beforeEach(() => {
  db.reset();
  target = testUser({ id: 5, email: "boss@x.test", role: "admin", passwordHash: "$2b$10$old", sessionVersion: 3 });
  db.on("user.findFirst", (args: { where: { id?: number; email?: string } }) => (args.where.email === "boss@x.test" || args.where.id === 5 ? target : null));
  db.on("user.update", (a: { data: Record<string, unknown> }) => ({ ...target, ...a.data }));
  db.on("auditLog.create", {});
});

describe("recovering an administrator from the host", () => {
  it("sets a temporary password that works, forces a change, bumps the session version", async () => {
    const out = await resetAdminPassword(" BOSS@x.test ", operator);
    expect(out).toMatchObject({ userId: 5, email: "boss@x.test" });
    expect(out.temporaryPassword.length).toBeGreaterThanOrEqual(24);
    const data = (db.calls.find((c) => c.key === "user.update")!.args[0] as { data: Record<string, unknown> }).data;
    expect(await verifyPassword(out.temporaryPassword, data.passwordHash as string)).toBe(true); // the printed password is the stored one
    expect(data.mustChangePassword).toBe(true);
    expect(data.sessionVersion).toEqual({ increment: 1 });
  });

  it("ends every session of the account and clears its sign-in failure counter, in one transaction", async () => {
    await resetAdminPassword("boss@x.test", operator);
    expect(db.callKeys()).toContain("$transaction");
    const revoke = db.calls.find((c) => c.key === "userSession.updateMany")!.args[0] as { where: Record<string, unknown>; data: Record<string, unknown> };
    expect(revoke.where).toMatchObject({ userId: 5, revokedAt: null });
    expect(revoke.data.revokedAt).toBeInstanceOf(Date);
    const clear = db.calls.find((c) => c.key === "authThrottle.deleteMany")!.args[0] as { where: { keyHash: string } };
    expect(clear.where.keyHash).toBe(throttleKeyHash("login:email", "boss@x.test"));
  });

  it("writes one audit event naming who ran it, and never the password", async () => {
    const out = await resetAdminPassword("boss@x.test", operator);
    const audit = db.calls.filter((c) => c.key === "auditLog.create").map((c) => (c.args[0] as { data: Record<string, string | number | null> }).data);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: "auth.admin_recovery_cli", category: "security", userId: null, resourceType: "user", resourceId: "5" });
    expect(JSON.parse(audit[0].details as string)).toMatchObject({ targetUserId: 5, operatingSystemUser: "mini-admin", host: "mac-mini.local" });
    expect(JSON.stringify(db.calls.filter((c) => c.key !== "user.update"))).not.toContain(out.temporaryPassword);
  });

  it("every run produces a different password", async () => {
    const a = await resetAdminPassword("boss@x.test", operator);
    const b = await resetAdminPassword("boss@x.test", operator);
    expect(a.temporaryPassword).not.toBe(b.temporaryPassword);
  });
});

describe("what recovery refuses (it must not become a way around account authorization)", () => {
  it.each([
    ["an unknown address", () => db.on("user.findFirst", null), "not_found"],
    ["a manager, not an administrator", () => (target.role = "manager"), "not_admin"],
    ["a deactivated administrator", () => (target.isActive = false), "not_active"],
    ["a pending administrator", () => (target.status = "pending"), "not_active"],
    ["a rejected administrator", () => (target.status = "rejected"), "not_active"],
    ["a deleted administrator", () => (target.deletedAt = new Date()), "not_active"],
  ])("%s: refused, nothing changed, and the refusal itself is audited", async (_n, arrange, code) => {
    arrange();
    await expect(resetAdminPassword("boss@x.test", operator)).rejects.toMatchObject({ name: "RecoveryError", code });
    expect(writes()).toEqual(["auditLog.create"]); // the audit row, and nothing else
    const row = (db.calls.find((c) => c.key === "auditLog.create")!.args[0] as { data: Record<string, string | null> }).data;
    expect(row).toMatchObject({ action: "auth.admin_recovery_cli", category: "security", userId: null });
    expect(JSON.parse(row.details as string)).toMatchObject({ outcome: `refused_${code}`, operatingSystemUser: "mini-admin", host: "mac-mini.local" });
  });

  it("the account changing between the check and the write aborts the recovery", async () => {
    let calls = 0;
    db.on("user.findFirst", (args: { where: Record<string, unknown> }) => {
      calls++;
      if (calls === 1) return target; // the pre-check sees an active admin
      expect(args.where).toMatchObject({ role: "admin", isActive: true, deletedAt: null, status: "active" });
      return null; // by the time of the transaction it has been deactivated
    });
    await expect(resetAdminPassword("boss@x.test", operator)).rejects.toThrow(RecoveryError);
    expect(db.callKeys()).not.toContain("user.update");
  });

  it("an unknown address is audited by a short hash, never as typed", async () => {
    db.on("user.findFirst", null);
    await resetAdminPassword("typed-a-password-by-mistake@x", operator).catch(() => {});
    const row = (db.calls.find((c) => c.key === "auditLog.create")!.args[0] as { data: Record<string, string> }).data;
    expect(JSON.parse(row.details).attempted).toMatch(/^[0-9a-f]{12}$/);
    expect(row.details).not.toContain("typed-a-password");
  });

  it("a cancelled confirmation is audited as aborted, with the target, and changes nothing", async () => {
    await recordRecoveryAttempt("aborted_by_operator", "boss@x.test", operator, 5);
    const row = (db.calls.find((c) => c.key === "auditLog.create")!.args[0] as { data: Record<string, string | null> }).data;
    expect(row).toMatchObject({ action: "auth.admin_recovery_cli", resourceId: "5" });
    expect(JSON.parse(row.details as string)).toMatchObject({ outcome: "aborted_by_operator", targetUserId: 5 });
    expect(writes()).toEqual(["auditLog.create"]);
  });

  it("the audited outcome of a successful reset is 'completed'", async () => {
    await resetAdminPassword("boss@x.test", operator);
    const row = (db.calls.find((c) => c.key === "auditLog.create")!.args[0] as { data: Record<string, string> }).data;
    expect(JSON.parse(row.details).outcome).toBe("completed");
  });

  it("a dry run inspects and changes nothing", async () => {
    expect((await inspectRecoveryTarget("boss@x.test")).id).toBe(5);
    expect(writes()).toEqual([]);
  });

  it("changes no role, permission, scope or status", async () => {
    await resetAdminPassword("boss@x.test", operator);
    const data = (db.calls.find((c) => c.key === "user.update")!.args[0] as { data: Record<string, unknown> }).data;
    expect(Object.keys(data).sort()).toEqual(["mustChangePassword", "passwordHash", "sessionVersion"]);
  });
});

describe("the temporary password comes from a cryptographically secure source", () => {
  it("is 144 bits taken from the injected source (the default is node:crypto randomBytes), encoded without padding", () => {
    let asked = 0;
    const out = generateTemporaryPassword((n) => {
      asked = n;
      return Buffer.alloc(n, 0xab);
    });
    expect(asked).toBe(TEMPORARY_PASSWORD_BYTES);
    expect(TEMPORARY_PASSWORD_BYTES * 8).toBeGreaterThanOrEqual(128);
    expect(out).toBe(Buffer.alloc(18, 0xab).toString("base64url"));
    expect(out).toMatch(/^[A-Za-z0-9_-]{24}$/);
  });

  it("the real source is used when none is injected: successive passwords never repeat and are well spread", () => {
    const seen = new Set(Array.from({ length: 500 }, () => generateTemporaryPassword()));
    expect(seen.size).toBe(500);
    const chars = new Set([...seen].join(""));
    expect(chars.size).toBeGreaterThan(55); // uses the whole base64url alphabet, not a narrow subset
  });

  it("resetAdminPassword hands the password it generated to the hash, and nothing else is used", async () => {
    const fixed = Buffer.alloc(18, 7);
    const out = await resetAdminPassword("boss@x.test", operator, () => fixed);
    expect(out.temporaryPassword).toBe(fixed.toString("base64url"));
    const data = (db.calls.find((c) => c.key === "user.update")!.args[0] as { data: Record<string, unknown> }).data;
    expect(await verifyPassword(out.temporaryPassword, data.passwordHash as string)).toBe(true);
  });

  it("the module does not reach for a weak source of randomness", async () => {
    const src = (await import("node:fs")).readFileSync("src/lib/adminRecovery.ts", "utf8");
    expect(src).not.toMatch(/Math\.random|Date\.now\(\)\.toString|uuid/i);
    expect(src).toContain('from "node:crypto"');
  });
});
