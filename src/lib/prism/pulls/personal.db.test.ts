import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";

// Real PostgreSQL, throwaway database only. What is private to one person (saved views, the "seen" mark), the richer search operators and their exclusions, the
// counts, the CSV export and the Insights figures: against rows with every kind of gap, and always with a repository nobody may read beside them.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the PRISM personal database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { countOpenForViews, listPullRequests } = await import("./list");
const { createSavedView, deleteSavedView, listSavedViews, pinnedSavedViews, updateSavedView, MAX_PINNED_VIEWS } = await import("./savedViews");
const { markSeen } = await import("./seen");
const { exportPullRequests } = await import("./export");
const { loadInsights } = await import("./insights");
const { parseListParams } = await import("./http");

const existing = (await prisma.prismInstallation.count()) + (await prisma.prismRepository.count());
if (existing > 0) throw new Error("Refusing to run: this database already holds PRISM data and the tests empty the prism_* tables. Use a fresh throwaway database.");

const tag = randomBytes(3).toString("hex");
const NOW = Date.parse("2026-11-08T15:00:00Z");
const ago = (days: number) => new Date(NOW - days * 86_400_000);
type U = { id: number; email: string };
let me: U, other: U;
let A: number, HIDDEN: number;
const ids = new Map<number, number>();

