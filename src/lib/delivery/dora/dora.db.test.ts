import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DeliveryScope } from "@/lib/delivery/scope";

// DORA loader against a real, migrated PostgreSQL: scoping of a restricted viewer, bounded queries and evidence from stored rows.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the DORA database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { getSetting, setSetting } = await import("@/lib/settings");
const { loadDora, DoraFilterError, withVisibleAuthors } = await import("./load");

const PERIOD = { from: new Date("2026-03-01T00:00:00Z"), to: new Date("2026-04-01T00:00:00Z") };
const NOW = new Date("2026-04-02T00:00:00Z");
const T = (s: string) => new Date(`${s}Z`);
const FULL = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-05-01T00:00:00Z") };
const PREFIX = "p5b/";
let visibleRepo = 0, hiddenRepo = 0, noCovRepo = 0;
let prevEnv: unknown;
const unrestricted: DeliveryScope = { restricted: false, repositoryIds: null, squads: null, visibleAuthors: null };
const q = (o: Record<string, unknown> = {}) => ({ period: PERIOD, bucket: "week" as const, repositoryId: null, squad: null, service: null, ...o });

async function clean() {
  await prisma.$executeRawUnsafe(`delete from delivery_incidents where source = 'p5b'`);
  await prisma.$executeRawUnsafe(`delete from delivery_source_coverage where scope_key in (select 'repo:' || id from scm_repositories where full_name like '${PREFIX}%')`);
  await prisma.$executeRawUnsafe(`delete from scm_repositories where full_name like '${PREFIX}%'`); // cascades deployments, commits, PRs, mappings
}

async function seedRepo(name: string, squad: string | null, covered = true) {
  const r = await prisma.scmRepository.create({ data: { provider: "github", externalId: `p5b-${name}`, orgPath: "p5b", fullName: `${PREFIX}${name}` } });
  if (squad) await prisma.deliveryRepoMapping.create({ data: { repositoryId: r.id, squad, effectiveFrom: new Date("2026-01-01") } });
  if (covered) for (const dataset of ["deployments", "incidents", "commits", "pull_requests"]) {
    await prisma.deliverySourceCoverage.create({ data: { scopeKey: `repo:${r.id}`, dataset, status: "complete", coveredFrom: FULL.from, coveredTo: FULL.to, lastSuccessAt: NOW, itemCount: 1 } });
  }
  return r.id;
}
async function seedDeployment(repositoryId: number, ext: string, o: { env?: string; success?: string; fail?: string; service?: string; commits?: string[] }) {
  const d = await prisma.deliveryDeployment.create({ data: { repositoryId, provider: "github", externalId: ext, environmentRaw: o.env ?? "production", service: o.service ?? null, sha: "s-" + ext, createdAtSrc: T("2026-03-05T09:00:00") } });
  const st = [{ s: "in_progress", at: "2026-03-05T09:00:00" }, ...(o.success ? [{ s: "success", at: o.success }] : []), ...(o.fail ? [{ s: "failure", at: o.fail }] : [])];
  let i = 0;
  for (const s of st) await prisma.deliveryDeploymentStatus.create({ data: { deploymentId: d.id, externalId: `${ext}-${i++}`, state: s.s, occurredAt: T(s.at) } });
  for (const sha of o.commits ?? []) await prisma.deliveryDeploymentCommit.create({ data: { deploymentId: d.id, sha, evidence: "direct_sha" } });
  return d.id;
}

