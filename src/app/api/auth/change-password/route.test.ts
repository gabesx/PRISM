import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createCookieJar, createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";

process.env.SESSION_SECRET = "test-secret-please-ignore";

const jar = createCookieJar();
const db = createPrismaMock();

vi.mock("next/headers", () => ({ cookies: async () => jar.api }));
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { POST } = await import("./route");
const { createSession, hashPassword } = await import("@/lib/auth");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");

const post = (body: unknown) =>
  POST(new NextRequest("http://localhost/api/auth/change-password", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  jar.store.clear();
  db.reset();
  db.on("auditLog.create", {});
  invalidateSettingsSnapshot();
});

describe("POST /api/auth/change-password", () => {
  it("explains that an account with no password has nothing to change, and writes nothing", async () => {
    db.on("user.findFirst", testUser({ id: 5, passwordHash: null }));
    await createSession(5, 0);
    const res = await post({ currentPassword: "x", newPassword: "a-new-long-password" });
    expect(res.status).toBe(422);
    expect((await res.json()).message).toMatch(/no password/i);
    expect(db.callKeys()).not.toContain("user.update");
  });

  it("still changes the password for an account that has one", async () => {
    db.on("user.findFirst", testUser({ id: 6, passwordHash: await hashPassword("old-password-1") }));
    db.on("user.update", testUser({ id: 6, sessionVersion: 1 }));
    await createSession(6, 0);
    const res = await post({ currentPassword: "old-password-1", newPassword: "brand-new-password" });
    expect(res.status).toBe(200);
    expect(db.callKeys()).toContain("user.update");
  });

  describe("when email & password sign-in is switched off", () => {
    const off = () => { db.on("setting.findMany", [{ key: "auth.password_enabled", value: "false" }]); invalidateSettingsSnapshot(); };

    it("refuses: there is no password to change, and nothing is written", async () => {
      off();
      db.on("user.findFirst", testUser({ id: 7, passwordHash: await hashPassword("old-password-1") }));
      await createSession(7, 0);
      const res = await post({ currentPassword: "old-password-1", newPassword: "brand-new-password" });
      expect(res.status).toBe(403);
      expect((await res.json()).message).toMatch(/turned off/i);
      expect(db.callKeys()).not.toContain("user.update");
    });

    it("still lets a person an administrator forced to change it do so, or they would be locked out", async () => {
      off();
      db.on("user.findFirst", testUser({ id: 8, passwordHash: await hashPassword("old-password-1"), mustChangePassword: true }));
      db.on("user.update", testUser({ id: 8, sessionVersion: 1 }));
      await createSession(8, 0, true);
      const res = await post({ currentPassword: "old-password-1", newPassword: "brand-new-password" });
      expect(res.status).toBe(200);
    });
  });
});
