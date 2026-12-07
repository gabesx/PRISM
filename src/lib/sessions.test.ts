import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";
import { createCookieJar, createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";

process.env.SESSION_SECRET = "sessions-test-secret-not-used-anywhere-else-0123456789";

const jar = createCookieJar();
const db = createPrismaMock();
vi.mock("next/headers", () => ({ cookies: async () => jar.api }));
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { createSession, getCurrentUser, getSessionId } = await import("@/lib/auth");
const { AuthInfrastructureError } = await import("@/lib/authLog");
const { evaluateLegacy, evaluateSession, TOUCH_INTERVAL_MS } = await import("./sessions");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const logout = await import("@/app/api/auth/logout/route");
const changePassword = await import("@/app/api/auth/change-password/route");
const { hashPassword } = await import("@/lib/auth");

const T0 = new Date("2026-11-02T08:00:00.000Z");
const MIN = 60_000;
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);
const secret = () => new TextEncoder().encode(process.env.SESSION_SECRET);

function setting(rows: Record<string, unknown>) {
  db.on("setting.findMany", Object.entries(rows).map(([key, v]) => ({ key, value: JSON.stringify(v) })));
  invalidateSettingsSnapshot();
}

/** The "database" answers user lookups the way the real query would: only active, non-deleted accounts. */
function userStore(user = testUser({ id: 7 })) {
  db.on("user.findFirst", (args: { where: { id: number; isActive?: boolean; deletedAt?: null } }) => {
    if (args.where.isActive === true && !user.isActive) return null;
    if (args.where.deletedAt === null && user.deletedAt) return null;
    return user.id === args.where.id ? { ...user } : null;
  });
  return user;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  jar.store.clear();
  db.reset();
  invalidateSettingsSnapshot();
});
afterEach(() => vi.useRealTimers());

describe("evaluateSession (pure)", () => {
  const policy = { idleMinutes: 30, absoluteMinutes: 480, legacyUntil: null };
  const row = (over: Partial<Parameters<typeof evaluateSession>[0]> = {}) => ({ id: "x", userId: 7, createdAt: T0, lastSeenAt: T0, reauthAt: null, revokedAt: null, authMethod: "password", ...over });

  it("good while within both limits", () => expect(evaluateSession(row(), 7, at(29), policy)).toEqual({ ok: true }));
  it("expires from inactivity at exactly the idle limit", () => {
    expect(evaluateSession(row(), 7, at(30), policy)).toEqual({ ok: false, reason: "idle" });
    expect(evaluateSession(row({ lastSeenAt: at(100) }), 7, at(129), policy).ok).toBe(true);
  });
  it("expires at the absolute lifetime however active the user is", () => {
    expect(evaluateSession(row({ lastSeenAt: at(479) }), 7, at(480), policy)).toEqual({ ok: false, reason: "absolute" });
  });
  it("idle 0 means no idle limit (today's behaviour)", () => expect(evaluateSession(row(), 7, at(400), { ...policy, idleMinutes: 0 }).ok).toBe(true));
  it("a revoked session is refused first", () => expect(evaluateSession(row({ revokedAt: at(1) }), 7, at(2), policy)).toEqual({ ok: false, reason: "revoked" }));
  it("a row never serves a different user's token", () => expect(evaluateSession(row({ userId: 8 }), 7, at(1), policy)).toEqual({ ok: false, reason: "mismatch" }));
});

