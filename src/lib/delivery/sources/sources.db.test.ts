import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";

// Delivery Sources against a real, migrated PostgreSQL: mapping rules, audit, concurrency, env config, links, and the visibility boundary.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the delivery sources database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const store = await import("./store");
const load = await import("./load");
type Scope = import("../scope").DeliveryScope;

const TODAY = "2026-11-06";
const ALL: Scope = { restricted: false, repositoryIds: null, squads: null, visibleAuthors: null };
let admin: User, manager: User;
let r1 = 0, r2 = 0, r3 = 0;
const actor = (user: User, scope: Scope = ALL) => ({ user, scope, today: TODAY });
const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as { status?: number }).status ?? 500; } };
const m = (repositoryId: number, squad: string, effectiveFrom: string) => ({ repositoryId, squad, effectiveFrom });
const restricted = (repositoryIds: number[], squads: string[]): Scope => ({ restricted: true, repositoryIds, squads, visibleAuthors: new Set() });

async function clean() {
  await prisma.$executeRawUnsafe(`delete from audit_logs where category = 'delivery' and (resource_type in ('delivery_repo_mapping','delivery_incident_link') or resource_id = 'delivery.environments.config')`);
  await prisma.$executeRawUnsafe(`delete from delivery_incidents where source = 'p5e'`);
  await prisma.$executeRawUnsafe(`delete from scm_repositories where org_path = 'p5e'`);
  await prisma.$executeRawUnsafe(`delete from jira_users where name like 'P5E %'`);
  await prisma.$executeRawUnsafe(`delete from settings where key = 'delivery.environments.config'`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'p5e-%@test.local'`);
}
async function seed() {
  await clean();
  const u = (name: string, role: string) => prisma.user.create({ data: { name, email: `p5e-${name}@test.local`, role } });
  [admin, manager] = await Promise.all([u("admin", "admin"), u("manager", "manager")]);
  for (const s of ["P5E-Alpha", "P5E-Beta"]) await prisma.jiraUser.create({ data: { name: `P5E ${s}`, squad: s } });
  const repo = async (n: string) => (await prisma.scmRepository.create({ data: { provider: "github", externalId: `p5e-${n}`, orgPath: "p5e", fullName: `p5e/${n}` } })).id;
  [r1, r2, r3] = [await repo("one"), await repo("two"), await repo("three")];
}
beforeEach(seed);
afterAll(async () => { await clean(); await prisma.$disconnect(); });

const openMappings = (repositoryId: number) => prisma.deliveryRepoMapping.findMany({ where: { repositoryId, effectiveTo: null } });

describe("repository mapping", () => {
  it("creates, audits in the same transaction, attributes the user, and needs delivery.configure", async () => {
    const v = await store.createMapping(actor(admin), m(r1, "P5E-Alpha", "2026-10-01"));
    expect(v).toMatchObject({ squad: "P5E-Alpha", effectiveFrom: "2026-10-01", effectiveTo: null, createdByUserId: admin.id });
    const rows = await prisma.auditLog.findMany({ where: { category: "delivery", resourceType: "delivery_repo_mapping", resourceId: String(v.id) } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "delivery.mapping.created", userId: admin.id, beforeState: null });
    expect(JSON.parse(rows[0].afterState!)).toMatchObject({ squad: "P5E-Alpha" });
    expect(await code(store.createMapping(actor(manager), m(r2, "P5E-Alpha", "2026-10-01")))).toBe(403);
  });

  it("rejects unknown squads, with no fuzzy matching", async () => {
    expect(await code(store.createMapping(actor(admin), m(r1, "Nope", "2026-10-01")))).toBe(422);
    expect(await code(store.createMapping(actor(admin), m(r1, "p5e-alpha", "2026-10-01")))).toBe(422);
    expect(await code(store.createMapping(actor(admin), m(999999, "P5E-Alpha", "2026-10-01")))).toBe(404);
    expect(await openMappings(r1)).toHaveLength(0);
  });

  it("replacing ends the previous open mapping the day before and audits both", async () => {
    const a = await store.createMapping(actor(admin), m(r1, "P5E-Alpha", "2026-01-01"));
    const b = await store.createMapping(actor(admin), m(r1, "P5E-Beta", "2026-06-01"));
    const hist = await store.mappingHistory(ALL, r1);
    expect(hist.find((x) => x.id === a.id)).toMatchObject({ effectiveTo: "2026-05-31" });
    expect(hist.find((x) => x.id === b.id)).toMatchObject({ effectiveTo: null });
    expect(await openMappings(r1)).toHaveLength(1);
    const audits = await prisma.auditLog.findMany({ where: { category: "delivery", resourceType: "delivery_repo_mapping", resourceId: String(a.id) }, orderBy: { id: "asc" } });
    expect(audits.map((x) => x.action)).toEqual(["delivery.mapping.created", "delivery.mapping.ended"]);
    expect(JSON.parse(audits[1].beforeState!).effectiveTo).toBeNull();
    expect(JSON.parse(audits[1].afterState!).effectiveTo).toBe("2026-05-31");
  });

  it("prevents overlap", async () => {
    await store.createMapping(actor(admin), m(r1, "P5E-Alpha", "2026-01-01"));
    await store.createMapping(actor(admin), m(r1, "P5E-Beta", "2026-06-01"));
    expect(await code(store.createMapping(actor(admin), m(r1, "P5E-Alpha", "2026-03-01")))).toBe(409); // reaches into closed + open ranges
    expect(await code(store.createMapping(actor(admin), m(r1, "P5E-Alpha", "2026-06-01")))).toBe(409); // same day as the open one
    expect(await code(store.createMapping(actor(admin), m(r1, "P5E-Beta", "2026-08-01")))).toBe(409); // same squad already open
    expect(await openMappings(r1)).toHaveLength(1);
  });

  it("two simultaneous creates leave exactly one open mapping", async () => {
    for (let i = 0; i < 4; i++) {
      await prisma.deliveryRepoMapping.deleteMany({ where: { repositoryId: r2 } });
      const res = await Promise.all([
        code(store.createMapping(actor(admin), m(r2, "P5E-Alpha", "2026-02-01"))),
        code(store.createMapping(actor(admin), m(r2, "P5E-Beta", "2026-02-01"))),
        code(store.createMapping(actor(admin), m(r2, "P5E-Beta", "2026-03-01"))),
      ]);
      expect(res.filter((c) => c === 200).length).toBeGreaterThanOrEqual(1);
      expect(res.every((c) => c === 200 || c === 409)).toBe(true);
      expect(await openMappings(r2)).toHaveLength(1);
      const all = await prisma.deliveryRepoMapping.findMany({ where: { repositoryId: r2 }, orderBy: { effectiveFrom: "asc" } });
      for (const x of all) if (x.effectiveTo) expect(x.effectiveTo >= x.effectiveFrom).toBe(true);
    }
  });

  it("ends a mapping and deletes only one that has not started", async () => {
    const a = await store.createMapping(actor(admin), m(r1, "P5E-Alpha", "2026-01-01"));
    const ended = await store.endMapping(actor(admin), { id: a.id, effectiveTo: "2026-10-31" });
    expect(ended.effectiveTo).toBe("2026-10-31");
    expect(await code(store.endMapping(actor(admin), { id: a.id }))).toBe(409);
    expect(await code(store.deleteMapping(actor(admin), a.id))).toBe(422);
    const future = await store.createMapping(actor(admin), m(r1, "P5E-Beta", "2026-12-01"));
    await store.deleteMapping(actor(admin), future.id);
    expect(await prisma.deliveryRepoMapping.findUnique({ where: { id: future.id } })).toBeNull();
    const del = await prisma.auditLog.findMany({ where: { action: "delivery.mapping.deleted", resourceId: String(future.id) } });
    expect(del).toHaveLength(1);
    expect(await code(store.endMapping(actor(admin), { id: a.id, effectiveTo: "bad" }))).toBe(422);
  });

  it("an unmapped repository stays Unknown and mapping changes do not touch events", async () => {
    const out = await load.loadSources(admin, ALL, { page: 1, pageSize: 50, search: "p5e/" }, new Date(`${TODAY}T12:00:00Z`));
    expect(out.repositories.every((r) => r.squad === null)).toBe(true);
    await prisma.deliveryDeployment.create({ data: { repositoryId: r1, provider: "github", externalId: "d1", environmentRaw: "production", sha: "a".repeat(40), createdAtSrc: new Date("2026-05-01T00:00:00Z") } });
    const before = await prisma.deliveryDeployment.findFirstOrThrow({ where: { repositoryId: r1 } });
    await store.createMapping(actor(admin), m(r1, "P5E-Alpha", "2026-06-01"));
    expect(await prisma.deliveryDeployment.findFirstOrThrow({ where: { repositoryId: r1 } })).toEqual(before);
  });
});

describe("environment config", () => {
  it("saves, audits before/after, reads back, and rejects invalid", async () => {
    expect(await store.readEnvironmentConfig()).toEqual({ production: [], nonProduction: [] });
    await store.saveEnvironmentConfig(actor(admin), { production: ["Production"], nonProduction: ["staging"] });
    await store.saveEnvironmentConfig(actor(admin), { production: ["production", "prod-eu"], nonProduction: [] });
    expect(await store.readEnvironmentConfig()).toEqual({ production: ["production", "prod-eu"], nonProduction: [] });
    const rows = await prisma.auditLog.findMany({ where: { category: "delivery", resourceId: "delivery.environments.config" }, orderBy: { id: "asc" } });
    expect(rows).toHaveLength(2);
    expect(JSON.parse(rows[0].beforeState!)).toEqual({ production: [], nonProduction: [] });
    expect(JSON.parse(rows[1].beforeState!)).toEqual({ production: ["production"], nonProduction: ["staging"] });
    expect(await code(store.saveEnvironmentConfig(actor(admin), { production: ["x"], nonProduction: ["x"] }))).toBe(422);
    expect(await code(store.saveEnvironmentConfig(actor(manager), { production: [] }))).toBe(403);
    expect(rows).toHaveLength(2);
  });

  it("lists seen names with classification only for visible repositories", async () => {
    await store.saveEnvironmentConfig(actor(admin), { production: ["production"], nonProduction: [] });
    const dep = (repositoryId: number, externalId: string, environmentRaw: string) => prisma.deliveryDeployment.create({ data: { repositoryId, provider: "github", externalId, environmentRaw, sha: "b".repeat(40), createdAtSrc: new Date("2026-05-01T00:00:00Z") } });
    await dep(r1, "e1", "production"); await dep(r1, "e2", "production"); await dep(r1, "e3", "qa-lab"); await dep(r2, "e4", "secret-env");
    const cfg = await store.readEnvironmentConfig();
    const all = (await load.seenEnvironments(ALL, cfg)).names.filter((n) => ["production", "qa-lab", "secret-env"].includes(n.name));
    expect(all.find((n) => n.name === "production")).toMatchObject({ deployments: 2, classification: "production" });
    expect(all.find((n) => n.name === "qa-lab")).toMatchObject({ classification: "unknown" });
    const mine = (await load.seenEnvironments(restricted([r1], ["P5E-Alpha"]), cfg)).names.map((n) => n.name);
    expect(mine).toContain("qa-lab");
    expect(mine).not.toContain("secret-env");
  });
});

describe("incident links", () => {
  async function seedIncident(repositoryId: number | null, openedAt = "2026-11-05T12:00:00Z", ext = "i1") {
    return prisma.deliveryIncident.create({ data: { source: "p5e", externalId: ext, repositoryId, status: "open", openedAt: new Date(openedAt), title: `Inc ${ext}` } });
  }
  const dep = (repositoryId: number, externalId: string, environmentRaw: string, at: string) => prisma.deliveryDeployment.create({ data: { repositoryId, provider: "github", externalId, environmentRaw, sha: "c".repeat(40), createdAtSrc: new Date(at) } });

  it("creates an explicit qualifying link, audits it, and refuses duplicates", async () => {
    const inc = await seedIncident(r1);
    const d = await dep(r1, "l1", "production", "2026-11-05T10:00:00Z");
    const link = await store.createLink(actor(admin), { incidentId: inc.id, deploymentId: d.id, evidence: "explicit_link", note: "Deploy log shows the migration that broke checkout" });
    expect(link).toMatchObject({ qualifying: true, evidence: "explicit_link", linkedByUserId: admin.id });
    const rows = await prisma.auditLog.findMany({ where: { category: "delivery", resourceType: "delivery_incident_link" } });
    expect(rows).toHaveLength(1);
    expect(await code(store.createLink(actor(admin), { incidentId: inc.id, deploymentId: d.id, evidence: "explicit_link", note: "Deploy log shows the migration that broke checkout" }))).toBe(409);
    expect(await code(store.createLink(actor(admin), { incidentId: inc.id, deploymentId: d.id, evidence: "time_window_candidate" }))).toBe(422);
    expect(await code(store.createLink(actor(manager), { incidentId: inc.id, deploymentId: d.id, evidence: "explicit_link", note: "Deploy log shows the migration that broke checkout" }))).toBe(403);
    await store.deleteLink(actor(admin), { incidentId: inc.id, deploymentId: d.id });
    expect(await prisma.deliveryIncidentDeployment.count({ where: { incidentId: inc.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "delivery.incident_link.deleted" } })).toBe(1);
  });

  it("a cause cannot be recorded without written evidence, or for a deployment that began after the incident", async () => {
    const inc = await seedIncident(r1, "2026-11-05T12:00:00Z", "i-attr");
    const before = await dep(r1, "a1", "production", "2026-11-05T10:00:00Z");
    const after = await dep(r1, "a2", "production", "2026-11-05T13:00:00Z");
    expect(await code(store.createLink(actor(admin), { incidentId: inc.id, deploymentId: before.id, evidence: "explicit_link" }))).toBe(422);
    expect(await code(store.createLink(actor(admin), { incidentId: inc.id, deploymentId: before.id, evidence: "explicit_link", note: "short" }))).toBe(422);
    expect(await code(store.createLink(actor(admin), { incidentId: inc.id, deploymentId: after.id, evidence: "explicit_link", note: "Rollout log shows the failing change" }))).toBe(422);
    expect(await prisma.deliveryIncidentDeployment.count({ where: { incidentId: inc.id } })).toBe(0);
    const ok = await store.createLink(actor(admin), { incidentId: inc.id, deploymentId: before.id, evidence: "explicit_link", note: "  Rollout log shows the failing change  " });
    expect(ok).toMatchObject({ attributionNote: "Rollout log shows the failing change", linkedByUserId: admin.id });
    expect(ok.attributedAt).toBeTruthy();
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "delivery.incident_link.created", resourceId: `${inc.id}:${before.id}` } });
    expect(audit.afterState).toContain("Rollout log shows the failing change");
  });

  it("the database refuses a person-made link without its evidence and time", async () => {
    const inc = await seedIncident(r1, "2026-11-05T12:00:00Z", "i-ck");
    const d = await dep(r1, "ck1", "production", "2026-11-05T10:00:00Z");
    await expect(prisma.deliveryIncidentDeployment.create({ data: { incidentId: inc.id, deploymentId: d.id, evidence: "explicit_link", qualifying: true, linkedByUserId: admin.id } })).rejects.toThrow();
    await expect(prisma.deliveryIncidentDeployment.create({ data: { incidentId: inc.id, deploymentId: d.id, evidence: "explicit_link", qualifying: true, linkedByUserId: admin.id, attributionNote: "too short", attributedAt: new Date() } })).rejects.toThrow();
    // a link supplied by the source (no person) is exempt
    await expect(prisma.deliveryIncidentDeployment.create({ data: { incidentId: inc.id, deploymentId: d.id, evidence: "source_reference", qualifying: true } })).resolves.toBeTruthy();
  });

  it("the database CHECK forbids a qualifying time-window candidate", async () => {
    const inc = await seedIncident(r1);
    const d = await dep(r1, "l2", "production", "2026-11-05T10:00:00Z");
    await expect(prisma.deliveryIncidentDeployment.create({ data: { incidentId: inc.id, deploymentId: d.id, evidence: "time_window_candidate", qualifying: true } })).rejects.toThrow();
    await expect(prisma.deliveryIncidentDeployment.create({ data: { incidentId: inc.id, deploymentId: d.id, evidence: "time_window_candidate", qualifying: false } })).resolves.toBeTruthy();
  });

  it("offers production deployments in the 24h before opened_at as non-qualifying candidates", async () => {
    await store.saveEnvironmentConfig(actor(admin), { production: ["production"], nonProduction: ["staging"] });
    const inc = await seedIncident(r1, "2026-11-05T12:00:00Z");
    const inWin = await dep(r1, "c1", "production", "2026-11-05T06:00:00Z");
    await dep(r1, "c2", "production", "2026-11-04T11:00:00Z"); // too early
    await dep(r1, "c3", "production", "2026-11-05T13:00:00Z"); // after
    await dep(r1, "c4", "staging", "2026-11-05T07:00:00Z"); // non-prod
    await dep(r1, "c5", "mystery", "2026-11-05T07:00:00Z"); // unknown
    await dep(r2, "c6", "production", "2026-11-05T07:00:00Z"); // other repo
    const out = await load.loadIncidents(ALL, { page: 1, pageSize: 50 }, await store.readEnvironmentConfig());
    const row = out.incidents.find((i) => i.id === inc.id)!;
    expect(row.candidates.map((c) => c.deploymentId)).toEqual([inWin.id]);
    expect(row.candidates[0]).toMatchObject({ label: "time_window_candidate", qualifying: false });
    expect(row.links).toEqual([]);
    await store.createLink(actor(admin), { incidentId: inc.id, deploymentId: inWin.id, evidence: "explicit_link", note: "Deploy log shows the migration that broke checkout" });
    const after = (await load.loadIncidents(ALL, { page: 1, pageSize: 50 }, await store.readEnvironmentConfig())).incidents.find((i) => i.id === inc.id)!;
    expect(after.candidates).toEqual([]);
    expect(after.links[0]).toMatchObject({ deploymentId: inWin.id, qualifying: true });
  });

  it("a candidate row stored in the table can be upgraded to an explicit link", async () => {
    const inc = await seedIncident(r1);
    const d = await dep(r1, "up1", "production", "2026-11-05T10:00:00Z");
    await prisma.deliveryIncidentDeployment.create({ data: { incidentId: inc.id, deploymentId: d.id, evidence: "time_window_candidate", qualifying: false } });
    await store.createLink(actor(admin), { incidentId: inc.id, deploymentId: d.id, evidence: "explicit_link", note: "Deploy log shows the migration that broke checkout" });
    expect(await prisma.deliveryIncidentDeployment.findFirstOrThrow({ where: { incidentId: inc.id } })).toMatchObject({ evidence: "explicit_link", qualifying: true });
  });
});

describe("visibility", () => {
  it("a restricted viewer sees no hidden repository, mapping, coverage, incident or counts", async () => {
    await store.createMapping(actor(admin), m(r1, "P5E-Alpha", "2026-01-01"));
    await store.createMapping(actor(admin), m(r2, "P5E-Beta", "2026-01-01"));
    await prisma.deliverySourceCoverage.createMany({ data: [
      { scopeKey: `repo:${r1}`, dataset: "commits", status: "complete", itemCount: 5, lastSuccessAt: new Date() },
      { scopeKey: `repo:${r2}`, dataset: "commits", status: "complete", itemCount: 99, lastSuccessAt: new Date() },
    ], skipDuplicates: true });
    const scope = restricted([r1], ["P5E-Alpha"]);
    const out = await load.loadSources(manager, scope, { page: 1, pageSize: 100, search: null });
    expect(out.repositories.map((r) => r.id)).toEqual([r1]);
    expect(out.total).toBe(1);
    expect(out.totals).toEqual({ visibleRepositories: 1, unmappedRepositories: 0 });
    expect(out.squads).toEqual(["P5E-Alpha"]);
    expect(out.sourceCoverage).toEqual([]);
    expect(out.repositories[0].coverage.find((c) => c.dataset === "commits")).toMatchObject({ itemCount: 5 });
    expect(JSON.stringify(out)).not.toContain("p5e/two");
    expect(JSON.stringify(out)).not.toContain("P5E-Beta");
    // writes on hidden repositories look like missing ones
    expect(await code(store.createMapping(actor(admin, scope), m(r2, "P5E-Alpha", "2026-11-01")))).toBe(404);
    expect(await code(store.createMapping(actor(admin, scope), m(r1, "P5E-Beta", "2026-11-01")))).toBe(422);
    expect(await code(store.mappingHistory(scope, r2))).toBe(404);
    const hid = await prisma.deliveryRepoMapping.findFirstOrThrow({ where: { repositoryId: r2 } });
    expect(await code(store.endMapping(actor(admin, scope), { id: hid.id }))).toBe(404);
  });

  it("incidents: visible by repository or qualifying link to a visible repository; no-repository incidents are unrestricted-only", async () => {
    const scope = restricted([r1], ["P5E-Alpha"]);
    const mk = (repositoryId: number | null, ext: string) => prisma.deliveryIncident.create({ data: { source: "p5e", externalId: ext, repositoryId, status: "open", openedAt: new Date("2026-11-05T12:00:00Z") } });
    const own = await mk(r1, "own"), hidden = await mk(r2, "hidden"), none = await mk(null, "none"), linked = await mk(r2, "linked"), candOnly = await mk(r2, "candonly");
    const d = await prisma.deliveryDeployment.create({ data: { repositoryId: r1, provider: "github", externalId: "vis1", environmentRaw: "production", sha: "d".repeat(40), createdAtSrc: new Date("2026-11-05T10:00:00Z") } });
    await prisma.deliveryIncidentDeployment.create({ data: { incidentId: linked.id, deploymentId: d.id, evidence: "explicit_link", qualifying: true } });
    await prisma.deliveryIncidentDeployment.create({ data: { incidentId: candOnly.id, deploymentId: d.id, evidence: "time_window_candidate", qualifying: false } });
    const ids = async (s: Scope) => (await load.loadIncidents(s, { page: 1, pageSize: 100 }, { production: ["production"], nonProduction: [] })).incidents.map((i) => i.id).sort();
    expect(await ids(scope)).toEqual([own.id, linked.id].sort());
    expect(await ids(ALL)).toEqual([own.id, hidden.id, none.id, linked.id, candOnly.id].sort());
    const out = await load.loadIncidents(scope, { page: 1, pageSize: 100 }, { production: ["production"], nonProduction: [] });
    expect(out.total).toBe(2);
    const l = out.incidents.find((i) => i.id === linked.id)!;
    expect(l.repository).toBeNull(); // its own repository is hidden
    expect(l.candidates).toEqual([]);
    // cannot link or unlink against invisible incidents
    expect(await code(store.createLink(actor(admin, scope), { incidentId: hidden.id, deploymentId: d.id, evidence: "explicit_link", note: "Deploy log shows the migration that broke checkout" }))).toBe(404);
    expect(await code(store.createLink(actor(admin, scope), { incidentId: none.id, deploymentId: d.id, evidence: "explicit_link", note: "Deploy log shows the migration that broke checkout" }))).toBe(404);
  });

  it("pagination is bounded and totals are computed after visibility", async () => {
    for (let i = 0; i < 5; i++) await prisma.deliveryIncident.create({ data: { source: "p5e", externalId: `p${i}`, repositoryId: r3, status: "open", openedAt: new Date(`2026-11-0${i + 1}T00:00:00Z`) } });
    const p1 = await load.loadIncidents(ALL, { page: 1, pageSize: 2 }, { production: [], nonProduction: [] });
    const p3 = await load.loadIncidents(ALL, { page: 3, pageSize: 2 }, { production: [], nonProduction: [] });
    expect(p1.incidents).toHaveLength(2);
    expect(p1.total).toBe(5);
    expect(p3.incidents).toHaveLength(1);
    expect(p1.incidents[0].openedAt >= p1.incidents[1].openedAt).toBe(true);
    const none = await load.loadIncidents(restricted([r1], ["P5E-Alpha"]), { page: 1, pageSize: 2 }, { production: [], nonProduction: [] });
    expect(none.total).toBe(0);
    const repos = await load.loadSources(admin, ALL, { page: 1, pageSize: 2, search: "p5e/" }, new Date(`${TODAY}T00:00:00Z`));
    expect(repos.repositories).toHaveLength(2);
    expect(repos.total).toBe(3);
    expect(repos.totals.unmappedRepositories).toBeGreaterThanOrEqual(3);
  });
});
