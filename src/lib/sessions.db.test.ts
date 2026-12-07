import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";

// Real PostgreSQL, real login/logout/change-password routes, real session code. Only the cookie jar (next/headers) is
// replaced. Throwaway database only (see docs/auth-foundation.md); the host check below refuses anything else.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the session database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}
process.env.SESSION_SECRET = "sessions-db-test-secret-not-used-anywhere-else-0123456789";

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
const sessions = await import("@/lib/sessions");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const login = await import("@/app/api/auth/login/route");
const logout = await import("@/app/api/auth/logout/route");
const changePassword = await import("@/app/api/auth/change-password/route");
const { resetRateLimitMemory } = await import("@/lib/rateLimit");

const tag = randomBytes(4).toString("hex");
const PASSWORD = "correct horse battery";
const MIN = 60_000;
const secret = () => new TextEncoder().encode(process.env.SESSION_SECRET);
let user: { id: number; email: string };
let ip = 0;

const post = (path: string, body: unknown, address = `10.20.${(ip = (ip + 1) % 250)}.${ip}`) =>
  new NextRequest(`http://localhost${path}`, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": address }, body: JSON.stringify(body) });
const signIn = async (email = user.email) => {
  store.clear();
  const res = await login.POST(post("/api/auth/login", { email, password: PASSWORD }));
  expect(res.status).toBe(200);
  return { cookie: store.get("session")!, jti: (await auth.getSessionId())! };
};
const setSettings = async (rows: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(rows)) {
    await prisma.setting.upsert({ where: { key }, update: { value: JSON.stringify(value) }, create: { key, value: JSON.stringify(value) } });
  }
  invalidateSettingsSnapshot();
};
const clearSettings = async (...keys: string[]) => {
  await prisma.setting.deleteMany({ where: { key: { in: keys } } });
  invalidateSettingsSnapshot();
};
const row = (jti: string) => prisma.userSession.findUniqueOrThrow({ where: { id: jti } });
const age = (jti: string, data: { createdAt?: Date; lastSeenAt?: Date }) => prisma.userSession.update({ where: { id: jti }, data });
const asCookie = (value: string) => void store.set("session", value);
let originalLegacy: string | null;

beforeAll(async () => {
  user = await prisma.user.create({ data: { name: `sess-${tag}`, email: `sess-${tag}@example.test`, passwordHash: await auth.hashPassword(PASSWORD), role: "manager" } });
  originalLegacy = (await prisma.setting.findUnique({ where: { key: "session.legacy_until" } }))?.value ?? null;
});
afterAll(async () => {
  if (originalLegacy === null) await prisma.setting.deleteMany({ where: { key: "session.legacy_until" } });
  else await prisma.setting.upsert({ where: { key: "session.legacy_until" }, update: { value: originalLegacy }, create: { key: "session.legacy_until", value: originalLegacy } });
  await prisma.auditLog.deleteMany({ where: { userId: user.id } });
  await prisma.user.deleteMany({ where: { id: user.id } }); // sessions cascade
  await prisma.authThrottle.deleteMany();
  await prisma.$disconnect();
});
beforeEach(async () => {
  resetRateLimitMemory();
  await prisma.authThrottle.deleteMany();
  await clearSettings("session.idle_minutes", "session.absolute_minutes", "auth.max_attempts");
  await prisma.user.update({ where: { id: user.id }, data: { isActive: true, status: "active", deletedAt: null, sessionVersion: 0, mustChangePassword: false } });
});

