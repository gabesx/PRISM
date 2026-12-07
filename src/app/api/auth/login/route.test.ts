import bcrypt from "bcryptjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createCookieJar, createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";
import { resetRateLimitMemory } from "@/lib/rateLimit";

process.env.SESSION_SECRET = "test-secret-please-ignore";

// These tests sign in through the real password check (bcryptjs, pure JavaScript, ~115 ms each) up to 30 times in one test. That is 3.5 s on an idle
// machine and over vitest's 5 s default whenever the CPU is busy (full parallel run, a dev server running), so the test timed out intermittently. A
// longer limit changes no assertion; it only stops a slow machine from failing a correct test. (Scoped to this file.)
vi.setConfig({ testTimeout: 30_000 });

const jar = createCookieJar();
const db = createPrismaMock();

vi.mock("next/headers", () => ({ cookies: async () => jar.api }));
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { POST } = await import("./route");

const GOOD = "correct horse battery";
let goodHash: string;

const post = (body: unknown, ip = "1.2.3.4") =>
  POST(
    new NextRequest("http://localhost/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify(body),
    })
  );

beforeEach(async () => {
  const { hashPassword } = await import("@/lib/auth");
  goodHash ??= await hashPassword(GOOD);
  jar.store.clear();
  db.reset();
  resetRateLimitMemory();
  db.on("user.findFirst", testUser({ id: 42, email: "a@b.c", passwordHash: goodHash }));
  db.on("auditLog.create", {});
});

describe("POST /api/auth/login — validation", () => {
  it("400s a non-JSON body", async () => {
    const res = await POST(
      new NextRequest("http://localhost/api/auth/login", { method: "POST", body: "{" })
    );
    expect(res.status).toBe(400);
  });

  it("422s missing credentials", async () => {
    expect((await post({ email: "a@b.c" })).status).toBe(422);
    expect((await post({ password: "x" })).status).toBe(422);
  });
});

describe("POST /api/auth/login — authentication", () => {
  it("signs in with correct credentials and sets a cookie", async () => {
    const res = await post({ email: "a@b.c", password: GOOD });
    expect(res.status).toBe(200);
    expect(jar.store.get("session")).toBeTruthy();
  });

  it("401s a wrong password", async () => {
    const res = await post({ email: "a@b.c", password: "wrong" });
    expect(res.status).toBe(401);
    expect(jar.store.get("session")).toBeUndefined();
  });

  // Unknown email and wrong password must be indistinguishable.
  it("401s an unknown email with the same message", async () => {
    db.on("user.findFirst", null);
    const unknown = await post({ email: "nobody@b.c", password: GOOD });
    db.on("user.findFirst", testUser({ id: 42, passwordHash: goodHash }));
    const wrong = await post({ email: "a@b.c", password: "wrong" }, "5.6.7.8");

    expect(unknown.status).toBe(wrong.status);
    expect(await unknown.json()).toEqual(await wrong.json());
  });

  it("reports whether the account must change its password", async () => {
    db.on(
      "user.findFirst",
      testUser({ id: 42, passwordHash: goodHash, mustChangePassword: true })
    );
    expect((await post({ email: "a@b.c", password: GOOD })).status).toBe(200);
    const res = await post({ email: "a@b.c", password: GOOD });
    expect((await res.json()).must_change_password).toBe(true);
  });
});

