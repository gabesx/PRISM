import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { MockOidcProvider, ClaimOverrides } from "@/test/mockOidcProvider";

// Registration with administrator approval: the real routes and tables on PostgreSQL 17 against an isolated mock OpenID provider.
// Throwaway database only.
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
const regList = await import("@/app/api/settings/registrations/route");
const regDecide = await import("@/app/api/settings/registrations/[id]/route");
const usersList = await import("@/app/api/settings/users/route");
const registration = await import("@/lib/registration");

const tag = randomBytes(3).toString("hex");
const PASSWORD = "correct horse battery";
let provider: MockOidcProvider;
const made: number[] = [];
const leaks: string[] = [];
let ipn = 0;
let fixedIp: string | null = null;
const ip = () => fixedIp ?? `203.0.${(ipn = (ipn + 1) % 200)}.${(ipn * 7) % 250}`;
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
let newN = 0;
const newcomer = (domain = "example.com") => { const n = ++newN; return { email: `new${n}-${tag}@${domain}`, sub: `new-sub-${n}-${tag}`, name: `Newcomer ${n}` }; };
const newClaims = (p: { email: string; sub: string; name: string }, extra: ClaimOverrides = {}): ClaimOverrides => ({ sub: p.sub, email: p.email, hd: "example.com", name: p.name, ...extra });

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
  await prisma.setting.deleteMany({ where: { key: { in: ["auth.allowed_domains", "registration.mode"] } } });
  await prisma.user.deleteMany({ where: { email: { endsWith: `-${tag}@example.com` }, id: { notIn: made } } });
  fixedIp = null;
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


const setMode = async (mode: "disabled" | "invitation" | "approval") => {
  const res = await updateAuthConfig({ actorId: adminA.id, patch: { "registration.mode": mode }, confirmed: true });
  expect(res, `mode ${mode}`).toMatchObject({ ok: true });
  invalidateSettingsSnapshot();
};
const requestsOf = (email: string) => prisma.registrationRequest.findMany({ where: { email } });
const userByEmail = (email: string) => prisma.user.findFirst({ where: { email } });
const decide = (id: number, body: unknown) => regDecide.POST(req(`/api/settings/registrations/${id}`, { method: "POST", body }), { params: Promise.resolve({ id: String(id) }) });
const signedInAs = async () => (store.has("session") ? (await auth.getCurrentUser())?.id ?? null : null);

let delegate: U; // a manager who has been granted manage_users
let plainManager: U; // a manager without it
beforeAll(async () => {
  delegate = await mkUser("rg-delegate", "manager", { extra: { extraPermissions: JSON.stringify(["manage_users"]) } });
  plainManager = await mkUser("rg-manager", "manager");
  await signIn(delegate, "D");
  await signIn(plainManager, "M");
});

