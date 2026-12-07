import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

// Pretend the step that makes the sign-in-method settings writable has shipped, for this file only (nothing in the running
// application can do this): the guard inside the configuration writer is exercised here before any route can reach it.
vi.mock("./authPhase", () => ({ ENFORCED_PHASE: 4.4 }));
const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { updateAuthConfig } = await import("./authConfig");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");

const admin = (id: number, over: Record<string, unknown> = {}) => ({ id, role: "admin", isActive: true, status: "active", deletedAt: null, passwordHash: "$2b$10$h", ...over });

beforeEach(() => {
  db.reset();
  invalidateSettingsSnapshot();
  delete process.env.AUTH_FORCE_PASSWORD_LOGIN;
  db.on("setting.findMany", []);
  db.on("setting.upsert", {});
  db.on("auditLog.create", {});
});

describe("switching password sign-in off is checked against the admins, in the writing transaction", () => {
  it("is refused while an administrator depends on it: nothing is written, nothing audited", async () => {
    // Google is flagged on (so the "one method stays on" rule passes) but is not operational, so the admins still depend on the password.
    db.on("setting.findMany", [{ key: "auth.google_enabled", value: "true" }]);
    invalidateSettingsSnapshot();
    db.on("user.findMany", [admin(1), admin(2)]);
    const res = await updateAuthConfig({ actorId: 1, patch: { "auth.password_enabled": false }, confirmed: true });
    expect(res).toMatchObject({ ok: false, status: 422 });
    expect((res as { errors: Record<string, string> }).errors["auth.password_enabled"]).toMatch(/no administrator able to sign in/);
    expect(db.callKeys()).not.toContain("setting.upsert");
    expect(db.callKeys()).not.toContain("auditLog.create");
    expect(db.callKeys()).toContain("$personLock"); // the admin-access lock was taken first
  });

  it("is refused when Google is not on either: at least one sign-in method must stay on, even if no admin uses the password", async () => {
    db.on("user.findMany", [admin(1, { passwordHash: null })]);
    const res = await updateAuthConfig({ actorId: 1, patch: { "auth.password_enabled": false }, confirmed: true });
    expect(res).toMatchObject({ ok: false, status: 422 });
    expect((res as { errors: Record<string, string> }).errors["auth.password_enabled"]).toMatch(/At least one sign-in method must stay on/);
    expect(db.callKeys()).not.toContain("setting.upsert");
  });

  it("switching Google off while password is already off is refused too", async () => {
    db.on("setting.findMany", [{ key: "auth.password_enabled", value: "false" }, { key: "auth.google_enabled", value: "true" }]);
    invalidateSettingsSnapshot();
    db.on("user.findMany", [admin(1)]);
    const res = await updateAuthConfig({ actorId: 1, patch: { "auth.google_enabled": false }, confirmed: true });
    expect(res).toMatchObject({ ok: false, status: 422 });
    expect((res as { errors: Record<string, string> }).errors["auth.google_enabled"]).toMatch(/At least one sign-in method must stay on/);
  });

  it("switching both off in one patch is refused", async () => {
    db.on("setting.findMany", [{ key: "auth.google_enabled", value: "true" }]);
    invalidateSettingsSnapshot();
    db.on("user.findMany", [admin(1)]);
    expect(await updateAuthConfig({ actorId: 1, patch: { "auth.password_enabled": false, "auth.google_enabled": false }, confirmed: true })).toMatchObject({ ok: false, status: 422 });
  });

  it("turning it (back) on is always allowed", async () => {
    db.on("setting.findMany", [{ key: "auth.password_enabled", value: "false" }]);
    invalidateSettingsSnapshot();
    db.on("user.findMany", [admin(1)]);
    expect(await updateAuthConfig({ actorId: 1, patch: { "auth.password_enabled": true }, confirmed: true })).toMatchObject({ ok: true });
  });

  it("an unrelated change still works when no method is touched", async () => {
    db.on("setting.findMany", [{ key: "auth.password_enabled", value: "false" }]);
    invalidateSettingsSnapshot();
    expect(await updateAuthConfig({ actorId: 1, patch: { "session.idle_minutes": 30 }, confirmed: true })).toMatchObject({ ok: true });
  });

  it("the emergency override means 'off' no longer removes the password way in, so it is not refused (and it checks nothing else away)", async () => {
    process.env.AUTH_FORCE_PASSWORD_LOGIN = "1";
    db.on("user.findMany", [admin(1)]);
    expect(await updateAuthConfig({ actorId: 1, patch: { "auth.password_enabled": false }, confirmed: true })).toMatchObject({ ok: true });
  });

  it("a change to anything else does not take the lock", async () => {
    db.on("user.findMany", [admin(1)]);
    expect(await updateAuthConfig({ actorId: 1, patch: { "session.idle_minutes": 30 }, confirmed: true })).toMatchObject({ ok: true });
    expect(db.callKeys()).not.toContain("$personLock");
  });
});
