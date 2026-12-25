import { createPrivateKey, randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Real PostgreSQL, throwaway database only (the same refusal as the other database tests). Covers what a mock cannot: the leased inbox under
// real row locks and clocks, the partial unique index on grants, and default-deny scope through real joins.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the PRISM database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}
process.env.SETTINGS_ENCRYPTION_KEY = "prism-db-test-encryption-key-0123456789";

const { prisma } = await import("@/lib/db");
const inbox = await import("./inbox");
const { LEASE_MS, MAX_DELIVERY_ATTEMPTS } = await import("./constants");
const { grantLevelFor, readableRepositories } = await import("./scope");
const { setRepositoryStatus } = await import("./repositories");
const { reconcileOne, runReconciliation, upsertInstallation } = await import("./installations");
const { prismTick, sweepInbox } = await import("./process");
const { clearTokenCache } = await import("./github/app");
const { setSetting, invalidateSettingsSnapshot } = await import("@/lib/settings");
const { PKCS1_PEM } = await import("./testKeys");

// These tests empty the prism_* tables and the prism.* settings between cases. Refuse to start on a database that already holds PRISM data
// (a developer's local database, or a throwaway one that was being used by hand): the other database tests only remove rows they created,
// these cannot, so the safe rule is "empty throwaway database only".
const existing = (await prisma.prismInstallation.count()) + (await prisma.prismRepository.count()) + (await prisma.prismWebhookDelivery.count());
if (existing > 0) throw new Error("Refusing to run the PRISM database tests: this database already holds PRISM data and the tests empty the prism_* tables. Use a fresh throwaway database.");

const tag = randomBytes(3).toString("hex");
const creds = { appId: "424242", privateKey: createPrivateKey(PKCS1_PEM) };
const T0 = new Date("2026-11-07T10:00:00.000Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
let seq = 0;
const uid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;

async function clean() {
  await prisma.prismWebhookDelivery.deleteMany({});
  await prisma.prismRepository.deleteMany({});
  await prisma.prismInstallation.deleteMany({});
  await prisma.$executeRawUnsafe(`delete from audit_logs where action like 'prism.%'`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'prism-${tag}-%@test.local'`);
  await prisma.$executeRawUnsafe(`delete from settings where key like 'prism.%'`);
  invalidateSettingsSnapshot(); // settings are cached in-process for a few seconds; a raw delete does not clear that
}
const makeUser = (n: string, over: Record<string, unknown> = {}) =>
  prisma.user.create({ data: { name: `Prism ${n}`, email: `prism-${tag}-${n}@test.local`, role: "user", ...over } });
async function world() {
  const inst = await prisma.prismInstallation.create({ data: { githubId: BigInt(9001), accountLogin: "allofresh", accountType: "Organization" } });
  const repo = await prisma.prismRepository.create({ data: { githubId: BigInt(5001), installationId: inst.id, fullName: "allofresh/wms", status: "onboarded" } });
  return { inst, repo };
}
const delivery = (event = "ping") => ({ deliveryId: uid(), event: event as "ping", action: null, installationGithubId: null, payload: { installation: null, repositoryCounts: { listed: 0, added: 0, removed: 0 } }, payloadSha256: "a".repeat(64) });

beforeEach(async () => {
  clearTokenCache();
  await clean();
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("webhook inbox: durable and idempotent", () => {
  it("stores a delivery once; a redelivery with the same id is reported as a duplicate and adds no row", async () => {
    const d = delivery();
    expect(await inbox.recordDelivery(d)).toBe("recorded");
    expect(await inbox.recordDelivery(d)).toBe("duplicate");
    expect(await prisma.prismWebhookDelivery.count()).toBe(1);
  });
  it("two simultaneous intakes of one delivery id store exactly one row", async () => {
    const d = delivery();
    const r = await Promise.all([inbox.recordDelivery(d), inbox.recordDelivery(d), inbox.recordDelivery(d)]);
    expect(r.filter((x) => x === "recorded")).toHaveLength(1);
    expect(await prisma.prismWebhookDelivery.count()).toBe(1);
  });
});

describe("webhook inbox: leased processing recovers abandoned deliveries", () => {
  it("a claim takes the delivery for the lease; nobody else can claim it while the lease is held", async () => {
    await inbox.recordDelivery(delivery());
    const a = await inbox.claimDeliveries(10, T0);
    expect(a).toHaveLength(1);
    expect(a[0].attempts).toBe(1);
    expect(await inbox.claimDeliveries(10, at(60))).toHaveLength(0); // lease (5 min) still held
  });
  it("a worker that died: once its lease lapses, another worker takes the delivery over (attempt 2) and the dead one's token no longer counts", async () => {
    await inbox.recordDelivery(delivery());
    const [dead] = await inbox.claimDeliveries(10, T0);
    const [taken] = await inbox.claimDeliveries(10, new Date(T0.getTime() + LEASE_MS + 1000));
    expect(taken.id).toBe(dead.id);
    expect(taken.attempts).toBe(2);
    expect(taken.leaseToken).not.toBe(dead.leaseToken);
    expect(await inbox.completeDelivery(dead.id, dead.leaseToken, at(400))).toBe(false); // lease lost: writes nothing
    expect((await prisma.prismWebhookDelivery.findUnique({ where: { id: dead.id } }))?.status).toBe("processing");
    expect(await inbox.completeDelivery(taken.id, taken.leaseToken, at(400))).toBe(true);
    expect((await prisma.prismWebhookDelivery.findUnique({ where: { id: dead.id } }))?.status).toBe("done");
  });
  it("gives up after the last attempt: a lapsed lease with no attempts left ends as failed, not claimed forever", async () => {
    await inbox.recordDelivery(delivery());
    let now = T0;
    for (let i = 0; i < MAX_DELIVERY_ATTEMPTS; i++) {
      expect(await inbox.claimDeliveries(10, now)).toHaveLength(1);
      now = new Date(now.getTime() + LEASE_MS + 1000);
    }
    expect(await inbox.claimDeliveries(10, now)).toHaveLength(0);
    const row = (await prisma.prismWebhookDelivery.findFirst())!;
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(MAX_DELIVERY_ATTEMPTS);
    expect(row.leaseToken).toBeNull();
  });
  it("a failure with attempts left goes back to received for another try; with none left it is failed", async () => {
    await inbox.recordDelivery(delivery());
    const [c1] = await inbox.claimDeliveries(10, T0);
    expect(await inbox.failDelivery(c1.id, c1.leaseToken, c1.attempts, "server", at(1))).toBe(true);
    expect((await prisma.prismWebhookDelivery.findUnique({ where: { id: c1.id } }))?.status).toBe("received");
    await prisma.prismWebhookDelivery.update({ where: { id: c1.id }, data: { attempts: MAX_DELIVERY_ATTEMPTS - 1 } });
    const [c2] = await inbox.claimDeliveries(10, at(2));
    expect(c2.attempts).toBe(MAX_DELIVERY_ATTEMPTS);
    await inbox.failDelivery(c2.id, c2.leaseToken, c2.attempts, "server", at(3));
    const row = (await prisma.prismWebhookDelivery.findUnique({ where: { id: c2.id } }))!;
    expect(row.status).toBe("failed");
    expect(row.lastError).toBe("server");
  });
  it("concurrent workers never hold the same delivery (row locks, SKIP LOCKED)", async () => {
    for (let i = 0; i < 8; i++) await inbox.recordDelivery(delivery());
    const batches = await Promise.all([inbox.claimDeliveries(5, T0), inbox.claimDeliveries(5, T0), inbox.claimDeliveries(5, T0)]);
    const ids = batches.flat().map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(8);
  });
  it("prunes finished deliveries past retention and keeps recent and unfinished ones", async () => {
    await inbox.recordDelivery(delivery());
    await inbox.recordDelivery(delivery());
    await inbox.recordDelivery(delivery());
    const rows = await prisma.prismWebhookDelivery.findMany({ orderBy: { id: "asc" } });
    const old = new Date(T0.getTime() - 40 * 86_400_000);
    await prisma.prismWebhookDelivery.update({ where: { id: rows[0].id }, data: { status: "done", receivedAt: old } });
    await prisma.prismWebhookDelivery.update({ where: { id: rows[1].id }, data: { status: "received", receivedAt: old } });
    expect(await inbox.pruneDeliveries(T0)).toBe(1);
    expect(await prisma.prismWebhookDelivery.count()).toBe(2);
  });
});

describe("repository scope: every account may open every onboarded repository of an active installation", () => {
  it("a repository is readable (as commenter) for anyone only while it is onboarded and its installation is active", async () => {
    const { inst, repo } = await world();
    const u = await makeUser("a");
    const allowed = async () => (await grantLevelFor(u.id, repo.id)) !== null;
    expect(await allowed()).toBe(true);
    expect(await grantLevelFor(u.id, repo.id)).toBe("commenter");
    expect((await readableRepositories(u.id)).map((r) => r.fullName)).toEqual(["allofresh/wms"]);
    for (const status of ["disabled", "removed", "discovered"]) {
      await prisma.prismRepository.update({ where: { id: repo.id }, data: { status } });
      expect(await allowed(), status).toBe(false);
    }
    await prisma.prismRepository.update({ where: { id: repo.id }, data: { status: "onboarded" } });
    for (const status of ["suspended", "uninstalled"]) {
      await prisma.prismInstallation.update({ where: { id: inst.id }, data: { status } });
      expect(await allowed(), status).toBe(false);
    }
  });
});

describe("onboarding (audited)", () => {
  it("onboarding moves only along discovered/disabled -> onboarded -> disabled; removed can never be onboarded by hand; audited", async () => {
    const { inst } = await world();
    const admin = await makeUser("admin", { role: "admin" });
    const r = await prisma.prismRepository.create({ data: { githubId: BigInt(5100), installationId: inst.id, fullName: "allofresh/x", status: "discovered" } });
    expect(await setRepositoryStatus(r.id, "disabled", admin.id)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await setRepositoryStatus(r.id, "onboarded", admin.id)).toEqual({ ok: true, status: "onboarded" });
    expect(await setRepositoryStatus(r.id, "disabled", admin.id)).toEqual({ ok: true, status: "disabled" });
    expect(await setRepositoryStatus(r.id, "onboarded", admin.id)).toEqual({ ok: true, status: "onboarded" });
    await prisma.prismRepository.update({ where: { id: r.id }, data: { status: "removed" } });
    expect(await setRepositoryStatus(r.id, "onboarded", admin.id)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await setRepositoryStatus(424242, "onboarded", admin.id)).toEqual({ ok: false, reason: "not_found" });
    await prisma.prismInstallation.update({ where: { id: inst.id }, data: { status: "suspended" } });
    const d = await prisma.prismRepository.create({ data: { githubId: BigInt(5101), installationId: inst.id, fullName: "allofresh/y", status: "discovered" } });
    expect(await setRepositoryStatus(d.id, "onboarded", admin.id)).toEqual({ ok: false, reason: "installation_inactive" });
    expect(await prisma.auditLog.count({ where: { action: { in: ["prism.repository_onboarded", "prism.repository_disabled"] } } })).toBe(3); // onboarded, disabled, onboarded again: the refused changes leave no trace
  });
});

// A fake GitHub: installation listing, token minting, repository listing, controlled per test. Records every request it receives.
function fakeGithub(state: { installations: unknown[]; repos: Record<string, unknown[] | number>; tokenStatus?: number; repoPages?: number }) {
  const seen: { method: string; path: string }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    seen.push({ method: init?.method ?? "GET", path: u.pathname });
    if (u.host !== "api.github.com") throw new Error(`unexpected host ${u.host}`);
    if (u.pathname === "/app/installations") return new Response(JSON.stringify(state.installations), { status: 200 });
    const tok = u.pathname.match(/^\/app\/installations\/(\d+)\/access_tokens$/);
    if (tok) return state.tokenStatus && state.tokenStatus !== 201 ? new Response("{}", { status: state.tokenStatus }) : new Response(JSON.stringify({ token: `tok-${tok[1]}`, expires_at: "2026-11-07T12:00:00Z" }), { status: 201 });
    if (u.pathname === "/installation/repositories") {
      const auth = String((init?.headers as Record<string, string>).Authorization);
      const list = state.repos[auth.replace("Bearer tok-", "")] ?? [];
      if (typeof list === "number") return new Response("{}", { status: list });
      const page = Number(u.searchParams.get("page"));
      const slice = list.slice((page - 1) * 100, page * 100);
      return new Response(JSON.stringify({ total_count: list.length, repositories: slice }), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  };
  return { f: f as never, seen };
}
const ghRepo = (id: number, name: string) => ({ id, full_name: `allofresh/${name}`, private: true, archived: false, default_branch: "main" });
const ghInst = (id: number, login = "allofresh", extra: Record<string, unknown> = {}) => ({ id, account: { login, type: "Organization" }, repository_selection: "selected", permissions: { metadata: "read" }, ...extra });

describe("reconciliation: GitHub is the source of truth, not the webhooks", () => {
  it("discovers the trusted installation and its repositories as `discovered` (no access); ignores installations of other accounts", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    const gh = fakeGithub({ installations: [ghInst(9001), ghInst(9002, "someone-else")], repos: { "9001": [ghRepo(1, "wms"), ghRepo(2, "mcs")] } });
    const r = await runReconciliation({ creds, fetch: gh.f, now: () => T0.getTime() });
    expect(r).toMatchObject({ ok: true, installations: 1, failed: 0 });
    expect((await prisma.prismInstallation.findMany()).map((i) => String(i.githubId))).toEqual(["9001"]);
    const repos = await prisma.prismRepository.findMany({ orderBy: { fullName: "asc" } });
    expect(repos.map((x) => [x.fullName, x.status])).toEqual([["allofresh/mcs", "discovered"], ["allofresh/wms", "discovered"]]);
    expect(gh.seen.every((s) => s.method === "GET" || s.path.endsWith("/access_tokens"))).toBe(true); // reads, plus token minting only
  });
  it("does nothing until an account is chosen", async () => {
    const gh = fakeGithub({ installations: [ghInst(9001)], repos: {} });
    expect(await runReconciliation({ creds, fetch: gh.f })).toMatchObject({ ok: false, error: "account_not_chosen" });
    expect(gh.seen).toHaveLength(0);
    expect(await prisma.prismInstallation.count()).toBe(0);
  });
  it("marks repositories GitHub no longer lists as removed (access ends) and audits it; a repository that returns must be onboarded again", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    const gh = fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms"), ghRepo(2, "mcs")] } });
    await runReconciliation({ creds, fetch: gh.f });
    const admin = await makeUser("admin", { role: "admin" });
    const u = await makeUser("a");
    const mcs = (await prisma.prismRepository.findFirst({ where: { fullName: "allofresh/mcs" } }))!;
    await setRepositoryStatus(mcs.id, "onboarded", admin.id);
    expect(await grantLevelFor(u.id, mcs.id)).toBe("commenter");

    gh.seen.length = 0;
    const gone = fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms")] } });
    clearTokenCache();
    await runReconciliation({ creds, fetch: gone.f });
    expect((await prisma.prismRepository.findUnique({ where: { id: mcs.id } }))?.status).toBe("removed");
    expect(await grantLevelFor(u.id, mcs.id)).toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "prism.repository_removed" } })).toBe(1);

    clearTokenCache();
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms"), ghRepo(2, "mcs")] } }).f });
    const back = (await prisma.prismRepository.findUnique({ where: { id: mcs.id } }))!;
    expect(back.status).toBe("discovered"); // NOT onboarded: the old decision does not carry over
    expect(await grantLevelFor(u.id, mcs.id)).toBeNull();
  });
  it("an INCOMPLETE listing (page cap) never marks anything removed", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    const first = Array.from({ length: 2100 }, (_, i) => ghRepo(i + 1, `r${i + 1}`));
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: { "9001": first.slice(0, 5) } }).f });
    const before = await prisma.prismRepository.count({ where: { status: { not: "removed" } } });
    expect(before).toBe(5);
    clearTokenCache();
    // 21 full pages of other repositories: the 20-page cap is hit, the five known ones are not in what was read
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: { "9001": first.slice(100) } }).f });
    expect(await prisma.prismRepository.count({ where: { fullName: { in: first.slice(0, 5).map((r) => r.full_name) }, status: "removed" } })).toBe(0);
  });
  it("an installation GitHub no longer lists, or answers 404 for, is uninstalled and all its repositories are removed", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms")] } }).f });
    clearTokenCache();
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [], repos: {} }).f });
    expect((await prisma.prismInstallation.findFirst())?.status).toBe("uninstalled");
    expect((await prisma.prismRepository.findFirst())?.status).toBe("removed");

    await clean();
    await setSetting("prism.github.account_login", "allofresh");
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms")] } }).f });
    clearTokenCache();
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: {}, tokenStatus: 404 }).f });
    expect((await prisma.prismInstallation.findFirst())?.status).toBe("uninstalled");
  });
  it("records a failed check on the installation without changing what is known, and rate limiting is recorded as such", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms")] } }).f, now: () => T0.getTime() });
    clearTokenCache();
    const bad = await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: {}, tokenStatus: 403 }).f, now: () => at(60).getTime() });
    expect(bad.ok).toBe(false);
    const inst = (await prisma.prismInstallation.findFirst())!;
    expect(inst.lastErrorCode).toBe("forbidden");
    expect(inst.lastOkAt?.getTime()).toBe(T0.getTime());
    expect((await prisma.prismRepository.findFirst())?.status).toBe("discovered"); // unchanged
    clearTokenCache();
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: {}, tokenStatus: 429 }).f });
    expect((await prisma.prismInstallation.findFirst())?.lastErrorCode).toBe("rate_limited");
  });
  it("records an installation's reported permissions so the health check can see drift", async () => {
    await upsertInstallation({ githubId: "9001", accountLogin: "allofresh", accountType: "Organization", suspended: false, repositorySelection: "selected", permissions: { metadata: "read", pull_requests: "write" } });
    const row = (await prisma.prismInstallation.findFirst())!;
    expect(JSON.parse(row.permissions!)).toEqual({ metadata: "read", pull_requests: "write" });
    expect(await prisma.auditLog.count({ where: { action: "prism.installation_changed" } })).toBe(1);
  });
  it("reconcileOne on a still-healthy installation is idempotent", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    const state = { installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms")] } };
    await runReconciliation({ creds, fetch: fakeGithub(state).f });
    const inst = (await prisma.prismInstallation.findFirst())!;
    clearTokenCache();
    expect(await reconcileOne({ id: inst.id, githubId: inst.githubId }, { creds, fetch: fakeGithub(state).f })).toEqual({ ok: true, error: null });
    expect(await prisma.prismRepository.count()).toBe(1);
  });
});

/** The App credentials as saved in Settings, for the paths that read them there. */
async function saveCredentials() {
  await setSetting("prism.github.app_id", creds.appId);
  await setSetting("prism.github.private_key", Buffer.from(PKCS1_PEM).toString("base64"));
}

describe("the hourly tick", () => {
  it("names the parts that failed, by code, and still runs the others", async () => {
    await saveCredentials();
    await setSetting("prism.enabled", true);
    await setSetting("prism.github.account_login", "allofresh");
    const r = await prismTick({ fetch: (async () => new Response("{}", { status: 401 })) as never });
    expect(r.problems).toEqual(["reconcile: unauthorized"]);
    expect(r.housekeeping).not.toBeNull();
  });
});

describe("reconciliation asked for while one is running", () => {
  it("waits for a fresh run that sees the change, shared by everyone who asked meanwhile", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    const before = fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms")] } });
    const after = fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms"), ghRepo(2, "mcs")] } });
    const first = runReconciliation({ creds, fetch: before.f });
    const late = [runReconciliation({ creds, fetch: after.f }), runReconciliation({ creds, fetch: after.f })]; // told about mcs while the first run was reading
    expect(await first).toMatchObject({ ok: true, installations: 1 });
    expect(await Promise.all(late)).toEqual([expect.objectContaining({ ok: true, installations: 1 }), expect.objectContaining({ ok: true, installations: 1 })]);
    expect(await prisma.prismRepository.count({ where: { fullName: "allofresh/mcs" } })).toBe(1);
    expect(after.seen.filter((s) => s.path === "/app/installations")).toHaveLength(1); // one run, not two
  });
  it("a failed run does not block the ones after it", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    const bad = runReconciliation({ creds, fetch: (async () => new Response("{}", { status: 401 })) as never });
    const good = runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms")] } }).f });
    expect((await bad).ok).toBe(false);
    expect((await good).ok).toBe(true);
  });
});

describe("webhook processing end to end (inbox -> state)", () => {
  const installationEvent = (action: string, extra: Record<string, unknown> = {}) => ({
    ...delivery("installation"),
    event: "installation" as const,
    action,
    installationGithubId: "9001",
    payload: { installation: { id: "9001", accountLogin: "allofresh", accountType: "Organization" as const, repositorySelection: "selected" as const }, repositoryCounts: { listed: 0, added: 0, removed: 0 }, ...extra },
  });

  it("an `installation deleted` delivery uninstalls it and removes its repositories; a replay changes nothing more", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    await runReconciliation({ creds, fetch: fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms")] } }).f });
    const d = installationEvent("deleted");
    await inbox.recordDelivery(d);
    expect(await inbox.recordDelivery(d)).toBe("duplicate");
    const r = await sweepInbox({}, T0);
    expect(r).toMatchObject({ claimed: 1, done: 1, failed: 0 });
    expect((await prisma.prismInstallation.findFirst())?.status).toBe("uninstalled");
    expect((await prisma.prismRepository.findFirst())?.status).toBe("removed");
    expect(await prisma.prismWebhookDelivery.count({ where: { status: "done" } })).toBe(1);
  });
  it("a late `suspend` delivery does not outlive the truth: GitHub is asked again, and says the installation is active", async () => {
    await saveCredentials();
    await setSetting("prism.github.account_login", "allofresh");
    const gh = fakeGithub({ installations: [ghInst(9001)], repos: { "9001": [ghRepo(1, "wms")] } });
    await runReconciliation({ creds, fetch: gh.f });
    await inbox.recordDelivery(installationEvent("suspend"));
    expect(await sweepInbox({ fetch: gh.f }, T0)).toMatchObject({ done: 1, failed: 0 });
    expect((await prisma.prismInstallation.findFirst())?.status).toBe("active");
  });
  it("a delivery for an account that is not the trusted one is finished without effect", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    const d = installationEvent("created");
    d.payload.installation.accountLogin = "someone-else";
    await inbox.recordDelivery(d);
    expect(await sweepInbox({}, T0)).toMatchObject({ done: 1 });
    expect(await prisma.prismInstallation.count()).toBe(0);
  });
  it("a failure is retried by a later sweep and eventually fails for good, never lost silently", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    delete process.env.PRISM_GITHUB_APP_ID; // reconciliation cannot run: the handler throws app_id_missing
    await inbox.recordDelivery(installationEvent("created"));
    const first = await sweepInbox({}, T0);
    expect(first).toMatchObject({ claimed: 1, done: 0, failed: 1 });
    expect((await prisma.prismWebhookDelivery.findFirst())?.status).toBe("received");
    expect((await prisma.prismWebhookDelivery.findFirst())?.lastError).toBe("app_id_missing");
    for (let i = 1; i < MAX_DELIVERY_ATTEMPTS; i++) await sweepInbox({}, at(i * 10));
    const row = (await prisma.prismWebhookDelivery.findFirst())!;
    expect(row.status).toBe("failed");
    expect(row.attempts).toBe(MAX_DELIVERY_ATTEMPTS);
  });
  it("a delivery whose worker died mid-processing is finished by the next sweep once the lease lapses", async () => {
    await setSetting("prism.github.account_login", "allofresh");
    await inbox.recordDelivery(installationEvent("deleted"));
    await inbox.claimDeliveries(10, T0); // a worker took it and died
    expect(await sweepInbox({}, at(60))).toMatchObject({ claimed: 0 });
    expect(await sweepInbox({}, new Date(T0.getTime() + LEASE_MS + 5000))).toMatchObject({ claimed: 1, done: 1 });
  });
});