describe("the legacy cutoff: anchored to when the new build first runs, recorded once", () => {
  const cutoffRow = () => prisma.setting.findUnique({ where: { key: "session.legacy_until" } });
  const reset = async () => {
    await prisma.setting.deleteMany({ where: { key: "session.legacy_until" } });
    invalidateSettingsSnapshot();
  };

  it("the migration does not record it (a migration can run days before the code that enforces it)", async () => {
    const sql = (await import("node:fs")).readFileSync("prisma/migrations/20261106000000_auth_sessions_throttle/migration.sql", "utf8");
    expect(sql).not.toMatch(/INSERT INTO "settings"/i);
    expect(sql.replace(/--[^\n]*/g, "")).not.toMatch(/legacy_until/);
  });

  it("40 simultaneous first callers record exactly one value and all see the same one", async () => {
    await reset();
    const starts = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(2026, 10, 2, 8, 0, i)));
    const results = await Promise.all(starts.map((s) => sessions.ensureLegacyCutoff(s)));
    expect(new Set(results.map((r) => r?.toISOString())).size).toBe(1);
    expect(await prisma.setting.count({ where: { key: "session.legacy_until" } })).toBe(1);
    const stored = new Date(JSON.parse((await cutoffRow())!.value));
    expect(stored.getTime()).toBe(results[0]!.getTime());
    expect(starts.map((s) => s.getTime() + sessions.LEGACY_TRANSITION_MS)).toContain(stored.getTime()); // it is one caller's now + 7 days
  });

  it("is never moved afterwards: a later start, a restart or a re-deploy finds it and keeps it", async () => {
    await reset();
    const first = await sessions.ensureLegacyCutoff(new Date("2026-11-02T08:00:00Z"));
    const later = await sessions.ensureLegacyCutoff(new Date("2026-11-20T08:00:00Z"));
    expect(later!.toISOString()).toBe(first!.toISOString());
    expect(first!.toISOString()).toBe("2026-11-09T08:00:00.000Z");
  });

  it("the first legacy cookie records it when nothing did at start-up, and a new-style session never does", async () => {
    await reset();
    await signIn();
    expect(await auth.getCurrentUser()).not.toBeNull();
    expect(await cutoffRow()).toBeNull(); // sessions with a row never need it
    const legacy = await new SignJWT({ sub: String(user.id), sv: 0, mcp: false }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("6d").sign(secret());
    asCookie(legacy);
    expect((await auth.getCurrentUser())?.id).toBe(user.id);
    const row = await cutoffRow();
    expect(row).not.toBeNull();
    const cutoff = new Date(JSON.parse(row!.value)).getTime();
    expect(cutoff - Date.now()).toBeGreaterThan(6.9 * 24 * 60 * MIN);
    expect(cutoff - Date.now()).toBeLessThan(7.01 * 24 * 60 * MIN);
  });

  it("when it cannot be recorded (the settings table refuses the write) the legacy cookie is DENIED, even with plenty of life left, and it is logged", async () => {
    await reset();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION refuse_cutoff() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'refused'; END; $$ LANGUAGE plpgsql`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER refuse_cutoff BEFORE INSERT ON settings FOR EACH ROW WHEN (NEW.key = 'session.legacy_until') EXECUTE FUNCTION refuse_cutoff()`);
    try {
      const legacy = await new SignJWT({ sub: String(user.id), sv: 0, mcp: false }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("6d").sign(secret());
      asCookie(legacy);
      expect(await auth.getCurrentUser()).toBeNull(); // not "no cutoff": denied
      expect(await cutoffRow()).toBeNull();
      expect(log.mock.calls.some((c) => String(c[0]).startsWith("[auth:infra] stage=legacy_cutoff"))).toBe(true);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER refuse_cutoff ON settings`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION refuse_cutoff()`);
      log.mockRestore();
    }
    // once the database accepts the write again, the same cookie works
    expect((await auth.getCurrentUser())?.id).toBe(user.id);
    expect(await cutoffRow()).not.toBeNull();
  });

  it.each([
    ["a number", "12345"],
    ["a bare year", JSON.stringify("2026")],
    ["a date in words", JSON.stringify("Nov 9 2026")],
    ["an ISO date with an offset", JSON.stringify("2026-11-09T04:00:00.000+07:00")],
    ["not JSON", "{oops"],
    ["null", "null"],
    ["a time 40 days away (impossible for a 7-day transition)", JSON.stringify(new Date(Date.now() + 40 * 24 * 60 * MIN).toISOString())],
  ])("a malformed stored cutoff (%s) denies legacy cookies; it is never read as 'no cutoff'", async (_n, raw) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await prisma.setting.upsert({ where: { key: "session.legacy_until" }, update: { value: raw }, create: { key: "session.legacy_until", value: raw } });
    invalidateSettingsSnapshot();
    const legacy = await new SignJWT({ sub: String(user.id), sv: 0, mcp: false }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("6d").sign(secret());
    asCookie(legacy);
    expect(await auth.getCurrentUser()).toBeNull();
    log.mockRestore();
    await reset();
  });
});

