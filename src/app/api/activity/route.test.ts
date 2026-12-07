import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createCookieJar, createPrismaMock } from "@/test/harness";
import { testUser } from "@/lib/performance/test-fixtures";
import { resetRateLimitMemory } from "@/lib/rateLimit";

process.env.SESSION_SECRET = "test-secret-please-ignore";

const jar = createCookieJar();
const db = createPrismaMock();

vi.mock("next/headers", () => ({ cookies: async () => jar.api }));
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const { createSession } = await import("@/lib/auth");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { POST } = await import("./route");

const SID = "3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f";
const HOST = "performance.example.ts.net";
const NOW = new Date("2026-11-02T03:00:00.000Z");

type Init = { body?: string; headers?: Record<string, string>; ip?: string };

function request(payload: unknown, init: Init = {}) {
  const body = init.body ?? JSON.stringify(payload);
  return new NextRequest(`https://${HOST}/api/activity`, {
    method: "POST",
    headers: {
      "content-type": "text/plain;charset=UTF-8",
      host: HOST,
      origin: `https://${HOST}`,
      "x-forwarded-for": init.ip ?? "203.0.113.7",
      ...init.headers,
    },
    body,
  });
}

const visit = (over: Record<string, unknown> = {}) => ({ path: "/performance", ageMs: 1000, durMs: 60_000, ...over });
const good = (over: Record<string, unknown> = {}) => ({ sid: SID, visits: [visit()], ...over });

async function signIn(over: Parameters<typeof testUser>[0] = { id: 42, role: "manager" }) {
  const user = testUser(over);
  jar.store.clear();
  await createSession(user.id, user.sessionVersion, false);
  db.on("user.findFirst", user);
}

const setEnabled = (on: boolean) => {
  invalidateSettingsSnapshot();
  db.on("setting.findMany", on ? [{ key: "activity_log.enabled", value: "true" }] : []);
};

const stored = () => db.calls.filter((c) => c.key === "userActivity.createMany");

beforeEach(async () => {
  db.reset();
  jar.store.clear();
  resetRateLimitMemory();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  db.on("userActivity.createMany", (args: { data: unknown[] }) => ({ count: args.data.length }));
  db.on("userActivity.count", 0);
  setEnabled(true);
  await signIn();
});
afterEach(() => vi.useRealTimers());

describe("POST /api/activity — who may call", () => {
  it("401s without a session and stores nothing", async () => {
    jar.store.clear();
    expect((await POST(request(good()))).status).toBe(401);
    expect(stored()).toEqual([]);
  });

  it("403s a user who must change their password first, and stores nothing", async () => {
    const user = testUser({ id: 6, role: "manager", mustChangePassword: true });
    jar.store.clear();
    await createSession(user.id, user.sessionVersion, true);
    db.on("user.findFirst", user);
    expect((await POST(request(good()))).status).toBe(403);
    expect(stored()).toEqual([]);
  });

  it("403s a user without access_performance", async () => {
    await signIn({ id: 5, role: "user" });
    expect((await POST(request(good()))).status).toBe(403);
    expect(stored()).toEqual([]);
  });
});

describe("POST /api/activity — Origin", () => {
  it("403s a foreign Origin before the body is read", async () => {
    const req = request(good(), { headers: { origin: "https://evil.test" } });
    const text = vi.spyOn(req, "text");
    expect((await POST(req)).status).toBe(403);
    expect(text).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
  });

  it("403s a null Origin and a cross-site request with no Origin", async () => {
    expect((await POST(request(good(), { headers: { origin: "null" } }))).status).toBe(403);
    const noOrigin = request(good());
    noOrigin.headers.delete("origin");
    noOrigin.headers.set("sec-fetch-site", "cross-site");
    expect((await POST(noOrigin)).status).toBe(403);
    expect(stored()).toEqual([]);
  });

  it("accepts the Funnel shape: internal Host, public X-Forwarded-Host", async () => {
    const res = await POST(request(good(), { headers: { host: "web:3000", "x-forwarded-host": HOST } }));
    expect(res.status).toBe(200);
    expect(stored()).toHaveLength(1);
  });

  it("accepts a missing Origin with Sec-Fetch-Site: same-origin", async () => {
    const req = request(good());
    req.headers.delete("origin");
    req.headers.set("sec-fetch-site", "same-origin");
    expect((await POST(req)).status).toBe(200);
  });

  it("checks Origin before the on/off setting", async () => {
    setEnabled(false);
    expect((await POST(request(good(), { headers: { origin: "https://evil.test" } }))).status).toBe(403);
  });
});