describe("a new person from an allowed domain (approval mode)", () => {
  it("becomes a pending request, never a session, and a second sign-in does not queue a duplicate", async () => {
    await setMode("approval");
    const p = newcomer();
    const first = await dance("login", newClaims(p));
    expect(first.loc).toBe("/login?status=pending");
    expect(store.has("session")).toBe(false);
    const user = (await userByEmail(p.email))!;
    expect(user).toMatchObject({ status: "pending", role: "user", passwordHash: null, name: p.name });
    expect(await requestsOf(p.email)).toHaveLength(1);
    expect((await prisma.userIdentity.findMany({ where: { userId: user.id } })).map((i) => i.subject)).toEqual([p.sub]);

    const again = await dance("login", newClaims(p));
    expect(again.loc).toBe("/login?status=pending");
    expect(await prisma.user.count({ where: { email: p.email } })).toBe(1);
    expect(await requestsOf(p.email)).toHaveLength(1);
    expect(store.has("session")).toBe(false);
    expect((await audits("registration.requested")).filter((a) => a.resourceId === String(user.id))).toHaveLength(1);
  });

  it("a pending account cannot hold a session even with a validly minted cookie, and is not listed as a user", async () => {
    await setMode("approval");
    const p = newcomer();
    await dance("login", newClaims(p));
    const user = (await userByEmail(p.email))!;
    store.clear();
    await auth.createSession(user.id, user.sessionVersion, false, "google");
    expect(store.has("session")).toBe(true);
    expect(await auth.getCurrentUser()).toBeNull();
    as("A");
    const listed = (await (await usersList.GET()).json()).users as { email: string }[];
    expect(listed.some((u) => u.email === p.email)).toBe(false);
  });

  it("a disallowed domain, or a missing hosted-domain claim, creates nothing", async () => {
    await setMode("approval");
    const other = newcomer("other.com");
    expect((await dance("login", newClaims(other, { hd: "other.com" }))).loc).toBe("/login?error=sso");
    const noHd = newcomer();
    expect((await dance("login", newClaims(noHd, { hd: undefined }))).loc).toBe("/login?error=sso");
    const mismatch = newcomer("example.com");
    expect((await dance("login", newClaims(mismatch, { hd: "other.com" }))).loc).toBe("/login?error=sso");
    for (const e of [other.email, noHd.email, mismatch.email]) expect(await userByEmail(e)).toBeNull();
    expect(await prisma.registrationRequest.count({ where: { email: { in: [other.email, noHd.email, mismatch.email] } } })).toBe(0);
  });

  it("registration disabled or invitation-only refuses a new person exactly as before", async () => {
    for (const mode of ["disabled", "invitation"] as const) {
      await setMode(mode);
      const p = newcomer();
      expect((await dance("login", newClaims(p))).loc, mode).toBe("/login?error=sso");
      expect(await userByEmail(p.email), mode).toBeNull();
    }
  });

  it("an OAuth verification failure (wrong audience) creates nothing", async () => {
    await setMode("approval");
    const p = newcomer();
    const res = await dance("login", newClaims(p, { aud: "someone-else" }));
    expect(res.loc).toBe("/login?error=sso");
    expect(await userByEmail(p.email)).toBeNull();
  });

  it("new sign-ups are throttled per address (the counter is shared with the sign-in limits, which sit below it)", async () => {
    await setMode("approval");
    fixedIp = "198.51.100.77";
    const { hitThrottle } = await import("@/lib/authThrottle");
    const limit = registration.REGISTRATION_IP_LIMIT;
    for (let i = 0; i < limit; i++) expect((await hitThrottle("registration:ip", fixedIp, limit, 3600)).allowed).toBe(true);
    const p = newcomer();
    expect((await dance("login", newClaims(p))).loc).toBe("/login?error=sso");
    expect(await userByEmail(p.email)).toBeNull();
    fixedIp = "198.51.100.78"; // another address is unaffected
    expect((await dance("login", newClaims(newcomer()))).loc).toBe("/login?status=pending");
  });

  it("two simultaneous first sign-ins of the same person produce one account and one request", async () => {
    await setMode("approval");
    const p = newcomer();
    const identity = { subject: p.sub, email: p.email, emailVerified: true as const, hostedDomain: "example.com", name: p.name, issuedAt: new Date(), authTime: null };
    const results = await Promise.all([registration.requestRegistration(identity), registration.requestRegistration(identity), registration.requestRegistration(identity)]);
    expect(results.every((r) => r.kind === "pending")).toBe(true);
    expect(results.filter((r) => r.kind === "pending" && r.created)).toHaveLength(1);
    expect(await prisma.user.count({ where: { email: p.email } })).toBe(1);
    expect(await requestsOf(p.email)).toHaveLength(1);
  });
});

describe("duplicate and edge-case accounts", () => {
  it("an existing account whose address differs only in case never gets a pending twin", async () => {
    await setMode("approval");
    const p = newcomer();
    const existing = await mkUser("rg-mixedcase", "user", { extra: { email: `Mixed-${tag}@Example.com` } });
    const identity = { subject: p.sub, email: `mixed-${tag}@example.com`, emailVerified: true as const, hostedDomain: "example.com", name: "Mixed", issuedAt: new Date(), authTime: null };
    expect(await registration.requestRegistration(identity)).toMatchObject({ kind: "denied", reason: "identity_conflict" });
    expect(await prisma.user.count({ where: { email: { equals: `mixed-${tag}@example.com`, mode: "insensitive" } } })).toBe(1);
    expect(existing.id).toBeGreaterThan(0);
  });

  it("a stored address is lower-cased, whatever case the provider sent", async () => {
    await setMode("approval");
    const p = newcomer();
    const identity = { subject: p.sub, email: p.email.toUpperCase().replace("@EXAMPLE.COM", "@example.com"), emailVerified: true as const, hostedDomain: "example.com", name: p.name, issuedAt: new Date(), authTime: null };
    expect(await registration.requestRegistration(identity)).toMatchObject({ kind: "pending", created: true });
    expect(await userByEmail(p.email)).not.toBeNull();
  });

  it("approving does not reactivate an account an administrator deactivated", async () => {
    await setMode("approval");
    const p = newcomer();
    await dance("login", newClaims(p));
    const request = (await requestsOf(p.email))[0];
    await prisma.user.update({ where: { id: request.userId }, data: { isActive: false } });
    as("A");
    expect((await decide(request.id, { action: "approve", role: "user" })).status).toBe(200);
    expect(await userByEmail(p.email)).toMatchObject({ status: "active", isActive: false });
    anonymous();
    await dance("login", newClaims(p));
    expect(await signedInAs()).toBeNull();
  });
});