beforeAll(async () => {
  await clean();
  prevEnv = await getSetting("delivery.environments.config");
  await setSetting("delivery.environments.config", { production: ["production"], nonProduction: ["staging"] });
  visibleRepo = await seedRepo("visible", "P5B-Visible");
  hiddenRepo = await seedRepo("hidden", "P5B-Hidden");
  noCovRepo = await seedRepo("nocov", null, false);

  // visible repo: 2 successes (one with a PR + commit), 1 failure linked to an incident, 1 staging
  const d1 = await seedDeployment(visibleRepo, "v1", { success: "2026-03-10T12:00:00", service: "web", commits: ["vm1"] });
  await seedDeployment(visibleRepo, "v2", { success: "2026-03-11T12:00:00", service: "api" });
  const d3 = await seedDeployment(visibleRepo, "v3", { fail: "2026-03-12T12:00:00", service: "web" });
  await seedDeployment(visibleRepo, "v4", { env: "staging", success: "2026-03-12T13:00:00" });
  for (const [sha, at, subject] of [["vc1", "2026-03-09T08:00:00", "feat: a"], ["vm1", "2026-03-10T09:00:00", "Merge a"]] as const) {
    await prisma.deliveryCommit.create({ data: { repositoryId: visibleRepo, sha, committedAt: T(at), subject, authorHandle: "alice" } });
  }
  const pr = await prisma.deliveryPullRequest.create({ data: { repositoryId: visibleRepo, number: 1, externalId: "p5b-pr1", title: "feat a", authorHandle: "alice", state: "merged", createdAtSrc: T("2026-03-09T07:00:00"), mergedAt: T("2026-03-10T09:30:00"), sourceUpdatedAt: T("2026-03-10T09:30:00"), mergeCommitSha: "vm1" } });
  const vc1 = await prisma.deliveryCommit.findFirstOrThrow({ where: { repositoryId: visibleRepo, sha: "vc1" } });
  await prisma.deliveryPrCommit.create({ data: { pullRequestId: pr.id, commitId: vc1.id } });
  const inc = await prisma.deliveryIncident.create({ data: { source: "p5b", externalId: "i1", repositoryId: visibleRepo, title: "Visible outage", status: "resolved", openedAt: T("2026-03-12T12:30:00"), resolvedAt: T("2026-03-12T15:30:00") } });
  await prisma.deliveryIncidentDeployment.create({ data: { incidentId: inc.id, deploymentId: d3, evidence: "explicit_link", qualifying: true } });
  void d1;

  // hidden repo: lots of production activity that must never reach a restricted viewer
  for (let i = 0; i < 5; i++) await seedDeployment(hiddenRepo, `h${i}`, { success: `2026-03-1${i}T12:00:00`, service: "secret-svc", commits: [`hm${i}`] });
  await seedDeployment(hiddenRepo, "hf", { fail: "2026-03-20T12:00:00" });
  await prisma.deliveryCommit.create({ data: { repositoryId: hiddenRepo, sha: "hm0", committedAt: T("2026-03-09T00:00:00"), subject: "hidden", authorHandle: "bob" } });
  // a repo with no coverage rows at all
  await seedDeployment(noCovRepo, "n1", { success: "2026-03-10T12:00:00" });
});
afterAll(async () => {
  await clean();
  await setSetting("delivery.environments.config", prevEnv);
  await prisma.$disconnect();
});

const restricted = (ids: number[], extra: Partial<DeliveryScope> = {}): DeliveryScope => ({ restricted: true, repositoryIds: ids, squads: ["P5B-Visible"], visibleAuthors: new Set(["alice"]), ...extra });
const freq = (a: Awaited<ReturnType<typeof loadDora>>["analysis"]) => (a.frequency.value.status === "ok" ? a.frequency.value.value : null);

