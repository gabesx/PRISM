import { createHash, randomBytes } from "node:crypto";
import { GITHUB_API_URL } from "../constants";
import type { UserAuthConfig } from "./credentials";
import { classifyFailure, PrismGithubError } from "../github/errors";

// GitHub App USER authorization (the "user-to-server" flow): a person authorizes the App, GitHub hands back a token that can do only what that
// person AND the App can both do. The authorize URL is built on the fixed github.com host; the token calls go to the fixed hosts below.

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const TIMEOUT_MS = 15_000;

export type UserTokens = { accessToken: string; refreshToken: string | null; accessExpiresAt: Date | null; refreshExpiresAt: Date | null };

export function newState(): string {
  return randomBytes(24).toString("base64url");
}
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizeUrl(cfg: UserAuthConfig, redirectUri: string, state: string, challenge: string): string {
  const p = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: "S256" });
  return `${AUTHORIZE_URL}?${p.toString()}`;
}

async function post(url: string, body: Record<string, string>, f: FetchLike): Promise<Response> {
  try {
    return await f(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new PrismGithubError("network", null);
  }
}

/** GitHub answers 200 with an `error` field for a bad code or refresh token, so the body decides, not the status. Nothing from it is echoed. */
function parseTokens(body: unknown, now: number): UserTokens {
  const b = body as Record<string, unknown> | null;
  if (!b || typeof b.access_token !== "string" || b.access_token === "") throw new PrismGithubError("unauthorized", 200);
  const secs = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? new Date(now + v * 1000) : null);
  return {
    accessToken: b.access_token,
    refreshToken: typeof b.refresh_token === "string" && b.refresh_token !== "" ? b.refresh_token : null,
    accessExpiresAt: secs(b.expires_in),
    refreshExpiresAt: secs(b.refresh_token_expires_in),
  };
}

export async function exchangeCode(cfg: UserAuthConfig, code: string, redirectUri: string, verifier: string, f: FetchLike = fetch, now = Date.now()): Promise<UserTokens> {
  const res = await post(TOKEN_URL, { client_id: cfg.clientId, client_secret: cfg.clientSecret, code, redirect_uri: redirectUri, code_verifier: verifier }, f);
  if (!res.ok) throw classifyFailure(res.status, res.headers);
  return parseTokens(await res.json().catch(() => null), now);
}

export async function refreshTokens(cfg: UserAuthConfig, refreshToken: string, f: FetchLike = fetch, now = Date.now()): Promise<UserTokens> {
  const res = await post(TOKEN_URL, { client_id: cfg.clientId, client_secret: cfg.clientSecret, grant_type: "refresh_token", refresh_token: refreshToken }, f);
  if (!res.ok) throw classifyFailure(res.status, res.headers);
  return parseTokens(await res.json().catch(() => null), now);
}

/** Who the token belongs to: the stable numeric GitHub user id, and the login (display only). */
export async function fetchGithubUser(token: string, f: FetchLike = fetch): Promise<{ id: bigint; login: string }> {
  let res: Response;
  try {
    res = await f(`${GITHUB_API_URL}/user`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new PrismGithubError("network", null);
  }
  if (!res.ok) throw classifyFailure(res.status, res.headers);
  const j = (await res.json().catch(() => null)) as { id?: unknown; login?: unknown } | null;
  if (!j || typeof j.id !== "number" || !Number.isSafeInteger(j.id) || j.id <= 0 || typeof j.login !== "string" || j.login === "" || j.login.length > 100) throw new PrismGithubError("rejected", 200);
  return { id: BigInt(j.id), login: j.login };
}

/** Best effort: ask GitHub to revoke the person's token when they disconnect. Never throws (the local row is deleted either way). */
export async function revokeToken(cfg: UserAuthConfig, token: string, f: FetchLike = fetch): Promise<boolean> {
  try {
    const basic = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64");
    const res = await f(`${GITHUB_API_URL}/applications/${encodeURIComponent(cfg.clientId)}/token`, {
      method: "DELETE",
      headers: { Authorization: `Basic ${basic}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
      body: JSON.stringify({ access_token: token }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return res.status === 204;
  } catch {
    return false;
  }
}