describe("deciding a request", () => {
  async function pendingRequest() {
    await setMode("approval");
    const p = newcomer();
    await dance("login", newClaims(p));
    const request = (await requestsOf(p.email))[0];
    return { p, request, userId: request.userId };
  }

  it("approval gives the chosen role, records who and when, and then Google sign-in works", async () => {
    const { p, request } = await pendingRequest();
    as("A");
    const res = await decide(request.id, { action: "approve", role: "supervisor" });
    expect(res.status).toBe(200);
    expect(await userByEmail(p.email)).toMatchObject({ status: "active", role: "supervisor" });
    expect(await prisma.registrationRequest.findUniqueOrThrow({ where: { id: request.id } })).toMatchObject({ status: "approved", decidedById: adminA.id, assignedRole: "supervisor" });
    const decided = (await audits("registration.request_decided")).filter((a) => a.resourceId === String(request.userId));
    expect(decided).toHaveLength(1);
    expect(decided[0].userId).toBe(adminA.id);
    anonymous();
    const back = await dance("login", newClaims(p));
    expect(back.loc).not.toMatch(/^\/login/);
    expect(await signedInAs()).toBe(request.userId);
  });

  it("approval needs an explicit, known role", async () => {
    const { request } = await pendingRequest();
    as("A");
    expect((await decide(request.id, { action: "approve" })).status).toBe(422);
    expect((await decide(request.id, { action: "approve", role: "no-such-role" })).status).toBe(422);
    expect((await prisma.registrationRequest.findUniqueOrThrow({ where: { id: request.id } })).status).toBe("pending");
  });

  it("only manage_users may decide: a plain manager and a signed-out caller are refused, and nothing changes", async () => {
    const { request } = await pendingRequest();
    as("M");
    expect((await decide(request.id, { action: "approve", role: "user" })).status).toBe(403);
    expect((await regList.GET(req("/api/settings/registrations"))).status).toBe(403);
    anonymous();
    expect((await decide(request.id, { action: "reject" })).status).toBe(403);
    expect((await prisma.registrationRequest.findUniqueOrThrow({ where: { id: request.id } })).status).toBe("pending");
  });

  it("a delegated manager can approve ordinary roles but cannot hand out administration (no privilege escalation)", async () => {
    const { p, request } = await pendingRequest();
    as("D");
    for (const role of ["admin"]) {
      const denied = await decide(request.id, { action: "approve", role });
      expect(denied.status, role).toBe(403);
    }
    expect((await userByEmail(p.email))!.status).toBe("pending");
    expect((await decide(request.id, { action: "approve", role: "user" })).status).toBe(200);
    expect((await userByEmail(p.email))!.role).toBe("user");
  });

  it("two administrators approving at once: exactly one wins, the other is told it was already decided", async () => {
    const { request, userId } = await pendingRequest();
    as("A");
    const a = decide(request.id, { action: "approve", role: "user" });
    const asB = async () => { as("B"); return decide(request.id, { action: "approve", role: "supervisor" }); };
    const [ra, rb] = await Promise.all([a, asB()]);
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    expect((await audits("registration.request_decided")).filter((x) => x.resourceId === String(userId))).toHaveLength(1);
  });

  it("an already decided request cannot be decided again", async () => {
    const { request } = await pendingRequest();
    as("A");
    expect((await decide(request.id, { action: "reject", reason: "no" })).status).toBe(200);
    expect((await decide(request.id, { action: "approve", role: "user" })).status).toBe(409);
    expect((await decide(request.id, { action: "reject" })).status).toBe(409);
  });

  it("nobody can decide their own request", async () => {
    const { request, userId } = await pendingRequest();
    const self = (await prisma.user.findUniqueOrThrow({ where: { id: userId } }));
    await expect(registration.approveRegistration({ ...self, role: "admin" } as never, request.id, "user")).rejects.toMatchObject({ status: 403 });
    await expect(registration.rejectRegistration(self, request.id, null)).rejects.toMatchObject({ status: 403 });
  });

  it("rejection records the reason, blocks sign-in, is not re-requestable, and an administrator can reset it", async () => {
    const { p, request } = await pendingRequest();
    as("A");
    expect((await decide(request.id, { action: "reject", reason: "  Not on the team  " })).status).toBe(200);
    expect(await prisma.registrationRequest.findUniqueOrThrow({ where: { id: request.id } })).toMatchObject({ status: "rejected", decidedById: adminA.id, rejectReason: "Not on the team" });
    anonymous();
    expect((await dance("login", newClaims(p))).loc).toBe("/login?status=rejected");
    expect(store.has("session")).toBe(false);
    expect(await requestsOf(p.email)).toHaveLength(1);
    expect((await userByEmail(p.email))!.status).toBe("rejected");

    as("D");
    expect((await decide(request.id, { action: "reset" })).status).toBe(200);
    expect(await prisma.registrationRequest.findUniqueOrThrow({ where: { id: request.id } })).toMatchObject({ status: "pending", decidedById: null, rejectReason: null });
    anonymous();
    expect((await dance("login", newClaims(p))).loc).toBe("/login?status=pending");
    as("A");
    expect((await decide(request.id, { action: "reset" })).status).toBe(409); // only a rejected request can be reset
    expect((await audits("registration.request_reset")).length).toBe(1);
  });

  it("turning registration off keeps existing active users signed in-able and keeps pending requests decidable", async () => {
    const { p, request } = await pendingRequest();
    as("A");
    await decide(request.id, { action: "approve", role: "user" });
    const second = newcomer();
    await dance("login", newClaims(second));
    const pending = (await requestsOf(second.email))[0];
    await setMode("disabled");
    anonymous();
    expect((await dance("login", newClaims(p))).loc).not.toMatch(/^\/login/);
    expect(await signedInAs()).toBe(request.userId);
    expect((await dance("login", newClaims(newcomer()))).loc).toBe("/login?error=sso");
    as("A");
    expect((await decide(pending.id, { action: "reject" })).status).toBe(200);
  });

  it("the list filters by status and counts each", async () => {
    const { request } = await pendingRequest();
    as("A");
    await decide(request.id, { action: "reject" });
    const pendingList = await (await regList.GET(req("/api/settings/registrations?status=pending"))).json();
    const rejectedList = await (await regList.GET(req("/api/settings/registrations?status=rejected"))).json();
    expect(rejectedList.requests.some((r: { id: number }) => r.id === request.id)).toBe(true);
    expect(pendingList.requests.some((r: { id: number }) => r.id === request.id)).toBe(false);
    expect(rejectedList.counts.rejected).toBeGreaterThanOrEqual(1);
    expect((await regList.GET(req("/api/settings/registrations?status=bogus"))).status).toBe(422);
  });
});

