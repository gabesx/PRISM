import { createPrivateKey, randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeGithub, iso, PHASE_B_PERMISSIONS_JSON, pr } from "../sync/testGithub";

// Real PostgreSQL, throwaway database only. The pull request page loaders against real rows: nothing outside the person's grants can be loaded, a
// revoked grant stops the next call, and the on-demand commit list is authorised BEFORE the cache or GitHub is consulted.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the PRISM detail database tests against host '${host}'.`);
process.env.SETTINGS_ENCRYPTION_KEY = "prism-detail-db-test-encryption-key-0123456789";
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(f: T) => f }));

const { prisma } = await import("@/lib/db");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { PKCS1_PEM } = await import("../testKeys");
const { mapPullRequest } = await import("../sync/mapper");
const { upsertPullRequest } = await import("../sync/store");
const { loadPullRequest, loadConversation, loadCommits, clearCommitCache, loadFiles, clearFileCache, MAX_PATCH_CHARS } = await import("./detail");

const existing = (await prisma.prismInstallation.count()) + (await prisma.prismRepository.count());
if (existing > 0) throw new Error("Refusing to run: this database already holds PRISM data and the tests empty the prism_* tables. Use a fresh throwaway database.");

const tag = randomBytes(3).toString("hex");
const ENV = { PRISM_GITHUB_APP_ID: "424242", PRISM_GITHUB_APP_PRIVATE_KEY_B64: Buffer.from(PKCS1_PEM).toString("base64") };
const saved: Record<string, string | undefined> = {};
let A: number, B: number;
let me: { id: number };
let other: { id: number };
let gh: FakeGithub;
let aId: number, bId: number;
const sha = (c: string) => c.repeat(40).slice(0, 40);
void createPrivateKey;