describe("email/password sign-in, sessions and logout on real tables", () => {
  it("signing in creates a session row; the cookie works; the page-level lookup returns the account", async () => {
    const { jti } = await signIn();
    const r = await row(jti);
    expect(r).toMatchObject({ userId: user.id, authMethod: "password", revokedAt: null, reauthAt: null });
    expect((await auth.getCurrentUser())?.id).toBe(user.id);
  });

  it("a wrong password creates nothing; a locked-out email gets 429 even with the right password", async () => {
    store.clear();
    const before = await prisma.userSession.count({ where: { userId: user.id } });
    for (let i = 0; i < 5; i++) expect((await login.POST(post("/api/auth/login", { email: user.email, password: "nope" }, "10.99.0.1"))).status).toBe(401);
    expect((await login.POST(post("/api/auth/login", { email: user.email, password: PASSWORD }, "10.99.0.2"))).status).toBe(429);
    expect(await prisma.userSession.count({ where: { userId: user.id } })).toBe(before);
    expect(store.has("session")).toBe(false);
  });

  it("logout revokes the row, and the old cookie is dead even if someone kept a copy", async () => {
    const { cookie, jti } = await signIn();
    expect((await logout.POST()).status).toBe(200);
    expect((await row(jti)).revokedAt).not.toBeNull();
    asCookie(cookie);
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("a password change revokes every other session of the account and leaves the new one working", async () => {
    const a = await signIn();
    const b = await signIn();
    const res = await changePassword.POST(new NextRequest("http://localhost/api/auth/change-password", { method: "POST", body: JSON.stringify({ currentPassword: PASSWORD, newPassword: "a-completely-new-password" }) }));
    expect(res.status).toBe(200);
    for (const old of [a.jti, b.jti]) expect((await row(old)).revokedAt, old).not.toBeNull();
    const fresh = (await auth.getSessionId())!;
    expect((await row(fresh)).revokedAt).toBeNull();
    expect((await auth.getCurrentUser())?.id).toBe(user.id);
    for (const old of [a, b]) {
      asCookie(old.cookie);
      expect(await auth.getCurrentUser()).toBeNull(); // sessionVersion moved on too
    }
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await auth.hashPassword(PASSWORD), sessionVersion: 0 } });
  });
});

