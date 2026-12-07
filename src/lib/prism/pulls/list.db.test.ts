import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { iso, pr } from "../sync/testGithub";

// Real PostgreSQL, throwaway database only. The list, its counts, filters, search, facets and personal views against real rows: above all, that
// NOTHING outside the person's granted repositories can be listed, counted, searched or faceted, and that revocation takes effect on the next call.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the PRISM list database tests against host '${host}'.`);
process.env.SETTINGS_ENCRYPTION_KEY = "prism-list-db-test-encryption-key-0123456789";

const { prisma } = await import("@/lib/db");
const { setSetting, invalidateSettingsSnapshot } = await import("@/lib/settings");
const { mapPullRequest } = await import("../sync/mapper");
const { upsertPullRequest } = await import("../sync/store");
const { listPullRequests, listFacets } = await import("./list");
const { resolveGithubIdentity } = await import("../identity");

const existing = (await prisma.prismInstallation.count()) + (await prisma.prismRepository.count());
if (existing > 0) throw new Error("Refusing to run: this database already holds PRISM data and the tests empty the prism_* tables. Use a fresh throwaway database.");

const tag = randomBytes(3).toString("hex");
let A: number, B: number, C: number; // A: granted, B: not granted to the person, C: granted but later disabled
let me: { id: number; email: string };

