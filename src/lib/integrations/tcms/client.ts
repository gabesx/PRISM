/**
 * Read-only client for the te-tcms HTTP API. Server-side only (clientBoundary.test.ts keeps it out of every browser bundle).
 *
 *   import { tcmsApi } from "@/lib/integrations/tcms/client";
 *   const r = await tcmsApi.testPlans({ status: "active" });
 *   if (!r.ok) return fallback; // r.reason: disabled | unauthorized | forbidden | rate_limited | unavailable | timeout | ...
 *   r.data.forEach(...);
 *
 * What "read-only" means here, and what it does not. THIS CLIENT only ever sends GET, only to the fixed endpoints in ENDPOINTS, with
 * validated parameters, to the one configured origin, and never follows a redirect. That is a restriction in Performance's code. It is NOT
 * a restriction on the credential: te-tcms issues personal tokens that carry their owner's role, with no scopes and no read-only mode, and
 * several of its write routes (create or edit a test case, plan or run) have no role check at all, so any valid token can write through
 * te-tcms itself. Whoever obtains the token can do that regardless of this file. See docs/ops/tcms-api.md.
 *
 * It never throws for a runtime problem: an unset configuration, bad token, missing permission, rate limit, outage, timeout, redirect,
 * oversized or malformed response all come back as `{ ok: false, reason }`. After an outage or a rejected token further calls are answered
 * at once for a short cool-down, so TCMS trouble cannot slow pages that do not need it. Logs carry the endpoint name, the reason and the
 * status only: never the token, a URL with its query, or any part of a response body.
 *
 * TLS: the platform fetch with its default certificate validation. No custom dispatcher and no override of the certificate check or the
 * environment's TLS setting (a test scans for them).
 */
import { readTcmsApiConfig, type TcmsApiConfig } from "./config";
import type { TcmsApiFailure, TcmsFeatureTree, TcmsHealth, TcmsRegressionRun, TcmsTestCase, TcmsTestPlan, TcmsTestRun, TcmsTestRunDetail } from "./types";

export type { TcmsApiFailure } from "./types";

export type TcmsApiResult<T> =
  | { ok: true; status: number; data: T; /** The response's own `meta` object when it has one (te-tcms's paginated lists: page, pageSize, total, totalPages). Absent otherwise. */ meta?: Record<string, unknown> }
  | { ok: false; reason: TcmsApiFailure; status?: number; retryAfterSeconds?: number };

type Query = Readonly<Record<string, string | number | boolean | undefined>>;
/** What `data` must be, so a changed or wrong response is `bad_response` here rather than a surprise in a caller. */
type Expect = "health" | "array" | "object";
type EndpointDef = { path: string; auth: boolean; query: readonly string[]; expect: Expect };

/**
 * The only paths this client can reach. Each is a GET handler in te-tcms whose body was read and found to perform no write
 * (origin/main 9a6767e). Deliberately absent: users and user search (personal data), settings/* (integration configuration), test-documents
 * (document bodies), mcp/*, chat-api/*, confluence/*, openapi, and every POST, PUT, PATCH and DELETE.
 */
export const ENDPOINTS = {
  health: { path: "/api/health", auth: false, query: [], expect: "health" },
  features: { path: "/api/features", auth: true, query: [], expect: "object" },
  testPlans: { path: "/api/test-plans", auth: true, query: ["featureId", "status"], expect: "array" },
  testPlan: { path: "/api/test-plans/:id", auth: true, query: [], expect: "object" },
  testPlanCases: { path: "/api/test-plans/:id/cases", auth: true, query: [], expect: "array" },
  // PAGINATED in te-tcms (default 25 per page, max 100; the response carries meta.total / meta.totalPages). Callers that need every run must page.
  testRuns: { path: "/api/test-runs", auth: true, query: ["status", "page", "pageSize"], expect: "array" },
  testRun: { path: "/api/test-runs/:id", auth: true, query: [], expect: "object" },
  testCases: { path: "/api/test-cases", auth: true, query: ["featureId", "featureIds", "priority", "isRegression", "q"], expect: "array" },
  testCase: { path: "/api/test-cases/:id", auth: true, query: [], expect: "object" },
  regressionRuns: { path: "/api/reports/regression-runs", auth: true, query: ["appName", "version", "executor", "platform", "squad", "year"], expect: "array" },
} as const satisfies Record<string, EndpointDef>;
export type TcmsEndpoint = keyof typeof ENDPOINTS;