async function clean() {
  for (const t of ["prismPrComment", "prismPrReview", "prismPrPerson", "prismPrLabel", "prismCheck", "prismPullRequest", "prismSyncQueueItem", "prismSyncRun", "prismSyncState", "prismRepositoryGrant", "prismRepository", "prismInstallation"] as const) {
    await (prisma[t] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  }
  await prisma.$executeRawUnsafe(`delete from users where email like 'prism-detail-${tag}%'`);
  invalidateSettingsSnapshot();
}
const mkUser = (n: string) => prisma.user.create({ data: { name: n, email: `prism-detail-${tag}-${n.toLowerCase()}@test.local`, role: "user" } });
const deps = () => ({ fetch: gh.fetch as never, sleep: async () => undefined });

beforeEach(async () => {
  for (const k of Object.keys(ENV)) saved[k] = process.env[k];
  Object.assign(process.env, ENV);
  await clean();
  clearCommitCache();
  clearFileCache();
  gh = new FakeGithub();
  const inst = await prisma.prismInstallation.create({ data: { githubId: BigInt(9001), accountLogin: "allofresh", accountType: "Organization", permissions: PHASE_B_PERMISSIONS_JSON, lastOkAt: new Date(), lastCheckedAt: new Date() } });
  const repo = async (id: number, name: string) => (await prisma.prismRepository.create({ data: { githubId: BigInt(id), installationId: inst.id, fullName: `allofresh/${name}`, status: "onboarded" } })).id;
  A = await repo(5001, "alpha");
  B = await repo(5002, "bravo");
  me = await mkUser("Me");
  other = await mkUser("Other");
  await prisma.prismRepositoryGrant.create({ data: { userId: me.id, repositoryId: A, level: "viewer" } });
  await prisma.prismRepositoryGrant.create({ data: { userId: other.id, repositoryId: B, level: "viewer" } });
  await upsertPullRequest(A, mapPullRequest(pr(1, { title: "Alpha change", headRefOid: sha("a"), body: "alpha body", updatedAt: iso(-1), createdAt: iso(-5), comments: { totalCount: 1 }, reviews: { totalCount: 1, nodes: [{ databaseId: 1, state: "APPROVED", submittedAt: iso(-1), author: { login: "Eve", __typename: "User", databaseId: 5 } }] } } as never))!);
  await upsertPullRequest(B, mapPullRequest(pr(1, { title: "Bravo secret", headRefOid: sha("b"), body: "bravo secret body", updatedAt: iso(-1), createdAt: iso(-5) } as never))!);
  aId = (await prisma.prismPullRequest.findFirstOrThrow({ where: { repositoryId: A } })).id;
  bId = (await prisma.prismPullRequest.findFirstOrThrow({ where: { repositoryId: B } })).id;
  gh.commits.set("allofresh/alpha#1", [{ sha: sha("1"), commit: { message: "First\n\nbody line", author: { name: "Eve", date: "2026-11-01T00:00:00Z" } }, author: { login: "eve" } }, { sha: "not-a-sha", commit: { message: "bad" } }]);
  gh.commits.set("allofresh/bravo#1", [{ sha: sha("2"), commit: { message: "Secret commit" } }]);
  gh.files.set("allofresh/alpha#1", [
    { filename: "src/a.ts", status: "modified", additions: 1, deletions: 1, changes: 2, patch: "@@ -1,2 +1,2 @@\n keep\n-old\n+new" },
    { filename: "logo.png", status: "added", additions: 0, deletions: 0, changes: 0 },
    { filename: "new/name.ts", previous_filename: "old/name.ts", status: "renamed", additions: 0, deletions: 0, changes: 0 },
    { filename: "weird.ts", status: "surprise", additions: -5, deletions: Number.NaN, patch: "@@ -1 +1 @@\n+x" },
    { status: "added", patch: "no filename: dropped" },
  ]);
  gh.files.set("allofresh/bravo#1", [{ filename: "secret/plan.ts", status: "added", additions: 1, deletions: 0, patch: "@@ -0,0 +1 @@\n+TOP SECRET" }]);
  return async () => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  };
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("loadPullRequest / loadConversation: authorization", () => {
  it("returns the pull request to a person with a grant, and null for a pull request of a repository they have no grant on", async () => {
    expect(await loadPullRequest(me.id, aId)).toMatchObject({ title: "Alpha change", repository: "allofresh/alpha", number: 1 });
    expect(await loadPullRequest(me.id, bId)).toBeNull();
    expect(await loadConversation(me.id, bId)).toBeNull();
    expect(await loadCommits(me.id, bId, deps())).toBeNull();
    expect(gh.restPaths).toEqual([]);
  });
  it("returns null for unknown, zero, negative and fractional ids, and for a person with no grants at all", async () => {
    for (const id of [0, -1, 999999, 1.5, Number.NaN]) {
      expect(await loadPullRequest(me.id, id), String(id)).toBeNull();
      expect(await loadConversation(me.id, id), String(id)).toBeNull();
    }
    const nobody = await mkUser("Nobody");
    expect(await loadPullRequest(nobody.id, aId)).toBeNull();
  });
  it("an administrator without a grant sees nothing", async () => {
    const admin = await prisma.user.create({ data: { name: "Adm", email: `prism-detail-${tag}-adm@test.local`, role: "admin" } });
    expect(await loadPullRequest(admin.id, aId)).toBeNull();
    expect(await loadConversation(admin.id, aId)).toBeNull();
    expect(await loadCommits(admin.id, aId, deps())).toBeNull();
  });
  it("revocation, disabling the repository and a suspended installation take effect on the very next call", async () => {
    expect(await loadPullRequest(me.id, aId)).not.toBeNull();
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: me.id }, data: { revokedAt: new Date() } });
    expect(await loadPullRequest(me.id, aId)).toBeNull();
    expect(await loadConversation(me.id, aId)).toBeNull();
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: me.id }, data: { revokedAt: null } });
    expect(await loadPullRequest(me.id, aId)).not.toBeNull();
    await prisma.prismRepository.update({ where: { id: A }, data: { status: "disabled" } });
    expect(await loadPullRequest(me.id, aId)).toBeNull();
    await prisma.prismRepository.update({ where: { id: A }, data: { status: "onboarded" } });
    await prisma.prismInstallation.updateMany({ data: { status: "suspended" } });
    expect(await loadPullRequest(me.id, aId)).toBeNull();
  });
  it("reports synchronisation honestly: the conversation is 'not synced' until it was read from GitHub", async () => {
    expect((await loadConversation(me.id, aId))!.synced).toBe(false);
    await prisma.prismPullRequest.update({ where: { id: aId }, data: { conversationSyncedAt: new Date() } });
    expect((await loadConversation(me.id, aId))!.synced).toBe(true);
  });
});

describe("loadPullRequest: content", () => {
  it("summarises reviewers, checks (never 'passed' without checks) and an https-only GitHub link", async () => {
    const d = (await loadPullRequest(me.id, aId))!;
    expect(d.reviewers).toEqual([{ login: "Eve", state: "approved" }]);
    expect(d.checks.overall).toBe("none");
    expect(d.url === null || d.url.startsWith("https://github.com/")).toBe(true);
    expect(d.body).toBe("alpha body");
  });
  it("never includes another repository's content", async () => {
    expect(JSON.stringify(await loadPullRequest(me.id, aId))).not.toMatch(/secret|bravo/i);
    expect(JSON.stringify(await loadConversation(me.id, aId))).not.toMatch(/secret|bravo/i);
  });
});