async function clean() {
  for (const t of ["prismPrComment", "prismPrReview", "prismPrPerson", "prismPrLabel", "prismCheck", "prismPullRequest", "prismSyncQueueItem", "prismSyncRun", "prismSyncState", "prismRepositoryGrant", "prismRepository", "prismInstallation"] as const) {
    await (prisma[t] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  }
  await prisma.$executeRawUnsafe(`delete from squad_roster_members where email like 'prism-list-${tag}%'`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'prism-list-${tag}%'`);
  await prisma.$executeRawUnsafe(`delete from settings where key like 'prism.%'`);
  invalidateSettingsSnapshot();
}
const mkUser = (n: string) => prisma.user.create({ data: { name: n, email: `prism-list-${tag}-${n.toLowerCase().replace(/\W/g, "")}@test.local`, role: "user" } });
async function add(repo: number, n: number, over: Parameters<typeof pr>[1] = {}) {
  const m = mapPullRequest(pr(n, { updatedAt: iso(-n), createdAt: iso(-n - 10), ...over }))!;
  await upsertPullRequest(repo, m);
}
async function grant(userId: number, repositoryId: number, level = "viewer") {
  return prisma.prismRepositoryGrant.create({ data: { userId, repositoryId, level } });
}
const nums = (r: { items: { number: number }[] }) => r.items.map((i) => i.number);
const list = (q = "", extra: Partial<Parameters<typeof listPullRequests>[1]> = {}) => listPullRequests(me, { view: "all", q, ...extra });

beforeEach(async () => {
  await clean();
  const inst = await prisma.prismInstallation.create({ data: { githubId: BigInt(9001), accountLogin: "allofresh", accountType: "Organization" } });
  const repo = async (id: number, name: string) => (await prisma.prismRepository.create({ data: { githubId: BigInt(id), installationId: inst.id, fullName: `allofresh/${name}`, status: "onboarded" } })).id;
  A = await repo(5001, "alpha");
  B = await repo(5002, "bravo");
  C = await repo(5003, "charlie");
  me = await mkUser("Me");
  await grant(me.id, A);
  await grant(me.id, C);
  // alpha: 1 open (by alice, label bug), 2 open draft (bob), 3 merged, 4 closed; bravo (NOT granted): secret pull requests; charlie: one open
  await add(A, 1, { title: "Fix login bug", author: { login: "Alice", __typename: "User", databaseId: 11 }, labels: { nodes: [{ name: "Bug", color: "d73a4a" }] }, comments: { totalCount: 5 }, reviews: { totalCount: 1, nodes: [{ databaseId: 1, state: "APPROVED", submittedAt: iso(-1), author: { login: "Eve", __typename: "User", databaseId: 5 } }] } });
  await add(A, 2, { title: "WIP: refactor", isDraft: true, author: { login: "Bob", __typename: "User", databaseId: 22 }, assignees: { nodes: [{ login: "Alice", databaseId: 11 }] }, comments: { totalCount: 1 } });
  await add(A, 3, { title: "Ship it", state: "MERGED", mergedAt: iso(-3), author: { login: "Alice", __typename: "User", databaseId: 11 }, comments: { totalCount: 9 } });
  await add(A, 4, { title: "Abandoned idea", state: "CLOSED", closedAt: iso(-4), author: { login: "Bob", __typename: "User", databaseId: 22 } });
  await add(B, 1, { title: "TOP SECRET acquisition plan", author: { login: "Mallory", __typename: "User", databaseId: 99 }, labels: { nodes: [{ name: "confidential", color: "000000" }] }, assignees: { nodes: [{ login: "Trent", databaseId: 98 }] } });
  await add(B, 2, { title: "Another secret", author: { login: "Mallory", __typename: "User", databaseId: 99 } });
  await add(C, 1, { title: "Charlie work", author: { login: "Carol", __typename: "User", databaseId: 33 }, reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "Alice", databaseId: 11 } }, { requestedReviewer: { __typename: "Team", slug: "qa", databaseId: 7 } }] } });
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("repository isolation: nothing outside the granted repositories", () => {
  it("lists, counts and filters only the person's repositories", async () => {
    const r = await list();
    expect(r.hasAccess).toBe(true);
    expect(r.items.map((i) => i.title).sort()).toEqual(["Charlie work", "Fix login bug", "WIP: refactor"].sort());
    expect(r.counts).toEqual({ open: 3, closed: 2 }); // alpha 1+2 and charlie 1 open; alpha 3 (merged) and 4 closed: bravo's two are in neither
    expect(JSON.stringify(r)).not.toMatch(/secret|Mallory|bravo|confidential|Trent/i);
  });
  it("cannot be searched, filtered or reached by name: the repo, author, label, assignee and free-text operators all stop at the grant", async () => {
    for (const q of ["repo:allofresh/bravo", "repo:bravo", "author:mallory", "label:confidential", "assignee:trent", "secret", "acquisition", "#1 repo:bravo", "in:title secret"]) {
      const r = await list(q);
      expect(r.items, q).toEqual([]);
      expect(r.total, q).toBe(0);
      expect(r.counts, q).toEqual({ open: 0, closed: 0 });
    }
    // a text term that would match bravo's number still finds only the granted repositories' pull request with that number
    expect((await list("2")).items.map((i) => i.repository)).toEqual(["allofresh/alpha"]);
  });
  it("facets (repositories, authors, labels, assignees) come from the granted repositories only", async () => {
    const f = await listFacets(me);
    expect(f.repositories.map((r) => r.fullName).sort()).toEqual(["allofresh/alpha", "allofresh/charlie"]);
    expect(f.authors.map((a) => a.login).sort()).toEqual(["Alice", "Bob", "Carol"]);
    expect(f.labels.map((l) => l.name)).toEqual(["Bug"]);
    expect(f.assignees.map((a) => a.login)).toEqual(["Alice"]);
    expect(JSON.stringify(f)).not.toMatch(/mallory|trent|confidential|bravo/i);
  });
  it("a person with no grant at all gets nothing, and an administrator without a grant gets nothing either (roles do not enter into it)", async () => {
    const admin = await prisma.user.create({ data: { name: "Admin", email: `prism-list-${tag}-admin@test.local`, role: "admin" } });
    const r = await listPullRequests(admin, { view: "all", q: "" });
    expect(r).toMatchObject({ hasAccess: false, items: [], total: 0, counts: { open: 0, closed: 0 } });
    expect(await listFacets(admin)).toEqual({ repositories: [], authors: [], labels: [], assignees: [] });
  });
  it("revoking a grant, disabling a repository or suspending the installation takes effect on the very next call", async () => {
    expect((await list()).total).toBe(3);
    await prisma.prismRepositoryGrant.updateMany({ where: { userId: me.id, repositoryId: C }, data: { revokedAt: new Date() } });
    expect((await list()).items.map((i) => i.repository)).not.toContain("allofresh/charlie");
    await prisma.prismRepository.update({ where: { id: A }, data: { status: "disabled" } });
    expect(await list()).toMatchObject({ hasAccess: false, items: [], counts: { open: 0, closed: 0 } });
    await prisma.prismRepository.update({ where: { id: A }, data: { status: "onboarded" } });
    expect((await list()).hasAccess).toBe(true);
    await prisma.prismInstallation.updateMany({ data: { status: "suspended" } });
    expect(await list()).toMatchObject({ hasAccess: false, items: [] });
  });
});

describe("tabs, counts, filters, search, sort and pages", () => {
  it("counts Open and Closed for the current filters, with merged inside Closed, and the tab picks what is listed", async () => {
    const open = await list("", { tab: "open" });
    expect(open).toMatchObject({ tab: "open", counts: { open: 3, closed: 2 } });
    const closed = await list("", { tab: "closed" });
    expect(nums(closed).sort()).toEqual([3, 4]);
    expect(closed.items.map((i) => i.state).sort()).toEqual(["closed", "merged"]);
    // counts follow the other filters
    expect((await list("author:alice")).counts).toEqual({ open: 1, closed: 1 });
  });
  it("is:merged, is:closed, state:, is:draft and is:ready", async () => {
    expect(nums(await list("is:merged"))).toEqual([3]);
    expect((await list("is:merged")).tab).toBe("closed");
    expect(nums(await list("state:closed"))).toEqual([4]);
    expect(nums(await list("is:draft"))).toEqual([2]);
    expect((await list("is:ready")).items.map((i) => i.title).sort()).toEqual(["Charlie work", "Fix login bug"]);
  });
  it("author, assignee, review-requested, label (any case), review and repo operators", async () => {
    expect(nums(await list("author:ALICE", { tab: "open" }))).toEqual([1]);
    expect(nums(await list("assignee:alice"))).toEqual([2]);
    expect((await list("review-requested:alice")).items.map((i) => i.title)).toEqual(["Charlie work"]);
    expect(nums(await list("label:bug"))).toEqual([1]);
    expect(nums(await list("review:approved"))).toEqual([1]);
    expect((await list("review:none")).items.map((i) => i.title).sort()).toEqual(["Charlie work", "WIP: refactor"]);
    expect((await list("repo:charlie")).items.map((i) => i.title)).toEqual(["Charlie work"]);
    expect((await list("repo:allofresh/alpha")).total).toBe(2);
    expect((await list("author:alice label:bug")).total).toBe(1);
  });
  it("free text matches title, number, author and branch; in:title restricts to the title", async () => {
    expect(nums(await list("login"))).toEqual([1]);
    expect((await list("#1")).items.map((i) => i.number).sort()).toEqual([1, 1]);
    expect(nums(await list("bob"))).toEqual([2]);
    expect(nums(await list("feature-2"))).toEqual([2]);
    expect(await list("in:title bob")).toMatchObject({ items: [] });
    expect(nums(await list("in:title WIP"))).toEqual([2]);
  });
  it("treats wildcards and injection attempts as plain text: no error, no widening", async () => {
    for (const q of ["%", "_", "%%", "\\", `'; DROP TABLE prism_pull_requests; --`, `" OR 1=1 --`, "a%b"]) {
      const r = await list(q);
      expect(r.total, q).toBe(0);
    }
    // an unsupported operator or a control character is reported or dropped, never searched for: the list is simply not narrowed by it
    expect((await list("title:%")).query.errors).toHaveLength(1);
    expect((await list("\u0001")).total).toBe(3);
    expect(await prisma.prismPullRequest.count()).toBe(7); // nothing was dropped
  });
  it("reports unsupported search parts and ignores them (the rest of the search still applies)", async () => {
    const r = await list("frobnicate:yes author:alice");
    expect(r.query.errors.map((e) => e.token)).toEqual(["frobnicate:yes"]);
    expect(nums(r)).toEqual([1]);
  });
  it("sorts and paginates stably", async () => {
    expect(nums(await list("", { tab: "open" }))).toEqual([1, 1, 2]); // newest update first: alpha 1 (1 day), charlie 1 (1 day, higher id first), alpha 2
    expect((await list("sort:comments-desc")).items.map((i) => i.title)[0]).toBe("Fix login bug");
    expect(nums(await list("sort:created-asc"))).toEqual([2, 1, 1]);
    const p1 = await list("", { perPage: 2, page: 1 });
    const p2 = await list("", { perPage: 2, page: 2 });
    expect(p1.items).toHaveLength(2);
    expect(p2.items).toHaveLength(1);
    expect(p1.total).toBe(3);
    expect(new Set([...p1.items, ...p2.items].map((i) => i.id)).size).toBe(3);
    expect((await list("", { perPage: 2, page: 99 })).items).toEqual([]);
    expect((await list("", { perPage: 9999 })).perPage).toBe(50);
  });
  it("carries what each row shows: review state, check state, labels, people, comment count", async () => {
    const r = await list("", { tab: "open" });
    const fix = r.items.find((i) => i.title === "Fix login bug")!;
    expect(fix).toMatchObject({ reviewState: "approved", checkState: "success", commentCount: 5, authorLogin: "Alice", repository: "allofresh/alpha", state: "open" });
    expect(fix.labels).toEqual([{ name: "Bug", color: "d73a4a" }]);
    const charlie = r.items.find((i) => i.title === "Charlie work")!;
    expect(charlie.requestedReviewers).toEqual(["Alice"]);
    expect(charlie.requestedTeams).toEqual(["qa"]);
  });
});

