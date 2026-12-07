import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Stage 3D release loader against a real, migrated PostgreSQL: verdicts AND the fail-closed access rules. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the release analytics database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const rel = await import("./load");

const VERSION = 770001;
const NOW = new Date("2026-03-01T12:00:00.000Z");
let visible = 0, hidden = 0, reportId = 0;

async function clean() {
  await prisma.$executeRawUnsafe(`delete from jira_version_report_links where jira_version_id = ${VERSION}`);
  await prisma.$executeRawUnsafe(`delete from test_reports where release = 'RAN Release 1'`);
  await prisma.$executeRawUnsafe(`delete from jira_versions where jira_version_id = ${VERSION}`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key like 'RAN-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'RAN-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_users where name like 'RAN %'`);
  await prisma.$executeRawUnsafe(`delete from jira_statuses where name in ('RAN To Do', 'RAN Done')`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_types where name in ('Bug', 'Story')`);
  await prisma.$executeRawUnsafe(`delete from jira_severities where name in ('Critical', 'Minor')`);
  await prisma.$executeRawUnsafe(`delete from jira_sync_runs where scope = 'RAN test'`);
}

async function seed(opts: { criticalOpen?: boolean; withReport?: boolean } = {}) {
  await clean();
  const one = async (sql: string) => (await prisma.$queryRawUnsafe<{ id: number }[]>(sql))[0].id;
  visible = await one(`insert into jira_users (name, created_at, updated_at) values ('RAN Visible', now(), now()) returning id`);
  hidden = await one(`insert into jira_users (name, created_at, updated_at) values ('RAN Hidden', now(), now()) returning id`);
  const todo = await one(`insert into jira_statuses (name, status_category, created_at, updated_at) values ('RAN To Do', 'new', now(), now()) returning id`);
  const done = await one(`insert into jira_statuses (name, status_category, created_at, updated_at) values ('RAN Done', 'done', now(), now()) returning id`);
  const bug = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('Bug', now(), now()) returning id`);
  const story = await one(`insert into jira_issue_types (name, created_at, updated_at) values ('Story', now(), now()) returning id`);
  const crit = await one(`insert into jira_severities (name, created_at, updated_at) values ('Critical', now(), now()) returning id`);
  await prisma.$executeRawUnsafe(`insert into jira_versions (jira_version_id, project_key, name, released, archived, release_date, last_seen_at) values (${VERSION}, 'RAN', 'Release 1', false, false, '2026-03-10', '2026-03-01T10:00:00Z')`);
  await prisma.$executeRawUnsafe(`insert into jira_sync_runs (mode, scope, status, started_at, finished_at, created_at) values ('incremental', 'RAN test', 'success', '2026-03-01T10:00:00Z', '2026-03-01T10:05:00Z', now())`);
  // 1 visible story delivered | 2 visible bug (Critical) | 3 hidden story delivered
  const issues: Array<[number, number, number, number, number | null]> = [[1, 9201, visible, story, null], [2, 9202, visible, bug, crit], [3, 9203, hidden, story, null]];
  for (const [n, jid, assignee, type, sev] of issues) {
    const isDone = n !== 2 || !opts.criticalOpen ? true : false;
    await prisma.$executeRawUnsafe(`insert into jira_issues (issue_key, summary, created_date, assignee_id, status_id, issue_type_id, severity_id, created_at, updated_at) values ('RAN-${n}', 'issue ${n}', '2026-02-01T00:00:00Z', ${assignee}, ${isDone ? done : todo}, ${type}, ${sev ?? "null"}, now(), now())`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (${jid}, 'RAN-${n}', 'RAN')`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_versions (jira_issue_id, jira_version_id, is_current, first_seen_at) values (${jid}, ${VERSION}, true, '2026-02-20T00:00:00Z')`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_total, histories_fetched, source) values (${jid}, 'complete', 2, 2, 'changelog_endpoint')`);
    if (isDone) await prisma.$executeRawUnsafe(`insert into jira_issue_field_events (jira_issue_id, history_id, item_index, field_key, from_value, to_value, event_at, source) values (${jid}, ${jid * 10}, 0, 'status', 'RAN To Do', 'RAN Done', '2026-02-25T00:00:00Z', 'changelog_endpoint'), (${jid}, ${jid * 10}, 1, 'resolution', null, 'Done', '2026-02-25T00:00:00Z', 'changelog_endpoint')`);
  }
  if (opts.withReport) {
    reportId = await one(`insert into test_reports (project_key, release, report, test_types, created_at, updated_at) values ('RAN', 'RAN Release 1', '{"overallStatus":"Pass","signoffs":[{"name":"Quinn Hidden","role":"QA Lead","decision":"Approved","date":"2026-02-28"}],"exitCriteria":[{"criterion":"All P1 pass","target":"100%","actual":"100%","result":"Met"}]}'::jsonb, '[{"name":"Regression","status":"Completed"}]'::jsonb, now(), now()) returning id`);
    await prisma.$executeRawUnsafe(`insert into jira_version_report_links (jira_version_id, test_report_id) values (${VERSION}, ${reportId})`);
  }
}
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("an unrestricted viewer", () => {
  beforeEach(() => seed({ withReport: true }));
  it("sees every issue, the linked QA evidence, and a Ready verdict only when everything is evidenced", async () => {
    const d = (await rel.loadReleaseDetail({ allowed: null }, VERSION, NOW))!;
    expect(d.scope).toMatchObject({ total: 3, delivered: 3, notDone: 0 });
    expect(d.qa).toMatchObject({ access: "granted", linked: true, release: "RAN Release 1" });
    expect(d.partlyVisible).toBe(false);
    expect(d.readiness.verdict).toBe("ready");
    expect(d.readiness.advisory).toBe(true);
  });
  it("an unresolved critical defect blocks", async () => {
    await seed({ criticalOpen: true, withReport: true });
    const d = (await rel.loadReleaseDetail({ allowed: null }, VERSION, NOW))!;
    expect(d.defects).toMatchObject({ total: 1, open: 1, criticalOpen: 1 });
    expect(d.readiness.verdict).toBe("blocked");
  });
  it("no linked report is Unknown, not Ready, even with all issues Done", async () => {
    await seed({ withReport: false });
    const d = (await rel.loadReleaseDetail({ allowed: null }, VERSION, NOW))!;
    expect(d.qa).toMatchObject({ access: "granted", linked: false });
    expect(d.readiness.verdict).toBe("unknown");
  });
  it("a stale sync makes the verdict Unknown", async () => {
    const d = (await rel.loadReleaseDetail({ allowed: null }, VERSION, new Date("2026-03-09T12:00:00.000Z")))!;
    expect(d.readiness.verdict).toBe("unknown");
    expect(d.readiness.factors.find((f) => f.id === "freshness")!.status).toBe("unknown");
  });
  it("reports scope changes as observed since capture, never as history", async () => {
    await prisma.$executeRawUnsafe(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (9204, 'RAN-4', 'RAN')`);
    await prisma.$executeRawUnsafe(`insert into jira_issues (issue_key, summary, created_at, updated_at) values ('RAN-4', 'late', now(), now())`);
    await prisma.$executeRawUnsafe(`insert into jira_issue_versions (jira_issue_id, jira_version_id, is_current, first_seen_at, left_seen_at) values (9204, ${VERSION}, false, '2026-02-26T00:00:00Z', '2026-02-27T00:00:00Z')`);
    const d = (await rel.loadReleaseDetail({ allowed: null }, VERSION, NOW))!;
    expect(d.scopeChanges.removedSinceCapture).toBe(1);
    expect(d.scopeChanges.addedSinceCapture).toBe(1);
    expect(d.scopeChanges.note).toMatch(/not captured/);
  });
  it("lists the version with its linked report", async () => {
    const list = await rel.loadVersionList({ allowed: null }, null);
    expect(list.find((v) => v.versionId === VERSION)).toMatchObject({ issues: 3, linkedReportId: reportId });
  });
});

describe("a restricted viewer is failed closed", () => {
  beforeEach(() => seed({ withReport: true }));
  const scope = () => ({ allowed: [visible] });
  it("never receives anything from the QA report", async () => {
    const d = (await rel.loadReleaseDetail(scope(), VERSION, NOW))!;
    expect(d.qa).toEqual({ access: "restricted" });
    const json = JSON.stringify(d);
    expect(json).not.toMatch(/Quinn Hidden|QA Lead|RAN Release 1|Regression|All P1 pass/);
    expect(d.readiness.factors.find((f) => f.id === "qa_signoff")!.status).toBe("unknown");
  });
  it("a partly visible release is Unknown overall, and no count or key of what is hidden is returned", async () => {
    const d = (await rel.loadReleaseDetail(scope(), VERSION, NOW))!;
    expect(d.partlyVisible).toBe(true);
    expect(d.readiness.verdict).toBe("unknown");
    expect(d.issues.map((i) => i.key).sort()).toEqual(["RAN-1", "RAN-2"]);
    expect(JSON.stringify(d)).not.toMatch(/RAN-3|issue 3/);
    expect(d.scope.total).toBe(2);
  });
  it("a critical defect among THEIR issues still blocks", async () => {
    await seed({ criticalOpen: true, withReport: true });
    expect((await rel.loadReleaseDetail(scope(), VERSION, NOW))!.readiness.verdict).toBe("blocked");
  });
  it("the version list hides the report link and versions with no visible issue", async () => {
    expect((await rel.loadVersionList(scope(), null)).find((v) => v.versionId === VERSION)).toMatchObject({ issues: 2, linkedReportId: null });
    expect((await rel.loadVersionList({ allowed: [] }, null)).find((v) => v.versionId === VERSION)).toBeUndefined();
    expect((await rel.loadReleaseDetail({ allowed: [] }, VERSION, NOW))!.issues).toEqual([]);
  });
  it("comparison for a restricted viewer carries no QA data and no hidden counts", async () => {
    const cmp = await rel.loadReleaseComparison(scope(), null, 6, NOW);
    const row = cmp.find((c) => c.versionId === VERSION)!;
    expect(row).toMatchObject({ total: 2 });
    expect(JSON.stringify(cmp)).not.toMatch(/Quinn|RAN-3/);
  });
});

describe("release date semantics", () => {
  beforeEach(() => seed({ withReport: true }));
  it("an unreleased version has a planned date; Jira's date is labelled as Jira's; actual deployment is unavailable without evidence", async () => {
    const d = (await rel.loadReleaseDetail({ allowed: null }, VERSION, NOW))!;
    expect(d.version).toMatchObject({ released: false, jiraReleaseDate: "2026-03-10", plannedReleaseDate: "2026-03-10" });
    expect(d.deployment).toMatchObject({ status: "unavailable", date: null, source: null });
    expect(d.deployment.note).toMatch(/Jira does not record deployments/);
  });
  it("marking the version released in Jira does NOT create an actual deployment date, and the planned date is no longer asserted", async () => {
    await prisma.$executeRawUnsafe(`update jira_versions set released = true where jira_version_id = ${VERSION}`);
    const d = (await rel.loadReleaseDetail({ allowed: null }, VERSION, NOW))!;
    expect(d.version).toMatchObject({ released: true, jiraReleaseDate: "2026-03-10", plannedReleaseDate: null });
    expect(d.deployment).toMatchObject({ status: "unavailable", date: null });
  });
  it("the go-live date recorded in the linked report is the only source of an actual deployment date", async () => {
    await prisma.$executeRawUnsafe(`update test_reports set released_on = '2026-03-12' where id = ${reportId}`);
    const d = (await rel.loadReleaseDetail({ allowed: null }, VERSION, NOW))!;
    expect(d.deployment).toEqual({ status: "available", date: "2026-03-12", source: "Test Completion Report", note: expect.stringMatching(/Jira does not record deployments/) });
  });
  it("a restricted viewer is never given a deployment date, even when one is recorded", async () => {
    await prisma.$executeRawUnsafe(`update test_reports set released_on = '2026-03-12' where id = ${reportId}`);
    const d = (await rel.loadReleaseDetail({ allowed: [visible] }, VERSION, NOW))!;
    expect(d.deployment).toMatchObject({ status: "restricted", date: null, source: null });
    expect(JSON.stringify(d)).not.toContain("2026-03-12");
  });
  it("the old combined field no longer exists anywhere in the response", async () => {
    const d = (await rel.loadReleaseDetail({ allowed: null }, VERSION, NOW))!;
    expect(JSON.stringify(d)).not.toMatch(/"releaseDate"|releaseDateMeaning/);
    expect(JSON.stringify(await rel.loadVersionList({ allowed: null }, null))).not.toMatch(/"releaseDate"/);
  });
});

describe("links", () => {
  let actor = 0;
  beforeEach(async () => {
    await seed({ withReport: false });
    // The audit row has a real foreign key to users, as in production.
    await prisma.$executeRawUnsafe(`delete from users where email = 'ran-actor@example.test'`);
    actor = (await prisma.$queryRawUnsafe<{ id: number }[]>(`insert into users (name, email, created_at, updated_at) values ('RAN Actor', 'ran-actor@example.test', now(), now()) returning id`))[0].id;
  });
  afterAll(async () => {
    await prisma.auditLog.deleteMany({ where: { userId: actor } });
    await prisma.$executeRawUnsafe(`delete from users where email = 'ran-actor@example.test'`);
  });
  it("links, replaces and removes a version-to-report mapping, and audits each change", async () => {
    const rid = (await prisma.$queryRawUnsafe<{ id: number }[]>(`insert into test_reports (project_key, release, created_at, updated_at) values ('RAN', 'RAN Release 1', now(), now()) returning id`))[0].id;
    await rel.setVersionReportLink(actor, VERSION, rid);
    expect((await rel.listLinkables()).versions.find((v) => v.versionId === VERSION)?.reportId).toBe(rid);
    await rel.setVersionReportLink(actor, VERSION, rid); // idempotent
    await rel.setVersionReportLink(actor, VERSION, null);
    expect((await rel.listLinkables()).versions.find((v) => v.versionId === VERSION)?.reportId).toBeNull();
    const audits = await prisma.auditLog.findMany({ where: { resourceType: "jira_version", resourceId: String(VERSION) }, select: { action: true } });
    expect(audits.map((a) => a.action).sort()).toEqual(["release.report_linked", "release.report_linked", "release.report_unlinked"]);
    await prisma.auditLog.deleteMany({ where: { resourceType: "jira_version", resourceId: String(VERSION) } });
  });
  it("refuses an unknown version or report without writing", async () => {
    await expect(rel.setVersionReportLink(actor, 999999, null)).rejects.toThrow(/Unknown version/);
    await expect(rel.setVersionReportLink(actor, VERSION, 999999)).rejects.toThrow(/Unknown report/);
    expect(Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from jira_version_report_links where jira_version_id = ${VERSION}`))[0].n)).toBe(0);
  });
  it("deleting a report removes only the link, never the version", async () => {
    const rid = (await prisma.$queryRawUnsafe<{ id: number }[]>(`insert into test_reports (project_key, release, created_at, updated_at) values ('RAN', 'RAN Release 1', now(), now()) returning id`))[0].id;
    await rel.setVersionReportLink(actor, VERSION, rid);
    await prisma.$executeRawUnsafe(`delete from test_reports where id = ${rid}`);
    expect((await rel.listLinkables()).versions.find((v) => v.versionId === VERSION)?.reportId).toBeNull();
    await prisma.auditLog.deleteMany({ where: { resourceType: "jira_version", resourceId: String(VERSION) } });
  });
});