describe("loadCommits: authorize first, then cache, then GitHub", () => {
  it("reads the commits through the read-only reader, dropping malformed entries, and serves the second call from the cache", async () => {
    const first = await loadCommits(me.id, aId, deps());
    expect(first).toMatchObject({ ok: true, cached: false });
    if (!first || !first.ok) throw new Error("ok expected");
    expect(first.commits.items).toHaveLength(1);
    expect(first.commits.items[0]).toMatchObject({ shortSha: sha("1").slice(0, 7), subject: "First", body: "body line", authorLogin: "eve", url: `https://github.com/allofresh/alpha/commit/${sha("1")}` });
    const before = gh.restPaths.length;
    const second = await loadCommits(me.id, aId, deps());
    expect(second).toMatchObject({ ok: true, cached: true });
    expect(gh.restPaths.length).toBe(before);
    expect(gh.tokenRequests.every((t) => JSON.stringify(t.permissions) === JSON.stringify({ metadata: "read", pull_requests: "read", checks: "read", statuses: "read" }))).toBe(true);
  });
  it("a cached list is NOT served to a person whose grant was revoked or who never had one", async () => {
    await loadCommits(me.id, aId, deps()); // warms the cache for alpha
    expect(await loadCommits(other.id, aId, deps())).toBeNull(); // other holds only bravo
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: me.id }, data: { revokedAt: new Date() } });
    expect(await loadCommits(me.id, aId, deps())).toBeNull();
  });
  it("a force push (new head commit) is never answered with the old list", async () => {
    await loadCommits(me.id, aId, deps());
    await prisma.prismPullRequest.update({ where: { id: aId }, data: { headSha: sha("c") } });
    gh.commits.set("allofresh/alpha#1", [{ sha: sha("3"), commit: { message: "After force push" } }]);
    const r = await loadCommits(me.id, aId, deps());
    expect(r).toMatchObject({ ok: true, cached: false });
    if (r && r.ok) expect(r.commits.items.map((c) => c.subject)).toEqual(["After force push"]);
  });
  it("answers with a short reason, never GitHub's response, when GitHub fails, and does not cache the failure", async () => {
    gh.failWith = { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 60) } };
    const r = await loadCommits(me.id, aId, deps());
    expect(r).toMatchObject({ ok: false });
    expect(Object.keys(r as object).sort()).toEqual(["ok", "reason"]);
    gh.failWith = null;
    expect(await loadCommits(me.id, aId, deps())).toMatchObject({ ok: true, cached: false });
  });
  it("says 'permissions' when the installation does not hold the Phase B set, and 'not_configured' without App credentials; GitHub is not called", async () => {
    await prisma.prismInstallation.updateMany({ data: { permissions: JSON.stringify({ metadata: "read" }) } });
    expect(await loadCommits(me.id, aId, deps())).toEqual({ ok: false, reason: "permissions" });
    expect(gh.restPaths).toEqual([]);
    await prisma.prismInstallation.updateMany({ data: { permissions: PHASE_B_PERMISSIONS_JSON } });
    delete process.env.PRISM_GITHUB_APP_ID;
    expect(await loadCommits(me.id, aId, deps())).toEqual({ ok: false, reason: "not_configured" });
  });
});

