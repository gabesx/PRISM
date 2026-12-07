import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as client from "openid-client";
import { MockOidcProvider, startMockProvider, type ClaimOverrides, type Signing } from "@/test/mockOidcProvider";
import { OidcFailure, buildAuthorizationRequest, completeAuthorization, type OidcFailureCode } from "./protocol";
import type { GoogleProviderConfig } from "./googleConfig";

// The protocol layer against an isolated provider with controlled keys. No database, no application state.
let provider: MockOidcProvider;
let config: client.Configuration;
const redirectUri = "http://localhost:3000/api/auth/google/callback";
const cfg = (over: Partial<GoogleProviderConfig> = {}): GoogleProviderConfig => ({ clientId: provider.clientId, clientSecret: provider.clientSecret, allowedDomains: [], redirectUri, ...over });

beforeAll(async () => {
  provider = await startMockProvider();
  config = await client.discovery(new URL(provider.url), provider.clientId, provider.clientSecret, client.ClientSecretPost(provider.clientSecret), { execute: [client.allowInsecureRequests] });
});
afterAll(() => provider.stop());

/** One complete round trip with the client's own values; `tamper` lets a test change what the callback brings back. */
async function roundTrip(
  opts: { claims?: ClaimOverrides; signing?: Signing; domains?: string[]; tamper?: (p: { code: string; state: string; nonce: string; codeVerifier: string }) => Partial<{ code: string; state: string; nonce: string; codeVerifier: string }> } = {}
) {
  const state = client.randomState();
  const nonce = client.randomNonce();
  const codeVerifier = client.randomPKCECodeVerifier();
  const authUrl = await buildAuthorizationRequest(config, { redirectUri, state, nonce, codeVerifier, prompt: "select_account" });
  const back = provider.authorize(authUrl, opts.claims, opts.signing);
  const base = { code: back.searchParams.get("code")!, state: back.searchParams.get("state")!, nonce, codeVerifier };
  const used = { ...base, ...(opts.tamper?.(base) ?? {}) };
  return completeAuthorization(config, { cfg: cfg({ allowedDomains: opts.domains ?? [] }), ...used, iss: back.searchParams.get("iss"), expectedState: state });
}

