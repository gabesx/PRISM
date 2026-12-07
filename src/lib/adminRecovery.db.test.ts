import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The break-glass command against real tables, then through the real login route. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the admin recovery database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}
process.env.SESSION_SECRET = "recovery-db-test-secret-not-used-anywhere-else-0123456789";
const store = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (store.has(name) ? { name, value: store.get(name)! } : undefined),
    set: (name: string, value: string) => void store.set(name, value),
    delete: (name: string) => void store.delete(name),
  }),
}));

const { prisma } = await import("@/lib/db");
const auth = await import("@/lib/auth");
const { RecoveryError, resetAdminPassword } = await import("./adminRecovery");
const { hitThrottle, throttleKeyHash } = await import("./authThrottle");
const login = await import("@/app/api/auth/login/route");
const { listSecurityEvents } = await import("@/lib/audit/security");

const tag = randomBytes(4).toString("hex");
const OLD = "the-old-forgotten-password";
const op = { osUser: "mini-admin", host: "mac-mini.local" };
const made: number[] = [];
const signIn = (email: string, password: string, ip = "198.51.100.77") =>
  login.POST(new NextRequest("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ email, password }) }));
const mk = async (name: string, over: Record<string, unknown> = {}) => {
  const u = await prisma.user.create({ data: { name, email: `${name}-${tag}@example.test`, passwordHash: await auth.hashPassword(OLD), role: "admin", ...over } });
  made.push(u.id);
  return u;
};

beforeAll(() => {
  process.env.TRUSTED_PROXY_HOPS = "1";
});
afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { OR: [{ userId: { in: made } }, { action: { in: ["auth.admin_recovery_cli", "auth.login_failed"] } }] } });
  await prisma.user.deleteMany({ where: { id: { in: made } } });
  await prisma.authThrottle.deleteMany();
  await prisma.$disconnect();
});

describe("recovering a locked-out administrator", () => {
  it("end to end: locked out, recovered, signed in with the temporary password (normal checks), forced to change it, old sessions dead", async () => {
    const boss = await mk("boss");
    store.clear();
    expect((await signIn(boss.email, OLD)).status).toBe(200);
    const oldCookie = store.get("session")!;
    for (let i = 0; i < 6; i++) await signIn(boss.email, "forgot", `192.0.2.${i + 1}`); // locked out by failures
    expect((await signIn(boss.email, OLD, "192.0.2.50")).status).toBe(429);

    const out = await resetAdminPassword(boss.email, op);

    store.set("session", oldCookie);
    expect(await auth.getCurrentUser()).toBeNull(); // every session ended
    expect((await signIn(boss.email, OLD, "192.0.2.51")).status).toBe(401); // the old password is gone
    store.clear();
    const fromIp = "192.0.2.52";
    const res = await signIn(boss.email, out.temporaryPassword, fromIp); // lockout counter cleared, normal credential check
    expect(res.status).toBe(200);
    expect((await res.json()).must_change_password).toBe(true);
    expect((await auth.getCurrentUser())?.mustChangePassword).toBe(true);
    expect(await prisma.authThrottle.findUnique({ where: { keyHash: throttleKeyHash("login:email", boss.email) } })).toBeNull();
  });

  it("writes one audit event with the operator, in the unified security history, with no password in it", async () => {
    const boss = await mk("audited");
    const out = await resetAdminPassword(boss.email, op);
    const events = (await listSecurityEvents({ limit: 20 })).filter((e) => e.action === "auth.admin_recovery_cli" && (e.details as { targetUserId: number }).targetUserId === boss.id);
    expect(events).toHaveLength(1);
    expect(events[0].details).toMatchObject({ operatingSystemUser: "mini-admin", host: "mac-mini.local", outcome: "completed" });
    expect(events[0].actorId).toBeNull();
    const raw = JSON.stringify(await prisma.auditLog.findMany({ where: { action: "auth.admin_recovery_cli" } }));
    expect(raw).not.toContain(out.temporaryPassword);
  });

  it.each([
    ["a manager", { role: "manager" }],
    ["a deactivated admin", { isActive: false }],
    ["a pending admin", { status: "pending" }],
    ["a rejected admin", { status: "rejected" }],
    ["a deleted admin", { deletedAt: new Date() }],
  ])("refuses %s and changes nothing", async (name, over) => {
    const u = await mk(`refuse-${name.replace(/\W/g, "")}`, over);
    const before = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    await expect(resetAdminPassword(u.email, op)).rejects.toThrow(RecoveryError);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(after.passwordHash).toBe(before.passwordHash);
    expect(after.sessionVersion).toBe(before.sessionVersion);
    expect(after.mustChangePassword).toBe(before.mustChangePassword);
  });

  it("a refused attempt and a cancelled one are audited too, with the operator, and change nothing", async () => {
    const { recordRecoveryAttempt } = await import("./adminRecovery");
    const mgr = await mk("refused-audit", { role: "manager" });
    await expect(resetAdminPassword(mgr.email, op)).rejects.toThrow(RecoveryError);
    await expect(resetAdminPassword(`nobody-${tag}@example.test`, op)).rejects.toThrow(RecoveryError);
    await recordRecoveryAttempt("aborted_by_operator", mgr.email, op, mgr.id);
    const rows = (await prisma.auditLog.findMany({ where: { action: "auth.admin_recovery_cli" }, orderBy: { id: "desc" }, take: 3 })).map((r) => JSON.parse(r.details!));
    expect(rows.map((r) => r.outcome)).toEqual(["aborted_by_operator", "refused_not_found", "refused_not_admin"]);
    expect(rows.every((r) => r.operatingSystemUser === "mini-admin")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(`nobody-${tag}`); // the unknown address is a hash, not the text
  });

  it("it does not enable anything or change the account's role, status or scopes", async () => {
    const u = await mk("untouched", { extraPermissions: JSON.stringify(["access_performance"]), performanceRolesScope: JSON.stringify(["QA"]) });
    await resetAdminPassword(u.email, op);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(after).toMatchObject({ role: "admin", isActive: true, status: "active", extraPermissions: u.extraPermissions, performanceRolesScope: u.performanceRolesScope });
  });

  it("two recoveries at once: both complete, exactly one temporary password is the live one", async () => {
    const u = await mk("raced");
    const [a, b] = await Promise.all([resetAdminPassword(u.email, op), resetAdminPassword(u.email, op)]);
    const stored = (await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).passwordHash!;
    const works = await Promise.all([auth.verifyPassword(a.temporaryPassword, stored), auth.verifyPassword(b.temporaryPassword, stored)]);
    expect(works.filter(Boolean)).toHaveLength(1);
  });

  it("a lockout counter on the account does not stand in the way of recovery", async () => {
    const u = await mk("lockedcounter");
    for (let i = 0; i < 8; i++) await hitThrottle("login:email", u.email, 5, 900);
    await resetAdminPassword(u.email, op);
    expect(await prisma.authThrottle.findUnique({ where: { keyHash: throttleKeyHash("login:email", u.email) } })).toBeNull();
  });
});
