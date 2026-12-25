export type GithubCreds = { apiUrl: string; org: string; token: string };

// A GitHub request client for ingestion, composed next to src/lib/scm/github.ts (which stays untouched).
//
// Why a client of our own instead of calling github.ts's githubFetch/fetchWithRetry: those are not exported, are hard-wired to the global
// fetch and setTimeout (so tests cannot inject a fake network or clock), and sleep for however long GitHub asks. Ingestion needs (a) an
// injectable fetch/sleep/clock, (b) a request budget it can count against, and (c) the choice to PAUSE instead of sleeping when GitHub says
// to wait longer than a bound. The retry POLICY is deliberately the same as github.ts: same constants, retry on 429, 5xx, and a 403 that carries
// Retry-After or x-ratelimit-remaining: 0; a plain permission 403 is not retried; Retry-After beats x-ratelimit-reset beats jittered backoff.
// Credentials come from the caller (passed in). The token is only ever placed in the Authorization header; it is never
// logged, never put in an error message and never stored.

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const MAX_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8_000;
/** If GitHub asks us to wait longer than this, the run pauses (reason rate_limited) instead of sleeping. */
const DEFAULT_MAX_WAIT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 60_000;

export class RateLimitPause extends Error {
  constructor(readonly waitMs: number) {
    super(`GitHub rate limit: retry in ${Math.ceil(waitMs / 1000)}s`);
  }
}
export class BudgetExhausted extends Error {
  constructor() {
    super("Request budget exhausted");
  }
}
export class GithubHttpError extends Error {
  /** fatal = retrying later cannot help without a human (bad credentials, no access, repository gone). */
  constructor(readonly status: number, message: string) {
    super(message);
  }
  get fatal() {
    return this.status === 401 || this.status === 403 || this.status === 404;
  }
}

/** One entry of a GraphQL `errors` list, as far as PRISM reads it. */
export type GraphqlError = { type?: string; path?: (string | number)[] };

export type GithubClientOptions = {
  creds: GithubCreds;
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  maxWaitMs?: number;
  /** Maximum number of HTTP requests (every attempt, retries included) this client may send. */
  requestLimit?: number;
};

const isRateSignal = (res: Response) =>
  res.status === 429 || (res.status === 403 && (Boolean(res.headers.get("retry-after")) || res.headers.get("x-ratelimit-remaining") === "0"));
const isRetryable = (res: Response) => isRateSignal(res) || (res.status >= 500 && res.status <= 599);

export class GithubClient {
  /** HTTP requests sent so far (retries included). This is what the request budget counts. */
  requests = 0;
  readonly requestLimit: number;
  private readonly f: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly maxWaitMs: number;
  constructor(private readonly o: GithubClientOptions) {
    this.f = o.fetch ?? ((u, i) => fetch(u, i));
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = o.now ?? Date.now;
    this.random = o.random ?? Math.random;
    this.maxWaitMs = o.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    this.requestLimit = o.requestLimit ?? Number.POSITIVE_INFINITY;
  }

  get remaining() {
    return this.requestLimit - this.requests;
  }

  private backoff(attempt: number) {
    const cap = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** attempt);
    return cap / 2 + this.random() * (cap / 2);
  }
  private delayFor(res: Response, attempt: number) {
    const ra = res.headers.get("retry-after");
    const raS = ra ? Number(ra) : NaN;
    if (Number.isFinite(raS)) return Math.max(0, raS * 1000);
    const reset = res.headers.get("x-ratelimit-reset");
    const resetMs = reset ? Number(reset) * 1000 : NaN;
    if (Number.isFinite(resetMs)) return Math.max(0, resetMs - this.now());
    return this.backoff(attempt);
  }

  private async send(url: string, init: RequestInit): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      if (this.requests >= this.requestLimit) throw new BudgetExhausted();
      this.requests++;
      let res: Response;
      try {
        res = await this.f(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
      } catch (e) {
        if (attempt >= MAX_RETRIES) throw e;
        await this.sleep(this.backoff(attempt));
        continue;
      }
      if (!isRetryable(res)) return res;
      const delay = this.delayFor(res, attempt);
      if (isRateSignal(res) && (delay > this.maxWaitMs || attempt >= MAX_RETRIES)) throw new RateLimitPause(delay);
      if (attempt >= MAX_RETRIES) return res; // 5xx after every retry: the caller reports it
      await this.sleep(delay);
    }
  }

  private headers(extra: Record<string, string> = {}) {
    return { Authorization: `Bearer ${this.o.creds.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...extra };
  }

  /** GET a REST path (relative to the API url). Throws GithubHttpError for non-2xx. */
  async rest<T = unknown>(path: string): Promise<{ json: T; headers: Headers }> {
    const res = await this.send(`${this.o.creds.apiUrl}${path}`, { headers: this.headers() });
    if (!res.ok) throw new GithubHttpError(res.status, `GitHub ${res.status} on ${path.split("?")[0]}`);
    return { json: (await res.json()) as T, headers: res.headers };
  }

  /**
   * POST a GraphQL query. A RATE_LIMITED error becomes a pause; other errors without data throw. GitHub can also answer with data AND errors: the fields that
   * failed are null. Those errors are added to `errors`, so a caller for whom a null means something can tell "does not exist" from "could not be read".
   */
  async graphql<T = unknown>(query: string, variables: Record<string, unknown>, errors?: GraphqlError[]): Promise<T> {
    const endpoint = `${new URL(this.o.creds.apiUrl).origin}/graphql`;
    const res = await this.send(endpoint, { method: "POST", headers: this.headers({ "Content-Type": "application/json" }), body: JSON.stringify({ query, variables }) });
    if (!res.ok) throw new GithubHttpError(res.status, `GitHub ${res.status} on graphql`);
    const body = (await res.json()) as { data?: T; errors?: Array<GraphqlError & { message?: string }> };
    if (body.errors?.some((e) => e.type === "RATE_LIMITED")) throw new RateLimitPause(Math.min(this.maxWaitMs * 2, 3_600_000));
    if (!body.data) throw new GithubHttpError(body.errors?.some((e) => e.type === "NOT_FOUND") ? 404 : 502, `GitHub graphql error: ${String(body.errors?.[0]?.message ?? "no data").slice(0, 120)}`);
    if (errors && Array.isArray(body.errors)) errors.push(...body.errors);
    return body.data;
  }
}