describe("evaluateLegacy (pure): cookies issued before server-side sessions", () => {
  const policy = (legacyUntil: Date | null, absoluteMinutes = 10080) => ({ idleMinutes: 30, absoluteMinutes, legacyUntil });
  it("accepted inside the transition window, whatever the idle limit (they have no activity record)", () => {
    expect(evaluateLegacy(at(-60), at(0), policy(at(60 * 24 * 7))).ok).toBe(true);
  });
  it("refused at the cutoff", () => expect(evaluateLegacy(at(-60), at(10), policy(at(10)))).toEqual({ ok: false, reason: "cutoff" }));
  it("refused once older than the absolute lifetime, counted from issue", () => {
    expect(evaluateLegacy(at(-481), at(0), policy(null, 480))).toEqual({ ok: false, reason: "absolute" });
    expect(evaluateLegacy(at(-479), at(0), policy(null, 480)).ok).toBe(true);
  });
  it("with no cutoff recorded it is still bounded by the cookie's own expiry (enforced by the signature check)", () => {
    expect(evaluateLegacy(null, at(0), policy(null)).ok).toBe(true);
  });
});

describe("signing in creates a server-side session", () => {
  it("writes a row and puts its id in the token as jti; the row records the method and the time", async () => {
    userStore();
    const { jti } = await createSession(7, 0, false);
    const rows = db.sessionRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: jti, userId: 7, authMethod: "password", createdAt: T0, lastSeenAt: T0, revokedAt: null, reauthAt: null });
    expect(await getSessionId()).toBe(jti);
    expect((await getCurrentUser())?.id).toBe(7);
  });

  it("every sign-in gets a new id (no fixation)", async () => {
    const a = await createSession(7, 0);
    const b = await createSession(7, 0);
    expect(a.jti).not.toBe(b.jti);
  });

  it("the cookie lives as long as the absolute lifetime in force when it is issued (7 days by default)", async () => {
    await createSession(7, 0);
    const [, payload] = jar.store.get("session")!.split(".");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    expect(claims.exp - claims.iat).toBe(7 * 24 * 3600);
    setting({ "session.absolute_minutes": 480 });
    await createSession(7, 0);
    const c2 = JSON.parse(Buffer.from(jar.store.get("session")!.split(".")[1], "base64url").toString());
    expect(c2.exp - c2.iat).toBe(480 * 60);
  });
});

describe("idle and absolute expiry, enforced server-side", () => {
  it("an inactive session ends at the idle limit; regular activity keeps it alive until the absolute limit", async () => {
    userStore();
    setting({ "session.idle_minutes": 30, "session.absolute_minutes": 480 });
    await createSession(7, 0);
    // a request every 20 minutes keeps it alive...
    for (let m = 20; m <= 460; m += 20) {
      vi.setSystemTime(at(m));
      expect((await getCurrentUser())?.id, `active at +${m} min`).toBe(7);
    }
    // ...but nothing extends it past the absolute lifetime
    vi.setSystemTime(at(481));
    expect(await getCurrentUser()).toBeNull();
  });

  it("goes idle after 30 quiet minutes", async () => {
    userStore();
    setting({ "session.idle_minutes": 30 });
    await createSession(7, 0);
    vi.setSystemTime(at(29));
    expect(await getCurrentUser()).not.toBeNull();
    vi.setSystemTime(at(29 + 31));
    expect(await getCurrentUser()).toBeNull();
  });

  it("changing a limit applies to a session that already exists, at its next request", async () => {
    userStore();
    await createSession(7, 0); // issued under: no idle limit, 7 days
    vi.setSystemTime(at(45));
    expect(await getCurrentUser()).not.toBeNull();
    setting({ "session.idle_minutes": 30 }); // admin tightens it: this session has been quiet for 45 minutes... but it was just touched
    vi.setSystemTime(at(45 + 31));
    expect(await getCurrentUser()).toBeNull();
    setting({ "session.absolute_minutes": 60 }); // and an absolute limit already passed
    expect(await getCurrentUser()).toBeNull();
  });

  it("activity is written at most once a minute per session, as one conditional update", async () => {
    userStore();
    const { jti } = await createSession(7, 0);
    db.calls.length = 0;
    for (const s of [5, 20, 40, 59]) {
      vi.setSystemTime(new Date(T0.getTime() + s * 1000));
      await getCurrentUser();
    }
    expect(db.callKeys().filter((k) => k === "userSession.updateMany")).toHaveLength(0);
    vi.setSystemTime(new Date(T0.getTime() + TOUCH_INTERVAL_MS + 1000));
    await getCurrentUser();
    expect(db.callKeys().filter((k) => k === "userSession.updateMany")).toHaveLength(1);
    expect(db.sessionRows().find((r) => r.id === jti)?.lastSeenAt).toEqual(new Date(T0.getTime() + TOUCH_INTERVAL_MS + 1000));
  });

  it("never refreshes a revoked or already-refused session", async () => {
    userStore();
    setting({ "session.idle_minutes": 30 });
    const { jti } = await createSession(7, 0);
    vi.setSystemTime(at(31));
    expect(await getCurrentUser()).toBeNull();
    expect(db.sessionRows().find((r) => r.id === jti)?.lastSeenAt).toEqual(T0); // not touched
  });
});

