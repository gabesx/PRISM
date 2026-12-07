import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { MockOidcProvider, ClaimOverrides } from "@/test/mockOidcProvider";

// Google sign-in, linking, reauthentication, unlinking and the administrator guards: the real routes and tables on PostgreSQL 17
// against an isolated mock OpenID provider. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the Google sign-in database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}
process.env.SESSION_SECRET = "google-signin-test-secret-not-used-anywhere-else-0123456789";
process.env.SETTINGS_ENCRYPTION_KEY = "google-signin-test-encryption-key-0123456789";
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
const linkConfirm = await import("./link-confirm/route");
const reauthRoute = await import("@/app/api/auth/reauth/route");
const unlinkRoute = await import("@/app/api/auth/identities/unlink/route");
const setPasswordRoute = await import("@/app/api/auth/set-password/route");
const adminUnlink = await import("@/app/api/settings/users/identity/route");
const configRoute = await import("@/app/api/settings/auth/google/route");
const authSettings = await import("@/app/api/settings/auth/route");
const publicConfig = await import("@/app/api/public/login-config/route");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { updateAuthConfig } = await import("@/lib/config/authConfig");
const { hasRecentReauth } = await import("@/lib/reauth");
const { purgeLinkChallenges, MAX_LINK_ATTEMPTS } = await import("@/lib/linkChallenges");

