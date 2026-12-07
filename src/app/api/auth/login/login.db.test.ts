import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The real login and logout routes against real PostgreSQL tables. Throwaway database only. Only the cookie jar is replaced.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the login database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}
process.env.SESSION_SECRET = "login-db-test-secret-not-used-anywhere-else-0123456789";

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
const { AuthInfrastructureError } = await import("@/lib/authLog");
const { throttleKeyHash } = await import("@/lib/authThrottle");
const login = await import("./route");
const logout = await import("../logout/route");

const tag = randomBytes(4).toString("hex");
const PASSWORD = "correct horse battery";
let hash: string;
const emails: string[] = [];
const made: number[] = [];

const post = (email: unknown, password: string, ip: string) =>
  login.POST(new NextRequest("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ email, password }) }));
const mk = async (name: string, over: Record<string, unknown> = {}) => {
  const email = `${name}-${tag}@example.test`;
  const u = await prisma.user.create({ data: { name, email, passwordHash: hash, role: "manager", ...over } });
  made.push(u.id);
  emails.push(email);
  return { ...u, email };
};
const ipCount = async (ip: string) => (await prisma.authThrottle.findUnique({ where: { keyHash: throttleKeyHash("login:ip", ip) } }))?.count ?? 0;
const emailCount = async (email: string) => (await prisma.authThrottle.findUnique({ where: { keyHash: throttleKeyHash("login:email", email) } }))?.count ?? 0;
let n = 0;
const freshIp = () => `198.51.${(n = (n + 1) % 200)}.${(n * 7) % 250}`;

beforeAll(async () => {
  hash = await auth.hashPassword(PASSWORD);
});
afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { OR: [{ userId: { in: made } }, { action: "auth.login_failed" }] } });
  await prisma.user.deleteMany({ where: { id: { in: made } } });
  await prisma.authThrottle.deleteMany();
  await prisma.$disconnect();
});
beforeEach(async () => {
  store.clear();
  await prisma.authThrottle.deleteMany();
  process.env.TRUSTED_PROXY_HOPS = "1";
});
afterEach(() => {
  delete process.env.TRUSTED_PROXY_HOPS;
});