export const MAX_RETRIES = 2;
export const RETRY_BASE_DELAY_MS = 500;
/** A Retry-After longer than this is not slept on: the call returns rate_limited with the value so the caller decides. */
export const MAX_RETRY_WAIT_MS = 10_000;
export const MAX_RESPONSE_BYTES = 25 * 1024 * 1024;
const COOLDOWN_MS = 15_000;
const REJECTED_COOLDOWN_MS = 60_000;
const MAX_QUERY_VALUE = 100;
/** te-tcms serves from a 3-connection database pool and returns whole tables: never put more than this many requests on it at once. */
export const MAX_CONCURRENT = 3;

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export type TcmsClientOptions = {
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxResponseBytes?: number;
};

/** The request URL for an endpoint, built only from the table above and validated parameters. Throws on a programming error. */
export function buildTcmsUrl(baseUrl: string, endpoint: TcmsEndpoint, args: { id?: number; query?: Query } = {}): string {
  const def: EndpointDef = ENDPOINTS[endpoint];
  if (!def) throw new Error("TCMS request rejected: unknown endpoint");
  let path = def.path;
  if (path.includes(":id")) {
    const id = args.id;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) throw new Error("TCMS request rejected: id must be a positive integer");
    path = path.replace(":id", String(id));
  } else if (args.id !== undefined) throw new Error("TCMS request rejected: this endpoint takes no id");

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(args.query ?? {})) {
    if (value === undefined) continue;
    if (!def.query.includes(key)) throw new Error("TCMS request rejected: that query parameter is not allowed here");
    const s = String(value);
    if (s.length > MAX_QUERY_VALUE || /[\u0000-\u001f\u007f]/.test(s)) throw new Error("TCMS request rejected: invalid query value");
    params.set(key, s);
  }

  const base = new URL(baseUrl);
  const url = new URL(base.origin + base.pathname.replace(/\/$/, "") + path);
  const qs = params.toString();
  if (qs) url.search = qs;
  // Belt and braces: whatever happened above, the request goes to the configured origin, under its prefix, on an /api/ path.
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname.replace(/\/$/, "") + "/api/")) {
    throw new Error("TCMS request rejected: URL left the configured base");
  }
  return url.toString();
}

async function readCapped(res: Response, cap: number): Promise<string | null> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) return null;
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

const isTimeout = (e: unknown) => (e as { name?: string } | null)?.name === "TimeoutError" || (e as { name?: string } | null)?.name === "AbortError";

export class TcmsApiClient {
  private readonly f: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly cap: number;
  private coolUntil = 0;
  private coolReason: TcmsApiFailure = "unavailable";
  private active = 0;
  private waiting: (() => void)[] = [];

  constructor(
    private readonly config: TcmsApiConfig,
    options: TcmsClientOptions = {},
  ) {
    this.f = options.fetch ?? ((u, i) => fetch(u, i));
    this.sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = options.now ?? Date.now;
    this.cap = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  }

  /** The one operation: a GET of an allowlisted endpoint. There is deliberately no method parameter and no other verb. */
  async get<T>(endpoint: TcmsEndpoint, args: { id?: number; query?: Query } = {}): Promise<TcmsApiResult<T>> {
    const url = buildTcmsUrl(this.config.baseUrl, endpoint, args); // programming errors throw; runtime problems below never do
    if (this.now() < this.coolUntil) return { ok: false, reason: this.coolReason };
    await this.acquire();
    try {
      return await this.run<T>(endpoint, url);
    } finally {
      this.release();
    }
  }