describe("loadFiles: authorize first, then cache, then GitHub", () => {
  it("returns nothing for a pull request outside the person's grants and never calls GitHub for it", async () => {
    expect(await loadFiles(me.id, bId, deps())).toBeNull();
    expect(await loadFiles(me.id, 999999, deps())).toBeNull();
    expect(await loadFiles(me.id, 1.5, deps())).toBeNull();
    const admin = await prisma.user.create({ data: { name: "Adm", email: `prism-detail-${tag}-adm2@test.local`, role: "admin" } });
    expect(await loadFiles(admin.id, aId, deps())).toBeNull();
    expect(gh.restPaths).toEqual([]);
  });
  it("reads the files through the read-only reader, keeps what is sound and normalises the rest", async () => {
    const r = await loadFiles(me.id, aId, deps());
    if (!r || !r.ok) throw new Error("ok expected");
    const files = r.data.list.files;
    expect(files.map((f) => f.path)).toEqual(["src/a.ts", "logo.png", "new/name.ts", "weird.ts"]); // the entry without a name is dropped
    expect(files[0]).toMatchObject({ status: "modified", additions: 1, deletions: 1, patchDropped: false });
    expect(files[1]).toMatchObject({ status: "added", patch: null });
    expect(files[2]).toMatchObject({ status: "renamed", previousPath: "old/name.ts" });
    expect(files[3]).toMatchObject({ status: "changed", additions: 0, deletions: 0 }); // unknown status, nonsense numbers
    expect(r.data.list.complete).toBe(true);
    expect(gh.restPaths.every((p) => p.startsWith("/repos/allofresh/alpha/pulls/1/files"))).toBe(true);
    expect(gh.tokenRequests.every((t) => JSON.stringify(t.permissions) === JSON.stringify({ metadata: "read", pull_requests: "read", checks: "read", statuses: "read" }))).toBe(true); // no Contents permission
    expect(JSON.stringify(r)).not.toMatch(/secret|bravo/i);
  });
  it("serves the second call from the cache, but only to someone still allowed; a force push is never answered with the old files", async () => {
    await loadFiles(me.id, aId, deps());
    const before = gh.restPaths.length;
    expect(await loadFiles(me.id, aId, deps())).toMatchObject({ ok: true, data: { cached: true } });
    expect(gh.restPaths.length).toBe(before);
    expect(await loadFiles(other.id, aId, deps())).toBeNull(); // holds only bravo, although alpha's files are cached
    await prisma.prismPullRequest.update({ where: { id: aId }, data: { headSha: sha("d") } });
    expect(await loadFiles(me.id, aId, deps())).toMatchObject({ ok: true, data: { cached: false } });
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: me.id }, data: { revokedAt: new Date() } });
    expect(await loadFiles(me.id, aId, deps())).toBeNull();
  });
  it("drops a patch above the per-file limit and says so, instead of loading it", async () => {
    gh.files.set("allofresh/alpha#1", [{ filename: "huge.ts", status: "added", additions: 1, patch: "@@ -0,0 +1 @@\n+" + "x".repeat(MAX_PATCH_CHARS + 1) }, { filename: "ok.ts", status: "added", patch: "@@ -0,0 +1 @@\n+y" }]);
    const r = await loadFiles(me.id, aId, deps());
    if (!r || !r.ok) throw new Error("ok expected");
    expect(r.data.list.files.map((f) => [f.path, f.patch === null, f.patchDropped])).toEqual([["huge.ts", true, true], ["ok.ts", false, false]]);
  });
  it("is incomplete when GitHub lists more files than PRISM reads", async () => {
    gh.files.set("allofresh/alpha#1", Array.from({ length: 1000 }, (_, i) => ({ filename: `f${i}.ts`, status: "added", additions: 1, patch: "@@ -0,0 +1 @@\n+x" })));
    const r = await loadFiles(me.id, aId, deps());
    if (!r || !r.ok) throw new Error("ok expected");
    expect(r.data.list.files).toHaveLength(1000);
    expect(r.data.list.complete).toBe(false);
  });
  it("carries the review threads from the database, grouped, with replies, and never another repository's", async () => {
    const c = (id: number, over: Record<string, unknown> = {}) => prisma.prismPrComment.create({ data: { pullRequestId: aId, kind: "review", githubId: BigInt(id), path: "src/a.ts", line: 2, originalLine: 2, side: "RIGHT", commitSha: "x", originalCommitSha: "x", diffHunk: "@@", outdated: false, body: `c${id}`, authorLogin: "eve", authorType: "User", createdAtSrc: new Date(Date.UTC(2026, 10, id)), updatedAtSrc: new Date(Date.UTC(2026, 10, id)), ...over } as never });
    await c(1);
    await c(2, { inReplyToGithubId: BigInt(1) });
    await c(3, { path: "other.ts", line: null, outdated: true });
    await prisma.prismPrComment.create({ data: { pullRequestId: aId, kind: "issue", githubId: BigInt(4), body: "conversation only", authorLogin: "x", createdAtSrc: new Date(), updatedAtSrc: new Date() } as never });
    const r = await loadFiles(me.id, aId, deps());
    if (!r || !r.ok) throw new Error("ok expected");
    expect(r.data.threads.map((t) => [t.rootId, t.comments.length, t.location.path])).toEqual([["1", 2, "src/a.ts"], ["3", 1, "other.ts"]]);
    expect(JSON.stringify(r.data.threads)).not.toContain("conversation only");
  });
  it("answers with a short reason when GitHub fails or the installation lacks the Phase B set, and does not cache a failure", async () => {
    gh.failWith = { status: 500 };
    const bad = await loadFiles(me.id, aId, deps());
    expect(bad).toMatchObject({ ok: false });
    expect(Object.keys(bad as object).sort()).toEqual(["ok", "reason"]);
    gh.failWith = null;
    expect(await loadFiles(me.id, aId, deps())).toMatchObject({ ok: true, data: { cached: false } });
    clearFileCache();
    await prisma.prismInstallation.updateMany({ data: { permissions: JSON.stringify({ metadata: "read" }) } });
    expect(await loadFiles(me.id, aId, deps())).toEqual({ ok: false, reason: "permissions" });
  });
});
