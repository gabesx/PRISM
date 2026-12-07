import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearOrgTypesForTest, setOrgTypesForTest } from "../orgTypesTestkit";
import type { User } from "@prisma/client";

// Test coverage against a real, migrated PostgreSQL: scope, visibility isolation, snapshot immutability and idempotence, paging bounds.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the test coverage database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { loadCoverageInput, loadOptions } = await import("./load");
const { analyse, paginate, selectRequirements } = await import("./engine");
const { saveCoverageSnapshots, SnapshotError } = await import("./snapshots");
type QScope = import("../scope").QualityScope;
type Filters = import("./params").CoverageFilters;

const VERSION = 880001;
const NOW = new Date("2026-11-06T12:00:00.000Z");
const f = (o: Partial<Filters> = {}): Filters => ({ project: "CVG", squad: null, release: null, period: null, basis: "created", asOf: NOW, ...o });
let visible = 0, hidden = 0, reportId = 0, adminId = 0;
const unrestricted = (): QScope => ({ jira: { allowed: null, squads: ["CVG-A", "CVG-B"] }, restricted: false, reportsVisible: true });
const restricted = (): QScope => ({ jira: { allowed: [visible], squads: ["CVG-A"] }, restricted: true, reportsVisible: false });
const admin = () => ({ id: adminId, role: "admin", extraPermissions: null }) as unknown as User;
const supervisor = () => ({ id: adminId, role: "supervisor", extraPermissions: null }) as unknown as User;

const run = (sql: string) => prisma.$executeRawUnsafe(sql);
const one = async (sql: string) => (await prisma.$queryRawUnsafe<{ id: number }[]>(sql))[0].id;

async function clean() {
  for (const t of ["quality_metric_snapshots", "quality_execution_snapshots"]) await run(`ALTER TABLE ${t} DISABLE TRIGGER ${t}_immutable`);
  await run(`delete from quality_metric_snapshots where scope_ref in ('CVG', 'CVG-A', '${VERSION}')`);
  await run(`delete from quality_execution_snapshots where source = 'cvgtest'`);
  for (const t of ["quality_metric_snapshots", "quality_execution_snapshots"]) await run(`ALTER TABLE ${t} ENABLE TRIGGER ${t}_immutable`);
  await run(`delete from quality_defect_classifications where defect_key like 'CVG-%'`);
  await run(`delete from quality_evidence_refs where subject_key like 'CVG-%'`);
  await run(`delete from quality_source_coverage where scope_key = 'global'`);
  await clearOrgTypesForTest();
  await run(`delete from quality_source_mappings`);
  await run(`delete from jira_issue_links where from_key like 'CVG-%'`);
  await run(`delete from jira_version_report_links where jira_version_id = ${VERSION}`);
  await run(`delete from test_reports where release = 'CVG Release 1'`);
  await run(`delete from jira_versions where jira_version_id = ${VERSION}`);
  await run(`delete from jira_issue_identity where issue_key like 'CVG-%'`);
  await run(`delete from jira_issues where issue_key like 'CVG-%'`);
  await run(`delete from jira_users where name like 'CVG %'`);
  await run(`delete from jira_statuses where name in ('CVG To Do', 'CVG Done')`);
  await run(`delete from jira_issue_types where name in ('CVG Story', 'CVG Execution', 'CVG Test', 'CVG Bug')`);
  await run(`delete from audit_logs where action = 'quality.coverage_snapshot.saved'`);
  await run(`delete from users where email = 'cvg-admin@test.local'`);
}

async function ref(subject: string, source: string, kind: string, state: string) {
  await run(`insert into quality_evidence_refs (subject_key, source_key, evidence_kind, link_type, state, executed_at) values ('${subject}', '${source}', '${kind}', 'Test', '${state}', ${state === "executed" ? "'2026-11-01T00:00:00Z'" : "null"})`);
}

