import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearOrgTypesForTest, setNoOrgDefectTypesForTest, setOrgTypesForTest } from "../orgTypesTestkit";
import type { User } from "@prisma/client";

// Quality Overview against a real, migrated PostgreSQL: empty database, then the visibility boundary for a restricted viewer.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the quality overview database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { loadOverview } = await import("./load");
const { headlineCards } = await import("./cards");
type QScope = import("../scope").QualityScope;
type Filters = import("../testcoverage/params").CoverageFilters;
type Overview = import("./types").Overview;

const VERSION = 880101;
const NOW = new Date("2026-11-06T12:00:00.000Z");
const f = (o: Partial<Filters> = {}): Filters => ({ project: null, squad: null, release: null, period: { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-11-07T00:00:00Z") }, basis: "created", asOf: NOW, ...o });
let vis = 0, hid = 0, adminId = 0;
const unrestricted = (): QScope => ({ jira: { allowed: null, squads: ["OVW-A", "OVW-B"] }, restricted: false, reportsVisible: true });
const restricted = (): QScope => ({ jira: { allowed: [vis], squads: ["OVW-A"] }, restricted: true, reportsVisible: false });
const admin = () => ({ id: adminId, role: "admin", extraPermissions: null }) as unknown as User;
const run = (sql: string) => prisma.$executeRawUnsafe(sql);
const one = async (sql: string) => (await prisma.$queryRawUnsafe<{ id: number }[]>(sql))[0].id;
const overview = async (scope: QScope, filters = f()): Promise<Overview> => {
  const r = await loadOverview({ user: admin(), scope }, filters, NOW, async () => scope);
  if (r.notFound) throw new Error("not found");
  return r.overview;
};

async function clean() {
  await clearOrgTypesForTest();
  await run(`delete from quality_defect_classifications where defect_key like 'OVW-%'`);
  await run(`delete from quality_evidence_refs where subject_key like 'OVW-%'`);
  await run(`delete from quality_source_coverage where scope_key = 'global'`);
  await run(`delete from quality_source_mappings`);
  await run(`delete from jira_versions where jira_version_id = ${VERSION}`);
  await run(`delete from jira_issue_identity where issue_key like 'OVW-%'`);
  await run(`delete from jira_issues where issue_key like 'OVW-%'`);
  await run(`delete from jira_users where name like 'OVW %'`);
  await run(`delete from jira_statuses where name in ('OVW To Do', 'OVW Done')`);
  await run(`delete from jira_issue_types where name in ('OVW Story', 'OVW Execution', 'OVW Bug')`);
  await run(`delete from users where email = 'ovw-admin@test.local'`);
}
const ref = (subject: string, source: string, kind: string, state: string) =>
  run(`insert into quality_evidence_refs (subject_key, source_key, evidence_kind, link_type, state, executed_at) values ('${subject}', '${source}', '${kind}', 'Test', '${state}', ${state === "executed" ? "'2026-11-01T00:00:00Z'" : "null"})`);

beforeAll(async () => {
  await clean();
  adminId = (await prisma.user.create({ data: { name: "OVW Admin", email: "ovw-admin@test.local", role: "admin" } })).id;
});
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe("empty database", () => {
  it("every headline is Unknown/Unavailable with a reason and no checklist item is done", async () => {
    await run(`delete from quality_source_mappings`);
    await setNoOrgDefectTypesForTest(); // empty configuration: no Phase 6 mapping and no organisation defect types
    const o = await overview(unrestricted());
    const cards = headlineCards(o);
    expect(cards).toHaveLength(11);
    for (const c of cards) {
      expect(c.state, c.id).not.toBe("value");
      expect(c.value, c.id).toBeNull();
      expect(c.reason, c.id).toBeTruthy();
    }
    expect(o.setup.status === "ok" && o.setup.items.filter((i) => i.state === "done")).toEqual([]);
    expect(o.freshness.status === "ok" && o.freshness.rows.every((r) => r.status === "none" || r.status === "unavailable")).toBe(true);
    expect(o.hiddenEvidence).toBe(false);
    expect(o.defects.status === "ok" && o.defects.available).toBe(false);
  });
});

describe("visibility", () => {
  beforeAll(async () => {
    vis = await one(`insert into jira_users (name, squad, created_at, updated_at) values ('OVW Visible', 'OVW-A', now(), now()) returning id`);
    hid = await one(`insert into jira_users (name, squad, created_at, updated_at) values ('OVW Hidden', 'OVW-B', now(), now()) returning id`);
    const todo = await one(`insert into jira_statuses (name, status_category, created_at, updated_at) values ('OVW To Do', 'new', now(), now()) returning id`);
    const story = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('OVW Story', now(), now()) returning id`);
    const exec = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('OVW Execution', now(), now()) returning id`);
    const bug = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('OVW Bug', now(), now()) returning id`);
    await setOrgTypesForTest({ defect: ["OVW Bug"], test: ["OVW Execution"] });
    for (const [kind, value] of [["requirement_type", "OVW Story"], ["test_execution_type", "OVW Execution"], ["defect_type", "OVW Bug"], ["link_tests", "Test"]]) await run(`insert into quality_source_mappings (kind, value) values ('${kind}', '${value}')`);
    await run(`insert into jira_versions (jira_version_id, project_key, name, released, archived, last_seen_at) values (${VERSION}, 'OVW', 'OVW R1', false, false, now())`);
    const issues: Array<[string, number, number, number]> = [
      ["OVW-1", 9701, vis, story], ["OVW-2", 9702, vis, story], ["OVW-3", 9703, hid, story],
      ["OVW-E1", 9711, vis, exec], ["OVW-E9", 9719, hid, exec], ["OVW-D1", 9731, vis, bug], ["OVW-D2", 9732, hid, bug],
    ];
    for (const [key, jid, assignee, type] of issues) {
      await run(`insert into jira_issues (issue_key, summary, created_date, assignee_id, status_id, issue_type_id, created_at, updated_at) values ('${key}', 'issue ${key}', '2026-10-10T00:00:00Z', ${assignee}, ${todo}, ${type}, now(), now())`);
      await run(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (${jid}, '${key}', 'OVW')`);
    }
    await ref("OVW-1", "OVW-E1", "test_execution", "executed");
    await run(`insert into quality_source_coverage (scope_key, dataset, status, last_success_at, item_count) values ('global', 'jira_links', 'complete', '2026-11-06T06:00:00Z', 10), ('global', 'defects', 'complete', '2026-11-06T06:00:00Z', 7)`);
    for (const jid of [9701, 9731]) await run(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_total, histories_fetched, source) values (${jid}, 'complete', 1, 1, 'changelog_endpoint')`);
  });

  it("an unrestricted viewer sees every visible requirement and defect", async () => {
    const o = await overview(unrestricted());
    expect(o.requirements.status === "ok" && o.requirements.eligible).toBe(3);
    expect(o.defects.status === "ok" && o.defects.volume).toEqual({ status: "ok", value: 2 });
    expect(o.reports.status === "ok" && o.reports.state).toBe("unknown");
    const items = o.setup.status === "ok" ? Object.fromEntries(o.setup.items.map((i) => [i.id, i.state])) : {};
    expect(items).toMatchObject({ mappings: "done", evidence: "done", history: "done", classified: "todo", results: "unavailable", ingestion: "todo" });
  });

  it("a release or project outside the viewer's options is not found", async () => {
    const r = await loadOverview({ user: admin(), scope: restricted() }, f({ release: 123456789 }), NOW, async () => restricted());
    expect(r.notFound).toBe(true);
    const p = await loadOverview({ user: admin(), scope: restricted() }, f({ squad: "OVW-B" }), NOW, async () => restricted());
    expect(p.notFound).toBe(true);
  });

  it("hidden defects, requirements, evidence, history and classifications change nothing for a restricted viewer except the hidden-evidence flag", async () => {
    const before = await overview(restricted());
    expect(before.hiddenEvidence).toBe(false);
    expect(before.requirements.status === "ok" && before.requirements.eligible).toBe(2);
    expect(before.defects.status === "ok" && before.defects.volume).toEqual({ status: "ok", value: 1 });
    expect(before.reports.status === "ok" && before.reports.state).toBe("restricted");
    expect(before.freshness.status === "ok" && before.freshness.rows.find((r) => r.dataset === "test_reports")!.status).toBe("restricted");
    expect(before.freshness.status === "ok" && before.freshness.rows.every((r) => r.itemCount === null)).toBe(true);
    expect(before.options.squads).toEqual(["OVW-A"]);

    // hidden: a classified escape on a hidden defect, hidden history, hidden evidence on a hidden requirement, and a hidden test execution
    // linked as evidence to a visible requirement (the only change that may surface, and only as the boolean flag)
    await run(`insert into quality_defect_classifications (defect_key, stage, production_impact, release_version_id, basis, decided_by_user_id) values ('OVW-D2', 'production_escape', 'confirmed', ${VERSION}, 'customer reported outage', ${adminId})`);
    await run(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_total, histories_fetched, source) values (9732, 'partial', 5, 2, 'changelog_endpoint'), (9703, 'complete', 1, 1, 'changelog_endpoint')`);
    await ref("OVW-3", "OVW-E9", "test_execution", "executed");
    await ref("OVW-2", "OVW-E9", "test_execution", "executed");
    await run(`insert into jira_issues (issue_key, summary, created_date, assignee_id, status_id, issue_type_id, created_at, updated_at) select 'OVW-D3', 'hidden extra', '2026-10-12T00:00:00Z', ${hid}, status_id, issue_type_id, now(), now() from jira_issues where issue_key = 'OVW-D2'`);

    const after = await overview(restricted());
    expect(after.hiddenEvidence).toBe(true);
    expect({ ...after, hiddenEvidence: false }).toEqual(before);
    expect(JSON.stringify(after)).not.toMatch(/OVW-E9|OVW-D2|OVW-D3|OVW-3/);
    // the same hidden data is visible to an unrestricted viewer
    const all = await overview(unrestricted());
    expect(all.defects.status === "ok" && all.defects.escapes.confirmed).toEqual({ status: "ok", value: 1 });
    expect(all.defects.status === "ok" && all.defects.volume).toEqual({ status: "ok", value: 3 });
    const items = all.setup.status === "ok" ? Object.fromEntries(all.setup.items.map((i) => [i.id, i.state])) : {};
    expect(items.history).toBe("partial");
    expect(items.classified).toBe("partial");
  });
});