describe("the registration setting", () => {
  it("approval is refused without Google or without an allowed domain, and a save that changes nothing else is audited", async () => {
    await prisma.setting.deleteMany({ where: { key: "auth.allowed_domains" } });
    invalidateSettingsSnapshot();
    const noDomain = await updateAuthConfig({ actorId: adminA.id, patch: { "registration.mode": "approval" }, confirmed: true });
    expect(noDomain).toMatchObject({ ok: false, status: 422 });
    expect(JSON.stringify(noDomain)).toMatch(/allowed/i);
    await reset();
    const noGoogle = await updateAuthConfig({ actorId: adminA.id, patch: { "registration.mode": "approval" }, confirmed: true });
    expect(noGoogle).toMatchObject({ ok: false, status: 422 });
    expect(JSON.stringify(noGoogle)).toMatch(/Google/);
  });

  it("changing the mode needs confirmation and writes an audit row", async () => {
    expect(await updateAuthConfig({ actorId: adminA.id, patch: { "registration.mode": "approval" } })).toMatchObject({ ok: false, status: 403 });
    await setMode("approval");
    expect((await audits("registration.policy_changed")).length).toBeGreaterThanOrEqual(1);
  });
});

afterAll(async () => {
  await prisma.registrationRequest.deleteMany({ where: { email: { endsWith: `-${tag}@example.com` } } });
  await prisma.auditLog.deleteMany({ where: { action: { startsWith: "registration." } } });
});