describe("POST /api/auth/login — throttling", () => {
  it("429s after 5 failed attempts on one email", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await post({ email: "a@b.c", password: "wrong" })).status).toBe(401);
    }
    const blocked = await post({ email: "a@b.c", password: "wrong" });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("900");
  });

  // The whole point: once throttled, even the *correct* password is refused,
  // so an attacker who eventually guesses right still cannot get in.
  it("refuses the correct password while throttled", async () => {
    for (let i = 0; i < 6; i++) await post({ email: "a@b.c", password: "wrong" });
    expect((await post({ email: "a@b.c", password: GOOD })).status).toBe(429);
  });

  it("does not reach bcrypt once throttled", async () => {
    for (let i = 0; i < 6; i++) await post({ email: "a@b.c", password: "wrong" });
    const before = db.callKeys().filter((k) => k === "user.findFirst").length;
    await post({ email: "a@b.c", password: "wrong" });
    expect(db.callKeys().filter((k) => k === "user.findFirst").length).toBe(before);
  });

  it("throttles one email without affecting another", async () => {
    for (let i = 0; i < 6; i++) await post({ email: "a@b.c", password: "wrong" });
    expect((await post({ email: "other@b.c", password: GOOD })).status).toBe(200);
  });

  it("throttles password spraying from one IP across many emails", async () => {
    // Under the per-email limit each time, but 20 failures from one address.
    for (let i = 0; i < 20; i++) {
      await post({ email: `user${i}@b.c`, password: "wrong" }, "9.9.9.9");
    }
    expect((await post({ email: "fresh@b.c", password: GOOD }, "9.9.9.9")).status).toBe(429);
  });

  it("cannot dodge the per-IP limit by rotating a spoofed x-forwarded-for", async () => {
    // The proxy-appended IP is constant; the client prepends a fresh fake each time.
    const spoofed = (i: number, email: string) =>
      POST(
        new NextRequest("http://localhost/api/auth/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-vercel-forwarded-for": "9.9.9.9",
            "x-forwarded-for": `10.0.0.${i}, 9.9.9.9`,
          },
          body: JSON.stringify({ email, password: "wrong" }),
        })
      );
    for (let i = 0; i < 20; i++) await spoofed(i, `user${i}@b.c`);
    expect((await spoofed(99, "fresh@b.c")).status).toBe(429);
  });

  it("ignores client-supplied x-real-ip and x-vercel-forwarded-for", async () => {
    const forged = (i: number, email: string) =>
      POST(
        new NextRequest("http://localhost/api/auth/login", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-real-ip": `10.1.0.${i}`,
            "x-vercel-forwarded-for": `10.2.0.${i}`,
            "x-forwarded-for": `10.0.0.${i}, 9.9.9.9`,
          },
          body: JSON.stringify({ email, password: "wrong" }),
        })
      );
    for (let i = 0; i < 20; i++) await forged(i, `user${i}@b.c`);
    expect((await forged(99, "fresh@b.c")).status).toBe(429);
  });

  it("falls back to the rightmost x-forwarded-for entry, not the client-supplied one", async () => {
    for (let i = 0; i < 20; i++) {
      await post({ email: `user${i}@b.c`, password: "wrong" }, `10.0.0.${i}, 9.9.9.9`);
    }
    expect((await post({ email: "fresh@b.c", password: GOOD }, "10.0.0.200, 9.9.9.9")).status).toBe(429);
  });

  it("clears the budget after a successful sign-in", async () => {
    for (let i = 0; i < 4; i++) await post({ email: "a@b.c", password: "wrong" });
    expect((await post({ email: "a@b.c", password: GOOD })).status).toBe(200);
    // Budget reset — four more failures must not trip the limit.
    for (let i = 0; i < 4; i++) {
      expect((await post({ email: "a@b.c", password: "wrong" })).status).toBe(401);
    }
  });
});

describe("POST /api/auth/login — accounts without a password / not active", () => {
  it("401s (same message, no throw) for an account with a NULL password hash", async () => {
    db.on("user.findFirst", testUser({ id: 43, email: "sso@b.c", passwordHash: null }));
    const res = await post({ email: "sso@b.c", password: GOOD });
    expect(res.status).toBe(401);
    expect((await res.json()).message).toBe("Invalid email or password.");
    expect(jar.store.get("session")).toBeUndefined();
  });

  it("looks the account up by its normalised email and decides eligibility afterwards, so the reason can be audited", async () => {
    await post({ email: "  A@B.C ", password: GOOD });
    const call = db.calls.find((c) => c.key === "user.findFirst");
    expect(call?.args[0]).toEqual({ where: { email: "a@b.c" } });
  });
});