describe("POST /api/activity — setting", () => {
  it("is off by default: 204, nothing stored, body not read", async () => {
    setEnabled(false);
    const req = request(good());
    const text = vi.spyOn(req, "text");
    const res = await POST(req);
    expect(res.status).toBe(204);
    expect(text).not.toHaveBeenCalled();
    expect(stored()).toEqual([]);
  });

  it("stores once the setting is on", async () => {
    expect((await POST(request(good()))).status).toBe(200);
    expect(stored()).toHaveLength(1);
  });
});

describe("POST /api/activity — storing", () => {
  it("takes the user from the session and computes timestamps on the server", async () => {
    const res = await POST(request(good({ visits: [visit({ path: "/performance/people/12", ageMs: 5000, durMs: 90_000 })] })));
    expect(await res.json()).toEqual({ success: true, stored: 1 });
    const { data } = stored()[0].args[0] as { data: Array<Record<string, unknown>> };
    expect(data).toEqual([
      {
        userId: 42,
        sessionId: SID,
        route: "/performance/people/[id]",
        targetJiraUserId: 12,
        enteredAt: new Date(NOW.getTime() - 5000 - 90_000),
        durationMs: 90_000,
      },
    ]);
  });

  it("stores no IP address or user agent", async () => {
    await POST(request(good(), { headers: { "user-agent": "SecretBrowser/1.0" }, ip: "198.51.100.9" }));
    const serialized = JSON.stringify(stored()[0].args);
    expect(serialized).not.toContain("198.51.100.9");
    expect(serialized).not.toContain("SecretBrowser");
  });

  it("drops paths that are not registered routes (query strings included) and stores the rest", async () => {
    const res = await POST(
      request(good({ visits: [visit({ path: "/performance?start_date=2026-01-01" }), visit({ path: "/nope" }), visit({ path: "/qa/rituals" })] }))
    );
    expect(await res.json()).toEqual({ success: true, stored: 1 });
    const { data } = stored()[0].args[0] as { data: Array<{ route: string }> };
    expect(data.map((d) => d.route)).toEqual(["/qa/rituals"]);
  });

  it("accepts a full batch of 20", async () => {
    const res = await POST(request(good({ visits: Array.from({ length: 20 }, () => visit()) })));
    expect(res.status).toBe(200);
  });
});

describe("POST /api/activity — validation", () => {
  it("400s a body that is not JSON", async () => {
    expect((await POST(request(null, { body: "{" }))).status).toBe(400);
  });

  it("422s a payload carrying a userId, and any other unknown key", async () => {
    expect((await POST(request(good({ userId: 1 })))).status).toBe(422);
    expect((await POST(request(good({ visits: [visit({ userId: 1 })] })))).status).toBe(422);
    expect((await POST(request(good({ visits: [visit({ ip: "1.2.3.4" })] })))).status).toBe(422);
    expect(stored()).toEqual([]);
  });

  it.each([
    ["a non-UUID session id", good({ sid: "abc" })],
    ["a missing session id", { visits: [visit()] }],
    ["no visits", good({ visits: [] })],
    ["more than 20 visits", good({ visits: Array.from({ length: 21 }, () => visit()) })],
    ["visits that is not an array", good({ visits: "x" })],
    ["a visit that is not an object", good({ visits: ["/performance"] })],
    ["a negative duration", good({ visits: [visit({ durMs: -1 })] })],
    ["a duration over 2 hours", good({ visits: [visit({ durMs: 7_200_001 })] })],
    ["a fractional duration", good({ visits: [visit({ durMs: 1.5 })] })],
    ["a string duration", good({ visits: [visit({ durMs: "5" })] })],
    ["a negative age", good({ visits: [visit({ ageMs: -1 })] })],
    ["an age over 24 hours", good({ visits: [visit({ ageMs: 86_400_001 })] })],
    ["a non-string path", good({ visits: [visit({ path: 5 })] })],
    ["a missing path", good({ visits: [{ ageMs: 1, durMs: 1 }] })],
    ["an array body", [good()]],
    ["a null body", null],
  ])("422s %s", async (_name, payload) => {
    expect((await POST(request(payload))).status).toBe(422);
    expect(stored()).toEqual([]);
  });

  it("413s a body over 4 KB, by declared length and by actual size", async () => {
    const big = JSON.stringify(good({ visits: Array.from({ length: 20 }, () => visit({ path: "/performance" + " ".repeat(300) })) }));
    expect(big.length).toBeGreaterThan(4096);
    const declared = request(null, { body: "{}", headers: { "content-length": "999999" } });
    expect((await POST(declared)).status).toBe(413);
    expect((await POST(request(null, { body: big }))).status).toBe(413);
    expect(stored()).toEqual([]);
  });
});

