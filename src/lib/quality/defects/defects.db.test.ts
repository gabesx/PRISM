import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearOrgTypesForTest, setNoOrgDefectTypesForTest, setOrgTypesForTest } from "../orgTypesTestkit";

// Defect intelligence against a real, migrated PostgreSQL: visibility, classification workflow, CHECKs and concurrency. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the defect database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { loadMappings } = await import("../mappings");
const { summarizeDefects, analyseDefects } = await import("./engine");
const { resolveDefectView } = await import("./view");
const { classifyDefect, classificationHistory, ClassifyError } = await import("./classify");
const { paginate, selectDefects, toRow } = await import("./drilldown");
type Gate = Parameters<typeof resolveDefectView>[0];
type Actor = Parameters<typeof classifyDefect>[0];

const R1 = 960001, R2 = 960002;
const MAPS: Array<[string, string]> = [["defect_type", "Q6C Bug"], ["requirement_type", "Q6C Story"], ["test_execution_type", "Q6C Exec"], ["link_defect_found", "Q6C Defect"], ["link_incident", "Q6C Incident"], ["severity_critical", "Q6C Critical"]];
let vis = 0, hid = 0, appUser = 0;
const RANGE = "from=2026-03-01&to=2026-03-31";

async function clean() {
  await clearOrgTypesForTest();
  await prisma.$executeRawUnsafe(`delete from quality_defect_classifications where defect_key like 'Q6C-%'`);
  await prisma.$executeRawUnsafe(`delete from audit_logs where resource_type = 'defect' and resource_id like 'Q6C-%'`);
  await prisma.$executeRawUnsafe(`delete from quality_release_links where release_version_id in (${R1}, ${R2})`);
  await prisma.$executeRawUnsafe(`delete from jira_versions where jira_version_id in (${R1}, ${R2})`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_links where from_key like 'Q6C-%' or to_key like 'Q6C-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key like 'Q6C-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'Q6C-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_users where name like 'Q6C %'`);
  await prisma.$executeRawUnsafe(`delete from jira_projects where project_key = 'Q6C'`);
  await prisma.$executeRawUnsafe(`delete from jira_statuses where name like 'Q6C %'`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_types where name like 'Q6C %'`);
  await prisma.$executeRawUnsafe(`delete from jira_severities where name like 'Q6C %'`);
  await prisma.$executeRawUnsafe(`delete from quality_source_mappings where value like 'Q6C %'`);
  await prisma.$executeRawUnsafe(`delete from users where email = 'q6c-classifier@example.test'`);
}
const one = async (sql: string) => (await prisma.$queryRawUnsafe<{ id: number }[]>(sql))[0].id;

beforeAll(async () => {
  await clean();
  vis = await one(`insert into jira_users (name, squad, created_at, updated_at) values ('Q6C Visible', 'Q6C Alpha', now(), now()) returning id`);
  hid = await one(`insert into jira_users (name, squad, created_at, updated_at) values ('Q6C Hidden', 'Q6C Beta', now(), now()) returning id`);
  appUser = (await prisma.user.create({ data: { name: "Q6C Classifier", email: "q6c-classifier@example.test", role: "admin" } })).id;
  const proj = await one(`insert into jira_projects (project_key, name, created_at, updated_at) values ('Q6C', 'Q6C project', now(), now()) returning id`);
  const st = async (n: string, c: string) => one(`insert into jira_statuses (name, status_category, created_at, updated_at) values ('${n}', '${c}', now(), now()) returning id`);
  const open = await st("Q6C Open", "new"), doing = await st("Q6C Doing", "indeterminate"), done = await st("Q6C Done", "done"), reopened = await st("Q6C Reopened", "indeterminate");
  const ty = async (n: string) => one(`insert into jira_issue_types (name, created_at, updated_at) values ('${n}', now(), now()) returning id`);
  const bug = await ty("Q6C Bug"), story = await ty("Q6C Story"), exec = await ty("Q6C Exec");
  const sev = async (n: string) => one(`insert into jira_severities (name, created_at, updated_at) values ('${n}', now(), now()) returning id`);
  const crit = await sev("Q6C Critical"), minor = await sev("Q6C Minor");
  await setOrgTypesForTest({ defect: ["Q6C Bug"], test: ["Q6C Exec"] });
  for (const [k, v] of MAPS) await prisma.qualitySourceMapping.create({ data: { kind: k, value: v } });

  type I = { n: number; type: number; status: number; assignee: number | null; created: string; resolved?: string; severity?: number; labels?: string; complete?: boolean };
  const issues: I[] = [
    { n: 1, type: bug, status: reopened, assignee: vis, created: "2026-03-05", resolved: "2026-03-09", severity: minor, complete: true },
    { n: 2, type: bug, status: open, assignee: vis, created: "2026-03-06", severity: crit },
    { n: 3, type: bug, status: open, assignee: hid, created: "2026-03-07", severity: crit },
    { n: 4, type: bug, status: doing, assignee: vis, created: "2026-03-08", labels: "prod-impact" },
    { n: 10, type: exec, status: done, assignee: vis, created: "2026-03-01" },
    { n: 11, type: story, status: done, assignee: vis, created: "2026-03-01" },
    { n: 12, type: story, status: done, assignee: hid, created: "2026-03-01" },
    { n: 13, type: exec, status: done, assignee: hid, created: "2026-03-01" },
  ];
  for (const i of issues) {
    await prisma.$executeRawUnsafe(`insert into jira_issues (issue_key, summary, created_date, resolution_date, assignee_id, status_id, issue_type_id, project_id, severity_id, labels, created_at, updated_at)
      values ('Q6C-${i.n}', 'issue ${i.n}', '${i.created}T10:00:00Z', ${i.resolved ? `'${i.resolved}T10:00:00Z'` : "null"}, ${i.assignee ?? "null"}, ${i.status}, ${i.type}, ${proj}, ${i.severity ?? "null"}, ${i.labels ? `'${i.labels}'` : "null"}, now(), now())`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (${96000 + i.n}, 'Q6C-${i.n}', 'Q6C') on conflict do nothing`);
  }
  // history of defect 1: resolved 9 March, reopened 12 March
  await prisma.$executeRawUnsafe(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_total, histories_fetched, source) values (96001, 'complete', 3, 3, 'changelog_endpoint')`);
  await prisma.$executeRawUnsafe(`insert into jira_issue_field_events (jira_issue_id, history_id, item_index, field_key, from_value, to_value, event_at, source) values
    (96001, 1, 0, 'status', 'Q6C Open', 'Q6C Doing', '2026-03-06T10:00:00Z', 'changelog_endpoint'),
    (96001, 2, 0, 'status', 'Q6C Doing', 'Q6C Done', '2026-03-09T10:00:00Z', 'changelog_endpoint'),
    (96001, 3, 0, 'status', 'Q6C Done', 'Q6C Reopened', '2026-03-12T10:00:00Z', 'changelog_endpoint')`);
  // links: exec 10 (visible) found defect 2 (two duplicate-ish rows via two link rows is impossible: unique) ; exec 13 (hidden) found defect 4; incident on defect 4
  const link = (a: string, b: string, t: string) => prisma.$executeRawUnsafe(`insert into jira_issue_links (from_key, to_key, link_type, outward_label, inward_label, synced_at, updated_at) values ('${a}', '${b}', '${t}', 'o', 'i', now(), now())`);
  await link("Q6C-10", "Q6C-2", "Q6C Defect");
  await link("Q6C-13", "Q6C-4", "Q6C Defect");
  await link("Q6C-4", "Q6C-99", "Q6C Incident");
  // releases: R1 holds defects 1 (fix version), 2 and 3 (link); R2 holds only the hidden defect 3
  await prisma.$executeRawUnsafe(`insert into jira_versions (jira_version_id, project_key, name, released, release_date, first_seen_at, last_seen_at) values (${R1}, 'Q6C', 'Q6C R1', true, '2026-03-15', now(), now()), (${R2}, 'Q6C', 'Q6C R2', true, '2026-03-20', now(), now())`);
  await prisma.$executeRawUnsafe(`insert into quality_release_links (release_version_id, ref_kind, ref_key, evidence) values (${R1}, 'defect', 'Q6C-1', 'fix_version'), (${R1}, 'defect', 'Q6C-2', 'link'), (${R1}, 'defect', 'Q6C-3', 'link'), (${R2}, 'defect', 'Q6C-3', 'explicit')`);
  await prisma.$executeRawUnsafe(`insert into jira_issue_versions (jira_issue_id, jira_version_id, is_current) values (96001, ${R1}, true), (96011, ${R1}, true), (96012, ${R1}, true)`);
});
afterAll(async () => { await clean(); await prisma.$disconnect(); });

const scopeAll = { jira: { allowed: null }, restricted: false, reportsVisible: true } as Gate["scope"];
const scopeVis = () => ({ jira: { allowed: [vis] }, restricted: true, reportsVisible: false }) as Gate["scope"];
const user = () => ({ id: appUser, name: "Q6C Classifier", role: "admin", extraPermissions: null }) as unknown as Gate["user"];
const gate = (scope: Gate["scope"]) => ({ ok: true, user: user(), scope }) as Gate;
const view = async (scope: Gate["scope"], q = RANGE) => { const v = await resolveDefectView(gate(scope), new URLSearchParams(q), new Date("2026-03-31T00:00:00Z")); if ("status" in v) throw new Error(`unexpected response ${v.status}`); return v; };
const actor = async (scope: Gate["scope"]): Promise<Actor> => ({ user: user(), scope, mappings: await loadMappings() });
const currentRows = (key: string) => prisma.qualityDefectClassification.findMany({ where: { defectKey: key, supersededAt: null } });

describe("figures and the visibility boundary", () => {
  it("an unrestricted viewer sees every defect with history, links, releases and density", async () => {
    const v = await view(scopeAll);
    const s = summarizeDefects(v.input);
    expect(s.totals.defects).toBe(4);
    expect(s.severity.buckets).toEqual([{ name: "Q6C Critical", count: 2 }, { name: "Q6C Minor", count: 1 }, { name: "Unspecified", count: 1 }]);
    expect(s.reopen.rate).toEqual({ status: "ok", value: 1 });
    expect(s.stages.foundByTest).toBe(2);
    const r = s.releases.rows.find((x) => x.releaseId === R1)!;
    expect(r.defects).toBe(3);
    expect(r.density).toEqual({ status: "ok", value: 3 / 2 }); // Q6C-11 and Q6C-12 are delivered requirements of R1
    expect(s.aging.critical.status === "ok" && s.aging.critical.value.keys).toEqual(["Q6C-2", "Q6C-3"]);
    expect(s.suggestions).toMatchObject({ status: "ok", value: { count: 1, incidentLink: 1, productionLabel: 0 } });
    expect(v.options.releases.map((x) => x.id)).toEqual([R1, R2]);
  });
  it("hidden defects change no count, bucket, option, comparison or drilldown total for a restricted viewer", async () => {
    const v = await view(scopeVis());
    const s = summarizeDefects(v.input);
    expect(s.totals.defects).toBe(3);
    expect(s.severity.buckets).toEqual([{ name: "Q6C Critical", count: 1 }, { name: "Q6C Minor", count: 1 }, { name: "Unspecified", count: 1 }]);
    expect(s.stages.total).toBe(3);
    expect(s.aging.critical.status === "ok" && s.aging.critical.value.keys).toEqual(["Q6C-2"]);
    const r = s.releases.rows.find((x) => x.releaseId === R1)!;
    expect(r.defects).toBe(2);
    expect(r.density).toEqual({ status: "ok", value: 2 }); // the hidden delivered requirement is not in the denominator
    expect(v.options.releases.map((x) => x.id)).toEqual([R1]); // R2 holds only a hidden defect
    expect(v.options.squads).toEqual(["Q6C Alpha"]);
    const all = selectDefects(analyseDefects(v.input).analyses, "list");
    expect(all.map((a) => a.key)).toEqual(["Q6C-4", "Q6C-2", "Q6C-1"]);
    expect(paginate(all.map(toRow), 1, 2)).toMatchObject({ total: 3, pages: 2 });
  });
  it("a linked test the viewer cannot see is not evidence, and the figure says so with a boolean only", async () => {
    const hidden = await view(scopeVis());
    expect(hidden.input.hiddenEvidence).toBe(true); // Q6C-13 (hidden exec) found Q6C-4
    expect(summarizeDefects(hidden.input).stages.foundByTest).toBe(1);
    expect(summarizeDefects(hidden.input).warnings).toContain("Part of this evidence is outside your visibility.");
    const all = await view(scopeAll);
    expect(all.input.hiddenEvidence).toBe(false);
  });
  it("a filter value outside the viewer's options is indistinguishable from a missing one", async () => {
    const v = await resolveDefectView(gate(scopeVis()), new URLSearchParams(`${RANGE}&release=${R2}`));
    expect("status" in v && v.status).toBe(404);
    const squad = await resolveDefectView(gate(scopeVis()), new URLSearchParams(`${RANGE}&squad=${encodeURIComponent("Q6C Beta")}`));
    expect("status" in squad && squad.status).toBe(404);
    const ok = await view(scopeAll, `${RANGE}&release=${R2}`);
    expect(summarizeDefects(ok.input).totals.defects).toBe(1);
  });
  it("rejects bad filters and an over-long period", async () => {
    for (const q of [`${RANGE}&project=%27%3B`, `${RANGE}&release=abc`, `${RANGE}&patternMin=1`, "from=2025-01-01&to=2026-03-31", "from=bad&to=bad"]) {
      const v = await resolveDefectView(gate(scopeAll), new URLSearchParams(q));
      expect("status" in v && v.status).toBe(422);
    }
  });
  it("with no defect type mapped nothing is read and the metrics are Unavailable", async () => {
    await prisma.qualitySourceMapping.deleteMany({ where: { kind: "defect_type", value: "Q6C Bug" } });
    await setNoOrgDefectTypesForTest(); // the organisation defines no defect types either
    try {
      const v = await view(scopeAll);
      expect(v.input.defects).toEqual([]);
      expect(summarizeDefects(v.input).available).toBe(false);
    } finally {
      await setOrgTypesForTest({ defect: ["Q6C Bug"], test: ["Q6C Exec"] });
      await prisma.qualitySourceMapping.create({ data: { kind: "defect_type", value: "Q6C Bug" } });
    }
  });
  it("defect types come from the organisation settings alone: with nothing saved in Phase 6 the defects are read and available", async () => {
    await prisma.qualitySourceMapping.deleteMany({ where: { kind: "defect_type" } }); // no Phase 6 copy of the defect types
    try {
      const v = await view(scopeAll);
      expect(v.input.defects.length).toBeGreaterThan(0);
      expect(summarizeDefects(v.input).available).toBe(true);
    } finally {
      await prisma.qualitySourceMapping.create({ data: { kind: "defect_type", value: "Q6C Bug" } });
    }
  });
  it("a Phase 6 defect mapping the organisation does not list is not applied: the defects read are exactly the same", async () => {
    const keys = async () => (await view(scopeAll)).input.defects.map((d) => d.key).sort();
    const before = await keys();
    expect(before.length).toBeGreaterThan(0);
    // A legacy row written straight to the table (the API would refuse it): Story is a requirement type in this fixture, never a defect type.
    await prisma.qualitySourceMapping.create({ data: { kind: "defect_type", value: "Q6C Story" } });
    try {
      expect(await keys()).toEqual(before);
    } finally {
      await prisma.qualitySourceMapping.deleteMany({ where: { kind: "defect_type", value: "Q6C Story" } });
    }
  });
});

describe("classification workflow", () => {
  const body = (o: Record<string, unknown> = {}) => ({ defectKey: "Q6C-2", stage: "pre_release", productionImpact: "none", basis: "found in system testing before release", ...o });
  it("supersedes the current row, keeps history and audits before/after only", async () => {
    const a = await actor(scopeAll);
    await classifyDefect(a, body());
    await classifyDefect(a, body({ stage: "production_escape", productionImpact: "confirmed", releaseVersionId: R1, basis: "customer outage ticket INC-9 confirmed on this release" }));
    const all = await prisma.qualityDefectClassification.findMany({ where: { defectKey: "Q6C-2" }, orderBy: { id: "asc" } });
    expect(all).toHaveLength(2);
    expect(all[0].supersededAt).not.toBeNull();
    expect(all[1].supersededAt).toBeNull();
    expect((await currentRows("Q6C-2"))[0].stage).toBe("production_escape");
    const audits = await prisma.auditLog.findMany({ where: { action: "quality.defect.classified", resourceId: "Q6C-2" }, orderBy: { id: "asc" } });
    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({ category: "quality", resourceType: "defect", userId: appUser, beforeState: null });
    expect(JSON.parse(audits[1].beforeState as string)).toMatchObject({ stage: "pre_release", productionImpact: "none" });
    expect(Object.keys(JSON.parse(audits[1].afterState as string)).sort()).toEqual(["basis", "productionImpact", "releaseVersionId", "stage"]);
    const hist = (await classificationHistory(scopeAll, a.mappings, "Q6C-2"))!;
    expect(hist.map((h) => h.current)).toEqual([true, false]);
  });
  it("confirmed escapes appear in the figures; post-release and known accepted do not", async () => {
    const a = await actor(scopeAll);
    await classifyDefect(a, body({ defectKey: "Q6C-4", stage: "post_release", productionImpact: "unknown", basis: "reported by a customer after the release shipped" }));
    await classifyDefect(a, body({ defectKey: "Q6C-1", stage: "known_accepted", productionImpact: "none", basis: "accepted by product, documented workaround" }));
    const s = summarizeDefects((await view(scopeAll)).input);
    expect(s.escapes.confirmed).toBe(1);
    expect(s.escapes.postRelease).toBe(1);
    expect(s.escapes.knownAccepted).toBe(1);
    const r1 = s.releases.rows.find((x) => x.releaseId === R1)!;
    expect(r1.escapeRate).toEqual({ status: "ok", value: 1 / 3 });
    expect(r1.classified).toBe(2);
    expect(r1.evidence).toBe("incomplete");
    const sv = summarizeDefects((await view(scopeVis())).input);
    expect(sv.releases.rows.find((x) => x.releaseId === R1)!.escapeRate).toEqual({ status: "ok", value: 1 / 2 });
    expect(sv.stages.buckets.reduce((n, b) => n + b.count, 0)).toBe(sv.stages.total);
  });
  it("a hidden defect is 404, exactly like a missing one, and nothing is written", async () => {
    const a = await actor(scopeVis());
    const before = await prisma.qualityDefectClassification.count();
    const auditsBefore = await prisma.auditLog.count({ where: { action: "quality.defect.classified" } });
    for (const key of ["Q6C-3", "Q6C-404", "Q6C-11"]) { // hidden defect, missing key, visible but not a defect type
      await expect(classifyDefect(a, body({ defectKey: key }))).rejects.toMatchObject({ status: 404, message: "Defect not found." });
    }
    expect(await classificationHistory(a.scope, a.mappings, "Q6C-3")).toBeNull();
    expect(await prisma.qualityDefectClassification.count()).toBe(before);
    expect(await prisma.auditLog.count({ where: { action: "quality.defect.classified" } })).toBe(auditsBefore);
  });
  it("validates before touching the database and requires an existing release", async () => {
    const a = await actor(scopeAll);
    await expect(classifyDefect(a, body({ basis: "short" }))).rejects.toMatchObject({ status: 422 });
    await expect(classifyDefect(a, body({ stage: "production_escape", productionImpact: "confirmed" }))).rejects.toMatchObject({ status: 422 });
    await expect(classifyDefect(a, body({ stage: "post_release", productionImpact: "unknown", releaseVersionId: 123456789 }))).rejects.toBeInstanceOf(ClassifyError);
    const noRole = { ...a, user: { ...user(), role: "user" } } as Actor;
    await expect(classifyDefect(noRole, body())).rejects.toMatchObject({ status: 403 });
  });
  it("the database CHECKs and the single-current index reject what the API would", async () => {
    const base = { defectKey: "Q6C-C1", stage: "post_release", productionImpact: "unknown", basis: "a sufficient basis text", decidedByUserId: appUser };
    const bad = [
      { stage: "production_escape", productionImpact: "unknown", releaseVersionId: R1 },
      { stage: "production_escape", productionImpact: "confirmed", releaseVersionId: null },
      { stage: "pre_release", productionImpact: "confirmed" },
      { basis: "too short" },
      { stage: "bogus" },
    ];
    for (const b of bad) await expect(prisma.qualityDefectClassification.create({ data: { ...base, ...b } as never })).rejects.toThrow();
    await prisma.qualityDefectClassification.create({ data: base });
    await expect(prisma.qualityDefectClassification.create({ data: base })).rejects.toThrow(); // two current rows
  });
  it("concurrent classifications of one defect leave exactly one current row", async () => {
    const a = await actor(scopeAll);
    const stages = ["pre_release", "post_release", "known_accepted", "pre_release", "post_release", "known_accepted"];
    const res = await Promise.allSettled(stages.map((stage, i) => classifyDefect(a, body({ defectKey: "Q6C-4", stage, productionImpact: "none", basis: `concurrent classification number ${i}` }))));
    expect(res.every((r) => r.status === "fulfilled")).toBe(true);
    expect(await currentRows("Q6C-4")).toHaveLength(1);
    const rows = await prisma.qualityDefectClassification.findMany({ where: { defectKey: "Q6C-4" } });
    expect(rows.filter((r) => r.supersededAt === null)).toHaveLength(1);
    expect(await prisma.auditLog.count({ where: { action: "quality.defect.classified", resourceId: "Q6C-4" } })).toBe(rows.length);
  });
});