describe("uniform failures, with the reasons kept internally", () => {
  const states: Array<[string, Record<string, unknown>, string]> = [
    ["no password", { passwordHash: null }, "no_password"],
    ["deactivated", { isActive: false }, "inactive"],
    ["pending", { status: "pending" }, "pending"],
    ["rejected", { status: "rejected" }, "rejected"],
    ["deleted", { deletedAt: new Date() }, "deleted"],
  ];

  it("every kind of failure gets the same status and body, and none issues a cookie or a session", async () => {
    const accounts = await Promise.all(states.map(([name, over]) => mk(`state-${name.replace(" ", "")}`, over)));
    const sessionsBefore = await prisma.userSession.count();
    const bodies: string[] = [];
    for (const a of accounts) {
      const res = await post(a.email, PASSWORD, freshIp());
      expect(res.status, a.email).toBe(401);
      bodies.push(JSON.stringify(await res.json()));
    }
    const unknown = await post(`nobody-${tag}@example.test`, PASSWORD, freshIp());
    const wrong = await post((await mk("wrongpw")).email, "not the password", freshIp());
    bodies.push(JSON.stringify(await unknown.json()), JSON.stringify(await wrong.json()));
    expect(new Set(bodies).size).toBe(1);
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(store.has("session")).toBe(false);
    expect(await prisma.userSession.count()).toBe(sessionsBefore);
  });

  it("the audit log records the specific reason for each, with a hash (not the text) for an unknown address", async () => {
    await prisma.auditLog.deleteMany({ where: { action: "auth.login_failed" } });
    const accounts = await Promise.all(states.map(([name, over]) => mk(`audit-${name.replace(" ", "")}`, over)));
    for (const a of accounts) await post(a.email, PASSWORD, freshIp());
    await post(`typed-my-password-hunter2`, PASSWORD, freshIp());
    const rows = await prisma.auditLog.findMany({ where: { action: "auth.login_failed" }, orderBy: { id: "asc" } });
    const reasons = rows.map((r) => JSON.parse(r.details!).reason);
    expect(reasons).toEqual([...states.map(([, , reason]) => reason), "unknown_account"]);
    expect(rows.every((r) => r.category === "security" && r.resourceType === "account")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain("hunter2");
    expect(JSON.parse(rows[rows.length - 1].details!).attempted).toMatch(/^[0-9a-f]{12}$/);
  });

  it("takes about as long whichever way it fails (one real bcrypt comparison each), so time does not reveal the account", async () => {
    const wrongpw = await mk("timing-wrong");
    const nopw = await mk("timing-nopw", { passwordHash: null });
    const pending = await mk("timing-pending", { status: "pending" });
    const time = async (email: string, password: string) => {
      const t = performance.now();
      await post(email, password, freshIp());
      return performance.now() - t;
    };
    const median = (a: number[]) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const sample = async (make: (i: number) => [string, string]) => {
      const out: number[] = [];
      for (let i = 0; i < 7; i++) out.push(await time(...make(i)));
      return median(out);
    };
    await time(wrongpw.email, "warm up");
    const baseline = await sample(() => [wrongpw.email, "wrong"]);
    const unknown = await sample((i) => [`ghost${i}-${tag}@example.test`, PASSWORD]);
    const noPassword = await sample(() => [nopw.email, PASSWORD]);
    const notActive = await sample(() => [pending.email, PASSWORD]);
    expect(baseline).toBeGreaterThan(20); // a real bcrypt comparison is tens of milliseconds
    for (const [name, t] of Object.entries({ unknown, noPassword, notActive })) {
      expect(t, `${name} ${t.toFixed(0)}ms vs wrong-password ${baseline.toFixed(0)}ms`).toBeGreaterThan(baseline * 0.6);
      expect(t, name).toBeLessThan(baseline * 1.6);
    }
  });
});

describe("the address budget under concurrency, on real tables", () => {
  it("60 simultaneous guesses across 60 accounts from one address: exactly 20 are answered, 40 are refused, the counter says 60", async () => {
    const ip = freshIp();
    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => post(`par${i}-${tag}@example.test`, "wrong", ip)));
    expect(results.filter((r) => r.status === 401)).toHaveLength(20);
    expect(results.filter((r) => r.status === 429)).toHaveLength(40);
    expect(await ipCount(ip)).toBe(60);
  });

  it("people signing in from one address, within the headroom, after 10 failures from it: all succeed and the failures are still counted, exactly", async () => {
    const ip = freshIp();
    for (let i = 0; i < 10; i++) await post(`guess${i}-${tag}@example.test`, "wrong", ip);
    const people = await Promise.all(Array.from({ length: 24 }, (_, i) => mk(`person${i}`)));
    for (let batch = 0; batch < people.length; batch += 8) {
      // eight at a time: ten counted failures + eight in flight stays inside the budget of 20
      const results = await Promise.all(people.slice(batch, batch + 8).map((p) => post(p.email, PASSWORD, ip)));
      expect(results.every((r) => r.status === 200)).toBe(true);
    }
    expect(await ipCount(ip)).toBe(10); // every success gave back exactly its own attempt, none of the ten failures
  });

  it("a burst of sign-ins bigger than the headroom: the in-flight excess is refused (the budget is taken before the password is checked, so guesses cannot overshoot it), and the counter stays exact", async () => {
    const ip = freshIp();
    for (let i = 0; i < 10; i++) await post(`guess${i}-${tag}@example.test`, "wrong", ip);
    const people = await Promise.all(Array.from({ length: 25 }, (_, i) => mk(`burst${i}`)));
    const results = await Promise.all(people.map((p) => post(p.email, PASSWORD, ip)));
    const ok = results.filter((r) => r.status === 200).length;
    const refused = results.filter((r) => r.status === 429).length;
    expect(ok + refused).toBe(25);
    expect(ok).toBeGreaterThanOrEqual(10); // at least the headroom (20 - 10) got through
    expect(refused).toBeGreaterThan(0); // and a burst this size cannot all be in flight inside a budget of 20
    expect(await ipCount(ip)).toBe(10 + refused); // refused attempts stay counted; every success gave its own back
  });

  it("a success does not reset the address budget (19 failures, a success, then the 20th is allowed and the 21st is not)", async () => {
    const ip = freshIp();
    const person = await mk("sole");
    for (let i = 0; i < 19; i++) await post(`spray${i}-${tag}@example.test`, "wrong", ip);
    expect((await post(person.email, PASSWORD, ip)).status).toBe(200);
    expect(await ipCount(ip)).toBe(19);
    expect((await post(`spray19-${tag}@example.test`, "wrong", ip)).status).toBe(401);
    expect((await post(`spray20-${tag}@example.test`, "wrong", ip)).status).toBe(429);
  });

  it("success clears only that account's own counter", async () => {
    const a = await mk("acct-a");
    const b = await mk("acct-b");
    for (let i = 0; i < 3; i++) {
      await post(a.email, "wrong", freshIp());
      await post(b.email, "wrong", freshIp());
    }
    expect((await post(a.email, PASSWORD, freshIp())).status).toBe(200);
    expect(await emailCount(a.email)).toBe(0);
    expect(await emailCount(b.email)).toBe(3);
  });

  it("racing wrong guesses at one account are all counted: the sixth in any order is refused", async () => {
    const victim = await mk("victim");
    const results = await Promise.all(Array.from({ length: 12 }, () => post(victim.email, "wrong", freshIp())));
    expect(results.filter((r) => r.status === 401)).toHaveLength(5);
    expect(results.filter((r) => r.status === 429)).toHaveLength(7);
    expect((await post(victim.email, PASSWORD, freshIp())).status).toBe(429); // even the right password, once locked
  });

  it("the address is the trusted-proxy entry; spoofed leftmost entries cost the attacker nothing and buy them nothing", async () => {
    const real = "203.0.113.50";
    const results = [];
    for (let i = 0; i < 25; i++) results.push(await post(`spoof${i}-${tag}@example.test`, "wrong", `10.9.8.${i}, ${real}`));
    expect(results.filter((r) => r.status === 429)).toHaveLength(5);
    expect(await ipCount(real)).toBe(25);
  });

  it("spelling an address differently does not make a new account budget", async () => {
    const victim = await mk("spelling");
    const spellings = [victim.email.toUpperCase(), ` ${victim.email}`, `${victim.email}  `, victim.email];
    const results = [];
    for (let i = 0; i < 8; i++) results.push(await post(spellings[i % 4], "wrong", freshIp()));
    expect(results.filter((r) => r.status === 429)).toHaveLength(3);
  });
});

