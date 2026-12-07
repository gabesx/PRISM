import { afterAll, beforeAll, describe, expect, it } from "vitest";

// CI/CD health against a real, migrated PostgreSQL: scope, filters, attempts and jobs, drilldown totals and bounds.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the CI/CD database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { resolveRepositories } = await import("../prflow/params");
const { loadCiSummary, loadCiAttempts } = await import("./load");
const { selectRuns, toCiRow } = await import("./drilldown");
const { paginate } = await import("../prflow/drilldown");
type Scope = import("../scope").DeliveryScope;

const d = (day: number, h = 0, m = 0) => new Date(Date.UTC(2026, 2, day, h, m));
const f = (o: Record<string, unknown> = {}) => ({ range: { from: d(1), to: d(15) }, repositoryId: null as number | null, squad: null as string | null, ...o });
const ASOF = d(16);
const all: Scope = { restricted: false, repositoryIds: null, squads: null, visibleAuthors: null };
let A = 0, B = 0, N = 0;

async function clean() {
  const repos = await prisma.scmRepository.findMany({ where: { fullName: { startsWith: "p5ci/" } }, select: { id: true } });
  await prisma.deliverySourceCoverage.deleteMany({ where: { scopeKey: { in: repos.map((r) => `repo:${r.id}`) } } });
  await prisma.scmRepository.deleteMany({ where: { fullName: { startsWith: "p5ci/" } } });
}
async function repo(name: string, squad: string | null, status: string | null = "complete") {
  const r = await prisma.scmRepository.create({ data: { provider: "github", externalId: `p5ci-${name}`, orgPath: "p5ci", fullName: `p5ci/${name}` } });
  if (squad) await prisma.deliveryRepoMapping.create({ data: { repositoryId: r.id, squad, effectiveFrom: new Date("2020-01-01") } });
  if (status) await prisma.deliverySourceCoverage.create({ data: { scopeKey: `repo:${r.id}`, dataset: "pipelines", status, coveredFrom: d(1), coveredTo: d(16), lastSuccessAt: d(15, 12), itemCount: 5 } });
  return r.id;
}
async function run(repositoryId: number, externalId: string, o: Record<string, unknown> = {}) {
  return prisma.deliveryPipelineRun.create({ data: { repositoryId, externalId, runAttempt: 1, workflowName: "CI", headSha: `sha-${externalId}`, status: "completed", conclusion: "success", createdAtSrc: d(2, 1), startedAt: d(2, 1, 2), completedAt: d(2, 1, 12), ...o } as never });
}

beforeAll(async () => {
  await clean();
  A = await repo("a", "P5CI-Alpha"); B = await repo("b", "P5CI-Beta"); N = await repo("nocov", "P5CI-Alpha", null);
  for (const r of [A, B]) {
    await run(r, "ok1"); await run(r, "ok2");
    await run(r, "bad1", { conclusion: "failure" });
    await run(r, "can", { conclusion: "cancelled" });
  }
  await run(B, "bad2", { conclusion: "failure" });
  await run(N, "hidden-by-coverage");
  const x = await run(A, "flaky-a", { conclusion: "failure", headSha: "same" });
  await run(A, "flaky-a", { runAttempt: 2, headSha: "same", createdAtSrc: d(2, 1), startedAt: d(2, 3), completedAt: d(2, 3, 5) });
  await prisma.deliveryPipelineJob.create({ data: { runId: x.id, externalId: "j1", name: "build", status: "completed", conclusion: "failure", createdAtSrc: d(2, 1), startedAt: d(2, 1, 1), completedAt: d(2, 1, 5) } });
});
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe("scope, coverage and metrics from the database", () => {
  it("counts attempts, excludes cancelled from the rate, and treats a repository without coverage as unavailable", async () => {
    const r = await resolveRepositories(all, f());
    const { summary } = await loadCiSummary(all, r, f(), ASOF, { minSample: 1 });
    expect(summary.repositoriesInView).toBe(3);
    expect(summary.excludedRepositories).toBe(1);
    expect(summary.coverage.overall).toBe("incomplete");
    expect(summary.overview.attempts).toBe(11);
    expect(summary.overview.excluded.cancelled).toBe(2);
    expect(summary.byRepository.find((x) => x.repository === "p5ci/nocov")?.successRate.status).toBe("unknown");
    expect(summary.hasJobs).toBe(true);
    expect(summary.retries.retriedRuns).toBe(1);
  });
  it("a restricted viewer's totals, options and repository rows exclude hidden repositories", async () => {
    const scope: Scope = { restricted: true, repositoryIds: [A], squads: ["P5CI-Alpha"], visibleAuthors: new Set() };
    const r = await resolveRepositories(scope, f());
    expect(r.options.repositories.map((x) => x.fullName)).toEqual(["p5ci/a"]);
    const { summary } = await loadCiSummary(scope, r, f(), ASOF, { minSample: 1 });
    expect(summary.overview.attempts).toBe(6);
    expect(summary.byRepository.map((x) => x.repository)).toEqual(["p5ci/a"]);
    expect(JSON.stringify({ r, summary })).not.toMatch(/p5ci\/b|P5CI-Beta|nocov/);
    const { attempts } = await loadCiAttempts(scope, r, f(), ASOF, null);
    expect(paginate(selectRuns(attempts, "all").map(toCiRow), 1, 50).total).toBe(6);
    expect((await resolveRepositories(scope, f({ repositoryId: B }))).notFound).toBe(true);
  });
  it("filters by squad (unmapped matches none) and by workflow in drilldowns", async () => {
    expect((await resolveRepositories(all, f({ squad: "P5CI-Beta" }))).repos.map((x) => x.fullName)).toEqual(["p5ci/b"]);
    const r = await resolveRepositories(all, f({ repositoryId: A }));
    const { attempts } = await loadCiAttempts(all, r, f({ repositoryId: A }), ASOF, "Nope");
    expect(attempts).toHaveLength(0);
  });
  it("drilldown orders stably, paginates within bounds and reports the total", async () => {
    const r = await resolveRepositories(all, f());
    const { attempts } = await loadCiAttempts(all, r, f(), ASOF, null);
    const fails = selectRuns(attempts, "failures").map(toCiRow);
    expect(fails).toHaveLength(4);
    expect(paginate(fails, 1, 3)).toMatchObject({ total: 4, pages: 2 });
    expect(paginate(fails, 2, 3).rows).toHaveLength(1);
    expect(paginate(fails, 9, 3).rows).toHaveLength(0);
    expect(selectRuns(attempts, "retries").map(toCiRow).map((x) => x.runId)).toEqual(["flaky-a", "flaky-a"]);
    expect(selectRuns(attempts, "failures").map((x) => x.id)).toEqual(selectRuns([...attempts].reverse(), "failures").map((x) => x.id));
  });
  it("a restricted viewer with nothing visible gets Unknown, never healthy", async () => {
    const scope: Scope = { restricted: true, repositoryIds: [], squads: [], visibleAuthors: new Set() };
    const r = await resolveRepositories(scope, f());
    const { summary } = await loadCiSummary(scope, r, f(), ASOF, { minSample: 1 });
    expect(summary.coverage.overall).toBe("unavailable");
    expect(summary.successRate.value.status).toBe("unknown");
  });
});