beforeAll(async () => {
  await clean();
  adminId = (await prisma.user.create({ data: { name: "CVG Admin", email: "cvg-admin@test.local", role: "admin" } })).id;
  visible = await one(`insert into jira_users (name, squad, created_at, updated_at) values ('CVG Visible', 'CVG-A', now(), now()) returning id`);
  hidden = await one(`insert into jira_users (name, squad, created_at, updated_at) values ('CVG Hidden', 'CVG-B', now(), now()) returning id`);
  const todo = await one(`insert into jira_statuses (name, status_category, created_at, updated_at) values ('CVG To Do', 'new', now(), now()) returning id`);
  const done = await one(`insert into jira_statuses (name, status_category, created_at, updated_at) values ('CVG Done', 'done', now(), now()) returning id`);
  const story = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('CVG Story', now(), now()) returning id`);
  const exec = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('CVG Execution', now(), now()) returning id`);
  const test = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('CVG Test', now(), now()) returning id`);
  const bug = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('CVG Bug', now(), now()) returning id`);
  await setOrgTypesForTest({ defect: ["CVG Bug"], test: ["CVG Execution", "CVG Test"] });
  for (const [kind, value] of [["requirement_type", "CVG Story"], ["test_execution_type", "CVG Execution"], ["test_type", "CVG Test"], ["defect_type", "CVG Bug"], ["link_tests", "Test"], ["link_defect_found", "Defect"]]) {
    await run(`insert into quality_source_mappings (kind, value) values ('${kind}', '${value}')`);
  }
  await run(`insert into jira_versions (jira_version_id, project_key, name, released, archived, last_seen_at) values (${VERSION}, 'CVG', 'CVG R1', false, false, now())`);
  // key, jira id, assignee, type, status, deleted
  const issues: Array<[string, number, number, number, number, boolean]> = [
    ["CVG-1", 9301, visible, story, todo, false], ["CVG-2", 9302, visible, story, todo, false], ["CVG-3", 9303, visible, story, todo, false],
    ["CVG-4", 9304, hidden, story, todo, false], ["CVG-5", 9305, visible, story, done, false], ["CVG-6", 9306, visible, story, todo, true], ["CVG-7", 9307, visible, story, todo, false],
    ["CVG-E1", 9311, visible, exec, done, false], ["CVG-E2", 9312, visible, exec, done, false], ["CVG-E3", 9313, hidden, exec, done, false], ["CVG-T1", 9321, visible, test, todo, false],
    ["CVG-D1", 9331, visible, bug, todo, false], ["CVG-D2", 9332, hidden, bug, todo, false],
  ];
  for (const [key, jid, assignee, type, status, deleted] of issues) {
    await run(`insert into jira_issues (issue_key, summary, created_date, assignee_id, status_id, issue_type_id, deleted_at, created_at, updated_at) values ('${key}', 'issue ${key}', '2026-10-01T00:00:00Z', ${assignee}, ${status}, ${type}, ${deleted ? "now()" : "null"}, now(), now())`);
    await run(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (${jid}, '${key}', 'CVG')`);
    await run(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_total, histories_fetched, source) values (${jid}, 'complete', 2, 2, 'changelog_endpoint')`);
  }
  for (const jid of [9301, 9302, 9303, 9304]) await run(`insert into jira_issue_versions (jira_issue_id, jira_version_id, is_current) values (${jid}, ${VERSION}, true)`);
  // CVG-5 was cancelled in Jira (Done with a cancel-family resolution)
  await run(`insert into jira_issue_field_events (jira_issue_id, history_id, item_index, field_key, from_value, to_value, event_at, source) values (9305, 93050, 0, 'status', 'CVG To Do', 'CVG Done', '2026-10-10T00:00:00Z', 'changelog_endpoint'), (9305, 93050, 1, 'resolution', null, 'Won''t Do', '2026-10-10T00:00:00Z', 'changelog_endpoint')`);

  await ref("CVG-1", "CVG-T1", "test_case", "unknown"); await ref("CVG-1", "CVG-E1", "test_execution", "executed"); await ref("CVG-1", "CVG-E2", "test_execution", "planned");
  await ref("CVG-2", "CVG-E2", "test_execution", "planned");
  await ref("CVG-4", "CVG-E1", "test_execution", "planned");
  await ref("CVG-5", "CVG-T1", "test_case", "unknown");
  await ref("CVG-7", "CVG-E3", "test_execution", "executed"); // evidence from an issue the restricted viewer cannot see
  await run(`insert into jira_issue_links (from_key, to_key, link_type, outward_label, inward_label, synced_at, created_at, updated_at) values
    ('CVG-E1', 'CVG-D1', 'Defect', 'created', 'created by', now(), now(), now()), ('CVG-E2', 'CVG-D1', 'Defect', 'created', 'created by', now(), now(), now()), ('CVG-D2', 'CVG-E1', 'Defect', 'created by', 'created', now(), now(), now())`);
  for (const ds of ["jira_links", "test_executions"]) await run(`insert into quality_source_coverage (scope_key, dataset, status, last_success_at, item_count) values ('global', '${ds}', 'complete', '2026-11-06T06:00:00Z', 10)`);

  reportId = await one(`insert into test_reports (project_key, release, report, test_types, created_at, updated_at) values ('CVG', 'CVG Release 1', '{}'::jsonb, '[]'::jsonb, now(), now()) returning id`);
  await run(`insert into jira_version_report_links (jira_version_id, test_report_id) values (${VERSION}, ${reportId})`);
  const snap = (type: string, day: string, planned: number, executed: number | null, passed: number | null, failed: number | null, blocked: number | null, skipped: number | null) =>
    run(`insert into quality_execution_snapshots (scope_kind, scope_ref, test_type, taken_at, planned, executed, passed, failed, blocked, skipped, evidence, source) values ('test_report', '${reportId}', '${type}', '${day}', ${planned}, ${executed ?? "null"}, ${passed ?? "null"}, ${failed ?? "null"}, ${blocked ?? "null"}, ${skipped ?? "null"}, 'reported', 'cvgtest')`);
  await snap("", "2026-10-20", 20, 10, 8, 2, 2, 1);
  await snap("", "2026-11-02", 20, 16, 12, 4, 2, 1);
  await snap("", "2026-12-01", 20, 20, 20, 0, 0, 0); // after the as-of date: never used
  await snap("regression", "2026-10-20", 10, 6, 5, 1, 2, 1);
  await snap("regression", "2026-11-02", 10, 8, 6, 2, 1, 1);
  await run(`insert into quality_defect_classifications (defect_key, stage, production_impact, release_version_id, basis, decided_by_user_id) values ('CVG-D1', 'production_escape', 'confirmed', ${VERSION}, 'customer reported outage in production', ${adminId}), ('CVG-D2', 'production_escape', 'confirmed', ${VERSION}, 'customer reported outage in production', ${adminId})`);
});
afterAll(async () => { await clean(); await prisma.$disconnect(); });

