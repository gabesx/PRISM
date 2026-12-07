import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Phase 5D flow and reliability payloads against a real PostgreSQL: stage linking from the tables, evidence classes, pagination and visibility.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the delivery flow database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { cleanDb, seed, RANGE } = await import("./dbFixture");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");
const { loadFlow } = await import("./load");
const { flowDrilldown, loadReliability } = await import("./reliability");
type Seed = Awaited<ReturnType<typeof seed>>;

const all = { restricted: false, repositoryIds: null, squads: null, visibleAuthors: null } as const;
const onlyAlpha = (s: Seed) => ({ restricted: true, repositoryIds: [s.A.id], squads: ["x"], visibleAuthors: new Set<string>() });
const opts = (over = {}) => ({ ...RANGE, repositoryId: null, dPage: 1, iPage: 1, pageSize: 50, evidence: true, ...over });
let s: Seed;

beforeAll(async () => { await cleanDb(); s = await seed(); });
afterAll(async () => { await cleanDb(); await prisma.$disconnect(); });

describe("flow linking from the tables", () => {
  it("links the squash-merged PR through review, CI, production deployment and incident, and shows the rest as missing", async () => {
    const f = await loadFlow(all, { ...RANGE, cohort: "created" });
    const by = (n: number, repo = s.A.fullName) => f.changes.find((c) => c.number === n && c.repository === repo)!;
    const a1 = by(1);
    expect(a1.stages.issue).toMatchObject({ status: "present", source: "issue:ABC-1" });
    expect(a1.stages.review.status).toBe("present");
    expect(a1.stages.ci).toMatchObject({ status: "present", conclusion: "success" });
    expect(a1.stages.deployment).toMatchObject({ status: "present", evidence: "observed", source: `deployment:${s.ids.d1}` });
    expect(a1.stages.incident.status).toBe("present");
    expect(a1.durations.mergeToProduction).toEqual({ status: "ok", value: 21 });
    expect(a1.recovery).toMatchObject({ hours: 6, censored: false });
    const a2 = by(2);
    expect(a2.stages.issue.status).toBe("disconnected");
    expect(a2.stages.review.status).toBe("missing");
    expect(a2.stages.ci.status).toBe("missing");
    expect(a2.stages.deployment.status).toBe("missing"); // staging and weird-env deployments are ignored
    expect(a2.durations.mergeToProduction).toMatchObject({ status: "unknown", code: "no_production_deployment" });
    expect(by(3).stages.merge.status).toBe("missing");
  });
  it("aggregates are repository level with n and exclusions", async () => {
    const f = await loadFlow(all, { ...RANGE, cohort: "created", repositoryId: s.A.id });
    const rel = await loadReliability(all, opts({ repositoryId: s.A.id }));
    expect(f.changes).toHaveLength(3);
    expect(rel.flow.overall.leadTime.mergeToProduction).toMatchObject({ n: 1, median: 21, excluded: { no_production_deployment: 1, not_merged: 1 } });
    expect(rel.flow.byRepository.map((r) => r.repository)).toEqual([s.A.fullName]);
  });
});

describe("reliability payload", () => {
  it("lists production deployments only, reports excluded environments, and never counts non-production", async () => {
    const r = await loadReliability(all, opts());
    expect(r.deployments.summary).toMatchObject({ production: 3, excluded: { nonProduction: 1, unclassified: 1 }, noTerminalStatus: 0 });
    expect(r.deployments.rows.every((d) => d.environment === "production")).toBe(true);
    const d1 = r.deployments.rows.find((d) => d.id === s.ids.d1)!;
    expect(d1).toMatchObject({ terminal: "success", qualifyingIncidents: 1 });
  });
  it("incident association labels time-window candidates and keeps them out of qualifying", async () => {
    const r = await loadReliability(all, opts({ repositoryId: s.A.id }));
    const cand = r.incidents.rows.find((i) => i.ref === "p5d-pd/I4")!;
    expect(cand.links).toEqual([expect.objectContaining({ qualifying: false, label: "candidate", evidence: "time_window_candidate" })]);
    expect(cand).toMatchObject({ censored: true, recoveryHours: null });
    expect(r.incidents.rows.find((i) => i.ref === "p5d-pd/I1")!.links[0]).toMatchObject({ qualifying: true, label: "qualifying" });
    expect(r.recovery).toMatchObject({ resolved: 1, censored: 1, medianHours: 6 });
  });
  it("weekly trends carry Unknown buckets with reasons", async () => {
    const r = await loadReliability(all, opts());
    expect(r.trends.length).toBeGreaterThanOrEqual(4);
    const w1 = r.trends[0];
    expect(w1.cfr.status).toBe("ok");
    expect(r.trends.some((t) => t.cfr.status === "unknown" && "reason" in t.cfr && /terminal status/.test(t.cfr.reason))).toBe(true);
  });
  it("freshness lists every dataset, with incidents covered by the source row", async () => {
    const r = await loadReliability(all, opts());
    expect(r.freshness.map((f) => f.dataset)).toEqual(["pull_requests", "commits", "pipelines", "deployments", "incidents"]);
    expect(r.freshness.find((f) => f.dataset === "commits")).toMatchObject({ none: 2, complete: 0 });
    expect(r.freshness.find((f) => f.dataset === "incidents")).toMatchObject({ complete: 2 });
  });
  it("without delivery.view_evidence the evidence rows are withheld but aggregates remain", async () => {
    const r = await loadReliability(all, opts({ evidence: false }));
    expect(r.evidenceHidden).toBe(true);
    expect(r.deployments.rows).toEqual([]);
    expect(r.incidents.rows).toEqual([]);
    expect(r.deployments.total).toBe(3);
    expect(r.flow.overall.changes).toBe(4);
  });
});

