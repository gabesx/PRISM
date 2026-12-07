// How a failed GitHub call is classified. Rate limiting is its own kind: it says "later", while unauthorized / forbidden / not_found are
// definitive answers that a retry cannot change. Messages never carry the response body or any credential.

export type GithubFailureKind =
  | "rate_limited" // 429, or a 403 carrying Retry-After / x-ratelimit-remaining: 0. Say "later"; not an authorization verdict.
  | "unauthorized" // 401: the App JWT or token was refused
  | "forbidden" // 403 without a rate-limit signal: the installation lacks the permission, or access was removed
  | "not_found" // 404: the installation or repository is gone, or hidden from this App
  | "server" // 5xx
  | "network" // no usable HTTP answer (timeout, DNS, reset)
  | "rejected"; // any other 4xx

export class PrismGithubError extends Error {
  constructor(
    readonly kind: GithubFailureKind,
    readonly status: number | null,
    /** Seconds GitHub asked us to wait, when it said so. */
    readonly retryAfterSeconds: number | null = null
  ) {
    super(`GitHub call failed: ${kind}${status ? ` (${status})` : ""}`);
    this.name = "PrismGithubError";
  }
  /** A person has to act before trying again helps. */
  get definitive() {
    return this.kind === "unauthorized" || this.kind === "forbidden" || this.kind === "not_found" || this.kind === "rejected";
  }
}

export function classifyFailure(status: number, headers: { get(name: string): string | null }): PrismGithubError {
  const retryAfter = headers.get("retry-after");
  const ra = retryAfter !== null && retryAfter !== "" && Number.isFinite(Number(retryAfter)) ? Math.max(0, Number(retryAfter)) : null;
  if (status === 429 || (status === 403 && (ra !== null || headers.get("x-ratelimit-remaining") === "0"))) return new PrismGithubError("rate_limited", status, ra);
  if (status === 401) return new PrismGithubError("unauthorized", status);
  if (status === 403) return new PrismGithubError("forbidden", status);
  if (status === 404) return new PrismGithubError("not_found", status);
  if (status >= 500 && status <= 599) return new PrismGithubError("server", status);
  return new PrismGithubError("rejected", status);
}

/** A short, stable code safe to store and show (`installations.last_error_code`). */
export function errorCode(e: unknown): string {
  if (e instanceof PrismGithubError) return e.kind;
  if (e instanceof Error && e.name === "AbortError") return "network";
  return "error";
}
