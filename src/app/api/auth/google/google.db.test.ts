import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { MockOidcProvider, ClaimOverrides, Signing } from "@/test/mockOidcProvider";

// The real Google start/callback/configuration routes, real login, real tables on PostgreSQL 17, against an isolated mock OpenID
// provider with controlled keys. Throwaway database only. Only the cookie jar (next/headers) and the discovery module's choice
// of provider are replaced: the protocol, flow store, verification state and routes are the real code.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the Google OIDC database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}
process.env.SESSION_SECRET = "google-db-test-secret-not-used-anywhere-else-0123456789";
process.env.SETTINGS_ENCRYPTION_KEY = "google-db-test-encryption-key-0123456789";
process.env.APP_PUBLIC_URL = "http://localhost:3000";
process.env.TRUSTED_PROXY_HOPS = "1";

const holder = vi.hoisted(() => ({ provider: null as null | { url: string } }));
const store = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (store.has(name) ? { name, value: store.get(name)! } : undefined),
    set: (name: string, value: string) => void store.set(name, value),
    delete: (name: string) => void store.delete(name),
  }),
}));
// The ONE seam: where discovery goes. In production it is Google's fixed issuer; here it is the local mock provider.
vi.mock("@/lib/oidc/discovery", async () => {
  const client = await import("openid-client");
  return {
    getProviderConfiguration: async (cfg: { clientId: string; clientSecret: string }) =>
      client.discovery(new URL(holder.provider!.url), cfg.clientId, cfg.clientSecret, client.ClientSecretPost(cfg.clientSecret), { execute: [client.allowInsecureRequests] }),
    forgetProviderConfigurations: () => {},
  };
});

const { prisma } = await import("@/lib/db");
const auth = await import("@/lib/auth");
const { startMockProvider } = await import("@/test/mockOidcProvider");
const login = await import("@/app/api/auth/login/route");
const startRoute = await import("./start/route");
const callbackRoute = await import("./callback/route");
const configRoute = await import("@/app/api/settings/auth/google/route");
const publicConfig = await import("@/app/api/public/login-config/route");
const { getGoogleProviderState } = await import("@/lib/oidc/googleConfig");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { decryptSecret } = await import("@/lib/secretBox");
const { effectiveGoogleEnabled, readAuthConfig } = await import("@/lib/config/authConfig");

const tag = randomBytes(3).toString("hex");
const PASSWORD = "correct horse battery";
let provider: MockOidcProvider;
let adminA: { id: number; email: string };
let adminB: { id: number; email: string };
let manager: { id: number; email: string };
const cookies: Record<string, string> = {};
const made: number[] = [];
const leaks: string[] = []; // every secret-ish value that must never show up in logs, URLs, audit rows or API responses
let consoleSpy: ReturnType<typeof vi.spyOn>[];
let ipn = 0;