describe("revocation and logout", () => {
  it("logout revokes the server-side session, so a copied cookie stops working", async () => {
    userStore();
    db.on("auditLog.create", {});
    await createSession(7, 0);
    const stolen = jar.store.get("session")!;
    expect((await logout.POST()).status).toBe(200);
    expect(db.sessionRows()[0].revokedAt).toEqual(T0);
    expect(jar.store.has("session")).toBe(false); // browser copy gone
    jar.store.set("session", stolen); // an attacker replays the copy
    expect(await getCurrentUser()).toBeNull();
  });

  it("a password change revokes every other session of that user and keeps the new one", async () => {
    const user = userStore(testUser({ id: 7, passwordHash: await hashPassword("old-password-1") }));
    db.on("user.update", { ...user, sessionVersion: 1 });
    db.on("auditLog.create", {});
    const first = await createSession(7, 0);
    const otherDevice = await createSession(7, 0);
    jar.store.clear();
    jar.store.set("session", (await (async () => { await createSession(7, 0); return jar.store.get("session")!; })()));
    const res = await changePassword.POST(new NextRequest("http://localhost/api/auth/change-password", { method: "POST", body: JSON.stringify({ currentPassword: "old-password-1", newPassword: "brand-new-password" }) }));
    expect(res.status).toBe(200);
    const rows = db.sessionRows();
    for (const id of [first.jti, otherDevice.jti]) expect(rows.find((r) => r.id === id)?.revokedAt, id).not.toBeNull();
    const current = rows[rows.length - 1];
    expect(current.revokedAt).toBeNull();
    expect(current.id).toBe(await getSessionId());
  });

  it("a session row that was purged (or never existed) refuses its cookie", async () => {
    userStore();
    const forged = await new SignJWT({ sub: "7", sv: 0, mcp: false }).setProtectedHeader({ alg: "HS256" }).setJti("11111111-2222-4333-8444-555555555555").setIssuedAt().setExpirationTime("1h").sign(secret());
    jar.store.set("session", forged);
    expect(await getCurrentUser()).toBeNull();
  });

  it("a token whose session id belongs to another user is refused", async () => {
    userStore(testUser({ id: 7 }));
    const other = await createSession(8, 0);
    const swapped = await new SignJWT({ sub: "7", sv: 0, mcp: false }).setProtectedHeader({ alg: "HS256" }).setJti(other.jti).setIssuedAt().setExpirationTime("1h").sign(secret());
    jar.store.set("session", swapped);
    expect(await getCurrentUser()).toBeNull();
  });

  it("a session id that is not a UUID never reaches the database", async () => {
    userStore();
    const bad = await new SignJWT({ sub: "7", sv: 0, mcp: false }).setProtectedHeader({ alg: "HS256" }).setJti("'; DROP TABLE users;--").setIssuedAt().setExpirationTime("1h").sign(secret());
    jar.store.set("session", bad);
    db.calls.length = 0;
    expect(await getCurrentUser()).toBeNull();
    expect(db.callKeys()).toEqual([]);
  });
});

