import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readTcmsApiConfig, type TcmsApiConfig } from "./config";
import { buildTcmsUrl, ENDPOINTS, MAX_RETRIES, resetTcmsApiClient, tcmsApi, TcmsApiClient, type FetchLike } from "./client";

const TOKEN = "tcms_" + "cd34".repeat(12);
const BASE = "https://te-portal.allofresh.com/tcms";
const cfgResult = readTcmsApiConfig({ TCMS_KEY: TOKEN, TCMS_API_BASE_URL: BASE });
if (cfgResult.state !== "ready") throw new Error("test config");
const config: TcmsApiConfig = cfgResult.config;

// A response is a one-shot stream, so each is built fresh per request (a test helper stays a factory, never a shared Response).
type Make = () => Response | Error;
const json = (status: number, body: unknown, headers: Record<string, string> = {}): Make => () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const raw = (make: () => Response): Make => make;
const failWith = (e: Error): Make => () => e;

type Call = { url: string; init: RequestInit };
function harness(responses: Make[]) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, init });
    const next = (queue.length > 1 ? queue.shift()! : queue[0])();
    if (next instanceof Error) throw next;
    return next;
  };
  const sleeps: number[] = [];
  let clock = 1_000_000;
  const client = new TcmsApiClient(config, { fetch, sleep: async (ms) => void sleeps.push(ms), now: () => clock });
  return { client, calls, sleeps, advance: (ms: number) => (clock += ms) };
}

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetTcmsApiClient();
});