describe("POST /api/auth/login — one answer for every kind of failure", () => {
  const cases: Array<[string, () => void, string]> = [
    ["an unknown address", () => db.on("user.findFirst", null), "unknown_account"],
    ["a wrong password", () => {}, "bad_password"],
    ["an account with no password", () => db.on("user.findFirst", testUser({ id: 42, passwordHash: null })), "no_password"],
    ["a deactivated account", () => db.on("user.findFirst", testUser({ id: 42, passwordHash: goodHash, isActive: false })), "inactive"],
    ["a pending account", () => db.on("user.findFirst", testUser({ id: 42, passwordHash: goodHash, status: "pending" })), "pending"],
    ["a rejected account", () => db.on("user.findFirst", testUser({ id: 42, passwordHash: goodHash, status: "rejected" })), "rejected"],
    ["a deleted account", () => db.on("user.findFirst", testUser({ id: 42, passwordHash: goodHash, deletedAt: new Date("2026-01-01") })), "deleted"],
  ];

  const auditRows = () => db.calls.filter((c) => c.key === "auditLog.create").map((c) => (c.args[0] as { data: Record<string, string> }).data);

  it.each(cases)("%s: 401, the same body and headers, no cookie, no session", async (_n, arrange, _reason) => {
    arrange();
    const res = await post({ email: "a@b.c", password: _reason === "bad_password" ? "wrong" : GOOD });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ success: false, message: "Invalid email or password." });
    expect(res.headers.get("retry-after")).toBeNull();
    expect(jar.store.get("session")).toBeUndefined();
    expect(db.sessionRows()).toHaveLength(0);
  });

  it.each(cases)("%s: exactly one bcrypt comparison, so the time taken does not give the reason away", async (_n, arrange, reason) => {
    const compare = vi.spyOn(bcrypt, "compare");
    arrange();
    await post({ email: "a@b.c", password: reason === "bad_password" ? "wrong" : GOOD });
    expect(compare).toHaveBeenCalledTimes(1);
    compare.mockRestore();
  });

  it("the comparison for an account that cannot sign in is against a hash nobody can match, and a correct password cannot succeed against it", async () => {
    db.on("user.findFirst", testUser({ id: 42, passwordHash: goodHash, status: "pending" }));
    expect((await post({ email: "a@b.c", password: GOOD })).status).toBe(401); // the account's real password, refused because it is pending
  });

  it("the dummy hash has the same bcrypt cost as real passwords", async () => {
    const { DUMMY_PASSWORD_HASH, hashPassword } = await import("@/lib/auth");
    const cost = (h: string) => h.split("$")[2];
    expect(cost(DUMMY_PASSWORD_HASH)).toBe(cost(await hashPassword("x")));
  });

  it.each(cases)("%s: the specific reason goes to the audit log, internally", async (_n, arrange, reason) => {
    arrange();
    await post({ email: "a@b.c", password: reason === "bad_password" ? "wrong" : GOOD });
    const [row] = auditRows();
    expect(row).toMatchObject({ action: "auth.login_failed", category: "security", resourceType: "account" });
    expect(JSON.parse(row.details).reason).toBe(reason);
  });

  it("an unknown address is audited by a short hash of what was typed, never the text itself (people paste passwords into the email box)", async () => {
    db.on("user.findFirst", null);
    await post({ email: "hunter2-my-real-password", password: "x" });
    const [row] = auditRows();
    expect(JSON.parse(row.details).attempted).toMatch(/^[0-9a-f]{12}$/);
    expect(JSON.stringify(row)).not.toContain("hunter2");
  });

  it("a failure to write the audit row does not change the answer", async () => {
    db.on("auditLog.create", () => {
      throw new Error("audit table is down");
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post({ email: "a@b.c", password: "wrong" });
    expect(res.status).toBe(401);
    expect(err).toHaveBeenCalledWith(expect.stringContaining("[auth:infra] stage=audit"));
    err.mockRestore();
  });

  it("non-string email or password is a validation error, not a crash", async () => {
    expect((await post({ email: 12345, password: GOOD })).status).toBe(422);
    expect((await post({ email: "a@b.c", password: { $ne: "" } })).status).toBe(422);
  });
});