describe("account state is judged on every request", () => {
  it("the user lookup requires an active, non-deleted account", async () => {
    userStore();
    await createSession(7, 0);
    db.calls.length = 0;
    await getCurrentUser();
    const where = (db.calls.find((c) => c.key === "user.findFirst")!.args[0] as { where: Record<string, unknown> }).where;
    expect(where).toMatchObject({ id: 7, isActive: true, deletedAt: null });
  });

  it.each([
    ["deactivated", { isActive: false }],
    ["deleted", { deletedAt: new Date("2026-11-01") }],
    ["pending", { status: "pending" }],
    ["rejected", { status: "rejected" }],
  ])("a %s account is signed out even with a valid, unexpired session", async (_name, over) => {
    const user = userStore();
    await createSession(7, 0);
    expect(await getCurrentUser()).not.toBeNull();
    Object.assign(user, over);
    expect(await getCurrentUser()).toBeNull();
  });

  it("a bumped sessionVersion signs the user out everywhere, as before", async () => {
    const user = userStore();
    await createSession(7, 0);
    user.sessionVersion = 1;
    expect(await getCurrentUser()).toBeNull();
  });
});

describe("legacy cookies (no session id): bounded transition", () => {
  const legacy = (over: { iat?: Date; exp?: Date; sv?: number } = {}) =>
    new SignJWT({ sub: "7", sv: over.sv ?? 0, mcp: false })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt(Math.floor((over.iat ?? T0).getTime() / 1000))
      .setExpirationTime(Math.floor((over.exp ?? at(60 * 24 * 7)).getTime() / 1000))
      .sign(secret());

  it("is accepted during the transition, without creating or touching any session row", async () => {
    userStore();
    setting({ "session.legacy_until": at(60 * 24 * 7).toISOString() });
    jar.store.set("session", await legacy());
    vi.setSystemTime(at(300));
    expect((await getCurrentUser())?.id).toBe(7);
    expect(db.callKeys().filter((k) => k.startsWith("userSession.") && k !== "userSession.findUnique")).toEqual([]); // no create, no touch
    expect(db.sessionRows()).toHaveLength(0); // first access after the migration is not "activity"
  });

  it("the idle limit does not apply to it (there is no activity record to judge)", async () => {
    userStore();
    setting({ "session.legacy_until": at(60 * 24 * 7).toISOString(), "session.idle_minutes": 5 });
    jar.store.set("session", await legacy());
    vi.setSystemTime(at(600));
    expect(await getCurrentUser()).not.toBeNull();
  });

  it("is refused after the cutoff, even though its own expiry has not arrived", async () => {
    userStore();
    setting({ "session.legacy_until": at(120).toISOString() });
    jar.store.set("session", await legacy({ exp: at(60 * 24 * 7) }));
    vi.setSystemTime(at(119));
    expect(await getCurrentUser()).not.toBeNull();
    vi.setSystemTime(at(121));
    expect(await getCurrentUser()).toBeNull();
  });

  it("a cutoff further away than the transition itself is corrupt and refused, not honoured", async () => {
    userStore();
    setting({ "session.legacy_until": at(60 * 24 * 40).toISOString() }); // 40 days out: impossible for a 7-day transition
    jar.store.set("session", await legacy());
    expect(await getCurrentUser()).toBeNull();
  });

  it("keeps its original expiry: past exp it is refused whatever the cutoff says", async () => {
    userStore();
    setting({ "session.legacy_until": at(60 * 24 * 30).toISOString() });
    jar.store.set("session", await legacy({ exp: at(60) }));
    vi.setSystemTime(at(61));
    expect(await getCurrentUser()).toBeNull();
  });

  it("is subject to the absolute lifetime, counted from when it was issued", async () => {
    userStore();
    setting({ "session.legacy_until": at(60 * 24 * 7).toISOString(), "session.absolute_minutes": 480 });
    jar.store.set("session", await legacy({ iat: at(-500) }));
    expect(await getCurrentUser()).toBeNull();
  });

  it("is still revoked by a sessionVersion bump, and still needs an active account", async () => {
    const user = userStore();
    setting({ "session.legacy_until": at(60 * 24 * 7).toISOString() });
    jar.store.set("session", await legacy());
    expect(await getCurrentUser()).not.toBeNull();
    user.sessionVersion = 3;
    expect(await getCurrentUser()).toBeNull();
    user.sessionVersion = 0;
    user.isActive = false;
    expect(await getCurrentUser()).toBeNull();
  });

  it("a cookie that predates even sessionVersion (no sv claim) still works as version 0 during the transition", async () => {
    userStore();
    setting({ "session.legacy_until": at(60 * 24 * 7).toISOString() });
    jar.store.set("session", await new SignJWT({ sub: "7" }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(secret()));
    expect(await getCurrentUser()).not.toBeNull();
  });

  it("if the cutoff cannot be established the legacy cookie is DENIED (never treated as 'no cutoff'), and the failure is logged", async () => {
    userStore();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    jar.store.set("session", await legacy({ exp: at(60 * 24 * 7) })); // plenty of life left; no cutoff stored; the default $queryRaw refuses the INSERT
    vi.setSystemTime(at(5));
    expect(await getCurrentUser()).toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("[auth:infra] stage=legacy_cutoff"));
    log.mockRestore();
  });
});

