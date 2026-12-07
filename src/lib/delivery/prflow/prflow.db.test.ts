import { afterAll, beforeAll, describe, expect, it } from "vitest";

// PR & Review Flow against a real, migrated PostgreSQL: scope, filters, drilldown totals and pagination bounds.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the PR flow database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { resolveRepositories, pagingFrom } = await import("./params");
const { loadPrSummary, loadPrAnalyses } = await import("./load");
const { paginate, selectPrs, toRow } = await import("./drilldown");
type Scope = import("../scope").DeliveryScope;

const d = (day: number, h = 0) => new Date(Date.UTC(2026, 2, day, h));
const f = (o: Record<string, unknown> = {}) => ({ range: { from: d(1), to: d(15) }, repositoryId: null as number | null, squad: null as string | null, ...o });
const ASOF = d(20);
const all: Scope = { restricted: false, repositoryIds: null, squads: null, visibleAuthors: null };
let A = 0, B = 0, C = 0;

async function clean() {
  const repos = await prisma.scmRepository.findMany({ where: { fullName: { startsWith: "p5c/" } }, select: { id: true } });
  await prisma.deliverySourceCoverage.deleteMany({ where: { scopeKey: { in: repos.map((r) => `repo:${r.id}`) } } });
  await prisma.scmRepository.deleteMany({ where: { fullName: { startsWith: "p5c/" } } });
}
async function repo(name: string, squad: string | null) {
  const r = await prisma.scmRepository.create({ data: { provider: "github", externalId: `p5c-${name}`, orgPath: "p5c", fullName: `p5c/${name}` } });
  if (squad) await prisma.deliveryRepoMapping.create({ data: { repositoryId: r.id, squad, effectiveFrom: new Date("2020-01-01") } });
  await prisma.deliverySourceCoverage.createMany({ data: ["pull_requests", "commits"].map((dataset) => ({ scopeKey: `repo:${r.id}`, dataset, status: "complete", coveredFrom: d(1), coveredTo: d(20), lastSuccessAt: d(19), itemCount: 5 })) });
  return r.id;
}
async function pr(repositoryId: number, number: number, o: Record<string, unknown> = {}) {
  return prisma.deliveryPullRequest.create({ data: { repositoryId, number, externalId: `e${repositoryId}-${number}`, title: `PR ${number}`, authorHandle: "alice", state: "merged", isDraft: false, createdAtSrc: d(2), mergedAt: d(4), closedAt: d(4), sourceUpdatedAt: d(4), ...o } as never });
}

beforeAll(async () => {
  await clean();
  A = await repo("a", "P5C-Alpha"); B = await repo("b", "P5C-Beta"); C = await repo("c", null);
  for (const r of [A, B, C]) {
    const merged = await pr(r, 1, { createdAtSrc: d(2), mergedAt: d(5) });
    await prisma.deliveryPrEvent.create({ data: { pullRequestId: merged.id, kind: "review_submitted", externalId: "r1", actorHandle: "bob", reviewState: "approved", occurredAt: d(3) } });
    await pr(r, 2, { state: "open", mergedAt: null, closedAt: null, createdAtSrc: d(10) });
    await pr(r, 3, { state: "closed", mergedAt: null, closedAt: d(6), createdAtSrc: d(4) });
  }
  // an extra PR only in the hidden repo B, so totals would differ if it leaked
  await pr(B, 4, { createdAtSrc: d(3), mergedAt: d(7) });
});
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe("scope and filters", () => {
  it("an unrestricted viewer sees every repository, including unmapped ones", async () => {
    const r = await resolveRepositories(all, f());
    expect(r.options.repositories.map((x) => x.fullName)).toEqual(["p5c/a", "p5c/b", "p5c/c"]);
    const { summary } = await loadPrSummary(all, r, f(), ASOF, { minSample: 1 });
    expect(summary.funnel.opened).toBe(10);
    expect(summary.repositories.map((x) => x.repository)).toEqual(["p5c/a", "p5c/b", "p5c/c"]);
  });
  it("a restricted viewer's totals, options, comparison rows and drilldown totals exclude hidden repositories", async () => {
    const scope: Scope = { restricted: true, repositoryIds: [A], squads: ["P5C-Alpha"], visibleAuthors: new Set() };
    const r = await resolveRepositories(scope, f());
    expect(r.options.repositories.map((x) => x.fullName)).toEqual(["p5c/a"]);
    expect(r.options.squads).toEqual(["P5C-Alpha"]);
    const { summary } = await loadPrSummary(scope, r, f(), ASOF, { minSample: 1 });
    expect(summary.funnel.opened).toBe(3);
    expect(summary.repositories).toHaveLength(1);
    expect(summary.repositoriesInView).toBe(1);
    expect(JSON.stringify({ r, summary })).not.toMatch(/p5c\/b|p5c\/c|P5C-Beta/);
    const { analyses } = await loadPrAnalyses(scope, r, f(), ASOF);
    const rows = selectPrs(analyses, "opened", f().range, ASOF);
    expect(paginate(rows, 1, 50).total).toBe(3);
    expect(rows.every((x) => x.repositoryId === A)).toBe(true);
  });
  it("a hidden repository or squad filter is indistinguishable from a missing one", async () => {
    const scope: Scope = { restricted: true, repositoryIds: [A], squads: ["P5C-Alpha"], visibleAuthors: new Set() };
    expect((await resolveRepositories(scope, f({ repositoryId: B }))).notFound).toBe(true);
    expect((await resolveRepositories(scope, f({ repositoryId: 99999999 }))).notFound).toBe(true);
    expect((await resolveRepositories(scope, f({ squad: "P5C-Beta" }))).repos).toHaveLength(0);
  });
  it("a restricted viewer with nothing visible gets empty, Unknown results", async () => {
    const scope: Scope = { restricted: true, repositoryIds: [], squads: [], visibleAuthors: new Set() };
    const r = await resolveRepositories(scope, f());
    expect(r.options.repositories).toEqual([]);
    const { summary } = await loadPrSummary(scope, r, f(), ASOF, { minSample: 1 });
    expect(summary.funnel.opened).toBe(0);
    expect(summary.coverage.overall).toBe("unavailable");
    expect(summary.firstReview.value.status).toBe("unknown");
  });
  it("squad and repository filters narrow within scope; unmapped repositories match no squad", async () => {
    const bySquad = await resolveRepositories(all, f({ squad: "P5C-Beta" }));
    expect(bySquad.repos.map((x) => x.fullName)).toEqual(["p5c/b"]);
    expect((await resolveRepositories(all, f({ squad: "none" }))).repos).toHaveLength(0);
    expect((await resolveRepositories(all, f({ repositoryId: C }))).repos.map((x) => x.fullName)).toEqual(["p5c/c"]);
  });
});