describe("POST /api/activity — rate limits", () => {
  it("429s a user's 11th request in a minute", async () => {
    for (let i = 0; i < 10; i++) expect((await POST(request(good(), { ip: `10.0.0.${i}` }))).status).toBe(200);
    expect((await POST(request(good(), { ip: "10.0.1.1" }))).status).toBe(429);
    expect(stored()).toHaveLength(10);
  });

  it("429s one IP across users once past its budget, using the rightmost X-Forwarded-For entry", async () => {
    for (let i = 0; i < 300; i++) {
      await signIn({ id: 1000 + i, role: "manager" });
      expect((await POST(request(good(), { ip: `10.${i}.0.1, 192.0.2.50` }))).status).toBe(200);
    }
    await signIn({ id: 9999, role: "manager" });
    expect((await POST(request(good(), { ip: "10.9.9.9, 192.0.2.50" }))).status).toBe(429);
  });

  it("does not count requests while logging is off", async () => {
    setEnabled(false);
    for (let i = 0; i < 40; i++) expect((await POST(request(good()))).status).toBe(204);
    setEnabled(true);
    expect((await POST(request(good()))).status).toBe(200);
  });
});

describe("POST /api/activity — daily row cap", () => {
  const countWhere = () => (db.calls.find((c) => c.key === "userActivity.count")!.args[0] as { where: Record<string, unknown> }).where;
  const rowsStored = () => ((stored()[0].args[0] as { data: unknown[] }).data).length;

  it("counts this user's rows over the last 24 hours", async () => {
    await POST(request(good()));
    expect(countWhere()).toEqual({ userId: 42, createdAt: { gte: new Date(NOW.getTime() - 86_400_000) } });
  });

  it("stores only what still fits under the cap of 2000 rows", async () => {
    db.on("userActivity.count", 1990);
    const res = await POST(request(good({ visits: Array.from({ length: 20 }, () => visit()) })));
    expect(await res.json()).toEqual({ success: true, stored: 10 });
    expect(rowsStored()).toBe(10);
  });

  it("429s and stores nothing once the cap is reached", async () => {
    db.on("userActivity.count", 2000);
    expect((await POST(request(good()))).status).toBe(429);
    expect(stored()).toEqual([]);
  });

  it("counts rows, not requests: one full batch of 20 uses 20 of the budget", async () => {
    db.on("userActivity.count", 1980);
    await POST(request(good({ visits: Array.from({ length: 20 }, () => visit()) })));
    expect(rowsStored()).toBe(20);
    db.on("userActivity.count", 2000 - 19);
    db.calls.length = 0;
    await POST(request(good({ visits: Array.from({ length: 20 }, () => visit()) })));
    expect(rowsStored()).toBe(19);
  });

  it("does not hit the database for a batch whose paths were all dropped", async () => {
    const res = await POST(request(good({ visits: [visit({ path: "/nope" })] })));
    expect(await res.json()).toEqual({ success: true, stored: 0 });
    expect(db.callKeys()).not.toContain("userActivity.count");
  });
});