describe("successful reads", () => {
  it("returns the unwrapped data and sends a GET to the configured URL with the token in the Authorization header only", async () => {
    const h = harness([json(200, { data: { tribes: [], squads: [], features: [] } })]);
    const r = await h.client.get("features");
    expect(r).toEqual({ ok: true, status: 200, data: { tribes: [], squads: [], features: [] } });
    expect(h.calls).toHaveLength(1);
    const { url, init } = h.calls[0];
    expect(url).toBe(`${BASE}/api/features`);
    expect(init.method).toBe("GET");
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(url).not.toContain(TOKEN);
    expect(init.body).toBeUndefined();
  });

  it("hands back the response's own meta when it has one (te-tcms's paginated test runs), and never invents one", async () => {
    const meta = { page: 1, pageSize: 100, total: 166, totalPages: 2 };
    const h = harness([json(200, { data: [{ id: 1 }], meta })]);
    expect(await h.client.get("testRuns", { query: { page: 1, pageSize: 100 } })).toEqual({ ok: true, status: 200, data: [{ id: 1 }], meta });
    expect(h.calls[0].url).toBe(`${BASE}/api/test-runs?page=1&pageSize=100`);
    const plain = harness([json(200, { data: [] })]);
    expect("meta" in (await plain.client.get("testRuns"))).toBe(false);
    const odd = harness([json(200, { data: [], meta: [1, 2] })]);
    expect("meta" in (await odd.client.get("testRuns"))).toBe(false);
  });

  it("allows paging the run list and nothing else new: other lists still refuse page parameters", () => {
    expect(buildTcmsUrl(BASE, "testRuns", { query: { status: "paused", page: 2, pageSize: 50 } })).toBe(`${BASE}/api/test-runs?status=paused&page=2&pageSize=50`);
    expect(() => buildTcmsUrl(BASE, "testCases", { query: { page: 2 } })).toThrow(/not allowed/);
    expect(() => buildTcmsUrl(BASE, "testRuns", { query: { offset: 5 } })).toThrow(/not allowed/);
  });

  it("health is answered without a token being sent", async () => {
    const h = harness([json(200, { status: "ok" })]);
    expect(await h.client.get("health")).toEqual({ ok: true, status: 200, data: { status: "ok" } });
    expect((h.calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it("encodes allowed query parameters and ids", async () => {
    const h = harness([json(200, { data: [] })]);
    await h.client.get("testCases", { query: { q: "login & pay=1", isRegression: 1, priority: "high" } });
    await h.client.get("testRun", { id: 42 });
    expect(h.calls[0].url).toBe(`${BASE}/api/test-cases?q=login+%26+pay%3D1&isRegression=1&priority=high`);
    expect(h.calls[1].url).toBe(`${BASE}/api/test-runs/42`);
  });
});

describe("error responses", () => {
  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not_found"],
  ])("%i becomes %s and is not retried", async (status, reason) => {
    const h = harness([json(status, { error: "x" })]);
    expect(await h.client.get("testPlans")).toEqual({ ok: false, reason, status });
    expect(h.calls).toHaveLength(1);
  });

  it("an unauthorized token is not hammered: later calls are answered locally, then allowed again", async () => {
    const h = harness([json(401, { error: "Unauthorized" }), json(200, { data: [] })]);
    await h.client.get("testPlans");
    expect(await h.client.get("testPlans")).toMatchObject({ ok: false, reason: "unauthorized" });
    expect(h.calls).toHaveLength(1);
    h.advance(61_000);
    expect((await h.client.get("testPlans")).ok).toBe(true);
  });

  it("429 honours a short Retry-After and then succeeds", async () => {
    const h = harness([json(429, {}, { "retry-after": "2" }), json(200, { data: [{ id: 1 }] })]);
    expect(await h.client.get("testPlans")).toMatchObject({ ok: true });
    expect(h.sleeps).toEqual([2000]);
  });

  it("429 that keeps coming returns rate_limited with the wait, after bounded retries", async () => {
    const h = harness([json(429, {}, { "retry-after": "3" })]);
    expect(await h.client.get("testPlans")).toEqual({ ok: false, reason: "rate_limited", status: 429, retryAfterSeconds: 3 });
    expect(h.calls).toHaveLength(MAX_RETRIES + 1);
  });

  it("a Retry-After longer than the cap is not slept on", async () => {
    const h = harness([json(429, {}, { "retry-after": "600" })]);
    expect(await h.client.get("testPlans")).toMatchObject({ ok: false, reason: "rate_limited", retryAfterSeconds: 600 });
    expect(h.calls).toHaveLength(1);
    expect(h.sleeps).toEqual([]);
  });

  it("503 is retried with backoff, then reported as unavailable, then short-circuits", async () => {
    const h = harness([json(503, {})]);
    expect(await h.client.get("features")).toEqual({ ok: false, reason: "unavailable", status: 503 });
    expect(h.calls).toHaveLength(MAX_RETRIES + 1);
    expect(h.sleeps).toEqual([500, 1000]);
    expect(await h.client.get("features")).toMatchObject({ ok: false, reason: "unavailable" });
    expect(h.calls).toHaveLength(MAX_RETRIES + 1); // the cool-down answered without a request
    h.advance(16_000);
    expect(await h.client.get("features")).toMatchObject({ ok: false });
    expect(h.calls.length).toBeGreaterThan(MAX_RETRIES + 1);
  });

  it("a network failure is unavailable; a timeout is timeout", async () => {
    const down = harness([failWith(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }))]);
    expect(await down.client.get("features")).toEqual({ ok: false, reason: "unavailable" });
    const slow = harness([failWith(new DOMException("The operation was aborted due to timeout", "TimeoutError") as unknown as Error)]);
    expect(await slow.client.get("features")).toEqual({ ok: false, reason: "timeout" });
  });

  it("a timeout is not retried: it already cost the whole wait", async () => {
    const h = harness([failWith(new DOMException("timeout", "TimeoutError") as unknown as Error), json(200, { data: [] })]);
    expect(await h.client.get("testPlans")).toEqual({ ok: false, reason: "timeout" });
    expect(h.calls).toHaveLength(1);
    expect(h.sleeps).toEqual([]);
  });

  it("every request carries a timeout signal", async () => {
    const h = harness([json(200, { data: [] })]);
    await h.client.get("features");
    expect(h.calls[0].init.signal).toBeInstanceOf(AbortSignal);
  });

  it("recovers by itself after an outage", async () => {
    const h = harness([failWith(new TypeError("fetch failed")), failWith(new TypeError("fetch failed")), failWith(new TypeError("fetch failed")), json(200, { data: { tribes: [], squads: [], features: [] } })]);
    expect((await h.client.get("features")).ok).toBe(false);
    h.advance(16_000);
    expect((await h.client.get("features")).ok).toBe(true);
  });
});

