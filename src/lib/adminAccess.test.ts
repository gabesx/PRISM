import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";
import type { AdminCandidate } from "./adminAccess";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
const { AdminLockoutError, assertAdminAccessPath, countWorkingAdmins, isWorkingAdmin, withAdminAccessGuard, wouldLockOut } = await import("./adminAccess");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");

const admin = (id: number, over: Partial<AdminCandidate> = {}): AdminCandidate => ({ id, role: "admin", isActive: true, status: "active", deletedAt: null, hasPassword: true, ...over });
const on = { passwordEnabled: true };
const off = { passwordEnabled: false };

describe("who counts as a working admin", () => {
  it("an active admin with a password while password sign-in is enabled", () => expect(isWorkingAdmin(admin(1), on)).toBe(true));
  it.each([
    ["not an admin", { role: "manager" }],
    ["deactivated", { isActive: false }],
    ["pending", { status: "pending" }],
    ["rejected", { status: "rejected" }],
    ["deleted", { deletedAt: new Date() }],
    ["without a password", { hasPassword: false }],
  ])("%s does not count", (_n, over) => expect(isWorkingAdmin(admin(1, over as Partial<AdminCandidate>), on)).toBe(false));
  it("nobody counts while password sign-in is off and nothing else exists to sign in with", () => expect(countWorkingAdmins([admin(1), admin(2)], off)).toBe(0));
});

describe("wouldLockOut (pure decision)", () => {
  const two = [admin(1), admin(2)];
  it("deactivating one of two admins is fine; deactivating the last is not", () => {
    expect(wouldLockOut(two, on, [{ userId: 2, isActive: false }]).lockedOut).toBe(false);
    expect(wouldLockOut([admin(1)], on, [{ userId: 1, isActive: false }])).toMatchObject({ lockedOut: true, before: 1, after: 0 });
  });
  it("demoting and deleting are treated the same way", () => {
    expect(wouldLockOut([admin(1)], on, [{ userId: 1, role: "manager" }]).lockedOut).toBe(true);
    expect(wouldLockOut([admin(1)], on, [{ userId: 1, deleted: true }]).lockedOut).toBe(true);
  });
  it("an admin whose password is the only way in cannot have it removed", () => {
    expect(wouldLockOut([admin(1)], on, [{ userId: 1, removePassword: true }]).lockedOut).toBe(true);
    expect(wouldLockOut([admin(1), admin(2, { hasPassword: false })], on, [{ userId: 1, isActive: false }]).lockedOut).toBe(true); // the other admin cannot sign in
  });
  it("turning password sign-in off is refused while it is the only method", () => {
    expect(wouldLockOut(two, on, [], off).lockedOut).toBe(true);
  });
  it("promoting someone can restore a way in", () => {
    expect(wouldLockOut([admin(1), admin(3, { role: "manager" })], on, [{ userId: 1, isActive: false }, { userId: 3, role: "admin" }]).lockedOut).toBe(false);
  });
  it("a change that does not reduce access is never refused, even if the installation is already without any admin", () => {
    const broken = [admin(1, { hasPassword: false })];
    expect(wouldLockOut(broken, on, [{ userId: 1, isActive: false }]).lockedOut).toBe(false);
    expect(wouldLockOut(broken, on, [{ userId: 1, role: "manager" }]).lockedOut).toBe(false);
  });
});