const expectFailure = async (p: Promise<unknown>, ...codes: OidcFailureCode[]) => {
  const error = await p.then(
    () => null,
    (e) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(OidcFailure);
  expect(codes).toContain((error as OidcFailure).code);
  expect((error as OidcFailure).message).toBe((error as OidcFailure).code); // nothing the provider said travels with it
  return error as OidcFailure;
};

describe("the authorization request", () => {
  it("is a code + PKCE (S256) request with fresh state and nonce, and the configured redirect URI", async () => {
    const state = client.randomState();
    const nonce = client.randomNonce();
    const verifier = client.randomPKCECodeVerifier();
    const url = await buildAuthorizationRequest(config, { redirectUri, state, nonce, codeVerifier: verifier, prompt: "select_account" });
    const q = url.searchParams;
    expect(url.origin + url.pathname).toBe(`${provider.url}/authorize`);
    expect(Object.fromEntries(q)).toMatchObject({ response_type: "code", client_id: provider.clientId, redirect_uri: redirectUri, scope: "openid email profile", state, nonce, code_challenge_method: "S256", prompt: "select_account" });
    expect(q.get("code_challenge")).toBe(await client.calculatePKCECodeChallenge(verifier));
    expect(q.get("code_challenge")).not.toContain(verifier); // the verifier itself never goes to the browser's URL
    expect(url.href).not.toContain(provider.clientSecret);
  });

  it("state, nonce and verifier are unpredictable: 200 draws never repeat and are long enough", () => {
    for (const make of [client.randomState, client.randomNonce, client.randomPKCECodeVerifier]) {
      const seen = new Set(Array.from({ length: 200 }, () => make()));
      expect(seen.size).toBe(200);
      expect([...seen][0].length).toBeGreaterThanOrEqual(43);
    }
  });
});

describe("a valid authorization-code exchange", () => {
  it("returns the verified identity: stable subject, lower-cased email, hosted domain", async () => {
    const id = await roundTrip();
    expect(id).toMatchObject({ subject: "110169484474386276334", email: "ana@example.com", emailVerified: true, hostedDomain: "example.com", name: "Ana Example" });
    expect(Object.isFrozen(id)).toBe(true);
  });

  it("sent the PKCE verifier and authenticated the client at the token endpoint", async () => {
    provider.tokenRequests.length = 0;
    await roundTrip();
    expect(provider.tokenRequests).toEqual([{ grantType: "authorization_code", hasVerifier: true, clientAuth: "post" }]);
  });

  it("the subject is the identity, not the email: the same account with a changed address is the same subject", async () => {
    const a = await roundTrip({ claims: { email: "ana@example.com" } });
    const b = await roundTrip({ claims: { email: "ana.renamed@example.com" } });
    expect(a.subject).toBe(b.subject);
    expect(a.email).not.toBe(b.email);
  });
});

describe("PKCE, state and nonce", () => {
  it("a wrong code verifier is refused by the token endpoint", async () => {
    await expectFailure(roundTrip({ tamper: () => ({ codeVerifier: client.randomPKCECodeVerifier() }) }), "token_exchange_failed");
  });
  it("a callback whose state is not the one expected is refused before anything is exchanged", async () => {
    provider.tokenRequests.length = 0;
    await expectFailure(roundTrip({ tamper: () => ({ state: client.randomState() }) }), "id_token_invalid");
    expect(provider.tokenRequests).toHaveLength(0);
  });
  it("an ID token carrying a different nonce is refused", async () => {
    await expectFailure(roundTrip({ claims: { nonce: client.randomNonce() } }), "id_token_invalid");
  });
  it("an ID token with no nonce at all is refused", async () => {
    await expectFailure(roundTrip({ claims: { nonce: undefined } }), "id_token_invalid");
  });
  // Google says in its discovery document that it sends `iss` on the redirect back (RFC 9207). The library then requires it, so a
  // callback that drops it fails every real sign-in; one that carries a different issuer is a mix-up attack and must fail too.
  it("the redirect back carries the issuer, and a round trip with it succeeds", async () => {
    expect(config.serverMetadata().authorization_response_iss_parameter_supported).toBe(true);
    const state = client.randomState(), nonce = client.randomNonce(), codeVerifier = client.randomPKCECodeVerifier();
    const back = provider.authorize(await buildAuthorizationRequest(config, { redirectUri, state, nonce, codeVerifier, prompt: "select_account" }));
    expect(back.searchParams.get("iss")).toBe(provider.issuer);
    await expect(completeAuthorization(config, { cfg: cfg(), code: back.searchParams.get("code")!, state, nonce, codeVerifier, iss: back.searchParams.get("iss") })).resolves.toMatchObject({ email: expect.any(String) });
  });
  it("a callback that leaves the issuer out is refused (this is what failed against real Google)", async () => {
    const state = client.randomState(), nonce = client.randomNonce(), codeVerifier = client.randomPKCECodeVerifier();
    const back = provider.authorize(await buildAuthorizationRequest(config, { redirectUri, state, nonce, codeVerifier, prompt: "select_account" }));
    await expectFailure(completeAuthorization(config, { cfg: cfg(), code: back.searchParams.get("code")!, state, nonce, codeVerifier, iss: null }), "id_token_invalid");
  });
  it("a redirect that names a different issuer is refused before the code is exchanged", async () => {
    const before = provider.tokenRequests.length;
    const state = client.randomState(), nonce = client.randomNonce(), codeVerifier = client.randomPKCECodeVerifier();
    const back = provider.authorize(await buildAuthorizationRequest(config, { redirectUri, state, nonce, codeVerifier, prompt: "select_account" }));
    await expectFailure(completeAuthorization(config, { cfg: cfg(), code: back.searchParams.get("code")!, state, nonce, codeVerifier, iss: "https://evil.example" }), "id_token_invalid");
    expect(provider.tokenRequests.length).toBe(before);
  });
  it("an authorization code can be exchanged once; a second exchange of the same code is refused by the provider", async () => {
    const state = client.randomState(), nonce = client.randomNonce(), codeVerifier = client.randomPKCECodeVerifier();
    const back = provider.authorize(await buildAuthorizationRequest(config, { redirectUri, state, nonce, codeVerifier, prompt: "select_account" }));
    const input = { cfg: cfg(), code: back.searchParams.get("code")!, state, nonce, codeVerifier, iss: back.searchParams.get("iss") };
    await completeAuthorization(config, input);
    await expectFailure(completeAuthorization(config, input), "token_exchange_failed");
  });
});

describe("issuer, audience, expiry", () => {
  it.each([
    ["a different issuer", { iss: "https://evil.example" }],
    ["no issuer", { iss: undefined }],
    ["a different audience", { aud: "someone-elses-client.apps.googleusercontent.com" }],
    ["no audience", { aud: undefined }],
    ["an audience list that does not include this client", { aud: ["a", "b"] }],
  ])("%s is refused", async (_n, claims) => {
    await expectFailure(roundTrip({ claims: claims as ClaimOverrides }), "id_token_invalid");
  });

  it("an expired token is refused, and so is one with no expiry", async () => {
    const past = Math.floor(Date.now() / 1000) - 3600;
    await expectFailure(roundTrip({ claims: { iat: past - 60, exp: past } }), "id_token_invalid");
    await expectFailure(roundTrip({ claims: { exp: undefined } }), "id_token_invalid");
  });

  it("a token issued in the future is refused (beyond the 60-second tolerance)", async () => {
    const future = Math.floor(Date.now() / 1000) + 3600;
    await expectFailure(roundTrip({ claims: { iat: future, exp: future + 3600 } }), "id_token_invalid", "signature_invalid");
  });

  it("several audiences without azp naming this client, or an azp naming another, are refused", async () => {
    await expectFailure(roundTrip({ claims: { aud: [provider.clientId, "other"] } }), "id_token_invalid");
    await expectFailure(roundTrip({ claims: { azp: "other-client" } }), "id_token_invalid");
    expect((await roundTrip({ claims: { aud: [provider.clientId, "other"], azp: provider.clientId } })).subject).toBeTruthy();
  });
});

describe("the ID token's signature (checked here, not left to the library)", () => {
  it("a token with perfectly valid claims signed by a key the provider does not publish, under a published key id, is refused", async () => {
    await expectFailure(roundTrip({ signing: "unpublished-same-kid" }), "signature_invalid");
  });
  it("signed under a key id the provider does not publish is refused", async () => {
    await expectFailure(roundTrip({ signing: "unpublished-other-kid" }), "signature_invalid");
  });
  it("an HMAC-signed token (algorithm confusion, using the public key as the secret) is refused", async () => {
    await expectFailure(roundTrip({ signing: "hs256" }), "id_token_invalid", "signature_invalid");
  });
  it("an unsigned token (alg none) is refused", async () => {
    await expectFailure(roundTrip({ signing: "none" }), "id_token_invalid", "signature_invalid");
  });
  it("a token whose payload was edited after signing is refused", async () => {
    const state = client.randomState(), nonce = client.randomNonce(), codeVerifier = client.randomPKCECodeVerifier();
    const authUrl = await buildAuthorizationRequest(config, { redirectUri, state, nonce, codeVerifier, prompt: "select_account" });
    const original = provider.authorize(authUrl);
    const tokens = await client.authorizationCodeGrant(config, new URL(`${redirectUri}?code=${original.searchParams.get("code")}&state=${state}&iss=${encodeURIComponent(provider.issuer)}`), { pkceCodeVerifier: codeVerifier, expectedState: state, expectedNonce: nonce, idTokenExpected: true });
    const [h, p, s] = tokens.id_token!.split(".");
    const edited = JSON.parse(Buffer.from(p, "base64url").toString());
    edited.email = "admin@example.com";
    const forged = [h, Buffer.from(JSON.stringify(edited)).toString("base64url"), s].join(".");
    const { verifyIdToken } = await import("./protocol");
    const { createRemoteJWKSet } = await import("jose");
    await expectFailure(verifyIdToken(forged, { issuer: provider.issuer, clientId: provider.clientId, getKey: createRemoteJWKSet(new URL(`${provider.url}/jwks`)), allowedDomains: [] }), "signature_invalid");
  });
});

describe("email and subject", () => {
  it.each([
    ["email_verified false", { email_verified: false }, "email_unverified"],
    ["email_verified missing", { email_verified: undefined }, "email_unverified"],
    ["email_verified as the string 'true'", { email_verified: "true" }, "email_unverified"],
    ["email_verified as 1", { email_verified: 1 }, "email_unverified"],
    ["email missing", { email: undefined }, "email_missing"],
    ["email not an address", { email: "not-an-email" }, "email_missing"],
    ["email not a string", { email: 42 }, "email_missing"],
    ["subject empty", { sub: "" }, "subject_missing"],
    ["subject absurdly long", { sub: "1".repeat(300) }, "subject_missing"],
  ] as const)("%s is refused", async (_n, claims, code) => {
    await expectFailure(roundTrip({ claims: claims as ClaimOverrides }), code);
  });

  it.each([
    ["subject missing", { sub: undefined }],
    ["subject not a string", { sub: 12345 }],
  ])("%s is refused (by the library first, or by our own check)", async (_n, claims) => {
    await expectFailure(roundTrip({ claims: claims as ClaimOverrides }), "id_token_invalid", "subject_missing");
  });
});

describe("the hosted-domain (hd) policy", () => {
  it("no domain restriction: any verified account passes, with or without hd", async () => {
    expect((await roundTrip({ domains: [], claims: { hd: undefined, email: "someone@gmail.com" } })).hostedDomain).toBeNull();
  });
  it("with a restriction, an allowed hd AND an allowed email domain pass (case-insensitively)", async () => {
    expect((await roundTrip({ domains: ["example.com"], claims: { hd: "Example.COM", email: "Ana@EXAMPLE.com" } })).hostedDomain).toBe("example.com");
  });
  it("with a restriction, a missing hd is refused even when the email is at an allowed domain (a consumer account can hold such an address)", async () => {
    await expectFailure(roundTrip({ domains: ["example.com"], claims: { hd: undefined, email: "ana@example.com" } }), "hosted_domain_missing");
    await expectFailure(roundTrip({ domains: ["example.com"], claims: { hd: "", email: "ana@example.com" } }), "hosted_domain_missing");
    await expectFailure(roundTrip({ domains: ["example.com"], claims: { hd: 42, email: "ana@example.com" } }), "hosted_domain_missing");
  });
  it("with a restriction, an hd that is not allowed is refused even when the email looks right", async () => {
    await expectFailure(roundTrip({ domains: ["example.com"], claims: { hd: "attacker.test", email: "ana@example.com" } }), "domain_not_allowed");
  });
  it("with a restriction, an allowed hd with an email at a different domain is refused", async () => {
    await expectFailure(roundTrip({ domains: ["example.com"], claims: { hd: "example.com", email: "ana@gmail.com" } }), "domain_not_allowed");
  });
  it("a look-alike domain is not an allowed domain (no suffix or substring matching)", async () => {
    for (const hd of ["notexample.com", "example.com.evil.test", "sub.example.com", "example.co"]) {
      await expectFailure(roundTrip({ domains: ["example.com"], claims: { hd, email: `ana@${hd}` } }), "domain_not_allowed");
    }
  });
  it("several allowed domains: either matches, but hd and email must each be in the list", async () => {
    expect((await roundTrip({ domains: ["example.com", "example.org"], claims: { hd: "example.org", email: "ana@example.org" } })).email).toBe("ana@example.org");
  });
});

describe("our own checks on a verified token, tested directly (so they do not depend on the library having looked first)", () => {
  const verify = async (claims: ClaimOverrides, extra: { allowedDomains?: string[]; allowedEmails?: string[]; signing?: Signing; invitedEmail?: (email: string) => Promise<boolean> } = {}) => {
    const { verifyIdToken } = await import("./protocol");
    const { createRemoteJWKSet } = await import("jose");
    return verifyIdToken(await provider.mintIdToken(claims, extra.signing), { issuer: provider.issuer, clientId: provider.clientId, getKey: createRemoteJWKSet(new URL(`${provider.url}/jwks`)), allowedDomains: extra.allowedDomains ?? [], ...(extra.allowedEmails ? { allowedEmails: extra.allowedEmails } : {}), ...(extra.invitedEmail ? { invitedEmail: extra.invitedEmail } : {}) });
  };

  describe("invited address outside the allowed domains", () => {
    const domains = ["example.com"];
    const invited = async (e: string) => e === "hgfrans@gmail.com";
    it("passes without hd when an account was invited at that address", async () =>
      expect((await verify({ email: "hgfrans@gmail.com", hd: undefined }, { allowedDomains: domains, invitedEmail: invited })).email).toBe("hgfrans@gmail.com"));
    it("is still refused when nobody invited that address", async () =>
      expectFailure(verify({ email: "other@gmail.com", hd: undefined }, { allowedDomains: domains, invitedEmail: invited }), "hosted_domain_missing"));
    it("never relaxes an address at an allowed domain (hd still required)", async () =>
      expectFailure(verify({ email: "ana@example.com", hd: undefined }, { allowedDomains: domains, invitedEmail: async () => true }), "hosted_domain_missing"));
  });

  describe("allowed accounts outside the allowed domains", () => {
    const domains = ["example.com"];
    it("passes a listed address without hd", async () =>
      expect((await verify({ email: "Contractor@Gmail.com", hd: undefined }, { allowedDomains: domains, allowedEmails: ["contractor@gmail.com"] })).email).toBe("contractor@gmail.com"));
    it("still refuses an address that is not listed (even one at the same provider)", async () =>
      expectFailure(verify({ email: "other@gmail.com", hd: undefined }, { allowedDomains: domains, allowedEmails: ["contractor@gmail.com"] }), "hosted_domain_missing"));
    it("never relaxes an address at an allowed domain (hd still required)", async () =>
      expectFailure(verify({ email: "ana@example.com", hd: undefined }, { allowedDomains: domains, allowedEmails: ["ana@example.com"] }), "hosted_domain_missing"));
  });

  it("accepts a well-formed token", async () => expect((await verify({})).subject).toBe("110169484474386276334"));

  it.each([
    ["no sub", { sub: undefined }, "subject_missing"],
    ["a numeric sub", { sub: 12345 }, "subject_missing"],
    ["no iat", { iat: undefined }, "id_token_invalid"],
    ["no exp", { exp: undefined }, "id_token_invalid"],
    ["iat an hour in the future", { iat: Math.floor(Date.now() / 1000) + 3600, exp: Math.floor(Date.now() / 1000) + 7200 }, "id_token_invalid"],
    ["a lifetime of three days", { exp: Math.floor(Date.now() / 1000) + 3 * 86400 }, "id_token_invalid"],
  ] as const)("refuses %s", async (_n, claims, code) => {
    await expectFailure(verify(claims as ClaimOverrides), code);
  });

  it("tolerates a little clock skew (iat 30 seconds ahead) but not a lot", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await verify({ iat: now + 30, exp: now + 3630 })).subject).toBeTruthy();
    await expectFailure(verify({ iat: now + 120, exp: now + 3720 }), "id_token_invalid");
  });

  it("verifies the signature before it believes any claim: a forged token with perfect claims is refused", async () => {
    await expectFailure(verify({}, { signing: "unpublished-same-kid" }), "signature_invalid");
  });
});