describe("responses that are not what was asked for", () => {
  it("never follows a redirect, and never sends the token anywhere else", async () => {
    const h = harness([raw(() => new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } }))]);
    expect(await h.client.get("features")).toEqual({ ok: false, reason: "redirected", status: 302 });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].init.redirect).toBe("manual");
    expect(h.calls.every((c) => new URL(c.url).origin === "https://te-portal.allofresh.com")).toBe(true);
  });

  it("an opaque redirect (status 0) is also refused", async () => {
    const opaque = { status: 0, type: "opaqueredirect", headers: new Headers(), body: null } as unknown as Response;
    const client = new TcmsApiClient(config, { fetch: async () => opaque, sleep: async () => {} });
    expect(await client.get("features")).toEqual({ ok: false, reason: "redirected" });
  });

  it("an HTML login page with status 200 is bad_response, not data", async () => {
    const h = harness([raw(() => new Response("<html>login</html>", { status: 200, headers: { "content-type": "text/html" } }))]);
    expect(await h.client.get("features")).toMatchObject({ ok: false, reason: "bad_response" });
  });

  it("JSON without the data envelope is bad_response", async () => {
    expect(await harness([json(200, { rows: [] })]).client.get("testPlans")).toMatchObject({ ok: false, reason: "bad_response" });
    expect(await harness([raw(() => new Response("{nope", { status: 200, headers: { "content-type": "application/json" } }))]).client.get("testPlans")).toMatchObject({ ok: false, reason: "bad_response" });
  });

  it("a response over the size cap is refused, declared or not", async () => {
    const cfgOnly = new TcmsApiClient(config, { fetch: async () => json(200, { data: "x".repeat(2000) })() as Response, maxResponseBytes: 1000, sleep: async () => {} });
    expect(await cfgOnly.get("testPlans")).toMatchObject({ ok: false, reason: "too_large" });
    const declared = new TcmsApiClient(config, { fetch: async () => json(200, { data: [] }, { "content-length": "99999999" })() as Response, maxResponseBytes: 1000, sleep: async () => {} });
    expect(await declared.get("testPlans")).toMatchObject({ ok: false, reason: "too_large" });
  });
});

describe("response shape", () => {
  it.each([
    ["testPlans", { data: { not: "an array" } }],
    ["testPlans", { data: null }],
    ["features", { data: [] }],
    ["features", { data: "text" }],
    ["testRun", { data: [] }],
    ["health", { status: "degraded" }],
    ["health", { ok: true }],
  ] as const)("%s with %j is bad_response, not data", async (endpoint, body) => {
    const h = harness([json(200, body)]);
    expect(await h.client.get(endpoint, endpoint === "testRun" ? { id: 1 } : {})).toMatchObject({ ok: false, reason: "bad_response" });
  });
});

describe("load on TCMS", () => {
  it("never has more than three requests in flight, and runs every call that was queued", async () => {
    let inFlight = 0;
    let peak = 0;
    const releasers: (() => void)[] = [];
    const fetch: FetchLike = async () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise<void>((r) => releasers.push(r));
      inFlight--;
      return json(200, { data: [] })() as Response;
    };
    const client = new TcmsApiClient(config, { fetch, sleep: async () => {} });
    const all = Array.from({ length: 8 }, () => client.get("testPlans"));
    for (let i = 0; i < 40 && releasers.length < 8; i++) {
      await new Promise((r) => setTimeout(r, 0));
      releasers.splice(0).forEach((r) => r());
    }
    const results = await Promise.all(all);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(peak).toBe(3);
  });

  it("a call that was waiting its turn does not go to a service another call just found down", async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fetch: FetchLike = async () => {
      calls++;
      await gate;
      throw new TypeError("fetch failed");
    };
    const client = new TcmsApiClient(config, { fetch, sleep: async () => {}, now: () => 1_000_000 });
    const all = Array.from({ length: 6 }, () => client.get("testPlans"));
    await new Promise((r) => setTimeout(r, 0));
    release();
    const results = await Promise.all(all);
    expect(results.every((r) => !r.ok)).toBe(true);
    // 3 in flight x up to 3 attempts at most, and the three that queued behind them never reach the network at all.
    expect(calls).toBeLessThanOrEqual(9);
  });

  it("releases the connection on a rejected response instead of leaving the body open", async () => {
    let cancelled = 0;
    const body = new ReadableStream({ cancel: () => void cancelled++ });
    const client = new TcmsApiClient(config, { fetch: async () => new Response(body, { status: 403 }), sleep: async () => {} });
    expect(await client.get("testPlans")).toMatchObject({ ok: false, reason: "forbidden" });
    await new Promise((r) => setTimeout(r, 0));
    expect(cancelled).toBe(1);
  });
});