describe("the legacy cutoff is anchored to when the new build first runs, recorded once", () => {
  let stored: string | null;
  let inserts: number;
  const arm = (existing: string | null = null) => {
    stored = existing;
    inserts = 0;
    db.on("$queryRaw", (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (!strings.join("?").includes("legacy_until")) throw new Error("unexpected $queryRaw");
      inserts++;
      if (stored !== null) return []; // ON CONFLICT DO NOTHING: somebody else got there first
      stored = values[0] as string;
      return [{ value: stored }];
    });
    db.on("setting.findUnique", () => (stored === null ? null : { key: "session.legacy_until", value: stored }));
  };
  const legacy = (iat: Date, exp: Date) =>
    new SignJWT({ sub: "7", sv: 0, mcp: false }).setProtectedHeader({ alg: "HS256" }).setIssuedAt(Math.floor(iat.getTime() / 1000)).setExpirationTime(Math.floor(exp.getTime() / 1000)).sign(secret());

  it("is recorded as now + 7 days at the first legacy cookie, not at some earlier time, and is reused afterwards", async () => {
    userStore();
    arm();
    jar.store.set("session", await legacy(at(-30), at(60 * 24 * 6)));
    vi.setSystemTime(at(120)); // two hours after the cookie was issued: this is "first activation"
    expect(await getCurrentUser()).not.toBeNull();
    expect(JSON.parse(stored!)).toBe(at(120 + 7 * 24 * 60).toISOString());
    vi.setSystemTime(at(500));
    invalidate();
    expect(await getCurrentUser()).not.toBeNull();
    expect(JSON.parse(stored!)).toBe(at(120 + 7 * 24 * 60).toISOString()); // never moved
  });

  it("an existing cutoff is never overwritten by a later start or a roll-forward", async () => {
    const { ensureLegacyCutoff } = await import("./sessions");
    arm(JSON.stringify(at(1000).toISOString()));
    vi.setSystemTime(at(9999));
    expect((await ensureLegacyCutoff())?.toISOString()).toBe(at(1000).toISOString());
    expect(JSON.parse(stored!)).toBe(at(1000).toISOString());
  });

  it("once the cutoff passes, legacy cookies are refused even if their own expiry is later", async () => {
    userStore();
    arm();
    jar.store.set("session", await legacy(at(-30), at(60 * 24 * 7)));
    vi.setSystemTime(at(0));
    expect(await getCurrentUser()).not.toBeNull(); // cutoff recorded: at(7 days)
    vi.setSystemTime(at(7 * 24 * 60 + 1));
    invalidate();
    expect(await getCurrentUser()).toBeNull();
  });

  it("can only shorten a cookie's life: its own expiry is never extended", async () => {
    userStore();
    arm();
    jar.store.set("session", await legacy(at(-30), at(10))); // expires in ten minutes
    vi.setSystemTime(at(11));
    expect(await getCurrentUser()).toBeNull();
    expect(await (await import("./sessions")).ensureLegacyCutoff(at(11))).not.toBeNull(); // a cutoff days away changes nothing for it
    expect(await getCurrentUser()).toBeNull();
  });

  it.each([
    ["not a date", JSON.stringify("not a date")],
    ["a number instead of a time", JSON.stringify(12345)],
    ["not JSON at all", "{oops"],
    ["empty", JSON.stringify("")],
    ["null", "null"],
  ])("a malformed stored value (%s) is denied, and logged: the cutoff is not 'recorded' just because a row exists", async (_n, raw) => {
    userStore();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    arm(raw);
    jar.store.set("session", await legacy(at(-30), at(60 * 24)));
    expect(await getCurrentUser()).toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("stage=legacy_cutoff"));
    log.mockRestore();
  });

  it("a database READ failure while verifying an existing cutoff denies the cookie", async () => {
    userStore();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    arm(JSON.stringify(at(1000).toISOString()));
    db.on("$queryRaw", () => [] ); // ON CONFLICT DO NOTHING: the row exists...
    db.on("setting.findUnique", () => {
      throw Object.assign(new Error("read failed"), { name: "PrismaClientKnownRequestError", code: "P1001" });
    }); // ...but reading it back fails
    jar.store.set("session", await legacy(at(-30), at(60 * 24)));
    expect(await getCurrentUser()).toBeNull();
    expect(log).toHaveBeenCalledWith("[auth:infra] stage=legacy_cutoff error=PrismaClientKnownRequestError code=P1001");
    log.mockRestore();
  });

  it("a database WRITE failure while recording the cutoff denies the cookie", async () => {
    userStore();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    db.on("$queryRaw", () => {
      throw Object.assign(new Error("read-only transaction"), { name: "PrismaClientKnownRequestError", code: "25006" });
    });
    jar.store.set("session", await legacy(at(-30), at(60 * 24)));
    expect(await getCurrentUser()).toBeNull();
    expect(log).toHaveBeenCalledWith("[auth:infra] stage=legacy_cutoff error=PrismaClientKnownRequestError code=25006");
    log.mockRestore();
  });

  it("denial changes nothing about a cookie that is valid and verifiable: with the cutoff in place it is accepted, and its original expiry still wins", async () => {
    userStore();
    arm(JSON.stringify(at(60 * 24 * 7).toISOString()));
    jar.store.set("session", await legacy(at(-30), at(60)));
    vi.setSystemTime(at(30));
    expect(await getCurrentUser()).not.toBeNull();
    vi.setSystemTime(at(61));
    expect(await getCurrentUser()).toBeNull();
  });

  it("a new-style session never touches the cutoff", async () => {
    userStore();
    arm();
    await createSession(7, 0);
    await getCurrentUser();
    expect(inserts).toBe(0);
  });
});

