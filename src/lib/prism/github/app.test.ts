import { createPrivateKey } from "node:crypto";
import { decodeJwt, decodeProtectedHeader, jwtVerify } from "jose";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismAppCredentials } from "../config";
import { PKCS1_PEM, PUBLIC_KEY } from "../testKeys";
import { clearTokenCache, createAppJwt, forgetInstallationToken, installationToken } from "./app";
import { classifyFailure, PrismGithubError } from "./errors";

const creds: PrismAppCredentials = { appId: "424242", privateKey: createPrivateKey(PKCS1_PEM) };
const NOW = Date.parse("2026-11-07T10:00:00Z");
const ok = (token: string, expiresAt: string) => new Response(JSON.stringify({ token, expires_at: expiresAt }), { status: 201 });

beforeEach(() => clearTokenCache());

describe("createAppJwt", () => {
  it("is RS256, issued 60 s in the past, valid 9 minutes, issued by the App id, and verifies with the public key", async () => {
    const jwt = await createAppJwt(creds, NOW);
    expect(decodeProtectedHeader(jwt).alg).toBe("RS256");
    const claims = decodeJwt(jwt);
    expect(claims.iss).toBe("424242");
    expect(claims.iat).toBe(NOW / 1000 - 60);
    expect(claims.exp).toBe(NOW / 1000 + 540);
    expect((claims.exp as number) - (claims.iat as number)).toBeLessThanOrEqual(600); // GitHub's maximum
    await expect(jwtVerify(jwt, PUBLIC_KEY, { currentDate: new Date(NOW) })).resolves.toBeTruthy();
  });
});

