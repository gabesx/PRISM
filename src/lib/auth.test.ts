import { beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { createCookieJar, createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";

process.env.SESSION_SECRET = "test-secret-please-ignore";

const jar = createCookieJar();
const db = createPrismaMock();

vi.mock("next/headers", () => ({ cookies: async () => jar.api }));
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const {
  createSession,
  destroySession,
  getCurrentUser,
  getSessionUserId,
  canManagePersonLeave,
  hasPermission,
  hashPassword,
  permissionsFor,
  requirePermission,
  resolveApiRole,
  verifyPassword,
} = await import("@/lib/auth");

const secret = () => new TextEncoder().encode(process.env.SESSION_SECRET);

beforeEach(() => {
  jar.store.clear();
  db.reset();
});

describe("permissionsFor", () => {
  it("grants the documented role defaults (§2.1)", () => {
    expect(permissionsFor(testUser({ role: "admin" })).sort()).toEqual([
      "access_performance",
      "manage_roles",
      "manage_settings",
      "manage_users",
      "prism_manage",
      "run_backfill",
    ]);
    expect(permissionsFor(testUser({ role: "supervisor" }))).toEqual(["access_performance"]);
    expect(permissionsFor(testUser({ role: "manager" }))).toEqual(["access_performance"]);
    expect(permissionsFor(testUser({ role: "user" }))).toEqual([]);
  });

  it("grants nothing for an unknown role", () => {
    expect(permissionsFor(testUser({ role: "intern" }))).toEqual([]);
  });

  it("unions extra permissions onto the role defaults", () => {
    const user = testUser({ role: "manager", extraPermissions: JSON.stringify(["manage_users"]) });
    expect(hasPermission(user, "manage_users")).toBe(true);
    expect(hasPermission(user, "access_performance")).toBe(true);
  });

  it("ignores malformed or non-string extra permissions instead of throwing", () => {
    expect(permissionsFor(testUser({ role: "user", extraPermissions: "not json" }))).toEqual([]);
    expect(
      permissionsFor(testUser({ role: "user", extraPermissions: JSON.stringify([1, null, "ok"]) }))
    ).toEqual(["ok"]);
  });
});

describe("canManagePersonLeave", () => {
  it("allows admins and managers, not supervisors", () => {
    expect(canManagePersonLeave(testUser({ role: "admin" }))).toBe(true);
    expect(canManagePersonLeave(testUser({ role: "manager" }))).toBe(true);
    expect(canManagePersonLeave(testUser({ role: "supervisor" }))).toBe(false);
    expect(canManagePersonLeave(testUser({ role: "user" }))).toBe(false);
  });
});

describe("resolveApiRole", () => {
  it("maps roles to the envelope's uppercase form (§2.2)", () => {
    expect(resolveApiRole(testUser({ role: "admin" }))).toBe("ADMIN");
    expect(resolveApiRole(testUser({ role: "supervisor" }))).toBe("SUPERVISOR");
    expect(resolveApiRole(testUser({ role: "manager" }))).toBe("MANAGER");
  });

  it("defaults an unrecognized role to the least privileged label", () => {
    expect(resolveApiRole(testUser({ role: "user" }))).toBe("MANAGER");
  });
});

describe("password hashing", () => {
  it("verifies a correct password and rejects a wrong one", async () => {
    const hash = await hashPassword("correct horse");
    expect(await verifyPassword("correct horse", hash)).toBe(true);
    expect(await verifyPassword("wrong horse", hash)).toBe(false);
  });

  it("salts — the same password hashes differently each time", async () => {
    expect(await hashPassword("same")).not.toBe(await hashPassword("same"));
  });
});

describe("session round trip", () => {
  it("issues a cookie that resolves back to the user id", async () => {
    await createSession(42);
    expect(await getSessionUserId()).toBe(42);
  });

  it("sets the cookie httpOnly with a lax same-site policy", async () => {
    // The jar records only name/value, so assert via the raw set call instead.
    const setSpy = vi.spyOn(jar.api, "set");
    await createSession(42);
    expect(setSpy).toHaveBeenCalledWith(
      "session",
      expect.any(String),
      expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/" })
    );
    setSpy.mockRestore();
  });

  it("resolves to null with no cookie present", async () => {
    expect(await getSessionUserId()).toBeNull();
  });

  it("rejects a garbage token", async () => {
    jar.api.set("session", "not-a-jwt");
    expect(await getSessionUserId()).toBeNull();
  });

  it("rejects a token signed with a different secret", async () => {
    const foreign = await new SignJWT({ sub: "42" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("some-other-secret"));
    jar.api.set("session", foreign);
    expect(await getSessionUserId()).toBeNull();
  });

  it("rejects an expired token", async () => {
    const expired = await new SignJWT({ sub: "42" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .sign(secret());
    jar.api.set("session", expired);
    expect(await getSessionUserId()).toBeNull();
  });

  it("rejects a validly signed token whose subject is not a number", async () => {
    const odd = await new SignJWT({ sub: "not-an-id" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(secret());
    jar.api.set("session", odd);
    expect(await getSessionUserId()).toBeNull();
  });

  it("clears the cookie on destroy", async () => {
    await createSession(42);
    await destroySession();
    expect(await getSessionUserId()).toBeNull();
  });
});

describe("getCurrentUser", () => {
  it("loads the user behind a valid session", async () => {
    db.on("user.findFirst", testUser({ id: 42, name: "Actor" }));
    await createSession(42);
    expect(await getCurrentUser()).toMatchObject({ id: 42, name: "Actor" });
  });

  it("does not hit the database without a session", async () => {
    expect(await getCurrentUser()).toBeNull();
    expect(db.callKeys()).not.toContain("user.findFirst");
  });

  // Deactivation and soft-deletion are enforced in the query, so a still-valid
  // cookie for a disabled account resolves to nobody.
  it("returns null when the query excludes the user (inactive or deleted)", async () => {
    db.on("user.findFirst", null);
    await createSession(42);
    expect(await getCurrentUser()).toBeNull();
  });

  it("scopes the lookup to active, non-deleted users", async () => {
    db.on("user.findFirst", testUser({ id: 42 }));
    await createSession(42);
    await getCurrentUser();
    const call = db.calls.find((c) => c.key === "user.findFirst");
    expect(call?.args[0]).toMatchObject({ where: { id: 42, isActive: true, deletedAt: null } });
  });
});

describe("requirePermission", () => {
  it("returns the user when the permission is held", async () => {
    db.on("user.findFirst", testUser({ id: 42, role: "admin" }));
    await createSession(42);
    expect(await requirePermission("manage_users")).toMatchObject({ id: 42 });
  });

  it("returns null when the permission is missing", async () => {
    db.on("user.findFirst", testUser({ id: 42, role: "manager" }));
    await createSession(42);
    expect(await requirePermission("manage_users")).toBeNull();
  });

  it("returns null when unauthenticated", async () => {
    expect(await requirePermission("access_performance")).toBeNull();
  });
});

// The token carries the sessionVersion it was minted with; getCurrentUser
// re-checks it against the stored value, so a password rotation invalidates
// every cookie issued before it — including one an attacker holds.
describe("session invalidation on password change", () => {
  it("accepts a cookie whose version still matches", async () => {
    db.on("user.findFirst", testUser({ id: 42, sessionVersion: 3 }));
    await createSession(42, 3);
    expect(await getCurrentUser()).toMatchObject({ id: 42 });
  });

  it("rejects a cookie minted before the password changed", async () => {
    db.on("user.findFirst", testUser({ id: 42, sessionVersion: 3 }));
    await createSession(42, 3);
    expect(await getCurrentUser()).not.toBeNull();

    // Password rotated elsewhere — stored version moves ahead of the cookie.
    db.on("user.findFirst", testUser({ id: 42, sessionVersion: 4 }));
    expect(await getCurrentUser()).toBeNull();
  });

  it("rejects a cookie claiming a version ahead of the stored one", async () => {
    db.on("user.findFirst", testUser({ id: 42, sessionVersion: 1 }));
    await createSession(42, 99);
    expect(await getCurrentUser()).toBeNull();
  });

  // Cookies minted before this feature existed carry no `sv` claim. They must
  // read as version 0 — the column default — so a deploy does not sign the
  // whole org out.
  it("treats a legacy token with no version claim as version 0", async () => {
    const legacy = await new SignJWT({ sub: "42" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(secret());
    jar.api.set("session", legacy);
    // A legacy cookie is honoured only while a transition cutoff is established; here it is (six days out).
    db.on("setting.findMany", [{ key: "session.legacy_until", value: JSON.stringify(new Date(Date.now() + 6 * 86_400_000).toISOString()) }]);
    (await import("@/lib/settings")).invalidateSettingsSnapshot();

    db.on("user.findFirst", testUser({ id: 42, sessionVersion: 0 }));
    expect(await getCurrentUser()).toMatchObject({ id: 42 });

    db.on("user.findFirst", testUser({ id: 42, sessionVersion: 1 }));
    expect(await getCurrentUser()).toBeNull();
  });

  it("still resolves the raw user id — version is checked against the db, not the token", async () => {
    await createSession(42, 7);
    expect(await getSessionUserId()).toBe(42);
  });
});

describe("accounts without a password or not yet active", () => {
  it("verifyPassword is false for a null or empty hash and never throws", async () => {
    expect(await verifyPassword("anything", null)).toBe(false);
    expect(await verifyPassword("anything", undefined)).toBe(false);
    expect(await verifyPassword("anything", "")).toBe(false);
  });

  it("a validly signed cookie does not sign in a pending or rejected account", async () => {
    for (const status of ["pending", "rejected"]) {
      db.on("user.findFirst", testUser({ id: 7, status }));
      await createSession(7, 0);
      expect(await getCurrentUser()).toBeNull();
    }
  });

  it("still signs in an active account whose password hash is NULL (SSO-only)", async () => {
    db.on("user.findFirst", testUser({ id: 8, passwordHash: null, status: "active" }));
    await createSession(8, 0);
    expect((await getCurrentUser())?.id).toBe(8);
  });
});
