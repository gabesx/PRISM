import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Project policies, the overview and the preview against a real PostgreSQL. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the classification database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { savePolicy, removePolicy, PolicyError } = await import("./policies");
const { loadClassificationOverview, previewPolicy } = await import("./overview");
const { KEYS, loadClassificationConfig } = await import("./config");
const { decide } = await import("./resolve");
const { readableSettingKeys } = await import("@/app/api/settings/config/route");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");

const one = async (sql: string) => (await prisma.$queryRawUnsafe<{ id: number }[]>(sql))[0].id;
let actor = 0, projA = 0, projB = 0;

async function clean() {
  await prisma.$executeRawUnsafe(`delete from quality_evidence_refs where subject_key like 'CLSA-%' or subject_key like 'CLSB-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'CLSA-%' or issue_key like 'CLSB-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_projects where project_key in ('CLSA', 'CLSB')`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_types where name in ('CLS Story', 'CLS Task')`);
  await prisma.$executeRawUnsafe(`delete from settings where key = '${KEYS.projectPolicies}'`);
  await prisma.$executeRawUnsafe(`delete from audit_logs where action like 'classification.project_policy.%'`);
  await prisma.$executeRawUnsafe(`delete from users where email = 'cls-actor@example.test'`);
  invalidateSettingsSnapshot();
}

beforeEach(async () => {
  await clean();
  actor = await one(`insert into users (name, email, created_at, updated_at) values ('CLS Actor', 'cls-actor@example.test', now(), now()) returning id`);
  projA = await one(`insert into jira_projects (project_key, name, created_at, updated_at) values ('CLSA', 'CLS Alpha', now(), now()) returning id`);
  projB = await one(`insert into jira_projects (project_key, jira_project_id, name, created_at, updated_at) values ('CLSB', '910042', 'CLS Beta', now(), now()) returning id`);
  const story = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('CLS Story', now(), now()) returning id`);
  const task = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('CLS Task', now(), now()) returning id`);
  // CLSA: 2 Stories + 3 Tasks; CLSB: 1 Story + 4 Tasks (type names are the fixture's own, classified through settings below)
  const mk = async (proj: number, prefix: string, type: number, n: number, from = 1) => { for (let i = 0; i < n; i++) await prisma.$executeRawUnsafe(`insert into jira_issues (issue_key, summary, project_id, issue_type_id, created_at, updated_at) values ('${prefix}-${from + i}', 's', ${proj}, ${type}, now(), now())`); };
  await mk(projA, "CLSA", story, 2); await mk(projA, "CLSA", task, 3, 10); await mk(projB, "CLSB", story, 1); await mk(projB, "CLSB", task, 4, 10);
  // The organisation classifies the fixture types (as an admin would): both are work items; Story is the default requirement type.
  await prisma.$executeRawUnsafe(`delete from settings where key in ('${KEYS.workItem}', '${KEYS.requirementDefault}')`);
  await prisma.$executeRawUnsafe(`insert into settings (key, value, updated_at) values ('${KEYS.workItem}', '["CLS Story","CLS Task","Story","Task"]', now()), ('${KEYS.requirementDefault}', '["CLS Story"]', now())`);
  invalidateSettingsSnapshot();
});
afterAll(async () => {
  await prisma.$executeRawUnsafe(`delete from settings where key in ('${KEYS.workItem}', '${KEYS.requirementDefault}')`);
  await clean();
  await prisma.$disconnect();
});

const audits = () => prisma.auditLog.findMany({ where: { action: { startsWith: "classification.project_policy." } }, orderBy: { id: "asc" } });
const stored = async () => { const r = await prisma.setting.findUnique({ where: { key: KEYS.projectPolicies } }); return r ? JSON.parse(r.value) : null; };

describe("saving a project policy", () => {
  it("stores it, uses the project's stable id when it has one, audits before/after in the same write, and takes effect for that project only", async () => {
    const p = await savePolicy(actor, { projectKey: "CLSB", jiraProjectId: null, include: ["CLS Task"], exclude: [] });
    expect(p).toMatchObject({ projectKey: "CLSB", jiraProjectId: "910042", include: ["CLS Task"], updatedByUserId: actor });
    const a = await audits();
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ action: "classification.project_policy.created", userId: actor, resourceType: "jira_project", resourceId: "CLSB", beforeState: null });
    expect(JSON.parse(a[0].afterState!)).toMatchObject({ projectKey: "CLSB", include: ["CLS Task"] });
    const cfg = await loadClassificationConfig();
    expect(decide("requirement_coverage_denominator", { typeName: "CLS Task", projectKey: "CLSB", jiraProjectId: "910042" }, cfg).eligible).toBe(true);
    expect(decide("requirement_coverage_denominator", { typeName: "CLS Task", projectKey: "CLSA" }, cfg).eligible).toBe(false);
  });
  it("a project without a stable id is matched by its key, and the policy records that no id was available", async () => {
    const p = await savePolicy(actor, { projectKey: "clsa", jiraProjectId: null, include: ["CLS Task"], exclude: [] });
    expect(p).toMatchObject({ projectKey: "CLSA", jiraProjectId: null });
    const cfg = await loadClassificationConfig();
    expect(decide("requirement_coverage_denominator", { typeName: "CLS Task", projectKey: "CLSA", jiraProjectId: null }, cfg)).toMatchObject({ eligible: true, source: "project" });
  });
  it("updating records the previous state; saving the identical policy again writes and audits nothing", async () => {
    await savePolicy(actor, { projectKey: "CLSA", jiraProjectId: null, include: ["CLS Task"], exclude: [] });
    await savePolicy(actor, { projectKey: "CLSA", jiraProjectId: null, include: ["CLS Task"], exclude: [] });
    expect(await audits()).toHaveLength(1);
    await savePolicy(actor, { projectKey: "CLSA", jiraProjectId: null, include: [], exclude: ["CLS Story"] });
    const a = await audits();
    expect(a.map((x) => x.action)).toEqual(["classification.project_policy.created", "classification.project_policy.updated"]);
    expect(JSON.parse(a[1].beforeState!).include).toEqual(["CLS Task"]);
    expect(JSON.parse(a[1].afterState!).exclude).toEqual(["CLS Story"]);
  });
  it("rejects invalid input with the reason and writes NOTHING (no row, no audit)", async () => {
    for (const [input, text] of [
      [{ projectKey: "CLSA", jiraProjectId: null, include: ["Bug"], exclude: [] }, /defect type/],
      [{ projectKey: "CLSA", jiraProjectId: null, include: ["Epic"], exclude: [] }, /container type/],
      [{ projectKey: "NOPE", jiraProjectId: null, include: ["CLS Task"], exclude: [] }, /not known/],
      [{ projectKey: "CLSB", jiraProjectId: "000", include: ["CLS Task"], exclude: [] }, /id does not match/],
    ] as const) {
      const err = await savePolicy(actor, input as never).catch((e) => e);
      expect(err, JSON.stringify(input)).toBeInstanceOf(PolicyError);
      expect((err as Error).message).toMatch(text);
      expect((err as InstanceType<typeof PolicyError>).status).toBe(422);
    }
    expect(await stored()).toBeNull();
    expect(await audits()).toEqual([]);
  });
  it("two administrators saving different projects at once both persist (no lost update)", async () => {
    await Promise.all([savePolicy(actor, { projectKey: "CLSA", jiraProjectId: null, include: ["CLS Task"], exclude: [] }), savePolicy(actor, { projectKey: "CLSB", jiraProjectId: null, include: ["CLS Task"], exclude: [] })]);
    expect((await stored()).map((p: { projectKey: string }) => p.projectKey).sort()).toEqual(["CLSA", "CLSB"]);
    expect(await audits()).toHaveLength(2);
  });
  it("the policy row cannot be written through the generic settings endpoint (it is not a registered setting)", () => {
    expect(readableSettingKeys(true)).not.toContain(KEYS.projectPolicies);
  });
});

describe("removing a policy", () => {
  it("returns the project to the organisation default and audits the removal; removing nothing is a 404 that writes nothing", async () => {
    await savePolicy(actor, { projectKey: "CLSB", jiraProjectId: null, include: ["CLS Task"], exclude: [] });
    await removePolicy(actor, "clsb");
    expect(await stored()).toEqual([]);
    expect((await audits()).map((a) => a.action)).toEqual(["classification.project_policy.created", "classification.project_policy.removed"]);
    const n = (await audits()).length;
    const err = await removePolicy(actor, "CLSB").catch((e) => e);
    expect(err).toBeInstanceOf(PolicyError);
    expect((err as InstanceType<typeof PolicyError>).status).toBe(404);
    expect(await audits()).toHaveLength(n);
  });
});

describe("overview", () => {
  it("lists types with identity and counts, projects with per-type work item counts, the id situation, the comparison and the honest consumer matrix", async () => {
    await savePolicy(actor, { projectKey: "CLSB", jiraProjectId: null, include: ["CLS Task"], exclude: [] });
    const o = await loadClassificationOverview();
    expect(o.types.find((t) => t.typeName === "CLS Story")).toMatchObject({ issues: 3, identity: "work_item", source: "organization" });
    const a = o.projects.find((p) => p.projectKey === "CLSA")!, b = o.projects.find((p) => p.projectKey === "CLSB")!;
    expect(a).toMatchObject({ issues: 5, hasStableId: false, policy: null, requirementTypes: ["CLS Story"] });
    expect(b).toMatchObject({ issues: 5, hasStableId: true, requirementTypes: ["CLS Story", "CLS Task"] });
    expect(b.policy).toMatchObject({ include: ["CLS Task"], basis: "jira_project_id" });
    expect(b.byType.map((t) => [t.typeName, t.count])).toEqual([["CLS Task", 4], ["CLS Story", 1]]);
    expect(o.projectIds.total).toBeGreaterThanOrEqual(2);
    expect(o.comparison.find((c) => c.metric === "requirement_coverage_denominator")!.delta).toBeGreaterThanOrEqual(4); // project B's Tasks
    expect(o.consumers.find((c) => c.module === "Quality: mappings and identity")!.status).toBe("integrated");
    expect(o.consumers.filter((c) => c.status === "integrated")).toHaveLength(1);
    expect(o.note).toMatch(/changes no published number/);
  });
});

describe("preview", () => {
  const key = { projectKey: "CLSB" };
  it("shows the denominator before and after, and says coverage is Unavailable without materialised evidence (never zero)", async () => {
    const p = (await previewPolicy({ ...key, include: ["CLS Task"], exclude: [] }))!;
    expect(p.requirementTypes).toEqual({ now: ["CLS Story"], proposed: ["CLS Story", "CLS Task"] });
    expect(p.denominator).toEqual({ now: 1, proposed: 5, additional: 4 });
    expect(p.evidence.available).toBe(false);
    expect(JSON.stringify(p.evidence)).not.toMatch(/coveragePct|withEvidence/);
    expect(p.note).toMatch(/proves no coverage/);
  });
  it("with materialised evidence it counts qualifying evidence before and after, and ignores cancelled evidence", async () => {
    await prisma.$executeRawUnsafe(`insert into quality_evidence_refs (subject_key, source_key, evidence_kind, link_type, state) values ('CLSB-1', 'E-1', 'test_execution', 'Test', 'executed'), ('CLSB-10', 'E-2', 'test_execution', 'Test', 'planned'), ('CLSB-11', 'E-3', 'test_execution', 'Test', 'cancelled')`);
    const p = (await previewPolicy({ ...key, include: ["CLS Task"], exclude: [] }))!;
    expect(p.evidence).toMatchObject({ available: true, withEvidenceNow: 1, withEvidenceProposed: 2, withoutEvidenceNow: 0, withoutEvidenceProposed: 3, coveragePctNow: 100, coveragePctProposed: 40 });
  });
  it("applies nothing: no policy row, no audit, and an unknown project is null", async () => {
    await previewPolicy({ ...key, include: ["CLS Task"], exclude: [] });
    expect(await stored()).toBeNull();
    expect(await audits()).toEqual([]);
    expect(await previewPolicy({ projectKey: "NOPE", include: [], exclude: [] })).toBeNull();
  });
  it("an exclusion shrinks the denominator", async () => {
    const p = (await previewPolicy({ ...key, include: [], exclude: ["CLS Story"] }))!;
    expect(p.denominator).toEqual({ now: 1, proposed: 0, additional: -1 });
  });
});
