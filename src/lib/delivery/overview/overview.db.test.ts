import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Delivery Overview against a real, migrated PostgreSQL: a hidden repository changes nothing a restricted viewer sees; an empty scope is all Unknown.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the overview database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { getSetting, setSetting } = await import("@/lib/settings");
const { loadOverview } = await import("./load");
type Scope = import("@/lib/delivery/scope").DeliveryScope;

const d = (day: number, h = 0) => new Date(Date.UTC(2026, 2, day, h));
const f = () => ({ range: { from: d(1), to: d(15) }, repositoryId: null as number | null, squad: null as string | null });
const NOW = d(20);
let A = 0, B = 0;
let prevEnv: unknown;

async function clean() {
  const repos = await prisma.scmRepository.findMany({ where: { fullName: { startsWith: "p5f/" } }, select: { id: true } });
  await prisma.deliverySourceCoverage.deleteMany({ where: { scopeKey: { in: repos.map((r) => `repo:${r.id}`) } } });
  await prisma.scmRepository.deleteMany({ where: { fullName: { startsWith: "p5f/" } } });
}
async function repo(name: string, squad: string | null, datasets: string[]) {
  const r = await prisma.scmRepository.create({ data: { provider: "github", externalId: `p5f-${name}`, orgPath: "p5f", fullName: `p5f/${name}` } });
  if (squad) await prisma.deliveryRepoMapping.create({ data: { repositoryId: r.id, squad, effectiveFrom: new Date("2020-01-01") } });
  await prisma.deliverySourceCoverage.createMany({ data: datasets.map((dataset) => ({ scopeKey: `repo:${r.id}`, dataset, status: "complete", coveredFrom: d(1), coveredTo: d(20), lastSuccessAt: d(19), itemCount: 3 })) });
  for (const n of [1, 2]) await prisma.deliveryPullRequest.create({ data: { repositoryId: r.id, number: n, externalId: `e${r.id}-${n}`, title: `PR ${n}`, authorHandle: "alice", state: n === 1 ? "merged" : "open", isDraft: false, createdAtSrc: d(2), mergedAt: n === 1 ? d(4) : null, closedAt: n === 1 ? d(4) : null, sourceUpdatedAt: d(4) } as never });
  return r.id;
}
const scopeA = (): Scope => ({ restricted: true, repositoryIds: [A], squads: ["P5F-Alpha"], visibleAuthors: new Set() });
const run = async (scope: Scope, opts = { ingestionEnabled: false }) => {
  const r = await loadOverview(scope, f(), opts, NOW);
  if (r.notFound) throw new Error("unexpected notFound");
  return JSON.parse(JSON.stringify(r.overview));
};

beforeAll(async () => {
  await clean();
  prevEnv = await getSetting("delivery.environments.config");
  await setSetting("delivery.environments.config", { production: [], nonProduction: [] });
  A = await repo("a", "P5F-Alpha", ["pull_requests", "commits"]);
});
afterAll(async () => { await setSetting("delivery.environments.config", prevEnv); await clean(); await prisma.$disconnect(); });

describe("scope", () => {
  it("a hidden repository changes no headline number, option, coverage count or checklist item", async () => {
    const before = await run(scopeA());
    expect(before.prs.opened).toEqual({ status: "ok", value: 2 });
    B = await repo("b", "P5F-Beta", ["pull_requests", "commits", "pipelines", "deployments", "incidents"]);
    const after = await run(scopeA());
    expect(after).toEqual(before);
    expect(after.options.repositories.map((r: { fullName: string }) => r.fullName)).toEqual(["p5f/a"]);
    expect(after.options.squads).toEqual(["P5F-Alpha"]);
    expect(after.setup.items.find((i: { key: string }) => i.key === "deployments_data").done).toBe(false);
    // sanity: an unrestricted viewer does see B's data
    const all = await run({ restricted: false, repositoryIds: null, squads: null, visibleAuthors: null });
    expect(all.coverage.datasets.find((x: { dataset: string }) => x.dataset === "deployments").counts.complete).toBeGreaterThanOrEqual(1);
    expect(all.prs.opened.value).toBeGreaterThanOrEqual(4);
  });
  it("a filter on a hidden repository or squad is not found", async () => {
    expect(await loadOverview(scopeA(), { ...f(), repositoryId: B }, { ingestionEnabled: false }, NOW)).toEqual({ notFound: true });
    expect(await loadOverview(scopeA(), { ...f(), squad: "P5F-Beta" }, { ingestionEnabled: false }, NOW)).toEqual({ notFound: true });
  });
});

describe("empty scope", () => {
  it("every headline is Unknown with a reason and the checklist lists every missing step", async () => {
    const o = await run({ restricted: true, repositoryIds: [], squads: [], visibleAuthors: new Set() });
    for (const m of [o.dora.frequency, o.dora.leadTime, o.dora.changeFailureRate, o.dora.recovery]) expect(m.value).toMatchObject({ status: "unknown", reason: expect.any(String) });
    for (const m of [o.prs.opened, o.prs.merged, o.prs.stillOpen, o.prs.awaitingNow, o.prs.firstReview.value, o.ci.successRate.value, o.ci.duration.value]) expect(m).toMatchObject({ status: "unknown", reason: expect.any(String) });
    expect(o.repositoryCount).toBe(0);
    expect(o.setup.items).toHaveLength(5);
    expect(o.setup.items.every((i: { done: boolean }) => !i.done)).toBe(true);
    expect(o.coverage.datasets.every((x: { oldestSuccessAt: unknown }) => x.oldestSuccessAt === null)).toBe(true);
  });
});