describe("installationToken", () => {
  it("asks the fixed GitHub host for a token down-scoped to metadata:read, authenticated with the App JWT", async () => {
    const f = vi.fn(async () => ok("ghs_token_1", "2026-11-07T11:00:00Z"));
    const token = await installationToken("1001", { creds, fetch: f, now: () => NOW });
    expect(token).toBe("ghs_token_1");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/app/installations/1001/access_tokens");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ permissions: { metadata: "read" } });
    expect(String((init.headers as Record<string, string>).Authorization)).toMatch(/^Bearer eyJ/);
  });
  it("caches the token per installation until shortly before it expires, then mints a new one", async () => {
    const f = vi.fn(async () => ok(`t${f.mock.calls.length}`, "2026-11-07T11:00:00Z"));
    expect(await installationToken("1001", { creds, fetch: f, now: () => NOW })).toBe("t1");
    expect(await installationToken("1001", { creds, fetch: f, now: () => NOW + 30 * 60_000 })).toBe("t1");
    expect(f).toHaveBeenCalledTimes(1);
    expect(await installationToken("1001", { creds, fetch: f, now: () => NOW + 56 * 60_000 })).toBe("t2"); // inside the 5-minute safety margin
    expect(await installationToken("2002", { creds, fetch: f, now: () => NOW })).toBe("t3"); // another installation is its own entry
  });
  it("refuses an installation id that is not a plain number, before any request is made (nothing user-shaped reaches a URL)", async () => {
    const f = vi.fn();
    for (const id of ["../../x", "12 34", "", "1e3", "-5", "0", "1?x=y"]) {
      await expect(installationToken(id, { creds, fetch: f as never, now: () => NOW })).rejects.toBeInstanceOf(PrismGithubError);
    }
    expect(f).not.toHaveBeenCalled();
  });
  it("classifies failures without echoing the response, and never caches a failure", async () => {
    const f = vi.fn(async () => new Response('{"message":"secret-detail ghp_leak"}', { status: 403, headers: {} }));
    const err = await installationToken("1001", { creds, fetch: f, now: () => NOW }).catch((e) => e);
    expect(err).toBeInstanceOf(PrismGithubError);
    expect(err.kind).toBe("forbidden");
    expect(String(err.message) + JSON.stringify(err)).not.toMatch(/secret-detail|ghp_leak/);
    await installationToken("1001", { creds, fetch: f, now: () => NOW }).catch(() => undefined);
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("maps a network failure and a malformed success body to errors, not to a token", async () => {
    const net = await installationToken("1", { creds, fetch: (async () => { throw new TypeError("fetch failed"); }) as never, now: () => NOW }).catch((e) => e);
    expect(net.kind).toBe("network");
    const bad = await installationToken("1", { creds, fetch: (async () => new Response(JSON.stringify({ token: "", expires_at: "x" }), { status: 201 })) as never, now: () => NOW }).catch((e) => e);
    expect(bad).toBeInstanceOf(PrismGithubError);
  });
});

describe("classifyFailure: rate limiting is its own kind", () => {
  const h = (o: Record<string, string>) => ({ get: (k: string) => o[k.toLowerCase()] ?? null });
  it("429 and a 403 that carries a rate-limit signal are rate_limited (say later), a plain 403 is forbidden", () => {
    expect(classifyFailure(429, h({})).kind).toBe("rate_limited");
    expect(classifyFailure(403, h({ "retry-after": "30" })).kind).toBe("rate_limited");
    expect(classifyFailure(403, h({ "retry-after": "30" })).retryAfterSeconds).toBe(30);
    expect(classifyFailure(403, h({ "x-ratelimit-remaining": "0" })).kind).toBe("rate_limited");
    expect(classifyFailure(403, h({ "x-ratelimit-remaining": "42" })).kind).toBe("forbidden");
    expect(classifyFailure(403, h({})).kind).toBe("forbidden");
  });
  it("definitive answers are marked definitive; later-answers and server errors are not", () => {
    expect(classifyFailure(401, h({})).definitive).toBe(true);
    expect(classifyFailure(404, h({})).definitive).toBe(true);
    expect(classifyFailure(422, h({})).kind).toBe("rejected");
    expect(classifyFailure(429, h({})).definitive).toBe(false);
    expect(classifyFailure(502, h({})).kind).toBe("server");
    expect(classifyFailure(502, h({})).definitive).toBe(false);
  });
});

describe("installation token scopes", () => {
  it("scope A asks for metadata only; scope B asks for exactly the Phase B read permissions; neither asks for anything else", async () => {
    const bodies: unknown[] = [];
    const f = async (_u: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)).permissions);
      return ok("t", "2026-11-07T11:00:00Z");
    };
    await installationToken("1001", { creds, fetch: f as never, now: () => NOW }, "A");
    await installationToken("1001", { creds, fetch: f as never, now: () => NOW }, "B");
    expect(bodies).toEqual([{ metadata: "read" }, { metadata: "read", pull_requests: "read", checks: "read", statuses: "read" }]);
    for (const b of bodies) for (const level of Object.values(b as Record<string, string>)) expect(level).toBe("read");
  });
  it("another App id never gets the previous App's token, and forgetting an installation drops it for every scope and App (and only that installation)", async () => {
    let n = 0;
    const f = (async () => ok(`t${++n}`, "2026-11-07T11:00:00Z")) as never;
    const mint = (id: string, scope: "A" | "B", appId = "424242") => installationToken(id, { creds: { ...creds, appId }, fetch: f, now: () => NOW }, scope);
    expect(await mint("1001", "B")).toBe("t1");
    expect(await mint("1001", "B", "777")).toBe("t2");
    expect(await mint("10010", "B")).toBe("t3");
    forgetInstallationToken("1001");
    expect(await mint("1001", "B")).toBe("t4");
    expect(await mint("1001", "B", "777")).toBe("t5");
    expect(await mint("10010", "B")).toBe("t3");
  });
  it("caches the two scopes separately (a Phase A token is never served where Phase B reads are needed)", async () => {
    let n = 0;
    const f = async () => ok(`t${++n}`, "2026-11-07T11:00:00Z");
    expect(await installationToken("1001", { creds, fetch: f as never, now: () => NOW }, "A")).toBe("t1");
    expect(await installationToken("1001", { creds, fetch: f as never, now: () => NOW }, "B")).toBe("t2");
    expect(await installationToken("1001", { creds, fetch: f as never, now: () => NOW }, "A")).toBe("t1");
    expect(await installationToken("1001", { creds, fetch: f as never, now: () => NOW }, "B")).toBe("t2");
    expect(n).toBe(2);
  });
});