const summaryFor = async (scope: QScope, filters = f(), individuals = true) => analyse((await loadCoverageInput(scope, filters, individuals, NOW)).input);

describe("an unrestricted viewer", () => {
  it("buckets reconcile with eligibility, exclusions and drilldown totals", async () => {
    const a = await summaryFor(unrestricted());
    const r = a.summary.requirements;
    expect(r.eligible).toBe(5); // 1,2,3,4,7 (5 cancelled, 6 deleted)
    expect(r.excluded).toEqual({ deleted: 1, cancelled: 1 });
    expect(r.buckets).toEqual({ noEvidence: 1, plannedOnly: 2, executed: 2 });
    expect(r.buckets!.noEvidence + r.buckets!.plannedOnly + r.buckets!.executed).toBe(r.eligible);
    expect(selectRequirements(a, "no_evidence").map((x) => x.key)).toEqual(["CVG-3"]);
    expect(selectRequirements(a, "executed").map((x) => x.key)).toEqual(["CVG-1", "CVG-7"]);
    expect(r.design.value).toEqual({ status: "ok", value: 1 / 5 });
    expect(r.execution.value).toEqual({ status: "ok", value: 2 / 5 });
    expect(r.hiddenEvidence).toBe(false);
  });
  it("release scope uses the current fix version and reads the latest report snapshot at or before as-of", async () => {
    const a = await summaryFor(unrestricted(), f({ release: VERSION }));
    expect(a.summary.requirements.eligible).toBe(4);
    expect(a.summary.snapshotCoverage).toMatchObject({ state: "ok", takenAt: "2026-11-02", planned: 20, ran: 16, passed: 12, failed: 4, blocked: 2, skipped: 1, notRun: 1, evidence: "reported" });
    expect(a.summary.snapshotCoverage.rate).toEqual({ status: "ok", value: 0.8 });
    expect(a.summary.regression).toMatchObject({ state: "ok", takenAt: "2026-11-02", passed: 6, failed: 2, blocked: 1, skipped: 1 });
    expect(a.summary.regression.rate).toEqual({ status: "ok", value: 0.75 });
    expect(a.summary.effectiveness.regressionTrend.points.map((p) => p.takenAt)).toEqual(["2026-10-20", "2026-11-02"]);
    const early = await summaryFor(unrestricted(), f({ release: VERSION, asOf: new Date("2026-10-25T23:59:59Z") }));
    expect(early.summary.snapshotCoverage).toMatchObject({ takenAt: "2026-10-20", ran: 10 });
    expect(a.summary.change).toMatchObject({ state: "ok", evidence: "reconstructed" });
  });
  it("without a release there is no report-based figure, and an unknown release is not found", async () => {
    expect((await summaryFor(unrestricted())).summary.snapshotCoverage.state).toBe("unknown");
    expect((await loadCoverageInput(unrestricted(), f({ release: 999999 }), true, NOW)).release).toBeNull();
  });
  it("finds defects from executions, repeat candidates and confirmed escapes", async () => {
    const a = await summaryFor(unrestricted(), f({ release: VERSION }));
    expect(a.summary.effectiveness.defectsFound).toEqual({ status: "ok", value: 2 });
    expect(a.summary.effectiveness.productionEscapes).toEqual({ status: "ok", value: 2 });
    expect(a.repeatRows.map((r) => r.subjectKey)).toEqual(["CVG-1"]); // CVG-1 has E1 (D1, D2) and E2 (D1)
  });
  it("period filter by created date applies; an empty period is Unknown, not zero", async () => {
    const out = await summaryFor(unrestricted(), f({ period: { from: new Date("2025-01-01T00:00:00Z"), to: new Date("2025-02-01T00:00:00Z") } }));
    expect(out.summary.requirements.eligible).toBe(0);
    expect(out.summary.requirements.design.value.status).toBe("unknown");
    const inn = await summaryFor(unrestricted(), f({ period: { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-10-02T00:00:00Z") } }));
    expect(inn.summary.requirements.eligible).toBe(5);
    const resolved = await summaryFor(unrestricted(), f({ basis: "resolved", period: { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-11-01T00:00:00Z") } }));
    expect(resolved.summary.requirements.eligible).toBe(0);
  });
  it("offers projects, squads and releases", async () => {
    const o = await loadOptions(unrestricted(), null);
    expect(o.projects).toContain("CVG");
    expect(o.releases.map((r) => r.versionId)).toContain(VERSION);
    expect(o.squads).toEqual(["CVG-A", "CVG-B"]);
  });
  it("a project, squad or release outside the options is treated like one that does not exist", async () => {
    const { filterOutsideOptions } = await import("./load");
    const o = await loadOptions(unrestricted(), null);
    expect(filterOutsideOptions({ project: "CVG", squad: "CVG-A", release: VERSION }, o)).toBe(false);
    expect(filterOutsideOptions({ project: "ZZZ", squad: null, release: null }, o)).toBe(true);
    expect(filterOutsideOptions({ project: null, squad: "Nope", release: null }, o)).toBe(true);
    expect(filterOutsideOptions({ project: null, squad: null, release: 999999 }, o)).toBe(true);
    expect(filterOutsideOptions({ project: null, squad: null, release: null }, o)).toBe(false);
  });
});

describe("a restricted viewer", () => {
  it("sees only visible requirements, and evidence from hidden issues is flagged, not counted", async () => {
    const a = await summaryFor(restricted(), f(), false);
    expect(a.summary.requirements.eligible).toBe(4); // 1,2,3,7
    expect(a.summary.requirements.buckets).toEqual({ noEvidence: 2, plannedOnly: 1, executed: 1 }); // CVG-7's only evidence is hidden
    expect(a.summary.requirements.hiddenEvidence).toBe(true);
    expect(a.summary.warnings.map((w) => w.code)).toContain("hidden_evidence");
    expect(JSON.stringify(a)).not.toContain("CVG-E3");
    expect(JSON.stringify(a)).not.toContain("CVG-4");
    expect(a.summary.effectiveness.defectsFound).toEqual({ status: "ok", value: 1 }); // D2 is hidden
  });
  it("hidden issues and hidden evidence change nothing except the hidden-evidence flag", async () => {
    const withHidden = (await summaryFor(restricted(), f(), false)).summary;
    await run(`delete from quality_evidence_refs where source_key = 'CVG-E3'`);
    await run(`delete from jira_issues where issue_key in ('CVG-4', 'CVG-D2')`);
    const without = (await summaryFor(restricted(), f(), false)).summary;
    const strip = (s: typeof withHidden) => ({ ...s, warnings: s.warnings.filter((w) => w.code !== "hidden_evidence"), requirements: { ...s.requirements, hiddenEvidence: false } });
    expect(strip(withHidden)).toEqual(strip(without));
    expect(without.requirements.hiddenEvidence).toBe(false);
  });
  it("gets no report-derived figure, no trend and fewer escapes", async () => {
    const a = (await summaryFor(restricted(), f({ release: VERSION }), false)).summary;
    expect(a.snapshotCoverage.state).toBe("restricted");
    expect(a.snapshotCoverage.planned).toBeNull();
    expect(a.regression.state).toBe("restricted");
    expect(a.regression.passed).toBeNull();
    expect(a.effectiveness.regressionTrend.points).toEqual([]);
    expect(a.trend.state).toBe("restricted");
    expect(a.effectiveness.productionEscapes).toEqual({ status: "ok", value: 1 });
    const input = (await loadCoverageInput(restricted(), f({ release: VERSION }), false, NOW)).input;
    expect(input.snapshots.rows).toEqual([]);
  });
  it("a release holding nothing visible is not found", async () => {
    const scope: QScope = { jira: { allowed: [hidden + 100000], squads: [] }, restricted: true, reportsVisible: false };
    expect((await loadCoverageInput(scope, f({ release: VERSION }), false, NOW)).release).toBeNull();
  });
  it("cannot save a snapshot", async () => {
    await expect(saveCoverageSnapshots(admin(), restricted(), f({ release: VERSION }), NOW)).rejects.toMatchObject({ status: 403 });
  });
});

describe("snapshots", () => {
  const count = () => prisma.qualityMetricSnapshot.count({ where: { scopeRef: { in: ["CVG", String(VERSION)] } } });
  it("needs the capability and one scope dimension", async () => {
    await expect(saveCoverageSnapshots(supervisor(), unrestricted(), f({ release: VERSION }), NOW)).rejects.toBeInstanceOf(SnapshotError);
    await expect(saveCoverageSnapshots(admin(), unrestricted(), f({ project: null }), NOW)).rejects.toMatchObject({ status: 422 });
    await expect(saveCoverageSnapshots(admin(), unrestricted(), f({ release: 999999 }), NOW)).rejects.toMatchObject({ status: 404 });
  });
  it("saves once, saving the same inputs again adds nothing, and a stored row never changes", async () => {
    const before = await count();
    const first = await saveCoverageSnapshots(admin(), unrestricted(), f({ release: VERSION }), NOW);
    expect(first.saved.map((s) => s.metric)).toEqual(["requirement_design_coverage", "requirement_execution_coverage", "test_execution_coverage"]);
    expect(first.saved.every((s) => s.created)).toBe(true);
    expect(await count()).toBe(before + 3);
    const second = await saveCoverageSnapshots(admin(), unrestricted(), f({ release: VERSION }), new Date(NOW.getTime() + 60_000));
    expect(second.saved.every((s) => !s.created)).toBe(true);
    expect(second.saved.map((s) => s.id)).toEqual(first.saved.map((s) => s.id));
    expect(await count()).toBe(before + 3);
    const row = await prisma.qualityMetricSnapshot.findFirstOrThrow({ where: { id: first.saved[0].id as number } });
    expect(row.takenAt.toISOString()).toBe(NOW.toISOString());
    expect(row.takenByUserId).toBe(adminId);
    await expect(run(`update quality_metric_snapshots set value = '{"value": 1}'::jsonb where id = ${row.id}`)).rejects.toThrow(/append-only/);
    await expect(run(`delete from quality_metric_snapshots where id = ${row.id}`)).rejects.toThrow(/append-only/);
    expect(await prisma.auditLog.count({ where: { action: "quality.coverage_snapshot.saved" } })).toBe(1);
  });
  it("shows history unchanged after Jira changes, and a changed input is a NEW row", async () => {
    const stored = (await prisma.qualityMetricSnapshot.findMany({ where: { scopeRef: String(VERSION), metric: "requirement_design_coverage" } }))[0];
    await ref("CVG-3", "CVG-T1", "test_case", "unknown");
    const a = await summaryFor(unrestricted(), f({ release: VERSION }));
    expect(a.summary.requirements.design.value).toEqual({ status: "ok", value: 2 / 3 }); // recomputed live (CVG-4 was deleted above)
    expect(a.summary.trend.points.filter((p) => p.metric === "requirement_design_coverage").map((p) => p.value)).toEqual([stored.value && (stored.value as { value: number }).value]);
    const again = await saveCoverageSnapshots(admin(), unrestricted(), f({ release: VERSION }), new Date(NOW.getTime() + 120_000));
    expect(again.saved.find((s) => s.metric === "requirement_design_coverage")!.created).toBe(true);
    expect(again.saved.find((s) => s.metric === "test_execution_coverage")!.created).toBe(false);
    const after = await prisma.qualityMetricSnapshot.findUniqueOrThrow({ where: { id: stored.id } });
    expect(after.value).toEqual(stored.value);
    await run(`delete from quality_evidence_refs where subject_key = 'CVG-3'`);
  });
  it("Unknown metrics are skipped, never stored as numbers", async () => {
    const r = await saveCoverageSnapshots(admin(), unrestricted(), f(), NOW); // project scope: no release, so no report-based metric
    expect(r.saved.map((s) => s.metric)).toEqual(["requirement_design_coverage", "requirement_execution_coverage"]);
    expect(r.skipped.map((s) => s.metric)).toEqual(["test_execution_coverage"]);
  });
});

describe("paging bounds", () => {
  it("drilldown paging clamps and the total equals the filtered rows", async () => {
    const a = await summaryFor(unrestricted());
    const all = selectRequirements(a, null);
    const p = paginate(all, 1, 2);
    expect(p.total).toBe(all.length);
    expect(p.rows).toHaveLength(2);
    expect(paginate(all, 999, 2).rows).toHaveLength(all.length - 2 * (Math.ceil(all.length / 2) - 1));
    expect(paginate(all, 0, 2).page).toBe(1);
    expect(all.map((r) => r.key)).toEqual([...all.map((r) => r.key)].sort());
  });
  it("the API page parser rejects out-of-range sizes", async () => {
    const { pageFrom } = await import("../gate");
    expect("status" in (pageFrom(new URLSearchParams("pageSize=101")) as object)).toBe(true);
    expect("status" in (pageFrom(new URLSearchParams("page=0")) as object)).toBe(true);
    expect(pageFrom(new URLSearchParams("page=2&pageSize=100"))).toEqual({ page: 2, pageSize: 100 });
  });
});

describe("missing data", () => {
  it("no mapping makes everything Unavailable; no evidence coverage makes coverage Unknown, never 0%", async () => {
    await run(`delete from quality_source_coverage where scope_key = 'global'`);
    const a = await summaryFor(unrestricted());
    expect(a.summary.requirements.design.value.status).toBe("unknown");
    expect(a.summary.requirements.buckets).toBeNull();
    expect(a.summary.warnings.map((w) => w.code)).toContain("no_evidence_coverage");
    await run(`delete from quality_source_mappings where kind = 'requirement_type'`);
    const b = await summaryFor(unrestricted());
    expect(b.summary.requirements.state).toBe("unavailable");
    expect(b.summary.requirements.eligible).toBe(0);
    expect(b.summary.warnings[0].code).toBe("no_mapping");
  });
});