async function clean() {
  for (const t of ["prismSavedView", "prismPrSeen", "prismNotification", "prismPrNote", "prismPrExecutor", "prismExecutorPerson", "prismPullRequest", "prismSyncState", "prismRepository", "prismInstallation"] as const) await (prisma[t] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
  await prisma.$executeRawUnsafe(`delete from users where email like 'prism-personal-${tag}%'`);
}
const mkUser = (n: string) => prisma.user.create({ data: { name: n, email: `prism-personal-${tag}-${n.toLowerCase()}@test.local`, role: "user" } });
async function add(repo: number, n: number, over: Partial<Prisma.PrismPullRequestUncheckedCreateInput> = {}) {
  const row = await prisma.prismPullRequest.create({ data: { repositoryId: repo, number: n, githubId: BigInt(repo * 1000 + n), title: `PR ${n}`, state: "open", createdAtSrc: ago(10), updatedAtSrc: ago(n), ...over } });
  if (repo === A) ids.set(n, row.id);
  return row.id;
}
const by = (login: string, id: number) => ({ authorLogin: login, authorKey: login.toLowerCase(), authorGithubId: BigInt(id), authorType: "User" });
const nums = async (q: string, u = me) => (await listPullRequests(u, { view: "all", q, perPage: 50 })).items.map((i) => i.number).sort((a, b) => a - b);

beforeEach(async () => {
  await clean();
  ids.clear();
  const inst = await prisma.prismInstallation.create({ data: { githubId: BigInt(9301), accountLogin: "allofresh", accountType: "Organization" } });
  const repo = async (id: number, name: string, status: string) => (await prisma.prismRepository.create({ data: { githubId: BigInt(id), installationId: inst.id, fullName: `allofresh/${name}`, status } })).id;
  A = await repo(7001, "alpha", "onboarded");
  HIDDEN = await repo(7002, "hidden", "disabled");
  me = await mkUser("Me");
  other = await mkUser("Other");
  const named = await prisma.prismExecutorPerson.create({ data: { name: "Jane Doe" } });
  const mine = await prisma.prismExecutorPerson.create({ data: { name: "Me", userId: me.id } });
  await add(A, 1, { ...by("Alice", 11), baseRef: "main", headRef: "feature/one", milestoneTitle: "Version 2", checkState: "success", reviewState: "approved", labels: { create: [{ name: "Bug" }] }, reviews: { create: [{ githubId: BigInt(1), authorLogin: "Eve", authorGithubId: BigInt(5), authorType: "User", state: "APPROVED", submittedAt: ago(9) }] }, executor: { create: { personId: named.id } }, people: { create: [{ role: "assignee", login: "Bob", loginKey: "bob", githubId: BigInt(22) }, { role: "requested_reviewer", login: "Eve", loginKey: "eve", githubId: BigInt(5) }] } });
  await add(A, 2, { ...by("Bob", 22), baseRef: "release/1", headRef: "fix_two", checkState: "error", isDraft: true, executor: { create: { personId: mine.id } } });
  await add(A, 3, { title: "Nothing known", createdAtSrc: ago(100) }); // no author, branches, milestone, checks, labels, people or executor
  for (const n of [1, 2]) await add(HIDDEN, n, { ...by("Alice", 11), title: "TOP SECRET", baseRef: "main", checkState: "success" });
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("search operators", () => {
  it.each([
    ["base:main", [1]], ["base:MAIN", [1]], ["base:release/*", [2]], ["head:feature/*", [1]], ["head:fix_*", [2]], ["head:fix", []],
    ['milestone:"version 2"', [1]], ["milestone:none", [2, 3]], ["checks:success", [1]], ["checks:failure", [2]], ["checks:none", [3]],
    ["reviewed-by:eve", [1]], ["reviewed-by:bob", []], ["created:<2026-10-01", [3]], ["created:2026-10-29", [1, 2]], ["created:2026-10-28..2026-10-30", [1, 2]], ["updated:>=2026-11-07", [1]],
    ["label:bug label:other", [1]],
  ])("%s", async (q, want) => expect(await nums(q)).toEqual(want));

  it.each(["author:alice", "assignee:bob", 'assignee:"Jane Doe"', 'done-by:"jane doe"', "done-by:@me", "done-by:none", "assignee:@me", "review-requested:eve", "reviewed-by:eve", "label:bug", "repo:alpha", "base:main", "head:feature/*", 'milestone:"Version 2"', "milestone:none", "review:approved", "review:none", "checks:success", "checks:failure", "checks:none", "is:draft", "is:ready"])(
    "%s and its exclusion together are every pull request, none twice, also those with nothing filled in",
    async (q) => {
      const [yes, no] = [await nums(q), await nums(`-${q}`)];
      expect([...yes, ...no].sort()).toEqual([1, 2, 3]);
    }
  );
  it("none of them reaches a repository that is not readable", async () => {
    for (const q of ["base:main", "-label:bug", "checks:success", "-author:bob", "is:unseen", "has:unresolved-comments", "-repo:alpha", "created:>=2020-01-01"]) expect(JSON.stringify(await listPullRequests(me, { view: "all", q })), q).not.toContain("SECRET");
  });
  it("has:unresolved-comments: open threads only; a deleted comment nobody answered is not a thread", async () => {
    const note = (n: number, over: object = {}) => prisma.prismPrNote.create({ data: { pullRequestId: ids.get(n)!, body: "x", authorId: other.id, ...over } });
    await note(1);
    await note(2, { resolvedAt: new Date() });
    const gone = await note(3, { deletedAt: new Date() });
    expect(await nums("has:unresolved-comments")).toEqual([1]);
    await note(3, { parentId: gone.id });
    expect(await nums("has:unresolved-comments")).toEqual([1, 3]);
  });
});

describe("the seen mark is one person's own", () => {
  const shown = async (u: U) => (await listPullRequests(u, { view: "all", q: "" })).items.filter((i) => i.unseen).map((i) => i.number);
  it("never opened: no mark; changed since: a mark for that person only; seen again: gone", async () => {
    const id = ids.get(1)!;
    expect(await shown(me)).toEqual([]);
    expect(await markSeen(me.id, id, ago(1))).toEqual({ cleared: false });
    await markSeen(other.id, id, ago(1));
    const later = new Date(NOW);
    await prisma.prismPullRequest.update({ where: { id }, data: { updatedAtSrc: later } });
    expect(await shown(me)).toEqual([1]);
    expect(await nums("is:unseen")).toEqual([1]);
    expect(await markSeen(me.id, id, later)).toEqual({ cleared: true });
    expect(await shown(me)).toEqual([]);
    expect(await nums("is:unseen")).toEqual([]);
    // the other person's mark was neither used nor changed
    expect(await shown(other)).toEqual([1]);
    expect(await nums("is:unseen", other)).toEqual([1]);
  });
  it("keeps what the page showed, never later than the copy held, and an old tab does not move it back", async () => {
    const id = ids.get(1)!;
    const seen = async () => (await prisma.prismPrSeen.findUniqueOrThrow({ where: { userId_pullRequestId: { userId: me.id, pullRequestId: id } } })).seenUpdatedAtSrc;
    await markSeen(me.id, id, new Date("2099-01-01T00:00:00Z"));
    expect(await seen()).toEqual(ago(1));
    await markSeen(me.id, id, ago(50));
    expect(await seen()).toEqual(ago(1));
  });
  it("refuses a pull request the person may not open, and writes nothing", async () => {
    const id = (await prisma.prismPullRequest.findFirstOrThrow({ where: { repositoryId: HIDDEN } })).id;
    expect(await markSeen(me.id, id, ago(1))).toBeNull();
    expect(await prisma.prismPrSeen.count()).toBe(0);
  });
});

describe("saved views are one person's own", () => {
  const make = async (u: U, name: string, over: object = {}) => {
    const r = await createSavedView(u.id, { name, view: "all", query: "label:bug", ...over });
    if (!r.ok) throw new Error(r.message);
    return r.view;
  };
  it("saves the list, tab and search, and gives the address that opens exactly that", async () => {
    const v = await make(me, "  My   bugs ", { view: "review-requests", tab: "closed", query: 'label:"needs qa" -is:draft' });
    expect(v).toMatchObject({ name: "My bugs", view: "review-requests", tab: "closed", pinned: false });
    const opened = new URL(v.href, "http://localhost");
    expect(opened.pathname).toBe("/prism/review-requests");
    expect(parseListParams("review-requests", opened.searchParams)).toMatchObject({ q: 'label:"needs qa" -is:draft', tab: "closed" });
  });
  it("another person can neither read, change nor delete it, and may use the same name", async () => {
    const v = await make(me, "Bugs", { pinned: true });
    expect(await listSavedViews(other.id)).toEqual([]);
    expect(await pinnedSavedViews(other.id)).toEqual([]);
    expect(await updateSavedView(other.id, v.id, { name: "Taken over", pinned: false })).toMatchObject({ ok: false, reason: "not_found" });
    expect(await deleteSavedView(other.id, v.id)).toBe(false);
    await make(other, "Bugs");
    expect(await listSavedViews(me.id)).toEqual([v]);
    expect(await pinnedSavedViews(me.id)).toEqual([{ id: v.id, name: "Bugs", href: v.href }]);
  });
  it("refuses a second view of the same name, a bad name, an unknown list and a too long search", async () => {
    await make(me, "Bugs");
    const second = await make(me, "Second");
    expect(await createSavedView(me.id, { name: "Bugs", query: "" })).toMatchObject({ reason: "name_taken" });
    expect(await updateSavedView(me.id, second.id, { name: "Bugs" })).toMatchObject({ reason: "name_taken" });
    for (const bad of [{ name: " " }, { name: "x".repeat(81) }, { name: 5 }, { name: "ok", view: "secret" }, { name: "ok", view: "toString" }, { name: "ok", query: "x".repeat(501) }]) expect(await createSavedView(me.id, bad), JSON.stringify(bad)).toMatchObject({ ok: false, reason: "invalid" });
  });
  it("pins at most five, also when asked for at the same moment", async () => {
    const all = await Promise.all(Array.from({ length: MAX_PINNED_VIEWS + 3 }, (_, i) => createSavedView(me.id, { name: `v${i}`, query: "", pinned: true })));
    expect(all.filter((r) => r.ok)).toHaveLength(MAX_PINNED_VIEWS);
    expect(await pinnedSavedViews(me.id)).toHaveLength(MAX_PINNED_VIEWS);
    const free = await make(me, "free");
    expect(await updateSavedView(me.id, free.id, { pinned: true })).toMatchObject({ reason: "too_many_pinned" });
  });
});

describe("counts for the sidebar", () => {
  it("are the numbers the lists show; review requests are null without a linked account, not zero", async () => {
    expect(await countOpenForViews(me)).toEqual({ assigned: 1, reviewRequests: null });
    await prisma.prismGithubConnection.create({ data: { userId: me.id, githubUserId: BigInt(5), githubLogin: "Eve", accessTokenEnc: "x" } });
    const c = await countOpenForViews(me);
    expect(c).toEqual({ assigned: 1, reviewRequests: 1 });
    expect(c.assigned).toBe((await listPullRequests(me, { view: "assigned", q: "" })).counts.open);
    expect(c.reviewRequests).toBe((await listPullRequests(me, { view: "review-requests", q: "" })).counts.open);
  });
});

describe("CSV export", () => {
  it("holds what the list shows for the same search, and nothing else", async () => {
    const r = (await exportPullRequests(me, { view: "all", q: "is:draft" }))!;
    expect(r).toMatchObject({ rows: 1, total: 1 });
    expect(r.csv).toContain("allofresh/alpha,2,PR 2,open,yes,Bob,Me,");
    expect((await exportPullRequests(me, { view: "all", q: "" }))!.csv).not.toContain("SECRET");
    expect(await exportPullRequests(me, { view: "authored", q: "" })).toBeNull();
  });
});

describe("Insights", () => {
  const behind = async (href: string) => {
    const u = new URL(href, "http://localhost");
    const r = await listPullRequests(me, parseListParams("all", u.searchParams));
    expect(r.query.errors, href).toEqual([]);
    return r.total;
  };
  beforeEach(async () => {
    const review = (id: number, login: string, gid: number, type: string, at: Date) => ({ githubId: BigInt(id), authorLogin: login, authorGithubId: BigInt(gid), authorType: type, state: "COMMENTED", submittedAt: at });
    const merged = (n: number, created: number, at: number, over: Partial<Prisma.PrismPullRequestUncheckedCreateInput> = {}) => add(A, n, { state: "merged", createdAtSrc: ago(created), mergedAt: ago(at), closedAt: ago(at), ...over });
    // reviewed after 2 days by someone else; the author's own comment and a bot came first and do not count
    await merged(10, 12, 2, { ...by("Alice", 11), reviewState: "commented", reviews: { create: [review(20, "Alice", 11, "User", ago(11.9)), review(21, "helper", 77, "Bot", ago(11.8)), review(22, "Eve", 5, "User", ago(10))] } });
    await merged(11, 24, 20, { ...by("Alice", 11), executor: { create: { personId: (await prisma.prismExecutorPerson.findFirstOrThrow({ where: { name: "Jane Doe" } })).id } } });
    await merged(12, 60, 50); // nobody known
    await merged(13, 400, 300, by("Alice", 11)); // before the period
    await add(HIDDEN, 10, { ...by("Mallory", 99), title: "TOP SECRET", state: "merged", mergedAt: ago(1), createdAtSrc: ago(3) });
  });
  it("every figure equals the list it links to", async () => {
    const d = (await loadInsights(me, {}, NOW))!;
    const figures = [...Object.values(d.now), ...d.ages, d.merged, d.unreviewed, ...d.perWeek, ...d.perRepository, ...d.perPerson];
    expect(figures.length).toBeGreaterThan(20);
    for (const f of figures) if (f.href) expect(await behind(f.href), `${f.label} ${f.href}`).toBe(f.count);
    expect(figures.filter((f) => !f.href).map((f) => f.label)).toEqual(["Unknown (deleted account)"]);
    expect(d.merged.count).toBe(3);
    for (const parts of [d.perWeek, d.perRepository, d.perPerson]) expect(parts.reduce((s, f) => s + f.count, 0)).toBe(3);
    expect(d.ages.reduce((s, f) => s + f.count, 0)).toBe(d.now.open.count);
    expect(d.perPerson.map((f) => f.label).sort()).toEqual(["Alice", "Jane Doe", "Unknown (deleted account)"]);
    expect(JSON.stringify(d)).not.toMatch(/Mallory|hidden/);
  });
  it("measures from creation, to the first review by another person", async () => {
    const d = (await loadInsights(me, {}, NOW))!;
    expect(d.toFirstReview).toMatchObject({ median: 2 * 86_400_000, count: 1 });
    expect(d.toMerge).toMatchObject({ median: 10 * 86_400_000, count: 3 });
  });
  it("says when the data is incomplete, and never calls an unfinished repository complete", async () => {
    const state = async () => (await loadInsights(me, { weeks: "4" }, NOW))!.coverage.map((c) => c.state);
    expect(await state()).toEqual(["unfinished"]);
    await prisma.prismSyncState.create({ data: { repositoryId: A, backfillComplete: true, backfillCutoff: ago(5) } });
    expect(await state()).toEqual(["partial"]);
    await prisma.prismSyncState.update({ where: { repositoryId: A }, data: { backfillCutoff: ago(180) } });
    expect(await state()).toEqual(["complete"]);
  });
  it("ignores a repository that is not readable and an unknown period", async () => {
    expect(await loadInsights(me, { repo: "allofresh/hidden", weeks: "9999" }, NOW)).toMatchObject({ repo: null, weeks: 12 });
    expect(await loadInsights(me, { repo: "ALLOFRESH/alpha", weeks: "4" }, NOW)).toMatchObject({ repo: "allofresh/alpha", weeks: 4, merged: { count: 2 } });
  });
});
