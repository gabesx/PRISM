import { describe, expect, it, vi } from "vitest";
import { PrismGithubError } from "../github/errors";
import { authorizeUrl, exchangeCode, fetchGithubUser, newState, pkcePair, refreshTokens, revokeToken } from "./userAuth";
import { readOauthCookie, safeNext } from "./oauthCookie";

const cfg = { clientId: "Iv1.abcdef123456", clientSecret: "s3cret-value" };
const NOW = Date.parse("2026-11-27T10:00:00Z");
const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });

describe("authorization request", () => {
  it("goes to github.com with PKCE S256 and a state, and asks for no `scope` (a GitHub App's permissions are its own)", () => {
    const { verifier, challenge } = pkcePair();
    const u = new URL(authorizeUrl(cfg, "https://app.example/cb", "STATE1", challenge));
    expect(u.origin + u.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({ client_id: cfg.clientId, redirect_uri: "https://app.example/cb", state: "STATE1", code_challenge: challenge, code_challenge_method: "S256" });
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(newState()).not.toBe(newState());
  });
});

describe("token exchange", () => {
  it("sends the PKCE verifier and reads access/refresh tokens with their expiries", async () => {
    const f = vi.fn(async () => ok({ access_token: "ghu_a", expires_in: 28800, refresh_token: "ghr_r", refresh_token_expires_in: 15811200 }));
    const t = await exchangeCode(cfg, "CODE", "https://app.example/cb", "VERIFIER", f as never, NOW);
    expect(t).toEqual({ accessToken: "ghu_a", refreshToken: "ghr_r", accessExpiresAt: new Date(NOW + 28800_000), refreshExpiresAt: new Date(NOW + 15811200_000) });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://github.com/login/oauth/access_token");
    expect(JSON.parse(init.body as string)).toMatchObject({ code: "CODE", code_verifier: "VERIFIER", client_id: cfg.clientId });
  });
  it("tokens that never expire (expiry switched off on the App) have no dates", async () => {
    const t = await exchangeCode(cfg, "C", "u", "v", (async () => ok({ access_token: "ghu_a" })) as never, NOW);
    expect(t).toMatchObject({ refreshToken: null, accessExpiresAt: null, refreshExpiresAt: null });
  });
  it("GitHub's 200-with-error answer (bad or reused code, bad refresh token) is a refusal, and its text is never carried", async () => {
    const e = await exchangeCode(cfg, "C", "u", "v", (async () => ok({ error: "bad_verification_code", error_description: "ghp_LEAKED details" })) as never).catch((x) => x);
    expect(e).toBeInstanceOf(PrismGithubError);
    expect(e.kind).toBe("unauthorized");
    expect(JSON.stringify(e) + e.message).not.toMatch(/LEAKED/);
    const r = await refreshTokens(cfg, "ghr_old", (async () => ok({ error: "bad_refresh_token" })) as never).catch((x) => x);
    expect(r.kind).toBe("unauthorized");
  });
  it("a refresh sends the refresh_token grant", async () => {
    const f = vi.fn(async () => ok({ access_token: "ghu_new", expires_in: 28800, refresh_token: "ghr_new", refresh_token_expires_in: 100 }));
    await refreshTokens(cfg, "ghr_old", f as never, NOW);
    expect(JSON.parse(((f.mock.calls[0] as unknown as [string, RequestInit])[1].body) as string)).toMatchObject({ grant_type: "refresh_token", refresh_token: "ghr_old" });
  });
  it("a network failure is a network error (not a refusal)", async () => {
    expect((await refreshTokens(cfg, "r", (async () => { throw new TypeError("fetch failed"); }) as never).catch((e) => e)).kind).toBe("network");
  });
});

describe("who the token belongs to", () => {
  it("is the stable numeric GitHub user id (never the email)", async () => {
    expect(await fetchGithubUser("ghu_a", (async () => ok({ id: 583231, login: "octocat", email: "someone@example.com" })) as never)).toEqual({ id: BigInt(583231), login: "octocat" });
    for (const body of [{ login: "x" }, { id: "5", login: "x" }, { id: -1, login: "x" }, { id: 1, login: "" }]) {
      expect((await fetchGithubUser("t", (async () => ok(body)) as never).catch((e) => e)).kind).toBe("rejected");
    }
    expect((await fetchGithubUser("t", (async () => new Response("{}", { status: 401 })) as never).catch((e) => e)).kind).toBe("unauthorized");
  });
});

describe("revoking", () => {
  it("asks GitHub to delete the token with the App's own credentials, and never throws", async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await revokeToken(cfg, "ghu_a", f as never)).toBe(true);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`https://api.github.com/applications/${cfg.clientId}/token`);
    expect(init.method).toBe("DELETE");
    expect(String((init.headers as Record<string, string>).Authorization)).toMatch(/^Basic /);
    expect(await revokeToken(cfg, "t", (async () => { throw new Error("down"); }) as never)).toBe(false);
  });
});

describe("the state cookie and the return address", () => {
  it("lands only on My account > Integrations or a GitHub Docs page of ours", () => {
    expect(safeNext("/prism/docs/42/docs/guide.md")).toBe("/prism/docs/42/docs/guide.md");
    expect(safeNext("/settings/account?tab=integrations")).toBe("/settings/account?tab=integrations");
    for (const bad of ["https://evil.example", "//evil.example", "/prism", "/prism/docs/../../settings", "/prism/docs//x", "/settings/account?tab=integrations&x=1", "/settings/account", "javascript:alert(1)", null, ""]) expect(safeNext(bad as never), String(bad)).toBe("/settings/account?tab=integrations");
  });
  it("a tampered or malformed cookie reads as nothing", () => {
    const good = Buffer.from(JSON.stringify({ s: "a", v: "b", u: 1, n: "/prism/docs" })).toString("base64url");
    expect(readOauthCookie(good)).toEqual({ s: "a", v: "b", u: 1, n: "/prism/docs" });
    for (const bad of [undefined, "", "not-base64!!", Buffer.from("{}").toString("base64url"), Buffer.from(JSON.stringify({ s: 1, v: "b", u: 1, n: "x" })).toString("base64url")]) expect(readOauthCookie(bad)).toBeNull();
  });
});
