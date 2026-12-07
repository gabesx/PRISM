import { createPrivateKey, randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PURGE_AFTER_DAYS, QUEUE_MAX_ATTEMPTS } from "../constants";
import type { ClaimedDelivery } from "../inbox";
import { FakeGithub, FIXTURE_BASE, iso, PHASE_B_PERMISSIONS_JSON, pr } from "./testGithub";

// Real PostgreSQL, throwaway database only. Phase B synchronisation against a FAKE GitHub: it proves PRISM's own logic (idempotent writes,
// leases, resumption, rate-limit handling, retention, isolation); it proves NOTHING about how the real GitHub API answers.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the PRISM sync database tests against host '${host}'.`);
process.env.SETTINGS_ENCRYPTION_KEY = "prism-sync-db-test-encryption-key-0123456789";

const { prisma } = await import("@/lib/db");
const { setSetting, invalidateSettingsSnapshot } = await import("@/lib/settings");
const { PKCS1_PEM } = await import("../testKeys");
const store = await import("./store");
const queue = await import("./queue");
const engine = await import("./engine");
const { purgeInaccessible, purgeOrphanChecks } = await import("./purge");
const { syncStatus } = await import("./status");
const { processDelivery } = await import("../process");
const { setRepositoryStatus } = await import("../repositories");
const { healthSnapshot } = await import("../installations");
const { clearTokenCache } = await import("../github/app");
const { mapPullRequest, mapComment } = await import("./mapper");

const existing = (await prisma.prismInstallation.count()) + (await prisma.prismRepository.count());
if (existing > 0) throw new Error("Refusing to run: this database already holds PRISM data and the tests empty the prism_* tables. Use a fresh throwaway database.");

const creds = { appId: "424242", privateKey: createPrivateKey(PKCS1_PEM) };
const FULL = "allofresh/repo";
const OTHER = "allofresh/other";
let gh: FakeGithub;
let repoId: number;
let otherId: number;
const deps = (extra: Record<string, unknown> = {}) => ({ creds, fetch: gh.fetch as never, sleep: async () => undefined, ...extra });
const tag = randomBytes(3).toString("hex");