describe("infrastructure failures, caused for real (a table is renamed away for the duration)", () => {
  const rename = (from: string, to: string) => prisma.$executeRawUnsafe(`ALTER TABLE ${from} RENAME TO ${to}`);
  let log: { mock: { calls: unknown[][] }; mockRestore(): void };
  beforeEach(() => {
    log = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => log.mockRestore());

  it("sessions table unavailable: sign-in is refused with 503 and no cookie; an existing cookie is NOT honoured", async () => {
    const person = await mk("infra-sessions");
    expect((await post(person.email, PASSWORD, freshIp())).status).toBe(200);
    const cookie = store.get("session")!;
    await rename("user_sessions", "user_sessions_x");
    try {
      store.clear();
      const res = await post(person.email, PASSWORD, freshIp());
      expect(res.status).toBe(503);
      expect(store.has("session")).toBe(false);
      store.set("session", cookie);
      await expect(auth.getCurrentUser()).rejects.toThrow(AuthInfrastructureError); // signed and unexpired, but unverifiable: refused
    } finally {
      await rename("user_sessions_x", "user_sessions");
    }
    expect(await prisma.userSession.count({ where: { userId: person.id } })).toBe(1); // only the one made before the outage
    expect((await auth.getCurrentUser())?.id).toBe(person.id); // service back: the same cookie works again
    const lines = log.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => l.startsWith("[auth:infra] stage=session_create"))).toBe(true);
    expect(lines.some((l) => l.startsWith("[auth:infra] stage=session_verify"))).toBe(true);
    expect(lines.join("\n")).not.toMatch(/user_sessions|password|@example/);
  });

  it("throttle table unavailable: sign-in is refused with 503 (never allowed without counting)", async () => {
    const person = await mk("infra-throttle");
    await rename("auth_throttle", "auth_throttle_x");
    try {
      const res = await post(person.email, PASSWORD, freshIp());
      expect(res.status).toBe(503);
      expect(store.has("session")).toBe(false);
    } finally {
      await rename("auth_throttle_x", "auth_throttle");
    }
    expect(log.mock.calls.some((c) => String(c[0]).startsWith("[auth:infra] stage=throttle"))).toBe(true);
    expect((await post(person.email, PASSWORD, freshIp())).status).toBe(200);
  });

  it("logout with the sessions table unavailable: the browser is signed out, the response is 503 and says the server could not confirm", async () => {
    const person = await mk("infra-logout");
    await post(person.email, PASSWORD, freshIp());
    const cookie = store.get("session")!;
    await rename("user_sessions", "user_sessions_x");
    try {
      const res = await logout.POST();
      expect(res.status).toBe(503);
      expect(store.has("session")).toBe(false);
    } finally {
      await rename("user_sessions_x", "user_sessions");
    }
    // the server never ended it, so the copy is still good: exactly what the 503 told the user
    store.set("session", cookie);
    expect((await auth.getCurrentUser())?.id).toBe(person.id);
    expect((await logout.POST()).status).toBe(200);
    store.set("session", cookie);
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("a wrong password is never logged as an infrastructure failure", async () => {
    const person = await mk("not-infra");
    await post(person.email, "wrong", freshIp());
    expect(log).not.toHaveBeenCalled();
  });
});