const ip = () => `198.51.${(ipn = (ipn + 1) % 200)}.${(ipn * 3) % 250}`;
const req = (path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", "x-forwarded-for": ip(), ...(init.cookie ? { cookie: init.cookie } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });

async function mkUser(name: string, role: string) {
  const u = await prisma.user.create({ data: { name, email: `${name}-${tag}@example.test`, passwordHash: await auth.hashPassword(PASSWORD), role } });
  made.push(u.id);
  return u;
}
async function signIn(who: { email: string }, key: string) {
  store.clear();
  const res = await login.POST(req("/api/auth/login", { method: "POST", body: { email: who.email, password: PASSWORD } }));
  expect(res.status, `sign in ${key}`).toBe(200);
  cookies[key] = store.get("session")!;
}
const as = (key: string) => void store.set("session", cookies[key]);
const signOut = () => void store.delete("session");

const put = (body: unknown) => configRoute.PUT(req("/api/settings/auth/google", { method: "PUT", body }));
const start = (body: unknown = { intent: "test" }) => startRoute.POST(req("/api/auth/google/start", { method: "POST", body }));
const callback = (u: URL, binder?: string) => callbackRoute.GET(req(`${u.pathname}${u.search}`, { cookie: binder ? `oidc_flow=${binder}` : undefined }));
const where = (res: Response) => {
  const l = new URL(res.headers.get("location")!);
  return `${l.pathname}${l.search}`;
};

const CLIENT_ID = () => provider.clientId;
const configure = async (extra: Record<string, unknown> = {}) => {
  as("A");
  const res = await put({ clientId: CLIENT_ID(), clientSecret: provider.clientSecret, allowedDomains: ["example.com"], confirmed: true, ...extra });
  expect(res.status).toBe(200);
};

/** A started flow: the browser's authorization URL, its binder cookie, and the callback URL once the user consents. */
async function begin(claims: ClaimOverrides = {}, signing: Signing = "published") {
  const res = await start();
  expect(res.status).toBe(200);
  const body = await res.json();
  const binder = res.cookies.get("oidc_flow")!.value;
  const authUrl = new URL(body.url);
  const back = provider.authorize(authUrl, claims, signing);
  leaks.push(binder, authUrl.searchParams.get("state")!, back.searchParams.get("code")!);
  return { authUrl, binder, back, res };
}

beforeAll(async () => {
  provider = await startMockProvider();
  holder.provider = provider;
  leaks.push(provider.clientSecret);
  adminA = await mkUser("ga-admin-a", "admin");
  adminB = await mkUser("ga-admin-b", "admin");
  manager = await mkUser("ga-manager", "manager");
  await signIn(adminA, "A");
  await signIn(adminB, "B");
  await signIn(manager, "M");
  consoleSpy = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
});
afterAll(async () => {
  await provider.stop();
  await prisma.oidcFlow.deleteMany();
  await prisma.setting.deleteMany({ where: { key: { startsWith: "auth.google" } } });
  await prisma.setting.deleteMany({ where: { key: "auth.allowed_domains" } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ userId: { in: made } }, { action: { startsWith: "auth." } }] } });
  await prisma.user.deleteMany({ where: { id: { in: made } } });
  await prisma.authThrottle.deleteMany();
  await prisma.$disconnect();
});
beforeEach(async () => {
  await prisma.authThrottle.deleteMany();
  await prisma.oidcFlow.deleteMany();
  await prisma.auditLog.deleteMany({ where: { action: { in: ["auth.provider_configured", "auth.provider_verified", "auth.provider_verification_reset", "auth.sso_failed"] } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: "auth.google" } } });
  await prisma.setting.deleteMany({ where: { key: "auth.allowed_domains" } });
  invalidateSettingsSnapshot();
  process.env.APP_PUBLIC_URL = "http://localhost:3000";
  provider.tokenRequests.length = 0;
  provider.tokenEndpointStatus = null;
});
afterEach(() => {
  as("A");
});