async function clean() {
  for (const t of ["prismPrComment", "prismPrReview", "prismPrPerson", "prismPrLabel", "prismCheck", "prismPullRequest", "prismSyncQueueItem", "prismSyncRun", "prismSyncState", "prismWebhookDelivery", "prismRepositoryGrant", "prismRepository", "prismInstallation"] as const) {
    await (prisma[t] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  }
  await prisma.$executeRawUnsafe(`delete from audit_logs where action like 'prism.%'`);
  await prisma.$executeRawUnsafe(`delete from settings where key like 'prism.%'`);
  invalidateSettingsSnapshot();
}
async function world(permissions = PHASE_B_PERMISSIONS_JSON, opts: { other?: boolean } = {}) {
  const inst = await prisma.prismInstallation.create({ data: { githubId: BigInt(9001), accountLogin: "allofresh", accountType: "Organization", permissions, lastOkAt: new Date(), lastCheckedAt: new Date() } });
  repoId = (await prisma.prismRepository.create({ data: { githubId: BigInt(5001), installationId: inst.id, fullName: FULL, status: "onboarded" } })).id;
  if (opts.other) otherId = (await prisma.prismRepository.create({ data: { githubId: BigInt(5002), installationId: inst.id, fullName: OTHER, status: "onboarded" } })).id;
  await setSetting("prism.enabled", true);
  await setSetting("prism.sync_enabled", true);
}
const delivery = (event: string, payload: object, action: string | null = null): ClaimedDelivery => ({ id: 1, deliveryId: tag, event, action, installationGithubId: null, payload: JSON.stringify({ installation: null, repositoryCounts: { listed: 0, added: 0, removed: 0 }, ...payload }), attempts: 1, leaseToken: "t" });
const qrows = () => prisma.prismSyncQueueItem.findMany({ where: { repositoryId: repoId }, orderBy: { prNumber: "asc" } });
const prCount = (id = repoId) => prisma.prismPullRequest.count({ where: { repositoryId: id } });
/** n open pull requests with distinct update times (number 1 is the newest), as GitHub would list them. */
const openPrs = (n: number) => Array.from({ length: n }, (_, i) => pr(i + 1, { updatedAt: iso(-1 - i * 0.01) }));

beforeEach(async () => {
  clearTokenCache();
  await clean();
  gh = new FakeGithub();
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("store: idempotent, monotonic, replacing", () => {
  it("writing the same pull request twice changes nothing; a removed label and a changed reviewer really go", async () => {
    await world();
    const first = mapPullRequest(pr(1, { labels: { nodes: [{ name: "a", color: "111111" }, { name: "b", color: "222222" }] }, reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "Carol", databaseId: 3 } }] } }))!;
    await store.upsertPullRequest(repoId, first);
    const again = await store.upsertPullRequest(repoId, first);
    expect(again).toMatchObject({ created: false, stale: false });
    expect(await prCount()).toBe(1);
    expect(await prisma.prismPrLabel.count()).toBe(2);
    const changed = mapPullRequest(pr(1, { updatedAt: iso(0), labels: { nodes: [{ name: "b", color: "222222" }] }, reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "Dan", databaseId: 4 } }] } }))!;
    await store.upsertPullRequest(repoId, changed);
    expect((await prisma.prismPrLabel.findMany()).map((l) => l.name)).toEqual(["b"]);
    expect((await prisma.prismPrPerson.findMany()).map((p) => p.loginKey)).toEqual(["dan"]);
  });
  it("an older read never overwrites a newer row (out-of-order processing), but an equal one is applied (checks change without the PR's timestamp)", async () => {
    await world();
    await store.upsertPullRequest(repoId, mapPullRequest(pr(1, { title: "new", updatedAt: iso(-1) }))!);
    const stale = await store.upsertPullRequest(repoId, mapPullRequest(pr(1, { title: "OLD", updatedAt: iso(-5) }))!);
    expect(stale.stale).toBe(true);
    expect((await prisma.prismPullRequest.findFirst())!.title).toBe("new");
    const failing = pr(1, { title: "new", updatedAt: iso(-1) });
    failing.headCommit!.nodes![0]!.commit!.statusCheckRollup = { state: "FAILURE", contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", databaseId: 5001, name: "ci", status: "COMPLETED", conclusion: "FAILURE" }] } };
    await store.upsertPullRequest(repoId, mapPullRequest(failing)!);
    expect((await prisma.prismPullRequest.findFirst())!.checkState).toBe("failure");
    expect((await prisma.prismCheck.findMany()).map((c) => c.conclusion)).toEqual(["failure"]); // the set is replaced, not appended
  });
  it("a review that changes state (dismissed) is updated in place", async () => {
    await world();
    const rev = (state: string) => mapPullRequest(pr(1, { reviews: { totalCount: 1, nodes: [{ databaseId: 9, state, submittedAt: iso(-2), author: { login: "Eve", __typename: "User", databaseId: 5 } }] } }))!;
    await store.upsertPullRequest(repoId, rev("APPROVED"));
    await store.upsertPullRequest(repoId, rev("DISMISSED"));
    expect((await prisma.prismPrReview.findMany()).map((r) => r.state)).toEqual(["DISMISSED"]);
  });
  it("conversation: new comments are added, edits applied, an older copy ignored, and a comment is tombstoned only when the list was complete", async () => {
    await world();
    const { id } = await store.upsertPullRequest(repoId, mapPullRequest(pr(1))!);
    const c = (n: number, body: string, updated: number) => mapComment("issue", { id: n, body, user: { login: "F", id: 1, type: "User" }, created_at: iso(-3), updated_at: iso(updated) })!;
    await store.upsertConversation(id, { issue: { rows: [c(1, "one", -3), c(2, "two", -3)], complete: true }, review: { rows: [], complete: true } });
    await store.upsertConversation(id, { issue: { rows: [c(1, "one edited", -2), c(2, "OLD two", -9)], complete: true }, review: { rows: [], complete: true } });
    const rows = await prisma.prismPrComment.findMany({ orderBy: { githubId: "asc" } });
    expect(rows.map((r) => r.body)).toEqual(["one edited", "two"]);
    // GitHub stops returning comment 2: a complete list -> tombstone; a cut-off list -> keep
    await store.upsertConversation(id, { issue: { rows: [c(1, "one edited", -2)], complete: false }, review: { rows: [], complete: true } });
    expect((await prisma.prismPrComment.findFirst({ where: { githubId: BigInt(2) } }))!.deletedAt).toBeNull();
    await store.upsertConversation(id, { issue: { rows: [c(1, "one edited", -2)], complete: true }, review: { rows: [], complete: true } });
    const gone = (await prisma.prismPrComment.findFirst({ where: { githubId: BigInt(2) } }))!;
    expect(gone.deletedAt).not.toBeNull();
    expect(gone.body).toBeNull();
    // it comes back: restored
    await store.upsertConversation(id, { issue: { rows: [c(1, "one edited", -2), c(2, "two again", -1)], complete: true }, review: { rows: [], complete: true } });
    expect(await prisma.prismPrComment.findFirst({ where: { githubId: BigInt(2) } })).toMatchObject({ deletedAt: null, body: "two again" });
  });
});