describe("pagination", () => {
  it("returns total after filters, honours page and pageSize, and is ordered newest first", async () => {
    const p1 = await flowDrilldown(all, { ...RANGE, repositoryId: null, page: 1, pageSize: 2 });
    const p2 = await flowDrilldown(all, { ...RANGE, repositoryId: null, page: 2, pageSize: 2 });
    expect(p1.total).toBe(4);
    expect(p1.rows).toHaveLength(2);
    expect(p2.rows).toHaveLength(2);
    expect(new Set([...p1.rows, ...p2.rows].map((r) => r.id)).size).toBe(4);
    const missingDeploy = await flowDrilldown(all, { ...RANGE, repositoryId: null, stage: "deployment", status: "missing", page: 1, pageSize: 50 });
    expect(missingDeploy.total).toBe(2);
    const present = await flowDrilldown(all, { ...RANGE, repositoryId: null, stage: "deployment", status: "present", page: 1, pageSize: 50 });
    expect(present.rows.map((r) => r.number).sort()).toEqual([1, 1]);
  });
  it("author names go through the visibility rule", async () => {
    const d = await flowDrilldown(all, { ...RANGE, repositoryId: s.A.id, page: 1, pageSize: 50 });
    expect(d.rows.every((r) => r.author === "alice")).toBe(true);
    const r = await flowDrilldown({ ...onlyAlpha(s) }, { ...RANGE, repositoryId: s.A.id, page: 1, pageSize: 50 });
    expect(r.rows.every((x) => x.author === null)).toBe(true);
  });
});

describe("restricted viewer: a hidden repository contributes nothing", () => {
  it("flow aggregates, bottleneck inputs, options, deployments, incidents and freshness exclude it", async () => {
    const r = await loadReliability(onlyAlpha(s), opts());
    expect(r.repositories.map((x) => x.fullName)).toEqual([s.A.fullName]);
    expect(r.flow.overall.changes).toBe(3);
    expect(r.flow.byRepository.map((x) => x.repository)).toEqual([s.A.fullName]);
    expect(r.deployments.summary.production).toBe(2);
    expect(r.deployments.rows.every((d) => d.repository === s.A.fullName)).toBe(true);
    expect(r.incidents.rows.map((i) => i.ref).sort()).toEqual(["p5d-pd/I1", "p5d-pd/I4"]); // not beta's I2, not the unattributed I3
    expect(r.freshness.every((f) => f.repositories === 1)).toBe(true);
    expect(JSON.stringify(r)).not.toContain("beta");
    expect(JSON.stringify(r)).not.toContain("unattributed");
  });
  it("asking for a hidden repository by id is indistinguishable from an empty one", async () => {
    const hidden = await loadReliability(onlyAlpha(s), opts({ repositoryId: s.B.id }));
    expect(hidden.repositories).toEqual([]);
    expect(hidden.flow.overall.changes).toBe(0);
    expect(hidden.deployments.total).toBe(0);
    expect((await flowDrilldown(onlyAlpha(s), { ...RANGE, repositoryId: s.B.id, page: 1, pageSize: 50 })).total).toBe(0);
  });
  it("a viewer with no visible repository sees nothing at all", async () => {
    const r = await loadReliability({ restricted: true, repositoryIds: [], squads: [], visibleAuthors: new Set() }, opts());
    expect(r.repositories).toEqual([]);
    expect(r.flow.overall.changes).toBe(0);
    expect(r.incidents.total).toBe(0);
  });
});

describe("missing datasets are explicit", () => {
  it("with no incident source the incident stage is unavailable and CFR/recovery trends are Unknown with the incident-source message", async () => {
    await prisma.$executeRawUnsafe(`delete from delivery_source_coverage where scope_key like 'source:p5d%'`);
    const r = await loadReliability(all, opts());
    expect(r.flow.unavailable.incidents).toMatch(/No incident source is connected/);
    expect(r.flow.overall.stages.incident.unavailable).toBe(r.flow.overall.changes);
    expect(r.trends.every((t) => t.cfr.status === "unknown")).toBe(true);
    expect(r.incidents.coverageMissing).toMatch(/No incident source is connected/);
    expect(r.freshness.find((f) => f.dataset === "incidents")).toMatchObject({ none: 2 });
  });
  it("an unconfigured production environment makes deployment stages unavailable", async () => {
    await prisma.$executeRawUnsafe(`delete from settings where key = 'delivery.environments.config'`);
    invalidateSettingsSnapshot();
    const f = await loadFlow(all, { ...RANGE, cohort: "created" });
    expect(f.productionConfigured).toBe(false);
    expect(f.changes.every((c) => c.stages.deployment.status === "unavailable")).toBe(true);
  });
});