describe("provider configuration (administrator only, secret write-only)", () => {
  it("only an administrator can read or change it; a manager and a signed-out caller get 403", async () => {
    for (const who of ["M", null]) {
      if (who) as(who);
      else signOut();
      expect((await configRoute.GET()).status).toBe(403);
      expect((await put({ clientId: CLIENT_ID(), confirmed: true })).status).toBe(403);
    }
    expect(await prisma.setting.count({ where: { key: { startsWith: "auth.google" } } })).toBe(0);
  });

  it("a change needs explicit confirmation and is rejected without it", async () => {
    as("A");
    const res = await put({ clientId: CLIENT_ID(), clientSecret: provider.clientSecret });
    expect(res.status).toBe(403);
    expect(await prisma.setting.count({ where: { key: { startsWith: "auth.google" } } })).toBe(0);
  });

  it("saves, stores the secret only encrypted, and never returns it", async () => {
    await configure();
    const row = await prisma.setting.findUniqueOrThrow({ where: { key: "auth.google.client_secret" } });
    expect(JSON.parse(row.value)).toMatch(/^enc:v1:/);
    expect(row.value).not.toContain(provider.clientSecret);
    expect(decryptSecret(JSON.parse(row.value))).toBe(provider.clientSecret);
    const get = await (await configRoute.GET()).json();
    expect(get.provider).toMatchObject({ state: "configured", clientId: CLIENT_ID(), secretSaved: true, allowedDomains: ["example.com"], redirectUri: "http://localhost:3000/api/auth/google/callback" });
    expect(JSON.stringify(get)).not.toContain(provider.clientSecret);
    const echoed = await (await put({ clientId: CLIENT_ID(), clientSecret: `${provider.clientSecret}-new`, confirmed: true })).text();
    expect(echoed).not.toContain(provider.clientSecret);
  });

  it("validates input and writes nothing on error", async () => {
    as("A");
    for (const body of [{ clientId: "nope" }, { clientSecret: "short" }, { allowedDomains: ["*.example.com"] }, { clientId: 42 }]) {
      const res = await put({ ...body, confirmed: true });
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
    expect(await prisma.setting.count({ where: { key: { startsWith: "auth.google" } } })).toBe(0);
  });

  it("warns clearly when no domain restriction is set", async () => {
    as("A");
    await put({ clientId: CLIENT_ID(), clientSecret: provider.clientSecret, confirmed: true });
    const { provider: p } = await (await configRoute.GET()).json();
    expect(p.warnings.join(" ")).toMatch(/No allowed domains/);
  });

  it("audits the change without the secret, and the generic settings API cannot reach any of it", async () => {
    await configure();
    const events = await prisma.auditLog.findMany({ where: { action: "auth.provider_configured" } });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(provider.clientSecret);
    expect(JSON.parse(events[0].details!)).toMatchObject({ client_secret_changed: true });
    const { readableSettingKeys } = await import("@/app/api/settings/config/route");
    for (const key of ["auth.google.client_id", "auth.google.client_secret", "auth.allowed_domains", "auth.google.verified_at"]) expect(readableSettingKeys(true)).not.toContain(key);
  });
});

describe("starting a flow", () => {
  it("the test intent is for administrators only, an unknown intent is refused, and the provider must be configured", async () => {
    await configure();
    as("M");
    expect((await start()).status).toBe(403);
    signOut();
    expect((await start()).status).toBe(401);
    as("A");
    for (const intent of ["admin", "", 7, undefined]) {
      expect((await start({ intent })).status, String(intent)).toBe(400);
    }
    expect(await prisma.oidcFlow.count()).toBe(0);
    await prisma.setting.deleteMany({ where: { key: "auth.google.client_secret" } });
    invalidateSettingsSnapshot();
    const res = await start();
    expect(res.status).toBe(409);
    expect((await res.json()).missing).toEqual(["client_secret"]);
  });

  it("returns a correct code+PKCE authorization URL, persists a hashed single-use flow bound to this admin and session, and sets a locked-down binder cookie", async () => {
    await configure();
    const { authUrl, binder, res } = await begin();
    const q = authUrl.searchParams;
    expect(Object.fromEntries(q)).toMatchObject({ response_type: "code", client_id: CLIENT_ID(), redirect_uri: "http://localhost:3000/api/auth/google/callback", scope: "openid email profile", code_challenge_method: "S256" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    const flow = await prisma.oidcFlow.findFirstOrThrow();
    expect(flow).toMatchObject({ intent: "test", userId: adminA.id, nextPath: "/settings", consumedAt: null });
    expect(flow.sessionId).toBe(await (async () => { as("A"); return auth.getSessionId(); })());
    expect(flow.stateHash).not.toBe(q.get("state"));
    const cookie = res.cookies.get("oidc_flow")!;
    expect(cookie).toMatchObject({ value: binder, httpOnly: true, sameSite: "lax", path: "/api/auth/google", maxAge: 600 });
    expect(JSON.stringify(flow)).not.toContain(binder);
  });

  it("the post-authentication destination is chosen by the server: a hostile 'next' is reduced to a safe path", async () => {
    await configure();
    for (const [next, expected] of [["https://evil.example/x", "/settings"], ["/performance", "/settings"], ["/api/settings/users", "/settings"], ["/settings/branding", "/settings/branding"]] as const) {
      await prisma.oidcFlow.deleteMany();
      const res = await start({ intent: "test", next });
      expect(res.status).toBe(200);
      expect((await prisma.oidcFlow.findFirstOrThrow()).nextPath, next).toBe(expected);
    }
  });

  it("is rate limited per administrator", async () => {
    await configure();
    const results = [];
    for (let i = 0; i < 22; i++) results.push((await start()).status);
    expect(results.filter((s) => s === 429).length).toBeGreaterThanOrEqual(1);
    expect(results.slice(0, 20).every((s) => s === 200)).toBe(true);
  });
});

describe("a valid round trip", () => {
  it("verifies the provider, and does NOTHING else: no session, no user, no link, no access", async () => {
    await configure();
    const sessionsBefore = await prisma.userSession.count();
    const usersBefore = await prisma.user.count();
    const { binder, back } = await begin();
    const res = await callback(back, binder);
    expect(res.status).toBe(303);
    expect(where(res)).toBe("/settings?google_test=ok");
    expect(provider.tokenRequests).toHaveLength(1);
    expect(await prisma.userSession.count()).toBe(sessionsBefore); // Google created no session
    expect(await prisma.user.count()).toBe(usersBefore); // and no user
    const s = await getGoogleProviderState();
    expect(s).toMatchObject({ state: "verified", verifiedBy: adminA.id });
    expect(await prisma.auditLog.count({ where: { action: "auth.provider_verified", userId: adminA.id } })).toBe(1);
  });

  it("the redirect is clean (no code, state or token), uncacheable, and clears the binder cookie", async () => {
    await configure();
    const { binder, back } = await begin();
    const res = await callback(back, binder);
    const location = res.headers.get("location")!;
    for (const secret of [back.searchParams.get("code")!, back.searchParams.get("state")!, binder, "eyJ"]) expect(location).not.toContain(secret);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.cookies.get("oidc_flow")).toMatchObject({ value: "", maxAge: 0, path: "/api/auth/google" });
  });

  it("the redirect goes to the CONFIGURED origin, whatever Host the request claims", async () => {
    await configure();
    const { binder, back } = await begin();
    const forged = new NextRequest(`http://attacker.example${back.pathname}${back.search}`, { headers: { cookie: `oidc_flow=${binder}`, host: "attacker.example", "x-forwarded-for": ip() } });
    const res = await callbackRoute.GET(forged);
    expect(new URL(res.headers.get("location")!).origin).toBe("http://localhost:3000");
  });

  it("the verified identity is not stored anywhere: no subject or email from Google reaches the database", async () => {
    await configure();
    const { binder, back } = await begin({ sub: "SUBJECT-MARKER-98765", email: "marker.person@example.com" });
    await callback(back, binder);
    const dump = JSON.stringify([await prisma.auditLog.findMany(), await prisma.setting.findMany(), await prisma.oidcFlow.findMany(), await prisma.user.findMany({ where: { id: { in: made } } })]);
    expect(dump).not.toContain("SUBJECT-MARKER-98765");
    expect(dump).not.toContain("marker.person@example.com");
  });
});

describe("refusals, each recorded as a reason code and nothing more", () => {
  const cases: Array<[string, ClaimOverrides, string, Signing?]> = [
    ["a different audience", { aud: "other.apps.googleusercontent.com" }, "id_token_invalid"],
    ["a different issuer", { iss: "https://evil.example" }, "id_token_invalid"],
    ["an expired token", { iat: Math.floor(Date.now() / 1000) - 7200, exp: Math.floor(Date.now() / 1000) - 3600 }, "id_token_invalid"],
    ["a different nonce", { nonce: "n".repeat(43) }, "id_token_invalid"],
    ["a forged signature (valid claims, key not published)", {}, "signature_invalid", "unpublished-same-kid"],
    ["an HMAC-signed token", {}, "id_token_invalid", "hs256"],
    ["email_verified false", { email_verified: false }, "email_unverified"],
    ["email_verified missing", { email_verified: undefined }, "email_unverified"],
    ["a missing hd (domain restriction set)", { hd: undefined }, "hosted_domain_missing"],
    ["a different hd", { hd: "attacker.test" }, "domain_not_allowed"],
    ["an email at another domain", { email: "ana@gmail.com" }, "domain_not_allowed"],
  ];

  it.each(cases)("%s", async (_n, claims, reason, signing) => {
    await configure(); // allowed domains: example.com
    const { binder, back } = await begin(claims, signing ?? "published");
    const res = await callback(back, binder);
    expect(where(res)).toBe(`/settings?google_test=failed&reason=${reason}`);
    const s = await getGoogleProviderState();
    expect(s).toMatchObject({ state: "failed", verifiedAt: null, lastFailure: { code: reason } });
    expect(await prisma.userSession.count({ where: { userId: { notIn: [adminA.id, adminB.id, manager.id] } } })).toBe(0);
    const event = await prisma.auditLog.findFirstOrThrow({ where: { action: "auth.sso_failed" }, orderBy: { id: "desc" } });
    expect(JSON.parse(event.details!)).toEqual({ intent: "test", reason });
  });

  it("an error returned by the provider (the user declined) is a failure with a code, and nothing is exchanged", async () => {
    await configure();
    const { binder, back } = await begin();
    const declined = new URL(back.href);
    declined.searchParams.delete("code");
    declined.searchParams.set("error", "access_denied");
    const res = await callback(declined, binder);
    expect(where(res)).toBe("/settings?google_test=failed&reason=provider_error");
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("a callback with no code and no error is a failure", async () => {
    await configure();
    const { binder, back } = await begin();
    const bare = new URL(back.href);
    bare.searchParams.delete("code");
    expect(where(await callback(bare, binder))).toBe("/settings?google_test=failed&reason=provider_error");
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("a token endpoint outage is a failure with a code", async () => {
    await configure();
    const { binder, back } = await begin();
    provider.tokenEndpointStatus = 500;
    expect(where(await callback(back, binder))).toMatch(/^\/settings\?google_test=failed&reason=(token_exchange_failed|id_token_invalid)$/);
  });

  it("a failure never clears a standing verification's configuration, but is shown as the latest result", async () => {
    await configure();
    const ok = await begin();
    await callback(ok.back, ok.binder);
    expect((await getGoogleProviderState()).state).toBe("verified");
    const bad = await begin({ email_verified: false });
    await callback(bad.back, bad.binder);
    expect((await getGoogleProviderState()).state).toBe("failed");
    const again = await begin();
    await callback(again.back, again.binder);
    expect((await getGoogleProviderState()).state).toBe("verified"); // a later success supersedes
  });
});

describe("replay, cross-browser and expired callbacks", () => {
  it("a replayed callback fails and reaches the provider only once in total", async () => {
    await configure();
    const { binder, back } = await begin();
    expect(where(await callback(back, binder))).toBe("/settings?google_test=ok");
    expect(where(await callback(back, binder))).toBe("/settings?google_test=failed&reason=flow_invalid");
    expect(provider.tokenRequests).toHaveLength(1);
  });

  it("a callback from another browser (no binder cookie, or someone else's) fails, never reaches the provider, and does not burn the real flow", async () => {
    await configure();
    const { binder, back } = await begin();
    for (const wrong of [undefined, randomBytes(32).toString("base64url"), "short", ""]) {
      expect(where(await callback(back, wrong)), String(wrong)).toBe("/settings?google_test=failed&reason=flow_invalid");
    }
    expect(provider.tokenRequests).toHaveLength(0);
    expect((await prisma.oidcFlow.findFirstOrThrow()).consumedAt).toBeNull();
    expect(where(await callback(back, binder))).toBe("/settings?google_test=ok"); // the real browser still finishes
  });

  it("a made-up state fails without touching the provider", async () => {
    await configure();
    const { binder, back } = await begin();
    const forged = new URL(back.href);
    forged.searchParams.set("state", randomBytes(32).toString("base64url"));
    expect(where(await callback(forged, binder))).toBe("/settings?google_test=failed&reason=flow_invalid");
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("an expired flow fails, and the provider is never called", async () => {
    await configure();
    const { binder, back } = await begin();
    await prisma.oidcFlow.updateMany({ data: { createdAt: new Date(Date.now() - 30 * 60_000), expiresAt: new Date(Date.now() - 20 * 60_000) } });
    expect(where(await callback(back, binder))).toBe("/settings?google_test=failed&reason=flow_invalid");
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("12 simultaneous callbacks for one flow: exactly one succeeds and the provider's token endpoint is called exactly once", async () => {
    await configure();
    const { binder, back } = await begin();
    const results = await Promise.all(Array.from({ length: 12 }, () => callback(back, binder)));
    const outcomes = results.map(where);
    expect(outcomes.filter((o) => o === "/settings?google_test=ok")).toHaveLength(1);
    expect(outcomes.filter((o) => o === "/settings?google_test=failed&reason=flow_invalid")).toHaveLength(11);
    expect(provider.tokenRequests).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { action: "auth.provider_verified" } })).toBe(1);
  });

  it("the callback is rate limited per address", async () => {
    await configure();
    const sameIp = "203.0.113.77";
    const hit = () => callbackRoute.GET(new NextRequest("http://localhost:3000/api/auth/google/callback?state=x", { headers: { "x-forwarded-for": sameIp } }));
    const out = [];
    for (let i = 0; i < 32; i++) out.push(where(await hit()));
    expect(out.filter((o) => o.endsWith("reason=rate_limited")).length).toBeGreaterThanOrEqual(1);
  });
});

describe("the flow belongs to one administrator's one session", () => {
  it("another administrator, or the same administrator in a new session, cannot complete it; the provider is not called", async () => {
    await configure();
    const { binder, back } = await begin();
    as("B");
    expect(where(await callback(back, binder))).toBe("/settings?google_test=failed&reason=session_mismatch");
    expect(provider.tokenRequests).toHaveLength(0);
    expect((await getGoogleProviderState()).state).toBe("configured");

    const second = await begin();
    await signIn(adminA, "A2"); // same person, a different session
    as("A2");
    expect(where(await callback(second.back, second.binder))).toBe("/settings?google_test=failed&reason=session_mismatch");
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("a signed-out browser cannot complete it", async () => {
    await configure();
    const { binder, back } = await begin();
    signOut();
    expect(where(await callback(back, binder))).toBe("/settings?google_test=failed&reason=session_mismatch");
    expect(provider.tokenRequests).toHaveLength(0);
  });

  it("an administrator whose permission was removed in the meantime cannot complete it", async () => {
    await configure();
    const { binder, back } = await begin();
    await prisma.user.update({ where: { id: adminA.id }, data: { role: "manager" } });
    try {
      expect(where(await callback(back, binder))).toMatch(/reason=session_mismatch$/);
    } finally {
      await prisma.user.update({ where: { id: adminA.id }, data: { role: "admin" } });
    }
    expect(provider.tokenRequests).toHaveLength(0);
  });
});

describe("a change to the provider configuration invalidates verification", () => {
  const verify = async () => {
    const f = await begin();
    expect(where(await callback(f.back, f.binder))).toBe("/settings?google_test=ok");
  };

  it("re-saving the same values keeps the verification", async () => {
    await configure();
    await verify();
    as("A");
    const res = await put({ clientId: CLIENT_ID(), allowedDomains: ["example.com"], confirmed: true });
    expect((await res.json()).verification_reset).toBe(false);
    expect((await getGoogleProviderState()).state).toBe("verified");
  });

  it.each([
    ["the allowed domains", { allowedDomains: ["example.com", "example.org"] }],
    ["the client secret", { clientSecret: "GOCSPX-a-brand-new-secret-0123456789" }],
    ["the client ID", { clientId: "9999999999-other.apps.googleusercontent.com" }],
  ])("changing %s clears it, at once and audited; the provider is no longer verified", async (_n, change) => {
    await configure();
    await verify();
    as("A");
    const res = await put({ ...change, confirmed: true });
    expect((await res.json()).verification_reset).toBe(true);
    const s = await getGoogleProviderState();
    expect(s.state).toBe("configured");
    expect(s.verifiedAt).toBeNull();
    expect(await prisma.setting.count({ where: { key: { in: ["auth.google.verified_at", "auth.google.verified_fingerprint", "auth.google.verified_by"] } } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "auth.provider_verification_reset" } })).toBe(1);
  });

  it("a flow started under the old configuration cannot complete under the new one", async () => {
    await configure();
    const { binder, back } = await begin();
    as("A");
    await put({ allowedDomains: ["example.com", "example.org"], confirmed: true });
    expect(where(await callback(back, binder))).toMatch(/reason=config_changed$/);
    expect(provider.tokenRequests).toHaveLength(0);
    expect((await getGoogleProviderState()).state).toBe("configured");
  });

  it("a change the code did not make (the public URL moved, a row edited by hand) is caught by the fingerprint", async () => {
    await configure();
    await verify();
    process.env.APP_PUBLIC_URL = "https://moved.example";
    expect(await getGoogleProviderState()).toMatchObject({ state: "stale", reason: "configuration_changed" });
    process.env.APP_PUBLIC_URL = "http://localhost:3000";
    expect((await getGoogleProviderState()).state).toBe("verified");
    await prisma.setting.update({ where: { key: "auth.allowed_domains" }, data: { value: JSON.stringify(["different.example"]) } });
    invalidateSettingsSnapshot();
    expect(await getGoogleProviderState()).toMatchObject({ state: "stale", reason: "configuration_changed" });
  });

  it("freshness: a verification older than 30 days is stale", async () => {
    await configure();
    await verify();
    await prisma.setting.update({ where: { key: "auth.google.verified_at" }, data: { value: JSON.stringify(new Date(Date.now() - 31 * 86_400_000).toISOString()) } });
    invalidateSettingsSnapshot();
    expect(await getGoogleProviderState()).toMatchObject({ state: "stale", reason: "verification_expired" });
  });

  it("verifying does not switch Google on: it is still off for everyone, and the public config says so", async () => {
    await configure();
    await verify();
    expect(effectiveGoogleEnabled(await readAuthConfig())).toBe(false); // verified, but never enabled
    const pub = await (await publicConfig.GET(req("/api/public/login-config"))).json();
    expect(pub.config.methods.google).toBe(false);
    expect(JSON.stringify(pub)).not.toMatch(/googleusercontent|client_id|verified/i);
  });
});

describe("existing password sign-in is unchanged", () => {
  it("still works, still creates a session, and is unaffected by any of the above", async () => {
    await configure();
    await verifyWorks();
    store.clear();
    const res = await login.POST(req("/api/auth/login", { method: "POST", body: { email: manager.email, password: PASSWORD } }));
    expect(res.status).toBe(200);
    expect((await auth.getCurrentUser())?.id).toBe(manager.id);
    expect((await login.POST(req("/api/auth/login", { method: "POST", body: { email: manager.email, password: "wrong" } }))).status).toBe(401);
  });
  async function verifyWorks() {
    const f = await begin();
    await callback(f.back, f.binder);
  }
});

describe("secrets and authentication artifacts stay out of logs, URLs, audit rows and API responses", () => {
  it("across everything the file did", async () => {
    await configure();
    const f = await begin();
    const res = await callback(f.back, f.binder);
    leaks.push(f.back.searchParams.get("code")!);
    const out = [res.headers.get("location"), JSON.stringify(await (await configRoute.GET()).json())].join("\n");
    const logged = consoleSpy.flatMap((s) => s.mock.calls).map((c) => c.map(String).join(" ")).join("\n");
    const db = JSON.stringify([await prisma.auditLog.findMany(), await prisma.oidcFlow.findMany(), (await prisma.setting.findMany()).filter((s) => s.key !== "auth.google.client_secret")]);
    for (const value of leaks) {
      expect(value.length).toBeGreaterThan(10);
      expect(out, "responses").not.toContain(value);
      expect(logged, "logs").not.toContain(value);
      expect(db, "database rows").not.toContain(value);
    }
    expect(logged).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/); // no JWT in any log line
  });

  it("the PKCE verifier exists in the database only encrypted, and is gone from view once the flow is used", async () => {
    await configure();
    const f = await begin();
    const row = await prisma.oidcFlow.findFirstOrThrow();
    expect(row.codeVerifierEnc).toMatch(/^enc:v1:/);
    const verifier = decryptSecret(row.codeVerifierEnc);
    expect(JSON.stringify(row)).not.toContain(verifier);
    await callback(f.back, f.binder);
    const logged = consoleSpy.flatMap((s) => s.mock.calls).map((c) => c.map(String).join(" ")).join("\n");
    expect(logged).not.toContain(verifier);
  });
});