describe("queue: dirty pull requests, leased", () => {
  it("many events for one pull request collapse into one row, keeping the most urgent reason", async () => {
    await world();
    await queue.enqueue(repoId, [5], "backfill");
    await queue.enqueue(repoId, [5], "webhook");
    await queue.enqueue(repoId, [5, 5, 6], "checks");
    const rows = await qrows();
    expect(rows.map((r) => [r.prNumber, r.reason, r.priority])).toEqual([[5, "webhook", 1], [6, "checks", 2]]);
    expect(await queue.enqueue(repoId, [0, -1, 1.5, Number.NaN], "webhook")).toBe(0);
  });
  it("a claim holds an item under a lease: nobody else gets it; a lapsed lease is taken over; concurrent workers never share an item", async () => {
    await world();
    await queue.enqueue(repoId, [1, 2, 3, 4, 5, 6, 7, 8], "sweep", { delayMs: 0 });
    const t0 = new Date(Date.now() + 1000);
    const batches = await Promise.all([queue.claim(5, t0), queue.claim(5, t0), queue.claim(5, t0)]);
    const ids = batches.flat().map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(8);
    expect(await queue.claim(5, t0)).toHaveLength(0);
    const later = new Date(t0.getTime() + 6 * 60_000);
    const taken = await queue.claim(20, later);
    expect(taken).toHaveLength(8);
    expect(taken.every((i) => i.attempts === 2)).toBe(true);
  });
  it("completing removes the item, unless a newer event arrived during the refresh: then it stays due for one more", async () => {
    await world();
    await queue.enqueue(repoId, [1, 2], "webhook", { delayMs: 0, now: new Date(Date.now() - 1000) });
    const [a, b] = (await queue.claim(2, new Date())).sort((x, y) => x.prNumber - y.prNumber);
    expect(await queue.complete(a)).toBe(true);
    await queue.enqueue(repoId, [2], "webhook", { delayMs: 0, now: new Date(Date.now() + 5) }); // an event lands while pull request 2 is being refreshed
    expect(await queue.complete(b)).toBe(true);
    const left = await qrows();
    expect(left.map((r) => r.prNumber)).toEqual([2]);
    expect(left[0].leaseToken).toBeNull();
    expect(left[0].attempts).toBe(0);
  });
  it("a failure backs off, counts attempts, and after the last one the item is a dead letter that is not claimed; a new event revives it", async () => {
    await world();
    await queue.enqueue(repoId, [9], "webhook", { delayMs: 0, now: new Date(Date.now() - 1000) });
    let now = new Date();
    for (let i = 0; i < QUEUE_MAX_ATTEMPTS; i++) {
      const [item] = await queue.claim(1, now);
      expect(item, `attempt ${i + 1}`).toBeTruthy();
      await queue.fail(item, "server", now);
      now = new Date(now.getTime() + 2 * 3_600_000);
    }
    expect(await queue.claim(1, now)).toHaveLength(0);
    expect((await queue.stats(now)).dead).toBe(1);
    await queue.enqueue(repoId, [9], "webhook", { delayMs: 0, now });
    expect(await queue.claim(1, new Date(now.getTime() + 1000))).toHaveLength(1);
  });
  it("items of a repository paused by a rate limit are left alone until the pause ends", async () => {
    await world();
    await queue.enqueue(repoId, [1], "webhook", { delayMs: 0, now: new Date(Date.now() - 1000) });
    const until = new Date(Date.now() + 3_600_000);
    await prisma.prismSyncState.create({ data: { repositoryId: repoId, status: "paused", pausedUntil: until } });
    expect(await queue.claim(5, new Date())).toHaveLength(0);
    expect(await queue.claim(5, new Date(until.getTime() + 1000))).toHaveLength(1);
  });
});