describe("a provider that misbehaves or is down", () => {
  it("a token endpoint error is a failure with a code, never a hang or a leak", async () => {
    provider.tokenEndpointStatus = 500;
    try {
      await expectFailure(roundTrip(), "token_exchange_failed", "id_token_invalid");
    } finally {
      provider.tokenEndpointStatus = null;
    }
  });
  it("a bad client secret is refused by the provider", async () => {
    const state = client.randomState(), nonce = client.randomNonce(), codeVerifier = client.randomPKCECodeVerifier();
    const back = provider.authorize(await buildAuthorizationRequest(config, { redirectUri, state, nonce, codeVerifier, prompt: "select_account" }));
    const wrong = await client.discovery(new URL(provider.url), provider.clientId, "GOCSPX-the-wrong-secret-123456", client.ClientSecretPost("GOCSPX-the-wrong-secret-123456"), { execute: [client.allowInsecureRequests] });
    await expectFailure(completeAuthorization(wrong, { cfg: cfg(), code: back.searchParams.get("code")!, state, nonce, codeVerifier }), "token_exchange_failed", "id_token_invalid");
  });
  it("a provider that is not there at all is 'unreachable'", async () => {
    const dead = await startMockProvider();
    const deadConfig = await client.discovery(new URL(dead.url), dead.clientId, dead.clientSecret, client.ClientSecretPost(dead.clientSecret), { execute: [client.allowInsecureRequests] });
    const state = client.randomState(), nonce = client.randomNonce(), codeVerifier = client.randomPKCECodeVerifier();
    const back = dead.authorize(await buildAuthorizationRequest(deadConfig, { redirectUri, state, nonce, codeVerifier, prompt: "select_account" }));
    await dead.stop();
    await expectFailure(completeAuthorization(deadConfig, { cfg: cfg({ clientId: dead.clientId, clientSecret: dead.clientSecret }), code: back.searchParams.get("code")!, iss: back.searchParams.get("iss"), state, nonce, codeVerifier }), "provider_unreachable");
  });
});

describe("what a failure carries", () => {
  it("only its code: no token, code, state, verifier or secret is in the error", async () => {
    const error = await roundTrip({ claims: { email_verified: false } }).then(() => null, (e) => e as OidcFailure);
    const text = JSON.stringify({ name: error!.name, message: error!.message, code: error!.code, stack: error!.stack?.split("\n")[0] });
    for (const secret of [provider.clientSecret, "eyJ", "code=", "state="]) expect(text).not.toContain(secret);
  });
});