describe("request validation (no arbitrary URLs, no writes)", () => {
  it("only ever uses GET, for every endpoint", async () => {
    const h = harness([json(200, { data: [], status: "ok" })]);
    for (const [name, def] of Object.entries(ENDPOINTS)) {
      await h.client.get(name as keyof typeof ENDPOINTS, def.path.includes(":id") ? { id: 7 } : {});
    }
    expect(h.calls.length).toBe(Object.keys(ENDPOINTS).length);
    expect(new Set(h.calls.map((c) => c.init.method))).toEqual(new Set(["GET"]));
    expect(h.calls.every((c) => c.init.body === undefined)).toBe(true);
  });

  it("the client exposes no write method", () => {
    const names = Object.getOwnPropertyNames(TcmsApiClient.prototype).concat(Object.keys(tcmsApi));
    expect(names.filter((n) => /post|put|patch|delete|create|update|remove|write|save|send/i.test(n))).toEqual([]);
  });

  it("the allowlist holds no settings, users, documents or other sensitive routes", () => {
    for (const def of Object.values(ENDPOINTS)) expect(def.path).not.toMatch(/settings|users|test-documents|mcp|chat-api|confluence|openapi|auth|tokens/);
  });

  it.each([
    ["unknown endpoint", () => buildTcmsUrl(BASE, "nope" as never)],
    ["id missing", () => buildTcmsUrl(BASE, "testRun")],
    ["id zero", () => buildTcmsUrl(BASE, "testRun", { id: 0 })],
    ["id fractional", () => buildTcmsUrl(BASE, "testRun", { id: 1.5 })],
    ["id as path traversal", () => buildTcmsUrl(BASE, "testRun", { id: "../../settings/app" as never })],
    ["id on an endpoint without one", () => buildTcmsUrl(BASE, "features", { id: 3 })],
    ["query key not allowed", () => buildTcmsUrl(BASE, "testPlans", { query: { admin: "1" } })],
    ["query on an endpoint without any", () => buildTcmsUrl(BASE, "features", { query: { a: "b" } })],
    ["control character in a value", () => buildTcmsUrl(BASE, "testCases", { query: { q: "a\r\nHost: evil" } })],
    ["overlong value", () => buildTcmsUrl(BASE, "testCases", { query: { q: "x".repeat(101) } })],
  ])("rejects %s", (_n, fn) => {
    expect(fn).toThrow(/TCMS request rejected/);
  });

  it("a built URL never leaves the configured origin and prefix", () => {
    const u = new URL(buildTcmsUrl(BASE, "testCases", { query: { q: "https://evil.example/@x" } }));
    expect(u.origin).toBe("https://te-portal.allofresh.com");
    expect(u.pathname).toBe("/tcms/api/test-cases");
  });

  it("never reaches fetch for a rejected request", async () => {
    const h = harness([json(200, { data: [] })]);
    await expect(h.client.get("testRun", { id: -1 })).rejects.toThrow(/rejected/);
    expect(h.calls).toHaveLength(0);
  });
});