describe("evidence rows", () => {
  it("masks author handles the viewer may not see and orders stably", async () => {
    const r = await resolveRepositories(all, f());
    const { analyses } = await loadPrAnalyses(all, r, f(), ASOF);
    const rows = selectPrs(analyses, "open", f().range, ASOF);
    expect(rows).toHaveLength(3);
    expect(toRow(rows[0], all).author).toBe("alice");
    expect(toRow(rows[0], { ...all, restricted: true, visibleAuthors: new Set(["zed"]) }).author).toBeNull();
    expect(selectPrs(analyses, "open", f().range, ASOF).map((x) => x.id)).toEqual(rows.map((x) => x.id));
  });
  it("pagination is bounded and returns the total after scope and filters", async () => {
    const r = await resolveRepositories(all, f());
    const { analyses } = await loadPrAnalyses(all, r, f(), ASOF);
    const rows = selectPrs(analyses, "opened", f().range, ASOF).map((a) => toRow(a, all));
    expect(paginate(rows, 1, 4)).toMatchObject({ total: 10, pages: 3, page: 1 });
    expect(paginate(rows, 1, 4).rows).toHaveLength(4);
    expect(paginate(rows, 3, 4).rows).toHaveLength(2);
    expect(paginate(rows, 99, 4).rows).toHaveLength(0);
    expect(pagingFrom(new URLSearchParams("page=0&pageSize=1000"))).toEqual({ page: 1, pageSize: 100 });
    expect(pagingFrom(new URLSearchParams("pageSize=0"))).toEqual({ page: 1, pageSize: 1 });
    expect(pagingFrom(new URLSearchParams("page=abc&pageSize=-5"))).toEqual({ page: 1, pageSize: 50 });
    expect(pagingFrom(new URLSearchParams(""))).toEqual({ page: 1, pageSize: 50 });
  });
  it("reads commits and review events from the database for the author split", async () => {
    const p = await pr(A, 50, { createdAtSrc: d(6), mergedAt: d(9), mergeCommitSha: "sq50" });
    await prisma.deliveryPrEvent.create({ data: { pullRequestId: p.id, kind: "review_submitted", externalId: "c1", actorHandle: "bob", reviewState: "changes_requested", occurredAt: d(6, 4) } });
    const c = await prisma.deliveryCommit.create({ data: { repositoryId: A, sha: "p5c-fix", committedAt: d(6, 10) } });
    await prisma.deliveryPrCommit.create({ data: { pullRequestId: p.id, commitId: c.id } });
    const r = await resolveRepositories(all, f({ repositoryId: A }));
    const { analyses } = await loadPrAnalyses(all, r, f({ repositoryId: A }), ASOF);
    expect(analyses.find((a) => a.number === 50)?.authorResponseHours).toEqual([6]);
  });
});