describe("POST /api/auth/login — the address budget and what a success gives back", () => {
  const FAIL = (email: string, ip: string) => post({ email, password: "wrong" }, ip);

  it("attempts spread across many accounts from one address are stopped by the address budget alone", async () => {
    for (let i = 0; i < 20; i++) expect((await FAIL(`user${i}@b.c`, "9.9.9.9")).status).toBe(401);
    expect((await FAIL("user99@b.c", "9.9.9.9")).status).toBe(429);
    expect((await post({ email: "a@b.c", password: GOOD }, "9.9.9.9")).status).toBe(429); // even the right password, from that address
  });

  it("a successful sign-in does NOT reset the address budget: a valid account cannot be used to refill a guessing budget", async () => {
    for (let i = 0; i < 19; i++) await FAIL(`user${i}@b.c`, "9.9.9.9"); // 19 failures from this address
    expect((await post({ email: "a@b.c", password: GOOD }, "9.9.9.9")).status).toBe(200); // a success in the middle
    expect((await FAIL("user50@b.c", "9.9.9.9")).status).toBe(401); // the 20th failure is still allowed...
    expect((await FAIL("user51@b.c", "9.9.9.9")).status).toBe(429); // ...and the 21st is not: the success refilled nothing
  });

  it("a success gives back only its own count: many people can sign in from one address without eating the budget for guessing", async () => {
    for (let i = 0; i < 30; i++) {
      db.on("user.findFirst", testUser({ id: 100 + i, email: `person${i}@b.c`, passwordHash: goodHash }));
      expect((await post({ email: `person${i}@b.c`, password: GOOD }, "7.7.7.7")).status, `sign-in ${i}`).toBe(200);
    }
    db.on("user.findFirst", null);
    for (let i = 0; i < 20; i++) expect((await FAIL(`guess${i}@b.c`, "7.7.7.7")).status).toBe(401); // the whole guessing budget is still there
    expect((await FAIL("guess21@b.c", "7.7.7.7")).status).toBe(429);
  });

  it("a success clears only that account's own failure state; another account's failures stay", async () => {
    for (let i = 0; i < 4; i++) {
      await FAIL("a@b.c", "1.1.1.1");
      await FAIL("other@b.c", "2.2.2.2");
    }
    expect((await post({ email: "a@b.c", password: GOOD }, "3.3.3.3")).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await FAIL("a@b.c", "4.4.4.4")).status).toBe(401); // a@b.c has its full budget again
    db.on("user.findFirst", testUser({ id: 77, email: "other@b.c", passwordHash: goodHash }));
    expect((await FAIL("other@b.c", "5.5.5.5")).status).toBe(401); // other@b.c had 4 failures: this is its 5th...
    expect((await FAIL("other@b.c", "5.5.5.6")).status).toBe(429); // ...and the 6th is blocked, from any address
  });

  it("the same account under different spellings is one account (one budget, one lookup)", async () => {
    for (const spelling of ["A@B.C", " a@b.c", "a@B.c  ", "A@b.C"]) await FAIL(spelling, `6.6.6.${spelling.length}`);
    await FAIL("a@b.c", "6.6.6.100");
    expect((await FAIL("A@B.C ", "6.6.6.101")).status).toBe(429);
  });

  it("concurrent attempts are all counted: the budget cannot be overshot by firing guesses in parallel", async () => {
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => FAIL(`par${i}@b.c`, "8.8.8.8")));
    expect(results.filter((r) => r.status === 401)).toHaveLength(20);
    expect(results.filter((r) => r.status === 429)).toHaveLength(40);
  });

  it("the address is the trusted-proxy entry: rotating a spoofed leftmost x-forwarded-for gains nothing", async () => {
    const spoofed = (i: number, email: string) =>
      POST(new NextRequest("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `10.0.0.${i}, 9.9.9.9` }, body: JSON.stringify({ email, password: "wrong" }) }));
    for (let i = 0; i < 20; i++) await spoofed(i, `user${i}@b.c`);
    expect((await spoofed(99, "fresh@b.c")).status).toBe(429);
  });

  it("requests with no resolvable address share one budget rather than escaping it", async () => {
    const bare = (email: string) => POST(new NextRequest("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "wrong" }) }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (let i = 0; i < 20; i++) await bare(`user${i}@b.c`);
    expect((await bare("fresh@b.c")).status).toBe(429);
    warn.mockRestore();
  });
});

describe("POST /api/auth/login — infrastructure failures are not wrong passwords", () => {
  const err = () => vi.spyOn(console, "error").mockImplementation(() => {});
  const boom = (message: string, code?: string) => () => {
    throw Object.assign(new Error(message), { name: "PrismaClientKnownRequestError", ...(code ? { code } : {}) });
  };

  it("the throttle table unavailable: 503, no sign-in, no cookie (never fails open)", async () => {
    const log = err();
    db.on("$queryRaw", boom("connection to db.internal:5432 refused, password=SECRETPW", "P1001"));
    const res = await post({ email: "a@b.c", password: GOOD });
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("5");
    expect((await res.json()).message).toMatch(/temporarily unavailable/);
    expect(jar.store.get("session")).toBeUndefined();
    expect(log).toHaveBeenCalledWith("[auth:infra] stage=throttle error=PrismaClientKnownRequestError code=P1001");
    log.mockRestore();
  });

  it("the account lookup failing: 503, logged under its own stage", async () => {
    const log = err();
    db.on("user.findFirst", boom("could not connect"));
    const res = await post({ email: "a@b.c", password: GOOD });
    expect(res.status).toBe(503);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("stage=user_lookup"));
    log.mockRestore();
  });

  it("the session row cannot be written: 503 and NO cookie is issued, so there is never a session without its record", async () => {
    const log = err();
    db.on("userSession.create", boom("disk full"));
    const res = await post({ email: "a@b.c", password: GOOD });
    expect(res.status).toBe(503);
    expect(jar.store.get("session")).toBeUndefined();
    expect(db.sessionRows()).toHaveLength(0);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("stage=session_create"));
    log.mockRestore();
  });

  it("the logs carry the error's name and code only: no message text, no password, no email, no query", async () => {
    const log = err();
    db.on("$queryRaw", boom("INSERT INTO auth_throttle ... key=hunter2 a@b.c", "P2010"));
    await post({ email: "a@b.c", password: "hunter2" });
    const written = JSON.stringify(log.mock.calls);
    for (const secret of ["hunter2", "a@b.c", "INSERT INTO", "auth_throttle"]) expect(written, secret).not.toContain(secret);
    log.mockRestore();
  });

  it("an invalid password is NOT logged as an infrastructure failure", async () => {
    const log = err();
    await post({ email: "a@b.c", password: "wrong" });
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });
});
describe("POST /api/auth/login — configured, database-backed limits", () => {
  const configure = async (rows: Record<string, unknown>) => {
    db.on("setting.findMany", Object.entries(rows).map(([key, value]) => ({ key, value: JSON.stringify(value) })));
    (await import("@/lib/settings")).invalidateSettingsSnapshot();
  };

  it("defaults are today's limits: 5 failures per email, a 15-minute window", async () => {
    for (let i = 0; i < 5; i++) await post({ email: "a@b.c", password: "wrong" });
    const blocked = await post({ email: "a@b.c", password: "wrong" });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("900");
  });

  it("uses the configured per-email limit and window", async () => {
    await configure({ "auth.max_attempts": 3, "auth.attempt_window_minutes": 10 });
    for (let i = 0; i < 3; i++) expect((await post({ email: "a@b.c", password: "wrong" })).status).toBe(401);
    const blocked = await post({ email: "a@b.c", password: "wrong" });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toBe("600");
  });

  it("the per-IP limit is its own budget: spraying many emails from one address is stopped even though no single email reached its limit", async () => {
    await configure({ "auth.max_attempts_per_ip": 10 });
    for (let i = 0; i < 10; i++) await post({ email: `user${i}@b.c`, password: "wrong" }, "9.9.9.9");
    expect((await post({ email: "fresh@b.c", password: GOOD }, "9.9.9.9")).status).toBe(429);
    expect((await post({ email: "fresh@b.c", password: GOOD }, "8.8.8.8")).status).toBe(200); // another address is unaffected
  });

  it("a stored value outside the safe bounds is ignored, so protection cannot be configured away", async () => {
    await configure({ "auth.max_attempts": 0, "auth.max_attempts_per_ip": 100000, "auth.attempt_window_minutes": 0 });
    for (let i = 0; i < 5; i++) await post({ email: "a@b.c", password: "wrong" });
    expect((await post({ email: "a@b.c", password: "wrong" })).status).toBe(429);
  });

  it("a successful sign-in clears that email's counter and keeps no email address in the throttle table", async () => {
    for (let i = 0; i < 3; i++) await post({ email: "a@b.c", password: "wrong" });
    expect((await post({ email: "a@b.c", password: GOOD })).status).toBe(200);
    for (let i = 0; i < 5; i++) expect((await post({ email: "a@b.c", password: "wrong" })).status).toBe(401); // full budget again
    const raw = JSON.stringify(db.calls.filter((c) => c.key === "$queryRaw" || c.key === "authThrottle.deleteMany").map((c) => c.args.slice(1)));
    expect(raw).not.toContain("a@b.c");
  });

  it("signing in creates a server-side session row for that account", async () => {
    expect((await post({ email: "a@b.c", password: GOOD })).status).toBe(200);
    expect(db.sessionRows()).toHaveLength(1);
    expect(db.sessionRows()[0]).toMatchObject({ userId: 42, authMethod: "password", revokedAt: null });
  });

  it("a wrong password creates no session and no cookie", async () => {
    await post({ email: "a@b.c", password: "wrong" });
    expect(db.sessionRows()).toHaveLength(0);
    expect(jar.store.get("session")).toBeUndefined();
  });
});