const tag = randomBytes(3).toString("hex");
const PASSWORD = "correct horse battery";
let provider: MockOidcProvider;
const made: number[] = [];
const leaks: string[] = [];
let ipn = 0;
const ip = () => `203.0.${(ipn = (ipn + 1) % 200)}.${(ipn * 7) % 250}`;
const req = (path: string, init: { method?: string; body?: unknown; cookie?: string } = {}) =>
  new NextRequest(`http://localhost:3000${path}`, {
    method: init.method ?? "GET",
    headers: { "content-type": "application/json", "x-forwarded-for": ip(), ...(init.cookie ? { cookie: init.cookie } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
const where = (res: Response) => {
  const l = new URL(res.headers.get("location")!);
  return `${l.pathname}${l.search}`;
};

type U = { id: number; email: string };
async function mkUser(name: string, role = "user", opts: { password?: boolean; extra?: Record<string, unknown> } = {}): Promise<U> {
  const u = await prisma.user.create({ data: { name, email: `${name}-${tag}@example.com`, role, passwordHash: opts.password === false ? null : await auth.hashPassword(PASSWORD), ...opts.extra } });
  made.push(u.id);
  return u;
}
const jar: Record<string, string> = {};
async function signIn(who: U, key: string) {
  store.clear();
  const res = await login.POST(req("/api/auth/login", { method: "POST", body: { email: who.email, password: PASSWORD } }));
  expect(res.status, `sign in ${key}`).toBe(200);
  jar[key] = store.get("session")!;
}
const as = (key: string) => void store.set("session", jar[key]);
const anonymous = () => store.clear();
const subOf = (who: U) => `sub-${who.id}-${tag}`;

const start = (intent: string) => startRoute.POST(req("/api/auth/google/start", { method: "POST", body: { intent } }));
/** Run one whole Google round trip as the browser would: start, consent at the provider, come back. */
async function dance(intent: "login" | "link" | "reauth" | "test", claims: ClaimOverrides) {
  const res = await start(intent);
  expect(res.status, `start ${intent}: ${await res.clone().text()}`).toBe(200);
  const body = await res.json();
  const binder = res.cookies.get("oidc_flow")!.value;
  const back = provider.authorize(new URL(body.url), claims);
  leaks.push(binder, back.searchParams.get("code")!, back.searchParams.get("state")!);
  const cb = await callbackRoute.GET(req(`${back.pathname}${back.search}`, { cookie: `oidc_flow=${binder}` }));
  return { cb, loc: where(cb), authUrl: new URL(body.url), challenge: cb.cookies.get("link_challenge")?.value };
}
const claimsFor = (who: U, extra: ClaimOverrides = {}): ClaimOverrides => ({ sub: subOf(who), email: who.email, hd: "example.com", name: "Test", ...extra });
const confirmLink = (token: string | undefined, password: string) =>
  linkConfirm.POST(req("/api/auth/google/link-confirm", { method: "POST", body: { password }, cookie: token ? `link_challenge=${token}` : undefined }));
const publicMethods = async () => (await (await publicConfig.GET(req("/api/public/login-config"))).json()).config.methods;
const audits = (action: string) => prisma.auditLog.findMany({ where: { action }, orderBy: { id: "asc" } });
const sessionRow = async () => prisma.userSession.findUniqueOrThrow({ where: { id: (await auth.getSessionId())! } });

let adminA: U;
let adminB: U;

async function setUpGoogle() {
  as("A");
  const res = await configRoute.PUT(req("/api/settings/auth/google", { method: "PUT", body: { clientId: provider.clientId, clientSecret: provider.clientSecret, allowedDomains: ["example.com"], confirmed: true } }));
  expect(res.status).toBe(200);
  expect((await dance("test", claimsFor(adminA))).loc).toBe("/settings?google_test=ok");
  // Administrator A connects their own account first (reauthenticate with the password, then Google), then Google is enabled.
  expect((await reauthRoute.POST(req("/api/auth/reauth", { method: "POST", body: { password: PASSWORD } }))).status).toBe(200);
  expect((await dance("link", claimsFor(adminA))).loc).toBe("/settings/account?google_link=ok");
  const enabled = await updateAuthConfig({ actorId: adminA.id, patch: { "auth.google_enabled": true }, confirmed: true });
  expect(enabled).toEqual({ ok: true, changed: ["auth.google_enabled"] });
  await prisma.userSession.updateMany({ where: { userId: { in: made } }, data: { reauthAt: null } }); // setting up is not the test's reauthentication
}

async function reset() {
  await prisma.authThrottle.deleteMany();
  await prisma.oidcFlow.deleteMany();
  await prisma.linkChallenge.deleteMany();
  await prisma.userIdentity.deleteMany({ where: { userId: { in: made } } });
  await prisma.userSession.updateMany({ where: { userId: { in: made } }, data: { reauthAt: null } });
  await prisma.setting.deleteMany({ where: { key: { in: ["auth.google_enabled", "auth.password_enabled"] } } });
  await prisma.setting.deleteMany({ where: { key: { startsWith: "auth.google" } } });
  await prisma.setting.deleteMany({ where: { key: "auth.allowed_domains" } });
  invalidateSettingsSnapshot();
  delete process.env.AUTH_SSO_DISABLED;
  delete process.env.AUTH_FORCE_PASSWORD_LOGIN;
  provider.tokenRequests.length = 0;
}

beforeAll(async () => {
  provider = await startMockProvider();
  holder.provider = provider;
  leaks.push(provider.clientSecret);
  adminA = await mkUser("gs-admin-a", "admin");
  adminB = await mkUser("gs-admin-b", "admin");
  await signIn(adminA, "A");
  await signIn(adminB, "B");
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterAll(async () => {
  await provider.stop();
  await reset();
  await prisma.auditLog.deleteMany({ where: { OR: [{ userId: { in: made } }, { action: { startsWith: "auth." } }] } });
  await prisma.user.deleteMany({ where: { id: { in: made } } });
  await prisma.authThrottle.deleteMany();
  await prisma.$disconnect();
});
beforeEach(async () => {
  await reset();
  await prisma.auditLog.deleteMany({ where: { action: { startsWith: "auth." } } });
  await setUpGoogle();
  anonymous();
});

describe("enabling Google", () => {
  it("is refused until the provider is verified and the verifying administrator has linked their own Google account", async () => {
    await reset();
    as("A");
    await configRoute.PUT(req("/api/settings/auth/google", { method: "PUT", body: { clientId: provider.clientId, clientSecret: provider.clientSecret, allowedDomains: ["example.com"], confirmed: true } }));
    const unverified = await updateAuthConfig({ actorId: adminA.id, patch: { "auth.google_enabled": true }, confirmed: true });
    expect(unverified).toMatchObject({ ok: false, status: 422 });
    await dance("test", claimsFor(adminA));
    const noIdentity = await updateAuthConfig({ actorId: adminA.id, patch: { "auth.google_enabled": true }, confirmed: true });
    expect(noIdentity).toMatchObject({ ok: false, status: 422 });
    expect(JSON.stringify(noIdentity)).toMatch(/link their own Google account|Google account/i);
    expect((await publicMethods()).google).toBe(false);
  });

  it("the client ID and the allowed domains cannot be written through the generic configuration", async () => {
    const res = await updateAuthConfig({ actorId: adminA.id, patch: { "auth.google.client_id": "x.apps.googleusercontent.com" }, confirmed: true });
    expect(res).toMatchObject({ ok: false, status: 422 });
    const res2 = await updateAuthConfig({ actorId: adminA.id, patch: { "auth.allowed_domains": ["evil.com"] }, confirmed: true });
    expect(res2).toMatchObject({ ok: false, status: 422 });
  });

  it("changing the provider switches Google off and a later verification does not switch it back on", async () => {
    as("A");
    expect((await publicMethods()).google).toBe(true);
    await configRoute.PUT(req("/api/settings/auth/google", { method: "PUT", body: { clientId: provider.clientId, clientSecret: `${provider.clientSecret}-rotated`, confirmed: true } }));
    expect((await publicMethods()).google).toBe(false);
    expect((await prisma.setting.findUnique({ where: { key: "auth.google_enabled" } }))?.value).toBe("false");
    (provider as { clientSecret: string }).clientSecret = `${provider.clientSecret}-rotated`;
    await dance("test", claimsFor(adminA));
    expect((await publicMethods()).google).toBe(false);
  });

  it("the server's kill switch hides it and refuses start and callback, without touching password sign-in", async () => {
    process.env.AUTH_SSO_DISABLED = "1";
    expect(await publicMethods()).toEqual({ password: true, google: false });
    expect((await start("login")).status).toBe(404);
    expect((await callbackRoute.GET(req("/api/auth/google/callback?code=a&state=b"))).status).toBe(404);
    expect((await login.POST(req("/api/auth/login", { method: "POST", body: { email: adminB.email, password: PASSWORD } }))).status).toBe(200);
  });
});

describe("the issuer on the redirect back (RFC 9207, which Google advertises)", () => {
  async function back() {
    anonymous();
    const res = await start("login");
    const binder = res.cookies.get("oidc_flow")!.value;
    const url = provider.authorize(new URL((await res.json()).url), claimsFor(adminA));
    return { url, binder };
  }
  const call = (u: URL, binder: string) => callbackRoute.GET(req(`${u.pathname}${u.search}`, { cookie: `oidc_flow=${binder}` }));

  it("the real Google behaviour: the redirect carries the issuer and sign-in works", async () => {
    const { url, binder } = await back();
    expect(url.searchParams.get("iss")).toBe(provider.issuer);
    expect(where(await call(url, binder))).toBe("/performance");
  });

  it("a redirect without the issuer, or with another one, signs nobody in and never reaches the token endpoint", async () => {
    for (const forged of [null, "https://evil.example"]) {
      const { url, binder } = await back();
      if (forged === null) url.searchParams.delete("iss");
      else url.searchParams.set("iss", forged);
      const before = provider.tokenRequests.length;
      expect(where(await call(url, binder)), String(forged)).toBe("/login?error=sso");
      expect(provider.tokenRequests.length).toBe(before);
      expect(store.get("session")).toBeUndefined();
    }
  });
});

describe("signing in with a linked Google account", () => {
  it("issues a session for the linked account, audits it, and never needs the password", async () => {
    anonymous();
    const { loc } = await dance("login", claimsFor(adminA));
    expect(loc).toBe("/performance");
    const row = await sessionRow();
    expect(row).toMatchObject({ userId: adminA.id, authMethod: "google", reauthAt: null }); // signing in is not reauthenticating
    expect((await audits("auth.sso_login")).length).toBe(1);
    expect((await prisma.userIdentity.findUniqueOrThrow({ where: { userId_provider: { userId: adminA.id, provider: "google" } } })).lastLoginAt).not.toBeNull();
  });

  it("matches on the Google subject, not the email: the same subject with a different email still signs in as the linked account", async () => {
    anonymous();
    const { loc } = await dance("login", claimsFor(adminA, { email: `renamed-${tag}@example.com` }));
    expect(loc).toBe("/performance");
    expect((await auth.getCurrentUser())?.id).toBe(adminA.id);
  });

  it.each([
    ["deactivated", { isActive: false }],
    ["pending", { status: "pending" }],
    ["rejected", { status: "rejected" }],
    ["deleted", { deletedAt: new Date() }],
  ])("a %s account's linked identity is refused, uniformly", async (name, data) => {
    const u = await mkUser(`gs-${name}`);
    await prisma.userIdentity.create({ data: { userId: u.id, provider: "google", subject: subOf(u), emailAtLink: u.email, linkedAt: new Date() } });
    await prisma.user.update({ where: { id: u.id }, data });
    anonymous();
    const { loc } = await dance("login", claimsFor(u));
    // Pending and rejected sign-ups are told which, so they know what happens next; every other unavailable account stays uniform.
    expect(loc).toBe(name === "pending" ? "/login?status=pending" : name === "rejected" ? "/login?status=rejected" : "/login?error=sso");
    expect(store.get("session")).toBeUndefined();
    const events = await audits("auth.sso_failed");
    expect(JSON.parse(events.at(-1)!.details!)).toMatchObject({ reason: name === "pending" ? "registration_pending" : name === "rejected" ? "registration_rejected" : "identity_user_unavailable" });
  });

  it("an address with no account is refused and no user is created", async () => {
    anonymous();
    const before = await prisma.user.count();
    const { loc } = await dance("login", { sub: `stranger-${tag}`, email: `nobody-${tag}@example.com`, hd: "example.com" });
    expect(loc).toBe("/login?error=sso");
    expect(await prisma.user.count()).toBe(before);
    expect(await prisma.userIdentity.count({ where: { subject: `stranger-${tag}` } })).toBe(0);
  });

  it("an account with no password is refused (no way to prove ownership), and no challenge is created", async () => {
    const u = await mkUser("gs-nopw", "user", { password: false });
    anonymous();
    const { loc, challenge } = await dance("login", claimsFor(u));
    expect(loc).toBe("/login?error=sso");
    expect(challenge).toBeUndefined();
    expect(await prisma.linkChallenge.count()).toBe(0);
    expect(JSON.parse((await audits("auth.sso_failed")).at(-1)!.details!)).toMatchObject({ reason: "account_has_no_password" });
  });

  it("an account already linked to a different Google account is not offered a second link", async () => {
    const u = await mkUser("gs-other");
    await prisma.userIdentity.create({ data: { userId: u.id, provider: "google", subject: `first-${tag}`, emailAtLink: u.email, linkedAt: new Date() } });
    anonymous();
    const { loc } = await dance("login", { ...claimsFor(u), sub: `second-${tag}` });
    expect(loc).toBe("/login?error=sso");
    expect(await prisma.linkChallenge.count()).toBe(0);
  });

  it("a Google account outside the allowed domains is refused, with the same answer", async () => {
    const u = await mkUser("gs-dom");
    anonymous();
    expect((await dance("login", claimsFor(u, { hd: "other.com" }))).loc).toBe("/login?error=sso");
    expect((await dance("login", claimsFor(u, { hd: undefined }))).loc).toBe("/login?error=sso");
  });

  it("is not available at all while Google is off", async () => {
    await updateAuthConfig({ actorId: adminA.id, patch: { "auth.google_enabled": false }, confirmed: true });
    anonymous();
    expect((await start("login")).status).toBe(409);
  });
});

describe("first-time link: the password is required, the email match alone links nothing", () => {
  async function toChallenge(who: U) {
    anonymous();
    const { loc, challenge } = await dance("login", claimsFor(who));
    expect(loc).toBe("/login/link");
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(store.get("session")).toBeUndefined();
    expect(await prisma.userIdentity.count({ where: { userId: who.id } })).toBe(0);
    leaks.push(challenge!);
    return challenge!;
  }

  it("the right password links the account, signs in, marks a fresh reauthentication and spends the challenge", async () => {
    const u = await mkUser("gs-link");
    const token = await toChallenge(u);
    const res = await confirmLink(token, PASSWORD);
    expect(res.status).toBe(200);
    expect(await prisma.userIdentity.count({ where: { userId: u.id, subject: subOf(u) } })).toBe(1);
    const row = await sessionRow();
    expect(row.authMethod).toBe("google");
    expect(await hasRecentReauth(row.id)).toBe(true);
    expect((await audits("auth.identity_linked")).some((e) => e.resourceId === String(u.id))).toBe(true);
    // replay with the same token
    anonymous();
    expect((await confirmLink(token, PASSWORD)).status).toBe(401);
  });

  it("a wrong password signs nothing in, links nothing, and the challenge is spent after five tries even with the right password", async () => {
    const u = await mkUser("gs-link-bad");
    const token = await toChallenge(u);
    for (let i = 0; i < MAX_LINK_ATTEMPTS; i++) expect((await confirmLink(token, "wrong password")).status).toBe(401);
    expect((await confirmLink(token, PASSWORD)).status).toBe(401);
    expect(await prisma.userIdentity.count({ where: { userId: u.id } })).toBe(0);
    expect(store.get("session")).toBeUndefined();
  });

  it("shares the sign-in budget: fresh challenges do not reset the account's count of wrong passwords", async () => {
    const u = await mkUser("gs-link-throttle");
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const token = await toChallenge(u); // a fresh challenge each time: only the account's budget can stop this
      statuses.push((await confirmLink(token, "wrong password")).status);
    }
    expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
    expect(statuses.slice(5)).toEqual([429, 429]);
    expect(await prisma.userIdentity.count({ where: { userId: u.id } })).toBe(0);
  });

  it("an expired challenge, a missing cookie and a malformed one all fail the same way", async () => {
    const u = await mkUser("gs-link-exp");
    const token = await toChallenge(u);
    await prisma.linkChallenge.updateMany({ where: { userId: u.id }, data: { createdAt: new Date(Date.now() - 5000), expiresAt: new Date(Date.now() - 1000) } });
    for (const t of [token, undefined, "short", "x".repeat(50)]) expect((await confirmLink(t, PASSWORD)).status).toBe(401);
    expect(await prisma.userIdentity.count({ where: { userId: u.id } })).toBe(0);
  });

  it("two simultaneous confirmations of one challenge create exactly one identity", async () => {
    const u = await mkUser("gs-link-race");
    const token = await toChallenge(u);
    const results = await Promise.all(Array.from({ length: 6 }, () => confirmLink(token, PASSWORD).then((r) => r.status)));
    expect(results.filter((s) => s === 200)).toHaveLength(1);
    expect(await prisma.userIdentity.count({ where: { userId: u.id } })).toBe(1);
  });

  it("one Google account cannot end up linked to two users: the second to confirm is refused", async () => {
    const one = await mkUser("gs-dup-1");
    const two = await mkUser("gs-dup-2");
    anonymous();
    const shared = "shared-subject-" + tag;
    const a = await dance("login", { sub: shared, email: one.email, hd: "example.com" });
    const b = await dance("login", { sub: shared, email: two.email, hd: "example.com" });
    expect((await confirmLink(a.challenge, PASSWORD)).status).toBe(200);
    anonymous();
    expect((await confirmLink(b.challenge, PASSWORD)).status).toBe(409);
    expect(await prisma.userIdentity.count({ where: { subject: shared } })).toBe(1);
    expect(await prisma.userIdentity.count({ where: { userId: two.id } })).toBe(0);
  });

  it("a challenge cannot be used while password sign-in is off", async () => {
    const u = await mkUser("gs-link-nopw");
    const token = await toChallenge(u);
    await updateAuthConfig({ actorId: adminA.id, patch: { "auth.password_enabled": false }, confirmed: true });
    expect((await confirmLink(token, PASSWORD)).status).toBe(401);
  });

  it("expired challenges are purged", async () => {
    const u = await mkUser("gs-link-purge");
    await toChallenge(u);
    await prisma.linkChallenge.updateMany({ where: { userId: u.id }, data: { createdAt: new Date(Date.now() - 3 * 3600_000 - 60_000), expiresAt: new Date(Date.now() - 3 * 3600_000) } });
    expect(await purgeLinkChallenges()).toBeGreaterThanOrEqual(1);
    expect(await prisma.linkChallenge.count({ where: { userId: u.id } })).toBe(0);
  });
});

describe("connecting while signed in", () => {
  it("needs a recent reauthentication on the server, and a stale one does not count", async () => {
    const u = await mkUser("gs-conn");
    await signIn(u, "U");
    expect((await start("link")).status).toBe(403);
    expect((await reauthRoute.POST(req("/api/auth/reauth", { method: "POST", body: { password: "nope nope nope" } }))).status).toBe(401);
    expect((await start("link")).status).toBe(403);
    expect((await reauthRoute.POST(req("/api/auth/reauth", { method: "POST", body: { password: PASSWORD } }))).status).toBe(200);
    const id = (await auth.getSessionId())!;
    await prisma.userSession.update({ where: { id }, data: { reauthAt: new Date(Date.now() - 6 * 60_000) } });
    expect((await start("link")).status).toBe(403); // six minutes ago is outside the five-minute window
    await reauthRoute.POST(req("/api/auth/reauth", { method: "POST", body: { password: PASSWORD } }));
    expect((await dance("link", claimsFor(u))).loc).toBe("/settings/account?google_link=ok");
    expect(await prisma.userIdentity.count({ where: { userId: u.id } })).toBe(1);
    expect((await start("link")).status).toBe(409); // already connected
  });

  it("a flow started by one session cannot be finished from another", async () => {
    const u = await mkUser("gs-conn-sess");
    await signIn(u, "U1");
    await reauthRoute.POST(req("/api/auth/reauth", { method: "POST", body: { password: PASSWORD } }));
    const res = await start("link");
    const binder = res.cookies.get("oidc_flow")!.value;
    const back = provider.authorize(new URL((await res.json()).url), claimsFor(u));
    await signIn(u, "U2");
    const cb = await callbackRoute.GET(req(`${back.pathname}${back.search}`, { cookie: `oidc_flow=${binder}` }));
    expect(where(cb)).toMatch(/google_link=failed&reason=session_mismatch/);
    expect(await prisma.userIdentity.count({ where: { userId: u.id } })).toBe(0);
  });

  it("a Google account already linked to someone else is refused", async () => {
    const u = await mkUser("gs-conn-dup");
    await signIn(u, "U");
    await reauthRoute.POST(req("/api/auth/reauth", { method: "POST", body: { password: PASSWORD } }));
    expect((await dance("link", claimsFor(adminA, { email: u.email }))).loc).toMatch(/google_link=failed&reason=identity_conflict/);
  });
});

describe("reauthenticating with Google", () => {
  it("forces a fresh login, accepts only the linked account, and records the time server-side", async () => {
    as("A");
    const before = provider.authorizations.length;
    const { loc, authUrl } = await dance("reauth", claimsFor(adminA, { auth_time: Math.floor(Date.now() / 1000) }));
    expect(loc).toBe("/settings/account?google_reauth=ok");
    expect(authUrl.searchParams.get("prompt")).toBe("login");
    expect(authUrl.searchParams.get("max_age")).toBe("0");
    expect(provider.authorizations.length).toBe(before + 1);
    expect(await hasRecentReauth(await auth.getSessionId())).toBe(true);
  });

  it("a different Google account proves nothing about this one", async () => {
    as("B");
    await prisma.userIdentity.create({ data: { userId: adminB.id, provider: "google", subject: subOf(adminB), emailAtLink: adminB.email, linkedAt: new Date() } });
    const { loc } = await dance("reauth", claimsFor(adminB, { sub: `impostor-${tag}`, auth_time: Math.floor(Date.now() / 1000) }));
    expect(loc).toMatch(/google_reauth=failed&reason=different_account/);
    expect(await hasRecentReauth(await auth.getSessionId())).toBe(false);
  });

  it("a token that does not prove a fresh authentication is refused", async () => {
    as("A");
    const { loc } = await dance("reauth", claimsFor(adminA, { auth_time: Math.floor(Date.now() / 1000) - 3600 }));
    expect(loc).toMatch(/google_reauth=failed/);
    expect(await hasRecentReauth(await auth.getSessionId())).toBe(false);
  });
});

describe("disconnecting", () => {
  it("needs a recent reauthentication and a password to fall back on", async () => {
    const u = await mkUser("gs-unlink");
    await signIn(u, "U");
    await prisma.userIdentity.create({ data: { userId: u.id, provider: "google", subject: subOf(u), emailAtLink: u.email, linkedAt: new Date() } });
    expect((await unlinkRoute.POST()).status).toBe(403);
    await reauthRoute.POST(req("/api/auth/reauth", { method: "POST", body: { password: PASSWORD } }));
    expect((await unlinkRoute.POST()).status).toBe(200);
    expect(await prisma.userIdentity.count({ where: { userId: u.id } })).toBe(0);
    expect((await audits("auth.identity_unlinked")).length).toBe(1);
  });

  it("an account with no password cannot remove its only way in", async () => {
    const u = await mkUser("gs-unlink-nopw", "user", { password: false });
    await prisma.userIdentity.create({ data: { userId: u.id, provider: "google", subject: subOf(u), emailAtLink: u.email, linkedAt: new Date() } });
    anonymous();
    expect((await dance("login", claimsFor(u))).loc).toBe("/performance");
    await dance("reauth", claimsFor(u, { auth_time: Math.floor(Date.now() / 1000) }));
    const res = await unlinkRoute.POST();
    expect(res.status).toBe(422);
    expect(await prisma.userIdentity.count({ where: { userId: u.id } })).toBe(1);
  });

  it("the last administrator who can sign in is protected when password sign-in is off", async () => {
    expect((await updateAuthConfig({ actorId: adminA.id, patch: { "auth.password_enabled": false }, confirmed: true })).ok).toBe(true);
    as("A");
    const res = await adminUnlink.POST(req("/api/settings/users/identity", { method: "POST", body: { userId: adminA.id, confirm: true } }));
    expect(res.status).toBe(422);
    expect(await prisma.userIdentity.count({ where: { userId: adminA.id } })).toBe(1);
  });

  it("an administrator removes a user's link only with confirmation, and the user is signed out everywhere", async () => {
    const u = await mkUser("gs-admin-unlink");
    await signIn(u, "U");
    await prisma.userIdentity.create({ data: { userId: u.id, provider: "google", subject: subOf(u), emailAtLink: u.email, linkedAt: new Date() } });
    as("A");
    expect((await adminUnlink.POST(req("/api/settings/users/identity", { method: "POST", body: { userId: u.id } }))).status).toBe(422);
    expect((await adminUnlink.POST(req("/api/settings/users/identity", { method: "POST", body: { userId: u.id, confirm: true } }))).status).toBe(200);
    expect(await prisma.userIdentity.count({ where: { userId: u.id } })).toBe(0);
    expect(await prisma.userSession.count({ where: { userId: u.id, revokedAt: null } })).toBe(0);
    as("B"); // a non-permitted caller
    const regular = await mkUser("gs-regular");
    await signIn(regular, "R");
    expect((await adminUnlink.POST(req("/api/settings/users/identity", { method: "POST", body: { userId: u.id, confirm: true } }))).status).toBe(403);
  });
});

describe("password sign-in switched off", () => {
  it("the login form's API refuses with the ordinary answer, the break-glass variable re-enables it, and Google still works", async () => {
    expect((await updateAuthConfig({ actorId: adminA.id, patch: { "auth.password_enabled": false }, confirmed: true })).ok).toBe(true);
    anonymous();
    const refused = await login.POST(req("/api/auth/login", { method: "POST", body: { email: adminB.email, password: PASSWORD } }));
    expect(refused.status).toBe(401);
    expect((await refused.json()).message).toBe("Invalid email or password.");
    expect(store.get("session")).toBeUndefined();
    process.env.AUTH_FORCE_PASSWORD_LOGIN = "1";
    expect((await login.POST(req("/api/auth/login", { method: "POST", body: { email: adminB.email, password: PASSWORD } }))).status).toBe(200);
    delete process.env.AUTH_FORCE_PASSWORD_LOGIN;
    anonymous();
    expect((await dance("login", claimsFor(adminA))).loc).toBe("/performance");
  });

  it("cannot be switched off when no administrator could still sign in", async () => {
    await prisma.userIdentity.deleteMany({ where: { userId: adminA.id } });
    const res = await updateAuthConfig({ actorId: adminA.id, patch: { "auth.password_enabled": false }, confirmed: true });
    expect(res).toMatchObject({ ok: false, status: 422 });
  });
});

describe("setting a first password", () => {
  it("is for a linked account that has just confirmed with Google, signs other sessions out, and cannot overwrite an existing password", async () => {
    const u = await mkUser("gs-setpw", "user", { password: false });
    await prisma.userIdentity.create({ data: { userId: u.id, provider: "google", subject: subOf(u), emailAtLink: u.email, linkedAt: new Date() } });
    anonymous();
    await dance("login", claimsFor(u));
    const other = await prisma.userSession.create({ data: { id: crypto.randomUUID(), userId: u.id, createdAt: new Date(), lastSeenAt: new Date(), authMethod: "google" } });
    const body = (newPassword: string) => setPasswordRoute.POST(req("/api/auth/set-password", { method: "POST", body: { newPassword } }));
    expect((await body("a-new-password-1")).status).toBe(403); // no recent reauthentication
    await dance("reauth", claimsFor(u, { auth_time: Math.floor(Date.now() / 1000) }));
    expect((await body("short")).status).toBe(422);
    expect((await body("a-new-password-1")).status).toBe(200);
    expect((await prisma.userSession.findUniqueOrThrow({ where: { id: other.id } })).revokedAt).not.toBeNull();
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).passwordHash).not.toBeNull();
    expect((await body("another-password-2")).status).toBe(409);
    anonymous();
    expect((await login.POST(req("/api/auth/login", { method: "POST", body: { email: u.email, password: "a-new-password-1" } }))).status).toBe(200);
  });
});

describe("the Authentication & SSO settings API", () => {
  const put = (body: unknown) => authSettings.PUT(req("/api/settings/auth", { method: "PUT", body }));

  it("is for administrators with manage_settings only", async () => {
    const regular = await mkUser("gs-api-regular");
    await signIn(regular, "R2");
    expect((await authSettings.GET()).status).toBe(403);
    expect((await put({ changes: { "auth.max_attempts": 6 }, confirmed: true })).status).toBe(403);
    anonymous();
    expect((await authSettings.GET()).status).toBe(403);
  });

  it("returns the allow-listed values, the provider state and why Google can or cannot be enabled, and no secret", async () => {
    as("A");
    const body = await (await authSettings.GET()).json();
    expect(Object.keys(body.values).sort()).toEqual(["auth.attempt_window_minutes", "auth.google_enabled", "auth.max_attempts", "auth.max_attempts_per_ip", "auth.password_enabled", "registration.mode", "session.absolute_minutes", "session.idle_minutes"]);
    expect(body).toMatchObject({ google: { operational: true, enableBlockers: [] }, overrides: { passwordLoginForced: false, ssoDisabled: false } });
    expect(JSON.stringify(body)).not.toContain(provider.clientSecret);
  });

  it("changes only allow-listed keys, needs confirmation, and writes nothing on any error", async () => {
    as("A");
    for (const changes of [{ "auth.google.client_id": "x.apps.googleusercontent.com" }, { "auth.allowed_domains": ["evil.com"] }, { "registration.mode": "everyone" }, { "auth.google.verified_at": "2026-01-01T00:00:00.000Z" }, { nope: 1 }]) {
      expect((await put({ changes, confirmed: true })).status, JSON.stringify(changes)).toBe(422);
    }
    expect((await put({ changes: { "auth.max_attempts": 6 } })).status).toBe(403); // not confirmed
    expect((await put({ changes: { "auth.max_attempts": 99 }, confirmed: true })).status).toBe(422); // out of range
    expect((await put({ changes: { "auth.max_attempts": 6, "session.idle_minutes": 3 }, confirmed: true })).status).toBe(422); // one bad value rejects the whole patch
    expect((await authSettings.GET().then((r) => r.json())).values["auth.max_attempts"]).toBe(5);
    expect((await put({ changes: { "auth.max_attempts": 6 }, confirmed: true })).status).toBe(200);
    expect((await authSettings.GET().then((r) => r.json())).values["auth.max_attempts"]).toBe(6);
    expect((await audits("auth.config_changed")).length).toBeGreaterThanOrEqual(1);
  });

  it("refuses a switch that would leave no administrator able to sign in, and says nothing was changed", async () => {
    as("A");
    await prisma.userIdentity.deleteMany({ where: { userId: adminA.id } }); // administrators now sign in by password only
    const res = await put({ changes: { "auth.password_enabled": false }, confirmed: true });
    expect(res.status).toBe(422);
    expect((await authSettings.GET().then((r) => r.json())).values["auth.password_enabled"]).toBe(true);
  });
});

describe("nothing secret is exposed", () => {
  it("no code, state, binder, challenge token or client secret appears in audit rows, logs or the public configuration", async () => {
    anonymous();
    await dance("login", claimsFor(adminA));
    const u = await mkUser("gs-leak");
    anonymous();
    const { challenge } = await dance("login", claimsFor(u));
    await confirmLink(challenge, "wrong password");
    const haystack = JSON.stringify([await prisma.auditLog.findMany(), await (await publicConfig.GET(req("/api/public/login-config"))).json(), (console.error as unknown as { mock: { calls: unknown[] } }).mock.calls]);
    for (const secret of leaks) expect(haystack).not.toContain(secret);
  });
});
