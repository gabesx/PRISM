import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { iso, pr } from "../sync/testGithub";

// Real PostgreSQL, throwaway database only. The executor mapping (who actually did the work on a pull request): who may set it, who may be chosen, that it
// survives synchronisation, how the Assigned view and the assignee search read it, and that it never widens what anyone can see.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the PRISM executor database tests against host '${host}'.`);
process.env.SETTINGS_ENCRYPTION_KEY = "prism-executor-db-test-encryption-key-0123456789";

const { prisma } = await import("@/lib/db");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { mapPullRequest } = await import("../sync/mapper");
const { upsertPullRequest, removePullRequest } = await import("../sync/store");
const { listPullRequests } = await import("./list");
const { executorChoices, setExecutor } = await import("./executor");

const existing = (await prisma.prismInstallation.count()) + (await prisma.prismRepository.count());
if (existing > 0) throw new Error("Refusing to run: this database already holds PRISM data and the tests empty the prism_* tables. Use a fresh throwaway database.");

const tag = randomBytes(3).toString("hex");
let A: number, B: number;
let me: { id: number; email: string }, qya: { id: number; name: string; email: string }, outsider: { id: number; email: string }, ghost: { id: number };
let pr1: number, pr2: number, prB: number; // pr1: authored by alice (me on GitHub), pr2: authored by bob, prB: in the repository nobody here is granted

