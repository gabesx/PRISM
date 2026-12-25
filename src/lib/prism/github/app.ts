import { SignJWT } from "jose";
import type { PrismAppCredentials } from "../config";
import { GITHUB_API_URL, GITHUB_ID, PHASE_A_TOKEN_PERMISSIONS, PHASE_B_TOKEN_PERMISSIONS, type PermissionSetName } from "../constants";
import { classifyFailure, PrismGithubError } from "./errors";

// Server-side GitHub App authentication. The App JWT and the installation tokens live only in this process's memory: never in the database, a
// response, a log line or an error message. The host is the fixed GITHUB_API_URL.

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
const REQUEST_TIMEOUT_MS = 20_000;
/** A cached installation token is replaced this long before GitHub says it expires. */
const TOKEN_SAFETY_MS = 5 * 60_000;

/** RS256 App JWT: issued 60 s in the past (clock skew), valid 9 minutes (GitHub allows 10). */
export async function createAppJwt(creds: PrismAppCredentials, nowMs: number = Date.now()): Promise<string> {
  const now = Math.floor(nowMs / 1000);
  return new SignJWT({}).setProtectedHeader({ alg: "RS256" }).setIssuer(creds.appId).setIssuedAt(now - 60).setExpirationTime(now + 9 * 60).sign(creds.privateKey);
}

type CachedToken = { token: string; expiresAtMs: number };
const tokenCache = new Map<string, CachedToken>();
/** Test hook: forget every cached token. */
export function clearTokenCache(): void {
  tokenCache.clear();
}

export type TokenDeps = { creds: PrismAppCredentials; fetch?: FetchLike; now?: () => number };

/**
 * A short-lived installation token down-scoped to a READ-ONLY approved set, whatever the installation itself holds: scope "A" = metadata: read,
 * scope "B" = also pull requests, checks and commit statuses: read. Even a bug here cannot write. Cached in memory per installation until shortly before expiry. The installation id is validated as a decimal number
 * before it is placed in a URL.
 */
export async function installationToken(installationGithubId: string | bigint, deps: TokenDeps, scope: PermissionSetName = "A"): Promise<string> {
  const id = String(installationGithubId);
  const key = `${id}:${scope}:${deps.creds.appId}`; // another App (its id changed in Settings) never gets this one's token
  const permissions = scope === "B" ? PHASE_B_TOKEN_PERMISSIONS : PHASE_A_TOKEN_PERMISSIONS;
  if (!GITHUB_ID.test(id)) throw new PrismGithubError("rejected", null);
  const now = (deps.now ?? Date.now)();
  const hit = tokenCache.get(key);
  if (hit && hit.expiresAtMs - TOKEN_SAFETY_MS > now) return hit.token;

  const jwt = await createAppJwt(deps.creds, now);
  const f = deps.fetch ?? ((u, i) => fetch(u, i));
  let res: Response;
  try {
    res = await f(`${GITHUB_API_URL}/app/installations/${id}/access_tokens`, {
      method: "POST",
      headers: { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
      body: JSON.stringify({ permissions }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new PrismGithubError("network", null);
  }
  if (res.status !== 201) throw classifyFailure(res.status, res.headers);
  const body = (await res.json().catch(() => null)) as { token?: unknown; expires_at?: unknown } | null;
  const expires = typeof body?.expires_at === "string" ? Date.parse(body.expires_at) : NaN;
  if (!body || typeof body.token !== "string" || body.token === "" || !Number.isFinite(expires)) throw new PrismGithubError("rejected", res.status);
  tokenCache.set(key, { token: body.token, expiresAtMs: expires });
  return body.token;
}

/** Drop a cached token (after GitHub refused it). */
export function forgetInstallationToken(installationGithubId: string | bigint): void {
  for (const key of [...tokenCache.keys()]) if (key.startsWith(`${String(installationGithubId)}:`)) tokenCache.delete(key);
}