describe("engine: backfill, incremental, sweep, queue", () => {
  it("does nothing, and says why, when the installation does not hold the Phase B permissions", async () => {
    await world(JSON.stringify({ metadata: "read" }));
    gh.add(FULL, ...openPrs(3));
    const r = await engine.hourlySync(deps());
    expect(r.passes).toEqual([]);
    expect(gh.graphqlCalls).toHaveLength(0);
    expect(gh.tokenRequests).toHaveLength(0);
    expect(await prisma.prismSyncState.findFirst({ where: { repositoryId: repoId } })).toMatchObject({ status: "error", lastErrorCode: "permissions_missing" });
  });
  it("asks GitHub for exactly the Phase B read permissions and queries by the stored owner and name", async () => {
    await world();
    gh.add(FULL, ...openPrs(2));
    await engine.hourlySync(deps());
    expect(gh.tokenRequests[0].permissions).toEqual({ metadata: "read", pull_requests: "read", checks: "read", statuses: "read" });
    expect(gh.graphqlCalls[0].variables).toMatchObject({ owner: "allofresh", name: "repo" });
    expect(gh.graphqlCalls.every((c) => !/mutation/i.test(c.query))).toBe(true);
  });
  it("backfills every open pull request and only the closed ones updated within 180 days, resumes after a spent budget, and finishes", async () => {
    // The 180-day window is measured by the engine's clock, so run it on the date the fixtures are anchored to (not today's).
    const fixtureClock = () => FIXTURE_BASE;
    await world();
    gh.add(FULL, ...openPrs(30)); // two pages of 25
    gh.add(FULL, pr(101, { state: "CLOSED", closedAt: iso(-20), updatedAt: iso(-20) }), pr(102, { state: "MERGED", mergedAt: iso(-100), updatedAt: iso(-100) }), pr(103, { state: "CLOSED", updatedAt: iso(-179) }), pr(104, { state: "MERGED", mergedAt: iso(-181), updatedAt: iso(-181) }), pr(105, { state: "CLOSED", updatedAt: iso(-400) }));
    const first = await engine.hourlySync(deps({ requestLimit: 1, now: fixtureClock }));
    expect(first.passes[0]).toMatchObject({ kind: "backfill", status: "partial" });
    let state = (await prisma.prismSyncState.findFirst({ where: { repositoryId: repoId } }))!;
    expect(state).toMatchObject({ backfillComplete: false, backfillStage: "open" });
    expect(state.backfillCursor).toBe("25"); // resumable: the cursor of the page it reached
    expect(await prCount()).toBe(25);
    for (let i = 0; i < 6 && !state.backfillComplete; i++) {
      await engine.hourlySync(deps({ requestLimit: 2, now: fixtureClock }));
      state = (await prisma.prismSyncState.findFirst({ where: { repositoryId: repoId } }))!;
    }
    expect(state).toMatchObject({ backfillComplete: true, status: "ok" });
    const stored = await prisma.prismPullRequest.findMany({ where: { repositoryId: repoId }, select: { number: true, state: true } });
    expect(stored.filter((p) => p.state === "open")).toHaveLength(30);
    expect(stored.filter((p) => p.state !== "open").map((p) => p.number).sort()).toEqual([101, 102, 103]); // 104 (181 days) and 105 (400 days) are outside the window
    const runs = await prisma.prismSyncRun.findMany({ orderBy: { id: "asc" } });
    expect(runs[0]).toMatchObject({ kind: "backfill", status: "partial" });
    expect(runs[runs.length - 1]).toMatchObject({ kind: "backfill", status: "ok" });
  });
  it("backfill queues a conversation refresh for each pull request; the worker then stores comments and review comments, with outdated ones flagged", async () => {
    await world();
    gh.add(FULL, ...openPrs(2));
    gh.issueComments.set(`${FULL}#1`, [{ id: 1, body: "looks good", user: { login: "Gus", id: 7, type: "User" }, created_at: iso(-3), updated_at: iso(-3) }]);
    gh.reviewComments.set(`${FULL}#1`, [
      { id: 2, pull_request_review_id: 40, path: "a.ts", line: 5, original_line: 5, side: "RIGHT", position: 4, commit_id: "c1", original_commit_id: "c1", diff_hunk: "@@ -1 +1 @@", body: "nit", user: { login: "Gus", id: 7, type: "User" }, created_at: iso(-3), updated_at: iso(-3) },
      { id: 3, in_reply_to_id: 2, pull_request_review_id: 41, path: "a.ts", line: null, original_line: 5, position: null, commit_id: "c2", original_commit_id: "c1", body: "reply on a rewritten line", user: { login: "Hal", id: 8, type: "User" }, created_at: iso(-2), updated_at: iso(-2) },
    ]);
    const r = await engine.hourlySync(deps());
    expect(r.passes[0]).toMatchObject({ kind: "backfill", status: "ok", prCount: 2 });
    expect(await qrows()).toEqual([]); // the hourly tick drains the queue it filled
    const p1 = (await prisma.prismPullRequest.findFirst({ where: { number: 1 }, include: { comments: { orderBy: { githubId: "asc" } } } }))!;
    expect(p1.conversationSyncedAt).not.toBeNull();
    expect(p1.comments.map((c) => [c.kind, Number(c.githubId), c.outdated])).toEqual([["issue", 1, false], ["review", 2, false], ["review", 3, true]]);
    expect(p1.comments[2]).toMatchObject({ inReplyToGithubId: BigInt(2), originalLine: 5, line: null });
  });
  it("incremental: a changed pull request and a new one are refreshed; an untouched one is not read again", async () => {
    await world();
    gh.add(FULL, ...openPrs(3));
    await engine.hourlySync(deps()); // backfill (drains its own queue)
    await engine.hourlySync(deps()); // the first pass after the backfill is the sweep
    await prisma.prismSyncState.update({ where: { repositoryId: repoId }, data: { lastSweepAt: new Date() } }); // so the next pass is incremental
    gh.replace(FULL, pr(2, { updatedAt: iso(0), title: "retitled" }));
    gh.add(FULL, pr(9, { updatedAt: iso(0) }));
    gh.restPaths.length = 0;
    const r = await engine.hourlySync(deps());
    expect(r.passes[0]).toMatchObject({ kind: "incremental", status: "ok" });
    expect((await prisma.prismPullRequest.findFirst({ where: { number: 2 } }))!.title).toBe("retitled");
    expect(await prCount()).toBe(4);
    const refreshed = new Set(gh.restPaths.map((p) => p.match(/\/(?:issues|pulls)\/(\d+)\/comments/)![1]));
    expect([...refreshed].sort()).toEqual(["2", "9"]); // conversations re-read for the two that changed, not for 1 and 3
  });
  it("sweep: finds a pull request that closed while webhooks were missed, and drops one GitHub no longer has", async () => {
    await world();
    gh.add(FULL, ...openPrs(3));
    await engine.hourlySync(deps()); // backfill
    gh.replace(FULL, pr(1, { state: "MERGED", mergedAt: iso(0), updatedAt: iso(0) })); // merged on GitHub, no event reached us
    gh.remove(FULL, 3); // transferred away: GitHub no longer has it
    const r = await engine.hourlySync(deps());
    expect(r.passes[0].kind).toBe("sweep");
    expect((await prisma.prismPullRequest.findFirst({ where: { number: 1 } }))!.state).toBe("merged");
    expect(await prisma.prismPullRequest.findFirst({ where: { number: 3 } })).toBeNull();
    expect(await prCount()).toBe(2);
  });
  it("a rate limit pauses the repository (persisted), defers its queue without counting a failure, and work resumes when the pause ends", async () => {
    await world();
    gh.add(FULL, ...openPrs(2));
    await engine.hourlySync(deps());
    await queue.enqueue(repoId, [1], "webhook", { delayMs: 0, now: new Date(Date.now() - 1000) });
    gh.failWith = { status: 429, headers: { "retry-after": "3000" } };
    const q = await engine.processQueue(deps());
    expect(q).toMatchObject({ claimed: 1, done: 0, failed: 0, released: 1 });
    const state = (await prisma.prismSyncState.findFirst({ where: { repositoryId: repoId } }))!;
    expect(state).toMatchObject({ status: "paused", lastErrorCode: "rate_limited" });
    expect(state.pausedUntil!.getTime()).toBeGreaterThan(Date.now() + 2_900_000);
    const item = (await qrows())[0];
    expect(item.attempts).toBe(0);
    expect(item.availableAt.getTime()).toBeGreaterThan(Date.now() + 2_900_000);
    const calls = gh.graphqlCalls.length;
    expect((await engine.hourlySync(deps())).passes).toEqual([]); // paused: skipped, no call
    expect(gh.graphqlCalls.length).toBe(calls);
    gh.failWith = null;
    const after = new Date(Date.now() + 3_100_000);
    const resumed = await engine.hourlySync(deps({ now: () => after.getTime() }));
    expect(resumed.passes[0].status).toBe("ok");
  });
  it("a refusal from GitHub (forbidden) is recorded by code and fails the queue item with that code, not a crash", async () => {
    await world();
    gh.add(FULL, pr(1));
    gh.failWith = { status: 403 };
    await queue.enqueue(repoId, [1], "webhook", { delayMs: 0, now: new Date(Date.now() - 1000) });
    const q = await engine.processQueue(deps());
    expect(q.failed).toBe(1);
    expect((await qrows())[0].lastError).toBe("forbidden");
    expect(await prisma.prismSyncState.findFirst({ where: { repositoryId: repoId } })).toMatchObject({ status: "error", lastErrorCode: "forbidden" });
  });
  it("force push: the head commit changes, the checks of the new commit replace the old, old checks are cleaned up, and a comment GitHub no longer places becomes outdated", async () => {
    await world();
    gh.add(FULL, pr(1));
    gh.reviewComments.set(`${FULL}#1`, [{ id: 2, path: "a.ts", line: 5, original_line: 5, side: "RIGHT", position: 4, commit_id: "old", original_commit_id: "old", body: "nit", user: { login: "Gus", id: 7, type: "User" }, created_at: iso(-3), updated_at: iso(-3) }]);
    await engine.hourlySync(deps());
    const before = (await prisma.prismPullRequest.findFirst({ where: { number: 1 } }))!;
    expect((await prisma.prismCheck.findMany()).map((c) => c.headSha)).toEqual([before.headSha]);
    expect((await prisma.prismPrComment.findFirst({ where: { githubId: BigInt(2) } }))!.outdated).toBe(false);
    const forced = pr(1, { updatedAt: iso(0), headRefOid: "ff".repeat(20) });
    forced.headCommit = { nodes: [{ commit: { oid: "ff".repeat(20), statusCheckRollup: { state: "PENDING", contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", databaseId: 9999, name: "ci", status: "IN_PROGRESS" }] } } } }] };
    gh.replace(FULL, forced);
    gh.reviewComments.set(`${FULL}#1`, [{ id: 2, path: "a.ts", line: null, original_line: 5, side: "RIGHT", position: null, commit_id: "ff", original_commit_id: "old", body: "nit", user: { login: "Gus", id: 7, type: "User" }, created_at: iso(-3), updated_at: iso(0) }]);
    await queue.enqueue(repoId, [1], "webhook", { delayMs: 0, now: new Date(Date.now() - 1000) });
    await engine.processQueue(deps());
    const after = (await prisma.prismPullRequest.findFirst({ where: { number: 1 } }))!;
    expect(after.headSha).toBe("ff".repeat(20));
    expect(after).toMatchObject({ checkState: "pending" });
    expect(await prisma.prismPrComment.findFirst({ where: { githubId: BigInt(2) } })).toMatchObject({ outdated: true, line: null });
    expect(await purgeOrphanChecks()).toBe(1); // the old commit's check row
    expect((await prisma.prismCheck.findMany()).map((c) => c.headSha)).toEqual(["ff".repeat(20)]);
  });
  it("leaves Delivery's tables and the SCM tables untouched: the two pipelines share nothing", async () => {
    await world();
    gh.add(FULL, ...openPrs(3));
    await engine.hourlySync(deps());
    const counts = await prisma.$queryRawUnsafe<{ t: string; n: bigint }[]>(`select 'delivery_pull_requests' as t, count(*) n from delivery_pull_requests union all select 'delivery_pr_events', count(*) from delivery_pr_events union all select 'scm_repositories', count(*) from scm_repositories union all select 'scm_activities', count(*) from scm_activities`);
    expect(counts.map((c) => Number(c.n))).toEqual([0, 0, 0, 0]);
    expect(await prCount()).toBe(3);
  });
});

describe("webhook events become dirty-queue hints", () => {
  const hint = (over: object) => ({ repository: { id: "5001" }, pullRequestNumbers: [], headSha: null, ...over });
  it("duplicate, delayed and out-of-order events for one pull request collapse into one refresh that re-reads GitHub", async () => {
    await world();
    gh.add(FULL, pr(5, { title: "latest truth", updatedAt: iso(0) }));
    for (const [event, action] of [["pull_request_review", "submitted"], ["pull_request", "opened"], ["pull_request", "edited"], ["issue_comment", "created"], ["pull_request", "edited"]] as const) {
      await processDelivery(delivery(event, hint({ pullRequestNumbers: [5] }), action));
    }
    expect((await qrows()).map((r) => [r.prNumber, r.reason])).toEqual([[5, "webhook"]]);
    expect(await engine.processQueue(deps(), 8)).toMatchObject({ claimed: 0 }); // debounced: due a few seconds from now
    await prisma.prismSyncQueueItem.updateMany({ data: { availableAt: new Date(Date.now() - 1000) } });
    expect(await engine.processQueue(deps(), 8)).toMatchObject({ claimed: 1, done: 1 });
    expect(gh.graphqlCalls).toHaveLength(1); // five events, one read
    expect((await prisma.prismPullRequest.findFirst({ where: { number: 5 } }))!.title).toBe("latest truth");
  });
  it("a check event with only a commit finds the pull requests whose head it is; one for an unknown commit queues nothing", async () => {
    await world();
    await store.upsertPullRequest(repoId, mapPullRequest(pr(1))!);
    await store.upsertPullRequest(repoId, mapPullRequest(pr(2))!);
    await processDelivery(delivery("status", hint({ headSha: "01".repeat(20) })));
    expect((await qrows()).map((r) => [r.prNumber, r.reason])).toEqual([[1, "checks"]]);
    await processDelivery(delivery("check_run", hint({ headSha: "ee".repeat(20) })));
    expect(await qrows()).toHaveLength(1);
  });
  it("is ignored for a repository that is unknown, not onboarded, or in an inactive installation, and while sync is off", async () => {
    await world();
    await processDelivery(delivery("pull_request", hint({ repository: { id: "777" }, pullRequestNumbers: [1] })));
    await prisma.prismRepository.update({ where: { id: repoId }, data: { status: "disabled" } });
    await processDelivery(delivery("pull_request", hint({ pullRequestNumbers: [1] })));
    await prisma.prismRepository.update({ where: { id: repoId }, data: { status: "onboarded" } });
    await prisma.prismInstallation.updateMany({ data: { status: "suspended" } });
    await processDelivery(delivery("pull_request", hint({ pullRequestNumbers: [1] })));
    await prisma.prismInstallation.updateMany({ data: { status: "active" } });
    await setSetting("prism.sync_enabled", false);
    await processDelivery(delivery("pull_request", hint({ pullRequestNumbers: [1] })));
    expect(await prisma.prismSyncQueueItem.count()).toBe(0);
    await setSetting("prism.sync_enabled", true);
    await processDelivery(delivery("pull_request", hint({ pullRequestNumbers: [1] })));
    expect(await prisma.prismSyncQueueItem.count()).toBe(1);
  });
});

describe("retention and revocation", () => {
  it("disabling a repository ends its refreshes at once; its data is purged after 30 days (only its own), audited; onboarding again clears the clock", async () => {
    await world(PHASE_B_PERMISSIONS_JSON, { other: true });
    const admin = await prisma.user.create({ data: { name: "Admin", email: `prism-sync-${tag}@test.local`, role: "admin" } });
    await store.upsertPullRequest(repoId, mapPullRequest(pr(1))!);
    await store.upsertPullRequest(otherId, mapPullRequest(pr(1))!);
    await queue.enqueue(repoId, [1], "webhook", { delayMs: 0, now: new Date(Date.now() - 1000) });
    expect(await setRepositoryStatus(repoId, "disabled", admin.id)).toEqual({ ok: true, status: "disabled" });
    const since = (await prisma.prismRepository.findUnique({ where: { id: repoId } }))!.inaccessibleSince;
    expect(since).not.toBeNull();
    // the queued refresh is finished without a single GitHub call: the repository is no longer syncable
    expect(await engine.processQueue(deps())).toMatchObject({ claimed: 1, done: 1 });
    expect(gh.graphqlCalls).toHaveLength(0);
    // 29 days: kept. 31 days: purged, and only that repository's data.
    expect(await purgeInaccessible(new Date(since!.getTime() + (PURGE_AFTER_DAYS - 1) * 86_400_000))).toEqual({ repositories: 0, pullRequests: 0 });
    expect(await prCount()).toBe(1);
    expect(await purgeInaccessible(new Date(since!.getTime() + (PURGE_AFTER_DAYS + 1) * 86_400_000))).toEqual({ repositories: 1, pullRequests: 1 });
    expect(await prCount(repoId)).toBe(0);
    expect(await prCount(otherId)).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "prism.data_purged" } })).toBe(1);
    // a second run does not audit again
    expect(await purgeInaccessible(new Date(since!.getTime() + 40 * 86_400_000))).toEqual({ repositories: 0, pullRequests: 0 });
    expect(await prisma.auditLog.count({ where: { action: "prism.data_purged" } })).toBe(1);
    expect(await setRepositoryStatus(repoId, "onboarded", admin.id)).toEqual({ ok: true, status: "onboarded" });
    expect((await prisma.prismRepository.findUnique({ where: { id: repoId } }))!.inaccessibleSince).toBeNull();
    await prisma.user.delete({ where: { id: admin.id } });
  });
  it("a removed repository (installation uninstalled) starts the same clock", async () => {
    await world();
    await prisma.prismRepository.update({ where: { id: repoId }, data: { status: "removed", inaccessibleSince: new Date(Date.now() - 31 * 86_400_000) } });
    await store.upsertPullRequest(repoId, mapPullRequest(pr(1))!);
    expect((await purgeInaccessible(new Date())).pullRequests).toBe(1);
  });
});

describe("status and health", () => {
  const ENV = { PRISM_GITHUB_APP_ID: "424242", PRISM_GITHUB_APP_PRIVATE_KEY_B64: Buffer.from(PKCS1_PEM).toString("base64"), PRISM_GITHUB_WEBHOOK_SECRET: "a-long-enough-secret-1234" };
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of Object.keys(ENV)) saved[k] = process.env[k];
    Object.assign(process.env, ENV);
    return async () => {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    };
  });
  it("reports each onboarded repository's progress and the queue, and health is OK with the Phase B permissions", async () => {
    await world();
    await setSetting("prism.github.account_login", "allofresh");
    gh.add(FULL, ...openPrs(2));
    await engine.hourlySync(deps());
    const s = await syncStatus();
    expect(s.repositories.find((r) => r.fullName === FULL)).toMatchObject({ backfillComplete: true, status: "ok", pullRequests: 2, openPullRequests: 2, lastErrorCode: null });
    expect(s.queue).toMatchObject({ pending: 0, dead: 0 });
    const h = await healthSnapshot();
    expect(h.sync.enabled).toBe(true);
    expect(h.installations[0]).toMatchObject({ permissionSet: "B", permissionDrift: [] });
    expect(h.state).toBe("ok");
  });
  it("health turns red when sync is on but the installation only holds Phase A", async () => {
    await world(JSON.stringify({ metadata: "read" }));
    await setSetting("prism.github.account_login", "allofresh");
    const h = await healthSnapshot();
    expect(h.state).toBe("error");
    expect(h.reasons.join(" ")).toContain("Phase B read permissions");
  });
  it("and red for any write permission, whether or not sync is on", async () => {
    await world(JSON.stringify({ metadata: "read", pull_requests: "write", checks: "read", statuses: "read" }));
    await setSetting("prism.github.account_login", "allofresh");
    await setSetting("prism.sync_enabled", false);
    const h = await healthSnapshot();
    expect(h.state).toBe("error");
    expect(h.reasons.join(" ")).toContain("pull_requests:write");
  });
});