describe("Google as a way in", () => {
  const google = { passwordEnabled: false, googleOperational: true, allowedDomains: ["example.com"] };
  const viaGoogle = (id: number, over: Partial<AdminCandidate> = {}) => admin(id, { hasPassword: false, hasGoogleIdentity: true, googleEmailDomain: "example.com", ...over });

  it("counts an admin with a linked Google account only while Google is operational", () => {
    expect(isWorkingAdmin(viaGoogle(1), google)).toBe(true);
    expect(isWorkingAdmin(viaGoogle(1), { ...google, googleOperational: false })).toBe(false);
    expect(isWorkingAdmin(viaGoogle(1, { hasGoogleIdentity: false }), google)).toBe(false);
  });

  it("an identity at a domain that is no longer allowed does not count, and no domain list means any", () => {
    expect(isWorkingAdmin(viaGoogle(1, { googleEmailDomain: "other.com" }), google)).toBe(false);
    expect(isWorkingAdmin(viaGoogle(1, { googleEmailDomain: null }), google)).toBe(false);
    expect(isWorkingAdmin(viaGoogle(1, { googleEmailDomain: "other.com" }), { ...google, allowedDomains: [] })).toBe(true);
  });

  it("removing the only administrator's Google link is refused when it is their only way in, and fine when a password remains", () => {
    expect(wouldLockOut([viaGoogle(1)], google, [{ userId: 1, removeIdentity: true }]).lockedOut).toBe(true);
    expect(wouldLockOut([viaGoogle(1, { hasPassword: true })], { ...google, passwordEnabled: true }, [{ userId: 1, removeIdentity: true }]).lockedOut).toBe(false);
  });

  it("switching Google off or narrowing the domains is refused when it strands every administrator", () => {
    expect(wouldLockOut([viaGoogle(1)], google, [], { googleOperational: false }).lockedOut).toBe(true);
    expect(wouldLockOut([viaGoogle(1)], google, [], { allowedDomains: ["elsewhere.com"] }).lockedOut).toBe(true);
    expect(wouldLockOut([viaGoogle(1), admin(2)], { ...google, passwordEnabled: true }, [], { googleOperational: false }).lockedOut).toBe(false);
  });
});

describe("assertAdminAccessPath (against the database, under the lock)", () => {
  beforeEach(() => {
    db.reset();
    invalidateSettingsSnapshot();
    delete process.env.AUTH_FORCE_PASSWORD_LOGIN;
  });
  const rows = (...u: AdminCandidate[]) => u.map((x) => ({ id: x.id, role: x.role, isActive: x.isActive, status: x.status, deletedAt: x.deletedAt, passwordHash: x.hasPassword ? "$2b$hash" : null }));

  it("takes the advisory lock before reading anything", async () => {
    db.on("user.findMany", rows(admin(1), admin(2)));
    await withAdminAccessGuard([{ userId: 2, isActive: false }], async () => "done");
    const keys = db.callKeys();
    expect(keys.indexOf("$personLock")).toBeGreaterThanOrEqual(0); // the harness records pg_advisory_xact_lock under this name
    expect(keys.indexOf("$personLock")).toBeLessThan(keys.indexOf("user.findMany"));
  });

  it("refuses with the same message the admin screen has always used, and the change does not run", async () => {
    db.on("user.findMany", rows(admin(1)));
    const run = vi.fn();
    await expect(withAdminAccessGuard([{ userId: 1, isActive: false }], run)).rejects.toThrow(AdminLockoutError);
    await expect(withAdminAccessGuard([{ userId: 1, isActive: false }], run)).rejects.toThrow("At least one active admin must remain.");
    expect(run).not.toHaveBeenCalled();
  });

  it("reads the saved password-sign-in setting, and the emergency override restores it without bypassing anything else", async () => {
    db.on("setting.findMany", [{ key: "auth.password_enabled", value: "false" }]);
    invalidateSettingsSnapshot();
    db.on("user.findMany", rows(admin(1), admin(2)));
    // already no working admin (password off): a harmless change goes through, a reducing one cannot reduce below zero
    await expect(withAdminAccessGuard([{ userId: 2, isActive: false }], async () => "ok")).resolves.toBe("ok");
    process.env.AUTH_FORCE_PASSWORD_LOGIN = "1";
    await expect(withAdminAccessGuard([{ userId: 1, isActive: false }, { userId: 2, isActive: false }], async () => "no")).rejects.toThrow(AdminLockoutError);
  });

  it("assertAdminAccessPath alone is usable inside a caller's own transaction", async () => {
    db.on("user.findMany", rows(admin(1), admin(2)));
    await expect(assertAdminAccessPath(db.prisma as never, [{ userId: 1, role: "manager" }])).resolves.toBeUndefined();
  });
});