function invalidate() {
  invalidateSettingsSnapshot();
}

describe("fail closed when authoritative session state cannot be verified", () => {
  const boom = (name = "PrismaClientKnownRequestError", code = "P1001") => () => {
    throw Object.assign(new Error("db password=SECRETPW at 10.0.0.5"), { name, code });
  };
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    log = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());

  it("the session lookup failing refuses the request; it does not fall back to trusting the signed cookie", async () => {
    userStore();
    await createSession(7, 0);
    expect(await getCurrentUser()).not.toBeNull(); // the cookie is valid and signed
    db.on("userSession.findUnique", boom());
    await expect(getCurrentUser()).rejects.toThrow(AuthInfrastructureError);
  });

  it("the user lookup failing refuses the request", async () => {
    userStore();
    await createSession(7, 0);
    db.on("user.findFirst", boom());
    await expect(getCurrentUser()).rejects.toMatchObject({ name: "AuthInfrastructureError", stage: "session_verify" });
  });

  it("the settings (session policy) being unreadable refuses the request rather than assuming defaults", async () => {
    userStore();
    await createSession(7, 0);
    invalidateSettingsSnapshot();
    db.on("setting.findMany", boom());
    await expect(getCurrentUser()).rejects.toThrow(AuthInfrastructureError);
  });

  it("is an infrastructure failure, not 'signed out': it is thrown, not returned as null", async () => {
    userStore();
    await createSession(7, 0);
    db.on("userSession.findUnique", boom());
    let outcome: unknown = "unset";
    try {
      outcome = await getCurrentUser();
    } catch (e) {
      outcome = (e as Error).name;
    }
    expect(outcome).toBe("AuthInfrastructureError");
  });

  it("logs the stage, error name and code, and nothing the database said", async () => {
    userStore();
    await createSession(7, 0);
    db.on("userSession.findUnique", boom());
    await getCurrentUser().catch(() => {});
    expect(log).toHaveBeenCalledWith("[auth:infra] stage=session_verify error=PrismaClientKnownRequestError code=P1001");
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/SECRETPW|10\.0\.0\.5/);
  });

  it("an invalid or expired session is NOT logged as infrastructure", async () => {
    userStore();
    await createSession(7, 0);
    vi.setSystemTime(at(60 * 24 * 8));
    expect(await getCurrentUser()).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  it("no cookie is issued unless its session row was stored: a failing insert leaves the browser untouched", async () => {
    db.on("userSession.create", boom());
    await expect(createSession(7, 0)).rejects.toMatchObject({ name: "AuthInfrastructureError", stage: "session_create" });
    expect(jar.store.has("session")).toBe(false);
    expect(db.sessionRows()).toHaveLength(0);
  });

  it("no cookie is issued if the session policy cannot be read either", async () => {
    invalidateSettingsSnapshot();
    db.on("setting.findMany", boom());
    await expect(createSession(7, 0)).rejects.toThrow(AuthInfrastructureError);
    expect(jar.store.has("session")).toBe(false);
  });

  it("a failed activity write does not sign the user out (the session itself was verified) but is logged apart", async () => {
    userStore();
    const { jti } = await createSession(7, 0);
    vi.setSystemTime(new Date(T0.getTime() + 2 * MIN));
    db.on("userSession.updateMany", boom());
    expect((await getCurrentUser())?.id).toBe(7);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("stage=session_touch"));
    expect(db.sessionRows().find((r) => r.id === jti)?.lastSeenAt).toEqual(T0); // not advanced, so a lagging clock can only expire it sooner
  });

  it("logout when the revoke fails: the browser is signed out, the response says the server could not confirm it (503), and it is logged", async () => {
    userStore();
    db.on("auditLog.create", {});
    await createSession(7, 0);
    db.on("userSession.updateMany", boom());
    const res = await logout.POST();
    expect(res.status).toBe(503);
    expect((await res.json()).message).toMatch(/could not confirm/);
    expect(jar.store.has("session")).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("stage=session_revoke"));
  });

  it("logout when the account cannot be verified still clears the cookie and revokes the session", async () => {
    userStore();
    await createSession(7, 0);
    const copy = jar.store.get("session")!;
    db.on("user.findFirst", boom());
    const res = await logout.POST();
    expect(res.status).toBe(200);
    expect(jar.store.has("session")).toBe(false);
    expect(db.sessionRows()[0].revokedAt).not.toBeNull();
    expect(copy).toBeTruthy();
  });
});