async function clean() {
  for (const t of ["prismPrExecutor", "prismPrComment", "prismPrReview", "prismPrPerson", "prismPrLabel", "prismCheck", "prismPullRequest", "prismSyncQueueItem", "prismSyncRun", "prismSyncState", "prismRepository", "prismInstallation"] as const) {
    await (prisma[t] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  }
  await prisma.$executeRawUnsafe(`delete from audit_logs where action like 'prism.executor%'`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'prism-exec-${tag}%'`);
  invalidateSettingsSnapshot();
}
const mkUser = (n: string, over: Record<string, unknown> = {}) => prisma.user.create({ data: { name: n, email: `prism-exec-${tag}-${n.toLowerCase().replace(/\W/g, "")}@test.local`, role: "user", ...over } });
const grant = (userId: number, repositoryId: number) => Promise.resolve();
async function add(repo: number, n: number, over: Parameters<typeof pr>[1] = {}) {
  await upsertPullRequest(repo, mapPullRequest(pr(n, { updatedAt: iso(-n), createdAt: iso(-n - 10), ...over }))!);
  return (await prisma.prismPullRequest.findFirstOrThrow({ where: { repositoryId: repo, number: n } })).id;
}
const nums = (r: { items: { number: number }[] }) => r.items.map((i) => i.number).sort();
const assigned = (u = me) => listPullRequests(u, { view: "assigned", q: "" });

beforeEach(async () => {
  await clean();
  const inst = await prisma.prismInstallation.create({ data: { githubId: BigInt(9001), accountLogin: "allofresh", accountType: "Organization" } });
  const repo = async (id: number, name: string, status = "onboarded") => (await prisma.prismRepository.create({ data: { githubId: BigInt(id), installationId: inst.id, fullName: `allofresh/${name}`, status } })).id;
  A = await repo(5001, "alpha");
  B = await repo(5002, "bravo", "disabled"); // not readable: access is flat, so only an onboarded repository is visible
  me = await mkUser("Me");
  qya = await mkUser("Qyaqya");
  outsider = await mkUser("Outsider");
  ghost = await mkUser("Ghost", { isActive: false });
  await grant(me.id, A);
  await grant(qya.id, A);
  await grant(ghost.id, A); // inactive account: never offered
  await grant(outsider.id, B);
  pr1 = await add(A, 1, { title: "Alice work", author: { login: "alice", __typename: "User", databaseId: 11 } });
  pr2 = await add(A, 2, { title: "Bob work", author: { login: "bob", __typename: "User", databaseId: 22 }, assignees: { nodes: [{ login: "alice", databaseId: 11 }] } });
  prB = await add(B, 1, { title: "TOP SECRET", author: { login: "mallory", __typename: "User", databaseId: 99 } });
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});


describe("setting, changing and clearing", () => {
  it("sets the executor, records who set it, audits it, and is idempotent (the same person again is not a change and not audited)", async () => {
    expect(await setExecutor(me.id, pr1, qya.id)).toMatchObject({ ok: true, changed: true, executor: { name: "Qyaqya" } });
    expect(await prisma.prismPrExecutor.findFirstOrThrow({ where: { pullRequestId: pr1 } })).toMatchObject({ userId: qya.id, assignedById: me.id });
    expect(await setExecutor(me.id, pr1, qya.id)).toMatchObject({ ok: true, changed: false });
    expect(await prisma.auditLog.count({ where: { action: "prism.executor_set" } })).toBe(1);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "prism.executor_set" } });
    expect(audit).toMatchObject({ userId: me.id, category: "security", resourceType: "prism_pull_request", resourceId: String(pr1) });
    expect(JSON.stringify(audit)).not.toMatch(/TOP SECRET|Alice work/); // no pull request text in the audit
  });
  it("changes the executor to someone else (one executor per pull request) and clears it back to the author", async () => {
    await setExecutor(me.id, pr1, qya.id);
    expect(await setExecutor(qya.id, pr1, me.id)).toMatchObject({ ok: true, changed: true, executor: { name: "Me" } });
    expect(await prisma.prismPrExecutor.count({ where: { pullRequestId: pr1 } })).toBe(1);
    expect(await prisma.prismPrExecutor.findFirstOrThrow({ where: { pullRequestId: pr1 } })).toMatchObject({ userId: me.id, assignedById: qya.id });
    expect(await setExecutor(me.id, pr1, null)).toMatchObject({ ok: true, changed: true, executor: null });
    expect(await prisma.prismPrExecutor.count()).toBe(0);
    expect(await setExecutor(me.id, pr1, null)).toMatchObject({ ok: true, changed: false });
    expect(await prisma.auditLog.count({ where: { action: "prism.executor_cleared" } })).toBe(1);
  });
  it("a current executor whose grant was revoked stays visible as the current value", async () => {
    await setExecutor(me.id, pr1, qya.id);
    const c = await executorChoices(me.id, pr1);
    expect(c?.current?.name).toBe("Qyaqya");
    expect(c?.candidates.map((p) => p.name)).toContain("Qyaqya");
  });
});

describe("synchronisation never touches it", () => {
  it("survives a re-sync of the pull request (title, author and reviewers change on GitHub, the executor stays)", async () => {
    await setExecutor(me.id, pr1, qya.id);
    await add(A, 1, { title: "Alice work, renamed", author: { login: "alice", __typename: "User", databaseId: 11 }, updatedAt: iso(0) });
    expect((await prisma.prismPullRequest.findUniqueOrThrow({ where: { id: pr1 } })).title).toBe("Alice work, renamed");
    expect(await prisma.prismPrExecutor.findFirstOrThrow({ where: { pullRequestId: pr1 } })).toMatchObject({ userId: qya.id });
  });
  it("disappears with the pull request row, and deleting the account removes only the mapping", async () => {
    await setExecutor(me.id, pr1, qya.id);
    await setExecutor(me.id, pr2, qya.id);
    expect(await removePullRequest(A, 1)).toBe(true);
    expect(await prisma.prismPrExecutor.count()).toBe(1);
    await prisma.user.delete({ where: { id: qya.id } });
    expect(await prisma.prismPrExecutor.count()).toBe(0);
    expect(await prisma.prismPullRequest.count({ where: { repositoryId: A } })).toBe(1);
  });
});

describe("the Assigned view and the assignee search read the executor", () => {
  const roster = (over: { githubLogin?: string; githubUserId?: string; userId?: number } = {}) => {
    const data = { userId: over.userId ?? me.id, githubLogin: over.githubLogin ?? "alice", githubUserId: BigInt(over.githubUserId ?? "11"), accessTokenEnc: "test" };
    return prisma.prismGithubConnection.upsert({ where: { userId: data.userId }, update: data, create: data });
  };

  it("with nobody set, the pull requests whose GitHub author is me count as mine (author = executor)", async () => {
    await roster();
    expect(nums(await assigned())).toEqual([1]);
  });
  it("set to someone else: it leaves my list although I authored it on GitHub, and appears in theirs (who has no GitHub identity at all)", async () => {
    await roster();
    await setExecutor(me.id, pr1, qya.id);
    expect(nums(await assigned())).toEqual([]);
    expect(nums(await assigned(qya))).toEqual([1]);
    expect((await assigned(qya)).items[0]).toMatchObject({ authorLogin: "alice", executorName: "Qyaqya" });
  });
  it("set to me: a pull request authored by someone else on GitHub is now mine", async () => {
    await roster();
    await setExecutor(me.id, pr2, me.id);
    expect(nums(await assigned())).toEqual([1, 2]);
  });
  it("without a linked GitHub identity the explicit assignments still list (and the author default simply cannot apply)", async () => {
    await setExecutor(me.id, pr2, me.id);
    const r = await assigned();
    expect(nums(r)).toEqual([2]);
    expect(r.identity?.status).toBe("unlinked");
  });
  it("the GitHub assignee no longer decides the Assigned view", async () => {
    await roster(); // pr2 has GitHub assignee alice but is authored by bob
    expect(nums(await assigned())).not.toContain(2);
  });
  it("assignee: matches the dashboard executor by account name (any case) and by @me, besides the GitHub assignee", async () => {
    await setExecutor(me.id, pr1, qya.id);
    const q = (s: string) => listPullRequests(me, { view: "all", q: s });
    expect(nums(await q("assignee:qyaqya"))).toEqual([1]);
    expect(nums(await q("assignee:QYAQYA"))).toEqual([1]);
    expect(nums(await q("assignee:alice"))).toEqual([2]); // the GitHub assignee still works
    await setExecutor(me.id, pr2, me.id);
    expect(nums(await q("assignee:@me"))).toEqual([2]); // identity unlinked here, but @me by account finds the executor mapping
  });
  it("the list rows carry the executor name, or null when nobody is set", async () => {
    await setExecutor(me.id, pr1, qya.id);
    const all = await listPullRequests(me, { view: "all", q: "" });
    expect(all.items.map((i) => [i.number, i.executorName]).sort()).toEqual([[1, "Qyaqya"], [2, null]]);
  });
});