describe("loadDora against stored rows", () => {
  it("computes frequency, lead time, failure rate and recovery for an unrestricted viewer", async () => {
    const { analysis: a } = await loadDora(unrestricted, q({ repositoryId: visibleRepo }), NOW);
    expect(freq(a)?.count).toBe(2);
    expect(a.frequency.counts).toMatchObject({ failed: 1, nonProduction: 1 });
    expect(a.leadTime.value).toMatchObject({ status: "ok", value: { n: 1, medianHours: 28 } });
    expect(a.changeFailureRate.value).toMatchObject({ status: "ok", value: { failures: 1, eligible: 3 } });
    expect(a.recovery.value).toMatchObject({ status: "ok", value: { completed: 1, medianHours: 3 } });
    expect(a.rows.deployments.find((d) => d.externalId === "v3")?.incidentLinks).toHaveLength(1);
    expect(a.rows.deployments.find((d) => d.externalId === "v1")).toMatchObject({ commitShas: ["vm1"], counted: "frequency" });
  });

  it("a repository with no coverage rows is Unknown, never zero", async () => {
    const { analysis: a } = await loadDora(unrestricted, q({ repositoryId: noCovRepo }), NOW);
    expect(a.frequency.value.status).toBe("unknown");
    expect(a.changeFailureRate.value.status).toBe("unknown");
  });

  it("filters by repository, squad and service", async () => {
    const bySquad = await loadDora(unrestricted, q({ squad: "P5B-Visible" }), NOW);
    expect(freq(bySquad.analysis)?.count).toBe(2);
    const bySvc = await loadDora(unrestricted, q({ repositoryId: visibleRepo, service: "web" }), NOW);
    expect(freq(bySvc.analysis)?.count).toBe(1);
    await expect(loadDora(unrestricted, q({ repositoryId: 999_999_999 }), NOW)).rejects.toBeInstanceOf(DoraFilterError);
  });

  it("is Unavailable when no environment is production", async () => {
    await setSetting("delivery.environments.config", { production: [], nonProduction: ["staging"] });
    try {
      const { analysis: a } = await loadDora(unrestricted, q({ repositoryId: visibleRepo }), NOW);
      expect(a.frequency.value).toEqual({ status: "unknown", reason: "No environment is configured as production" });
    } finally {
      await setSetting("delivery.environments.config", { production: ["production"], nonProduction: ["staging"] });
    }
  });

  it("rejects a period longer than 366 days", async () => {
    await expect(loadDora(unrestricted, q({ period: { from: new Date("2025-01-01T00:00:00Z"), to: new Date("2026-03-01T00:00:00Z") } }), NOW)).rejects.toThrow(/366/);
  });
});

describe("restricted viewer scope", () => {
  it("a hidden repository contributes nothing to totals, buckets, options, exclusion counts or drilldown rows", async () => {
    const { analysis: a, options } = await loadDora(restricted([visibleRepo]), q(), NOW);
    expect(freq(a)?.count).toBe(2);
    expect(freq(a)?.perBucket.reduce((n, b) => n + b.count, 0)).toBe(2);
    expect(freq(a)?.byRepository.map((r) => r.repository)).toEqual([`${PREFIX}visible`, `${PREFIX}visible`]);
    expect(a.frequency.counts).toMatchObject({ failed: 1, nonProduction: 1, noCoverage: 0 });
    expect(a.changeFailureRate.failedDeployments).toBe(1);
    expect(options.repositories.map((r) => r.name)).toEqual([`${PREFIX}visible`]);
    expect(options.squads).toEqual(["P5B-Visible"]);
    expect(options.services).toEqual(["api", "web"]);
    expect(JSON.stringify(a)).not.toMatch(/secret-svc|hidden|hm0|P5B-Hidden/);
    expect(JSON.stringify(options)).not.toMatch(/secret-svc|hidden|P5B-Hidden|nocov/);
    for (const r of a.rows.deployments) expect(r.repositoryId).toBe(visibleRepo);
  });

  it("a hidden repository or squad filter is indistinguishable from a missing one", async () => {
    await expect(loadDora(restricted([visibleRepo]), q({ repositoryId: hiddenRepo }), NOW)).rejects.toBeInstanceOf(DoraFilterError);
    await expect(loadDora(restricted([visibleRepo]), q({ squad: "P5B-Hidden" }), NOW)).rejects.toBeInstanceOf(DoraFilterError);
    await expect(loadDora(restricted([visibleRepo]), q({ squad: "unmapped" }), NOW)).rejects.toBeInstanceOf(DoraFilterError);
  });

  it("nothing visible means no data and no repositories, with Unknown metrics", async () => {
    const { analysis: a, options, repositoryCount } = await loadDora(restricted([]), q(), NOW);
    expect(repositoryCount).toBe(0);
    expect(options.repositories).toEqual([]);
    expect(a.rows.deployments).toEqual([]);
    expect(a.frequency.value.status).toBe("unknown");
  });

  it("author handles are shown only for people the viewer may see", async () => {
    const { analysis: a } = await loadDora(unrestricted, q({ repositoryId: visibleRepo }), NOW);
    expect(a.rows.changes.find((c) => c.ref === "#1")?.author).toBe("alice");
    const shown = withVisibleAuthors(restricted([visibleRepo], { visibleAuthors: new Set() }), a.rows.changes);
    expect(shown.every((c) => c.author === null)).toBe(true);
    expect(withVisibleAuthors(restricted([visibleRepo]), a.rows.changes).find((c) => c.ref === "#1")?.author).toBe("alice");
  });
});