describe("personal views and GitHub identity", () => {
  const roster = (over: Record<string, unknown> = {}) => prisma.squadRosterMember.create({ data: { name: `Roster ${randomBytes(2).toString("hex")}`, division: "QA", email: me.email, githubLogin: "alice", githubUserId: "11", ...over } });

  it("resolves the identity from the Team Roster through the exact-email link, and from nothing else", async () => {
    expect(await resolveGithubIdentity(me)).toEqual({ status: "unlinked", reason: "no_roster_match" });
    await roster({ githubLogin: null, githubUserId: null });
    expect(await resolveGithubIdentity(me)).toEqual({ status: "unlinked", reason: "roster_without_github" });
    await prisma.squadRosterMember.deleteMany({ where: { email: me.email } });
    await roster();
    expect(await resolveGithubIdentity(me)).toEqual({ status: "linked", login: "alice", loginKey: "alice", githubUserId: BigInt(11) });
  });
  it("never guesses from a display name: an account named like a GitHub author is not that author", async () => {
    const alice = await mkUser("Alice");
    await grant(alice.id, A);
    await roster({ email: `someone-else-${tag}@test.local` }); // a roster person called alice, but not linked to this account
    const r = await listPullRequests(alice, { view: "authored", q: "" });
    expect(r.identity).toEqual({ status: "unlinked", reason: "no_roster_match" });
    expect(r.items).toEqual([]);
  });
  it("an email shared by two roster rows (or two accounts) links nothing", async () => {
    await roster();
    await roster({ githubLogin: "mallory", githubUserId: "99" });
    expect((await resolveGithubIdentity(me)).status).toBe("unlinked");
  });
  it("without a verified identity the personal views and @me filters explain instead of returning a misleading empty list (Assigned also works without one, from explicit executor assignments)", async () => {
    for (const view of ["authored", "assigned", "review-requests"] as const) {
      const r = await listPullRequests(me, { view, q: "" });
      expect(r.identity?.status, view).toBe("unlinked");
      expect(r.items, view).toEqual([]);
    }
    const r = await list("author:@me");
    expect(r.identity?.status).toBe("unlinked");
    expect(r.items).toEqual([]);
  });
  it("Authored by me, Assigned to me and Review Request use the linked identity, by login and by numeric id", async () => {
    await roster();
    const authored = await listPullRequests(me, { view: "authored", q: "", tab: "open" });
    expect(authored.identity).toMatchObject({ status: "linked", login: "alice" });
    expect(nums(authored)).toEqual([1]);
    expect(nums(await listPullRequests(me, { view: "authored", q: "", tab: "closed" }))).toEqual([3]);
    // Assigned to me = I am the executor: nobody was set, so the pull requests whose GitHub author is me (the GitHub assignee is not used any more)
    expect(nums(await listPullRequests(me, { view: "assigned", q: "" }))).toEqual([1]);
    expect((await listPullRequests(me, { view: "review-requests", q: "" })).items.map((i) => i.title)).toEqual(["Charlie work"]);
    // the personal views stay inside the grants too: Mallory-authored bravo pull requests are not "mine"
    await prisma.prismPrPerson.create({ data: { pullRequestId: (await prisma.prismPullRequest.findFirstOrThrow({ where: { repositoryId: B, number: 1 } })).id, role: "assignee", login: "alice", loginKey: "alice", githubId: BigInt(11) } });
    expect(nums(await listPullRequests(me, { view: "assigned", q: "" }))).toEqual([1]);
  });
  it("matches by the numeric GitHub id, so a renamed GitHub login still finds the pull requests", async () => {
    await roster({ githubLogin: "alice-renamed", githubUserId: "11" });
    expect(nums(await listPullRequests(me, { view: "authored", q: "", tab: "open" }))).toEqual([1]); // stored author login is still "Alice"
  });
  it("@me in the search works like the personal views, and combines with other filters", async () => {
    await roster();
    expect(nums(await list("author:@me label:bug"))).toEqual([1]);
    expect(nums(await list("assignee:@me"))).toEqual([2]);
    expect(nums(await list("review-requested:@me"))).toEqual([1]);
  });
  it("lists team review requests apart, never as the person's own, and not when the person is already asked directly", async () => {
    await roster();
    const r = await listPullRequests(me, { view: "review-requests", q: "" });
    expect(r.items.map((i) => i.title)).toEqual(["Charlie work"]);
    expect(r.teamRequested).toEqual([]); // the only team-requested PR also asks alice directly
    await add(A, 7, { title: "Needs the QA team", reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Team", slug: "qa", databaseId: 7 } }] } });
    const r2 = await listPullRequests(me, { view: "review-requests", q: "" });
    expect(r2.items.map((i) => i.title)).toEqual(["Charlie work"]);
    expect(r2.teamRequested.map((i) => i.title)).toEqual(["Needs the QA team"]);
    expect((await listPullRequests(me, { view: "all", q: "" })).teamRequested).toEqual([]);
  });
});

describe("freshness", () => {
  it("is 'never' before any sync, 'partial' while a backfill is unfinished, 'stale' when old, paused or failing, and 'fresh' otherwise", async () => {
    expect((await list()).freshness.state).toBe("never");
    await prisma.prismSyncState.create({ data: { repositoryId: A, backfillComplete: false, lastSuccessAt: new Date() } });
    expect((await list()).freshness.state).toBe("partial");
    await prisma.prismSyncState.update({ where: { repositoryId: A }, data: { backfillComplete: true } });
    await prisma.prismSyncState.create({ data: { repositoryId: C, backfillComplete: true, lastSuccessAt: new Date() } });
    expect((await list()).freshness.state).toBe("fresh");
    await prisma.prismSyncState.update({ where: { repositoryId: C }, data: { lastSuccessAt: new Date(Date.now() - 5 * 3_600_000) } });
    const stale = await list();
    expect(stale.freshness.state).toBe("stale");
    expect(stale.freshness.oldestSuccessAt).not.toBeNull();
    await prisma.prismSyncState.update({ where: { repositoryId: C }, data: { lastSuccessAt: new Date(), pausedUntil: new Date(Date.now() + 3_600_000) } });
    expect((await list()).freshness.state).toBe("stale");
    expect((await list()).freshness.repositories.every((r) => !r.fullName.includes("bravo"))).toBe(true); // an ungranted repository never appears here either
  });
});

void setSetting;