describe("idle and absolute expiry against stored timestamps", () => {
  it("idle: refused once the quiet period reaches the limit; activity within it is accepted and recorded", async () => {
    await setSettings({ "session.idle_minutes": 30 });
    const { cookie, jti } = await signIn();
    await age(jti, { lastSeenAt: new Date(Date.now() - 29 * MIN) });
    asCookie(cookie);
    expect(await auth.getCurrentUser()).not.toBeNull();
    expect(Date.now() - (await row(jti)).lastSeenAt.getTime()).toBeLessThan(5_000); // recorded just now
    await age(jti, { lastSeenAt: new Date(Date.now() - 31 * MIN) });
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("absolute: refused after the lifetime however recently it was used", async () => {
    await setSettings({ "session.absolute_minutes": 480 });
    const { cookie, jti } = await signIn();
    await age(jti, { createdAt: new Date(Date.now() - 479 * MIN) });
    asCookie(cookie);
    expect(await auth.getCurrentUser()).not.toBeNull();
    await age(jti, { createdAt: new Date(Date.now() - 481 * MIN), lastSeenAt: new Date() });
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("limits changed by an admin apply to sessions that already exist", async () => {
    const { cookie, jti } = await signIn();
    await age(jti, { lastSeenAt: new Date(Date.now() - 45 * MIN) });
    asCookie(cookie);
    expect(await auth.getCurrentUser()).not.toBeNull(); // no idle limit yet
    await age(jti, { lastSeenAt: new Date(Date.now() - 45 * MIN) });
    await setSettings({ "session.idle_minutes": 30 });
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("the cookie's own expiry follows the absolute lifetime in force when it was issued", async () => {
    await setSettings({ "session.absolute_minutes": 120 });
    const { cookie } = await signIn();
    const claims = JSON.parse(Buffer.from(cookie.split(".")[1], "base64url").toString());
    expect(claims.exp - claims.iat).toBe(120 * 60);
  });
});

describe("account state is judged on every request, against the real table", () => {
  it.each([
    ["deactivated", { isActive: false }],
    ["pending", { status: "pending" }],
    ["rejected", { status: "rejected" }],
    ["deleted", { deletedAt: new Date() }],
  ])("a %s account is signed out immediately", async (_n, data) => {
    const { cookie } = await signIn();
    await prisma.user.update({ where: { id: user.id }, data });
    asCookie(cookie);
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("and it cannot sign in again while in that state", async () => {
    await prisma.user.update({ where: { id: user.id }, data: { status: "pending" } });
    store.clear();
    expect((await login.POST(post("/api/auth/login", { email: user.email, password: PASSWORD }))).status).toBe(401);
    expect(store.has("session")).toBe(false);
  });
});

describe("cookies issued before server-side sessions (no session id)", () => {
  const legacy = (over: { iat?: Date; exp?: Date; sv?: number } = {}) =>
    new SignJWT({ sub: String(user.id), sv: over.sv ?? 0, mcp: false })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor((over.iat ?? new Date()).getTime() / 1000))
      .setExpirationTime(Math.floor((over.exp ?? new Date(Date.now() + 6 * 24 * 60 * MIN)).getTime() / 1000))
      .sign(secret());

  it("is honoured during the transition, writes no session row, and is not 'activity'", async () => {
    await setSettings({ "session.legacy_until": new Date(Date.now() + 6 * 24 * 60 * MIN).toISOString(), "session.idle_minutes": 5 });
    const before = await prisma.userSession.count();
    asCookie(await legacy());
    expect((await auth.getCurrentUser())?.id).toBe(user.id);
    expect(await prisma.userSession.count()).toBe(before);
  });

  it("is refused at the cutoff even though its own expiry is days away", async () => {
    await setSettings({ "session.legacy_until": new Date(Date.now() - MIN).toISOString() });
    asCookie(await legacy());
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("keeps its original expiry", async () => {
    await setSettings({ "session.legacy_until": new Date(Date.now() + 6 * 24 * 60 * MIN).toISOString() });
    asCookie(await legacy({ exp: new Date(Date.now() - 1000) }));
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("is still ended by a sessionVersion bump", async () => {
    await setSettings({ "session.legacy_until": new Date(Date.now() + 6 * 24 * 60 * MIN).toISOString() });
    const cookie = await legacy();
    asCookie(cookie);
    expect(await auth.getCurrentUser()).not.toBeNull();
    await prisma.user.update({ where: { id: user.id }, data: { sessionVersion: { increment: 1 } } });
    expect(await auth.getCurrentUser()).toBeNull();
  });
});

describe("concurrent session operations", () => {
  it("many simultaneous requests after a quiet minute write the activity time exactly once", async () => {
    const { cookie, jti } = await signIn();
    await age(jti, { lastSeenAt: new Date(Date.now() - 2 * MIN) });
    asCookie(cookie);
    const counts: number[] = [];
    const real = prisma.userSession.updateMany.bind(prisma.userSession) as unknown as (args: unknown) => Promise<{ count: number }>;
    const spy = vi.spyOn(prisma.userSession, "updateMany").mockImplementation(((args: unknown) => {
      const p = real(args);
      void p.then((r) => counts.push(r.count));
      return p;
    }) as unknown as typeof prisma.userSession.updateMany);
    const results = await Promise.all(Array.from({ length: 40 }, () => auth.getCurrentUser()));
    spy.mockRestore();
    expect(results.every((u) => u?.id === user.id)).toBe(true);
    expect(counts.filter((c) => c === 1)).toHaveLength(1); // one writer won; every other conditional update matched nothing
    expect(Date.now() - (await row(jti)).lastSeenAt.getTime()).toBeLessThan(5_000);
  });

  it("a revoked session is never brought back by racing requests", async () => {
    const { cookie, jti } = await signIn();
    await age(jti, { lastSeenAt: new Date(Date.now() - 2 * MIN) });
    asCookie(cookie);
    await Promise.all([sessions.revokeSession(jti), ...Array.from({ length: 30 }, () => auth.getCurrentUser())]);
    expect((await row(jti)).revokedAt).not.toBeNull();
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("signing in many times at once yields that many distinct sessions", async () => {
    const jtis = await Promise.all(Array.from({ length: 20 }, () => sessions.createSessionRow(user.id, "password")));
    expect(new Set(jtis).size).toBe(20);
    expect(await prisma.userSession.count({ where: { id: { in: jtis } } })).toBe(20);
  });

  it("revoking all of a user's sessions while new ones are being made leaves no live session older than the revoke", async () => {
    const before = await Promise.all(Array.from({ length: 10 }, () => sessions.createSessionRow(user.id, "password")));
    const cut = new Date();
    await Promise.all([sessions.revokeUserSessions(user.id, cut), sessions.createSessionRow(user.id, "password")]);
    const live = await prisma.userSession.findMany({ where: { id: { in: before } } });
    expect(live.every((s) => s.revokedAt !== null)).toBe(true);
  });
});

describe("retention", () => {
  it("purges revoked, expired and idle-expired rows and keeps live ones", async () => {
    await setSettings({ "session.idle_minutes": 30, "session.absolute_minutes": 480 });
    const policy = await sessions.readSessionPolicy();
    const DAY = 24 * 60 * MIN;
    const mk = async (data: { createdAt: Date; lastSeenAt: Date; revokedAt?: Date | null }) => {
      const id = await sessions.createSessionRow(user.id, "password");
      await prisma.userSession.update({ where: { id }, data });
      return id;
    };
    const now = new Date();
    const live = await mk({ createdAt: new Date(now.getTime() - 60 * MIN), lastSeenAt: new Date(now.getTime() - 5 * MIN) });
    const recentlyRevoked = await mk({ createdAt: now, lastSeenAt: now, revokedAt: new Date(now.getTime() - 2 * MIN) });
    const oldRevoked = await mk({ createdAt: now, lastSeenAt: now, revokedAt: new Date(now.getTime() - 2 * DAY) });
    const oldAbsolute = await mk({ createdAt: new Date(now.getTime() - 480 * MIN - 2 * DAY), lastSeenAt: now });
    const oldIdle = await mk({ createdAt: new Date(now.getTime() - 3 * 60 * MIN), lastSeenAt: new Date(now.getTime() - 30 * MIN - 2 * DAY) });
    await sessions.purgeSessions(now, policy);
    const remaining = new Set((await prisma.userSession.findMany({ where: { id: { in: [live, recentlyRevoked, oldRevoked, oldAbsolute, oldIdle] } } })).map((s) => s.id));
    expect([...remaining].sort()).toEqual([live, recentlyRevoked].sort());
  });

  it("a purged session's cookie is simply refused", async () => {
    const { cookie, jti } = await signIn();
    await prisma.userSession.delete({ where: { id: jti } });
    asCookie(cookie);
    expect(await auth.getCurrentUser()).toBeNull();
  });
});

describe("what the tables and responses contain", () => {
  it("a session row holds no secret, token, address or user-agent: only ids, times and the method", async () => {
    const { jti } = await signIn();
    expect(Object.keys(await row(jti)).sort()).toEqual(["authMethod", "createdAt", "id", "lastSeenAt", "reauthAt", "revokedAt", "userId"]);
  });

  it("the login response carries no session id or token", async () => {
    store.clear();
    const res = await login.POST(post("/api/auth/login", { email: user.email, password: PASSWORD }));
    const text = JSON.stringify(await res.json());
    expect(text).not.toMatch(/jti|token|session/i);
  });
});