describe("secrets and logging", () => {
  it("logs the endpoint name, reason and status only: no token, URL, query or body", async () => {
    const h = harness([json(403, { error: "Forbidden", secretField: "BODY-SECRET-VALUE" })]);
    await h.client.get("testCases", { query: { q: "SEARCH-TEXT-VALUE" } });
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(logged).toContain("testCases");
    expect(logged).toContain("forbidden");
    for (const secret of [TOKEN, "BODY-SECRET-VALUE", "SEARCH-TEXT-VALUE", "te-portal", "Bearer"]) expect(logged).not.toContain(secret);
  });

  it("results never contain the token", async () => {
    const results = await Promise.all([harness([json(401, {})]).client.get("features"), harness([json(500, {})]).client.get("features"), harness([failWith(new TypeError("x"))]).client.get("features")]);
    expect(JSON.stringify(results)).not.toContain(TOKEN);
  });

  it("the module never loosens certificate validation", () => {
    const dir = path.resolve(__dirname);
    for (const file of readdirSync(dir).filter((f) => /\.ts$/.test(f) && !/\.test\.ts$/.test(f))) {
      const code = readFileSync(path.join(dir, file), "utf8");
      expect(code, file).not.toMatch(/rejectUnauthorized|NODE_TLS_REJECT_UNAUTHORIZED|setGlobalDispatcher|new Agent\(|insecure/i);
    }
  });
});

describe("process-wide entry points (environment driven)", () => {
  it("are disabled with nothing configured and make no request", async () => {
    vi.stubEnv("TCMS_KEY", "");
    vi.stubEnv("TCMS_API_BASE_URL", "");
    const spy = vi.spyOn(globalThis, "fetch");
    expect(await tcmsApi.features()).toEqual({ ok: false, reason: "disabled" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("a half-set configuration is misconfigured, logged by variable name, and makes no request", async () => {
    vi.stubEnv("TCMS_KEY", TOKEN);
    vi.stubEnv("TCMS_API_BASE_URL", "");
    const spy = vi.spyOn(globalThis, "fetch");
    expect(await tcmsApi.testPlans()).toEqual({ ok: false, reason: "misconfigured" });
    const logged = JSON.stringify(vi.mocked(console.warn).mock.calls);
    expect(logged).toContain("TCMS_API_BASE_URL");
    expect(logged).not.toContain(TOKEN);
    expect(spy).not.toHaveBeenCalled();
  });

  it("a configured instance sends the request through the platform fetch to the configured base", async () => {
    vi.stubEnv("TCMS_KEY", TOKEN);
    vi.stubEnv("TCMS_API_BASE_URL", BASE);
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => json(200, { data: [] })() as Response);
    expect(await tcmsApi.testRuns({ status: "completed" })).toMatchObject({ ok: true });
    expect(String(spy.mock.calls[0][0])).toBe(`${BASE}/api/test-runs?status=completed`);
  });
});

describe("boundaries of the rest of the application", () => {
  const SRC = path.resolve(__dirname, "../../..");
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, out);
      else if (/\.(ts|tsx)$/.test(e.name)) out.push(p);
    }
    return out;
  };

  // The only code outside the integration that may import it: the Settings -> Test Case Management Integration page and its API route (the
  // connection is kept there), the Regression Report page with its view (through loadRegressionReport), and Quality Coverage's TCMS section: its two
  // routes (the section and the drilldown, through loadTcmsEvidence) with the section route's test and the pure model that takes the failure-code TYPE from types.ts. Each of those
  // is a reviewed consumer of the shared, cached, server-side loader. Nothing outside the integration imports the HTTP client file itself.
  const SETTINGS_CONSUMERS = [
    "app/(authenticated)/qa/regression-report/page.tsx",
    "app/(authenticated)/settings/tcms/page.tsx",
    "app/api/performance/quality/coverage/drilldown/route.ts",
    "app/api/performance/quality/coverage/tcms/route.test.ts",
    "app/api/performance/quality/coverage/tcms/route.ts",
    "app/api/settings/tcms/route.ts",
    "app/api/settings/tcms/route.test.ts",
    "components/qa/RegressionReportView.tsx",
    "components/qa/RegressionReportView.test.tsx",
    "lib/quality/testcoverage/tcmsEvidence.ts",
  ];

  it("only the TCMS settings page and route, the Regression Report page and the Quality Coverage TCMS section import the integration", () => {
    const users = walk(SRC).filter((f) => !f.includes(`${path.sep}integrations${path.sep}tcms${path.sep}`) && !/clientBoundary\.test\.ts$/.test(f)).filter((f) => /integrations\/tcms/.test(readFileSync(f, "utf8")));
    expect(users.map((f) => path.relative(SRC, f).split(path.sep).join("/")).sort()).toEqual([...SETTINGS_CONSUMERS].sort());
  });

  it("nothing outside the integration imports the HTTP client: only the integration itself calls TCMS", () => {
    const users = walk(SRC).filter((f) => !f.includes(`${path.sep}integrations${path.sep}tcms${path.sep}`)).filter((f) => /integrations\/tcms\/client/.test(readFileSync(f, "utf8")) && !/(client|clientBoundary)\.test\.ts$/.test(f));
    expect(users.map((f) => path.relative(SRC, f))).toEqual([]);
  });

  it("is not referenced from any 'use client' file", () => {
    const offenders = walk(SRC).filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")) && /integrations\/tcms/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });
});