  private async acquire(): Promise<void> {
    if (this.active < MAX_CONCURRENT) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve)); // the slot is handed over by release(), already counted
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.active--;
  }

  private async run<T>(endpoint: TcmsEndpoint, url: string): Promise<TcmsApiResult<T>> {
    const def: EndpointDef = ENDPOINTS[endpoint];
    const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "performance-tcms-client" };
    if (def.auth) headers.Authorization = `Bearer ${this.config.token}`;

    let last: TcmsApiResult<T> = { ok: false, reason: "error" };
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      // A call that waited in the queue, or a retry, must not go on hammering a service another call has just found down or rejecting us.
      if (this.now() < this.coolUntil) return { ok: false, reason: this.coolReason };

      let res: Response;
      try {
        res = await this.f(url, { method: "GET", headers, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(this.config.timeoutMs) });
      } catch (e) {
        // A timeout has already cost the whole wait, so it is not retried (a retry would triple the delay a page sees). A refused or reset
        // connection fails fast and is.
        if (isTimeout(e)) return this.fail(endpoint, { ok: false, reason: "timeout" });
        last = { ok: false, reason: "unavailable" };
        if (attempt < MAX_RETRIES) {
          await this.sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
          continue;
        }
        return this.fail(endpoint, last);
      }

      // Release the connection on every path that does not read the body.
      const discard = () => void res.body?.cancel().catch(() => {});
      const refuse = (r: Extract<TcmsApiResult<T>, { ok: false }>, cooldownMs?: number): TcmsApiResult<T> => {
        discard();
        return this.fail<T>(endpoint, r, cooldownMs);
      };

      // Node reports the real 3xx; a browser-style runtime reports an opaque redirect with status 0. Neither is followed.
      if ((res.status >= 300 && res.status < 400) || res.type === "opaqueredirect") return refuse({ ok: false, reason: "redirected", status: res.status || undefined });
      if (res.status === 401) return refuse({ ok: false, reason: "unauthorized", status: 401 }, REJECTED_COOLDOWN_MS);
      if (res.status === 403) return refuse({ ok: false, reason: "forbidden", status: 403 });
      if (res.status === 404) return refuse({ ok: false, reason: "not_found", status: 404 });

      if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
        // Number(null) is 0: an absent header must mean "no instruction", not "retry at once". Seconds only; an HTTP-date falls back to backoff.
        const header = res.headers.get("retry-after");
        const retryAfter = header !== null && /^\d+$/.test(header.trim()) ? Number(header) : NaN;
        const waitMs = Number.isFinite(retryAfter) ? retryAfter * 1000 : RETRY_BASE_DELAY_MS * 2 ** attempt;
        last = res.status === 429 ? { ok: false, reason: "rate_limited", status: 429, ...(Number.isFinite(retryAfter) ? { retryAfterSeconds: retryAfter } : {}) } : { ok: false, reason: "unavailable", status: res.status };
        discard();
        if (attempt < MAX_RETRIES && waitMs <= MAX_RETRY_WAIT_MS) {
          await this.sleep(waitMs);
          continue;
        }
        return this.fail(endpoint, last);
      }

      if (res.status < 200 || res.status > 299) return refuse({ ok: false, reason: res.status >= 500 ? "unavailable" : "error", status: res.status });

      const type = res.headers.get("content-type") ?? "";
      if (!type.toLowerCase().includes("application/json")) return refuse({ ok: false, reason: "bad_response", status: res.status });
      let text: string | null;
      try {
        text = await readCapped(res, this.cap);
      } catch (e) {
        return refuse({ ok: false, reason: isTimeout(e) ? "timeout" : "unavailable", status: res.status });
      }
      if (text === null) return refuse({ ok: false, reason: "too_large", status: res.status });
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        return refuse({ ok: false, reason: "bad_response", status: res.status });
      }
      const bad = (): TcmsApiResult<T> => refuse({ ok: false, reason: "bad_response", status: res.status });
      if (typeof body !== "object" || body === null) return bad();
      if (def.expect === "health") return (body as { status?: unknown }).status === "ok" ? { ok: true, status: res.status, data: body as T } : bad();
      if (!("data" in body)) return bad();
      const data = (body as { data: unknown }).data;
      if (def.expect === "array" ? !Array.isArray(data) : typeof data !== "object" || data === null || Array.isArray(data)) return bad();
      const meta = (body as { meta?: unknown }).meta;
      return { ok: true, status: res.status, data: data as T, ...(typeof meta === "object" && meta !== null && !Array.isArray(meta) ? { meta: meta as Record<string, unknown> } : {}) };
    }
    return this.fail(endpoint, last);
  }

  private fail<T>(endpoint: TcmsEndpoint, result: Extract<TcmsApiResult<T>, { ok: false }>, cooldownMs = COOLDOWN_MS): TcmsApiResult<T> {
    // Endpoint NAME, reason, status. Never the URL (its query can hold search text), the token, or a body.
    console.warn(`[tcms-api] ${endpoint} failed: ${result.reason}${result.status ? ` (${result.status})` : ""}`);
    if (result.reason === "unavailable" || result.reason === "timeout" || result.reason === "unauthorized") {
      this.coolUntil = this.now() + cooldownMs;
      this.coolReason = result.reason;
    }
    return result;
  }
}

