import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createCookieJar, createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";

process.env.SESSION_SECRET = "users-route-test-secret-not-used-anywhere-else-0123456789";

const jar = createCookieJar();
const db = createPrismaMock();
vi.mock("next/headers", () => ({ cookies: async () => jar.api }));
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { PATCH } = await import("./route");
const { createSession } = await import("@/lib/auth");

const accounts = new Map<number, ReturnType<typeof testUser>>();
const patch = (body: unknown) => PATCH(new NextRequest("http://localhost/api/settings/users", { method: "PATCH", body: JSON.stringify(body) }));
const adminRow = (u: ReturnType<typeof testUser>) => ({ id: u.id, role: u.role, isActive: u.isActive, status: u.status, deletedAt: u.deletedAt, passwordHash: u.passwordHash });

beforeEach(async () => {
  db.reset();
  jar.store.clear();
  accounts.clear();
  accounts.set(1, testUser({ id: 1, name: "Admin One", email: "one@x.test", role: "admin", passwordHash: "$2b$hash" }));
  accounts.set(2, testUser({ id: 2, name: "Admin Two", email: "two@x.test", role: "admin", passwordHash: "$2b$hash" }));
  accounts.set(3, testUser({ id: 3, name: "Manager", email: "m@x.test", role: "manager", passwordHash: "$2b$hash" }));
  db.on("user.findFirst", (args: { where: { id?: number; email?: string } }) => (args.where.id !== undefined ? accounts.get(args.where.id) ?? null : null));
  db.on("user.findMany", () => [...accounts.values()].filter((u) => u.role === "admin" || false).map(adminRow));
  db.on("user.update", ({ where, data }: { where: { id: number }; data: Record<string, unknown> }) => Object.assign(accounts.get(where.id)!, { ...data, sessionVersion: accounts.get(where.id)!.sessionVersion + (data.sessionVersion ? 1 : 0) }));
  db.on("auditLog.create", {});
  db.on("role.findMany", () => ["admin", "manager", "supervisor", "user"].map((key) => ({ key, label: key[0].toUpperCase() + key.slice(1), baseRole: key, builtin: true, createdAt: new Date(), updatedAt: new Date(), pages: [] })));
  await createSession(1, 0);
  db.calls.length = 0;
});

describe("PATCH /api/settings/users — admin lockout guard", () => {
  it("deactivating one of two working admins works, under the admin-access lock, and ends that admin's sessions", async () => {
    await createSession(2, 0); // admin two is signed in somewhere
    jar.store.clear();
    await createSession(1, 0); // the caller is admin one
    db.calls.length = 0;
    const res = await patch({ id: 2, isActive: false });
    expect(res.status).toBe(200);
    expect(db.callKeys()).toContain("$transaction");
    expect(db.callKeys()).toContain("$personLock"); // the harness's name for pg_advisory_xact_lock
    expect(db.sessionRows().find((r) => r.userId === 2)?.revokedAt).not.toBeNull();
    expect(accounts.get(2)?.isActive).toBe(false);
  });

  it("refuses a deactivation that would leave no admin able to sign in (the caller has no password, the target is the only one who does)", async () => {
    accounts.get(1)!.passwordHash = null; // admin one (the caller) has no password: not a way in
    const res = await patch({ id: 2, isActive: false });
    expect(res.status).toBe(422);
    expect((await res.json()).message).toBe("At least one active admin must remain.");
    expect(accounts.get(2)?.isActive).toBe(true);
    expect(db.callKeys()).not.toContain("user.update");
  });

  it("refuses a demotion for the same reason", async () => {
    accounts.get(1)!.passwordHash = null;
    const res = await patch({ id: 2, role: "manager" });
    expect(res.status).toBe(422);
    expect(accounts.get(2)?.role).toBe("admin");
  });

  it("does not refuse a change that takes nothing away: demoting an admin who could not sign in anyway", async () => {
    accounts.get(2)!.passwordHash = null;
    const res = await patch({ id: 2, role: "manager" });
    expect(res.status).toBe(200);
  });

  it("an admin still cannot deactivate or change the role of their own account", async () => {
    expect((await patch({ id: 1, isActive: false })).status).toBe(422);
    expect((await patch({ id: 1, role: "manager" })).status).toBe(422);
  });

  it("an ordinary edit of a non-admin does not take the lock", async () => {
    const res = await patch({ id: 3, name: "Renamed" });
    expect(res.status).toBe(200);
    expect(db.callKeys()).not.toContain("$personLock");
  });
});

describe("PATCH /api/settings/users — sessions end with the reason for ending them", () => {
  it("an admin password reset signs the target out everywhere, immediately, and forces a new password", async () => {
    await createSession(3, 0);
    await createSession(3, 0);
    jar.store.clear();
    await createSession(1, 0);
    const res = await patch({ id: 3, newPassword: "a-new-temporary-password" });
    expect(res.status).toBe(200);
    const theirs = db.sessionRows().filter((r) => r.userId === 3);
    expect(theirs).toHaveLength(2);
    expect(theirs.every((r) => r.revokedAt !== null)).toBe(true);
    expect(accounts.get(3)?.mustChangePassword).toBe(true);
    expect(db.sessionRows().find((r) => r.userId === 1)?.revokedAt).toBeNull(); // the admin's own session is untouched
  });

  it("deactivating an account ends its sessions", async () => {
    await createSession(3, 0);
    jar.store.clear();
    await createSession(1, 0);
    await patch({ id: 3, isActive: false });
    expect(db.sessionRows().filter((r) => r.userId === 3).every((r) => r.revokedAt !== null)).toBe(true);
  });

  it("an edit that is neither leaves other sessions alone", async () => {
    await createSession(3, 0);
    jar.store.clear();
    await createSession(1, 0);
    await patch({ id: 3, name: "Same person" });
    expect(db.sessionRows().filter((r) => r.userId === 3).every((r) => r.revokedAt === null)).toBe(true);
  });
});