// ── process-wide instance, built from the environment ───────────────────────────────────────────────────────────────────────

let shared: { client: TcmsApiClient | null; failure?: "disabled" | "misconfigured" } | undefined;

/** Forget the cached instance so the next call re-reads the environment. For tests and for a config change at run time. */
export function resetTcmsApiClient(): void {
  shared = undefined;
}

function resolve() {
  if (shared) return shared;
  const cfg = readTcmsApiConfig();
  if (cfg.state === "ready") shared = { client: new TcmsApiClient(cfg.config) };
  else if (cfg.state === "disabled") shared = { client: null, failure: "disabled" };
  else {
    console.warn(`[tcms-api] invalid configuration: ${cfg.problems.join("; ")}`); // variable names only
    shared = { client: null, failure: "misconfigured" };
  }
  return shared;
}

export function isTcmsApiConfigured(): boolean {
  return readTcmsApiConfig().state !== "disabled";
}

async function call<T>(endpoint: TcmsEndpoint, args?: { id?: number; query?: Query }): Promise<TcmsApiResult<T>> {
  const s = resolve();
  if (!s.client) return { ok: false, reason: s.failure ?? "disabled" };
  return s.client.get<T>(endpoint, args);
}

/** The reusable entry points. Each is a GET of one allowlisted endpoint; none can write. */
export const tcmsApi = {
  /** Reachability only: te-tcms answers this without a token, so it does not prove the token works. Use `features` for that. */
  health: () => call<TcmsHealth>("health"),
  features: () => call<TcmsFeatureTree>("features"),
  testPlans: (query?: { featureId?: number; status?: "draft" | "active" | "completed" | "archived" }) => call<TcmsTestPlan[]>("testPlans", { query }),
  testPlan: (id: number) => call<TcmsTestPlan & Record<string, unknown>>("testPlan", { id }),
  testPlanCases: (id: number) => call<TcmsTestCase[]>("testPlanCases", { id }),
  testRuns: (query?: { status?: "pending" | "in_progress" | "paused" | "completed" | "aborted"; page?: number; pageSize?: 10 | 25 | 50 | 100 }) => call<TcmsTestRun[]>("testRuns", { query }),
  testRun: (id: number) => call<TcmsTestRunDetail>("testRun", { id }),
  testCases: (query?: { featureId?: number; featureIds?: string; priority?: "critical" | "high" | "medium" | "low"; isRegression?: 0 | 1; q?: string }) => call<TcmsTestCase[]>("testCases", { query }),
  testCase: (id: number) => call<TcmsTestCase & Record<string, unknown>>("testCase", { id }),
  regressionRuns: (query?: { appName?: string; version?: string; executor?: string; platform?: string; squad?: string; year?: string }) => call<TcmsRegressionRun[]>("regressionRuns", { query }),
};
