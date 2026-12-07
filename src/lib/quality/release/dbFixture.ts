// Shared fixture for the Phase 6D real-database tests (release.db.test.ts, rules.db.test.ts). Test-only: never imported by application code.
// Everything it writes is prefixed Q6D and removed by clean(). The scratch database is migrated; the append-only snapshot tables are cleaned with
// their immutability triggers briefly disabled (the production triggers are untouched).
import type { User } from "@prisma/client";
import { clearOrgTypesForTest, setOrgTypesForTest } from "../orgTypesTestkit";
import { prisma } from "@/lib/db";
import type { QualityScope } from "../scope";

export const NOW = new Date("2026-11-06T12:00:00.000Z");
export const V = { P2: 970002, P1: 970001, TARGET: 970003, HIDDEN: 970004, OTHER: 970005 };
export const IDS = Object.values(V).join(", ");
const run = (sql: string) => prisma.$executeRawUnsafe(sql);
const one = async (sql: string) => (await prisma.$queryRawUnsafe<{ id: number }[]>(sql))[0].id;

export type Seed = { vis: number; hid: number; admin: User; manager: User; supervisor: User; granted: User; reportId: number };

export const unrestricted = (): QualityScope => ({ jira: { allowed: null, squads: ["Q6D-A", "Q6D-B"] }, restricted: false, reportsVisible: true });
export const restrictedTo = (vis: number): QualityScope => ({ jira: { allowed: [vis], squads: ["Q6D-A"] }, restricted: true, reportsVisible: false });

export async function clean() {
  await clearOrgTypesForTest();
  for (const t of ["quality_metric_snapshots", "quality_execution_snapshots"]) await run(`ALTER TABLE ${t} DISABLE TRIGGER ${t}_immutable`);
  await run(`delete from quality_metric_snapshots where scope_kind = 'release' and scope_ref in ('${Object.values(V).join("', '")}')`);
  await run(`delete from quality_execution_snapshots where source = 'q6dtest'`);
  for (const t of ["quality_metric_snapshots", "quality_execution_snapshots"]) await run(`ALTER TABLE ${t} ENABLE TRIGGER ${t}_immutable`);
  await run(`delete from risk_events where risk_id in (select id from risk_records where dedupe_key like '%|release|9700%' or scope_name like 'Q6D%')`);
  await run(`delete from risk_records where dedupe_key like '%|release|9700%' or scope_name like 'Q6D%'`);
  await run(`delete from audit_logs where category = 'quality' and (resource_type in ('quality_rules_config', 'quality_metric_snapshot'))`);
  await run(`delete from audit_logs where resource_type = 'risk_record' and after_state like '%Q6D%'`);
  await run(`delete from settings where key = 'quality.rules.config'`);
  await run(`delete from quality_defect_classifications where defect_key like 'Q6D-%'`);
  await run(`delete from quality_release_links where release_version_id in (${IDS})`);
  await run(`delete from quality_evidence_refs where subject_key like 'Q6D-%'`);
  await run(`delete from quality_source_coverage where scope_key = 'global'`);
  await run(`delete from quality_source_mappings`);
  await run(`delete from jira_issue_links where from_key like 'Q6D-%' or to_key like 'Q6D-%'`);
  await run(`delete from jira_version_report_links where jira_version_id in (${IDS})`);
  await run(`delete from test_reports where release like 'Q6D %'`);
  await run(`delete from jira_issue_versions where jira_version_id in (${IDS}) or jira_version_id between 970100 and 970199`);
  await run(`delete from jira_versions where jira_version_id in (${IDS}) or jira_version_id between 970100 and 970199`);
  await run(`delete from jira_issue_history_coverage where jira_issue_id between 97000 and 97099`);
  await run(`delete from jira_issue_identity where issue_key like 'Q6D-%'`);
  await run(`delete from jira_issues where issue_key like 'Q6D-%'`);
  await run(`delete from jira_users where name like 'Q6D %'`);
  await run(`delete from jira_projects where project_key = 'Q6D'`);
  await run(`delete from jira_statuses where name like 'Q6D %'`);
  await run(`delete from jira_issue_types where name like 'Q6D %'`);
  await run(`delete from jira_severities where name like 'Q6D %'`);
  await run(`delete from jira_sync_runs where scope = 'Q6D test'`);
  await run(`delete from users where email like 'q6d-%@test.local'`);
}

type Issue = { key: string; jid: number; type: "story" | "bug" | "exec"; assignee: "vis" | "hid"; done: boolean; severity?: "crit" | "major"; created: string; versions: number[] };

/** A small world: a target release (partly hidden from a restricted viewer), two released predecessors with escapes, and a release only the hidden person works on. */
export async function seed(): Promise<Seed> {
  await clean();
  const vis = await one(`insert into jira_users (name, squad, created_at, updated_at) values ('Q6D Visible', 'Q6D-A', now(), now()) returning id`);
  const hid = await one(`insert into jira_users (name, squad, created_at, updated_at) values ('Q6D Hidden', 'Q6D-B', now(), now()) returning id`);
  const mk = (role: string, extra: string | null = null) => prisma.user.create({ data: { name: `Q6D ${role}`, email: `q6d-${role}-${extra ? "g" : "n"}@test.local`, role, extraPermissions: extra } });
  const [admin, manager, supervisor, granted] = await Promise.all([mk("admin"), mk("manager"), mk("supervisor"), mk("supervisor", JSON.stringify(["quality_manage_risks", "quality_snapshot"]))]);
  const proj = await one(`insert into jira_projects (project_key, name, created_at, updated_at) values ('Q6D', 'Q6D project', now(), now()) returning id`);
  const st = (n: string, c: string) => one(`insert into jira_statuses (name, status_category, created_at, updated_at) values ('${n}', '${c}', now(), now()) returning id`);
  const todo = await st("Q6D To Do", "new"), done = await st("Q6D Done", "done");
  const ty = (n: string) => one(`insert into jira_issue_types (name, created_at, updated_at) values ('${n}', now(), now()) returning id`);
  const types = { story: await ty("Q6D Story"), bug: await ty("Q6D Bug"), exec: await ty("Q6D Exec") };
  const sv = (n: string) => one(`insert into jira_severities (name, created_at, updated_at) values ('${n}', now(), now()) returning id`);
  const sevs = { crit: await sv("Q6D Critical"), major: await sv("Q6D Major") };
  await setOrgTypesForTest({ defect: ["Q6D Bug"], test: ["Q6D Exec"] });
  for (const [k, v] of [["requirement_type", "Q6D Story"], ["test_execution_type", "Q6D Exec"], ["defect_type", "Q6D Bug"], ["link_tests", "Q6D Tests"], ["link_defect_found", "Q6D Defect"], ["severity_critical", "Q6D Critical"]]) await run(`insert into quality_source_mappings (kind, value) values ('${k}', '${v}')`);

  await run(`insert into jira_versions (jira_version_id, project_key, name, released, archived, release_date, last_seen_at) values
    (${V.P2}, 'Q6D', 'Q6D 0.9', true, false, '2026-07-01', '2026-11-06T10:00:00Z'), (${V.P1}, 'Q6D', 'Q6D 1.0', true, false, '2026-08-15', '2026-11-06T10:00:00Z'),
    (${V.TARGET}, 'Q6D', 'Q6D 1.1', false, false, '2026-11-20', '2026-11-06T10:00:00Z'), (${V.HIDDEN}, 'Q6D', 'Q6D Hidden', false, false, '2026-12-01', '2026-11-06T10:00:00Z')`);
  await run(`insert into jira_sync_runs (mode, scope, status, started_at, finished_at, created_at) values ('incremental', 'Q6D test', 'success', '2026-11-06T08:55:00Z', '2026-11-06T09:00:00Z', now())`);

  const issues: Issue[] = [
    { key: "Q6D-1", jid: 97001, type: "story", assignee: "vis", done: true, created: "2026-10-01", versions: [V.TARGET] },
    { key: "Q6D-2", jid: 97002, type: "story", assignee: "vis", done: true, created: "2026-10-01", versions: [V.TARGET] },
    { key: "Q6D-3", jid: 97003, type: "story", assignee: "hid", done: true, created: "2026-10-01", versions: [V.TARGET] },
    { key: "Q6D-4", jid: 97004, type: "bug", assignee: "vis", done: true, severity: "major", created: "2026-10-20", versions: [V.TARGET] },
    { key: "Q6D-5", jid: 97005, type: "bug", assignee: "vis", done: true, severity: "major", created: "2026-10-22", versions: [V.TARGET] },
    { key: "Q6D-6", jid: 97006, type: "bug", assignee: "hid", done: true, severity: "major", created: "2026-10-23", versions: [V.TARGET] },
    { key: "Q6D-E1", jid: 97011, type: "exec", assignee: "vis", done: true, created: "2026-10-05", versions: [] },
    { key: "Q6D-E2", jid: 97012, type: "exec", assignee: "hid", done: true, created: "2026-10-05", versions: [] },
    { key: "Q6D-11", jid: 97021, type: "story", assignee: "vis", done: true, created: "2026-08-01", versions: [V.P1] },
    { key: "Q6D-12", jid: 97022, type: "story", assignee: "vis", done: true, created: "2026-06-20", versions: [V.P2] },
    { key: "Q6D-21", jid: 97031, type: "bug", assignee: "vis", done: true, severity: "major", created: "2026-07-05", versions: [V.P2] },
    { key: "Q6D-22", jid: 97032, type: "bug", assignee: "vis", done: true, severity: "major", created: "2026-08-20", versions: [V.P1] },
    { key: "Q6D-23", jid: 97033, type: "bug", assignee: "vis", done: true, severity: "major", created: "2026-08-21", versions: [V.P1] },
    { key: "Q6D-31", jid: 97041, type: "story", assignee: "hid", done: true, created: "2026-10-01", versions: [V.HIDDEN] },
  ];
  for (const i of issues) {
    await run(`insert into jira_issues (issue_key, summary, created_date, assignee_id, status_id, issue_type_id, project_id, severity_id, created_at, updated_at)
      values ('${i.key}', 'issue ${i.key}', '${i.created}T10:00:00Z', ${i.assignee === "vis" ? vis : hid}, ${i.done ? done : todo}, ${types[i.type]}, ${proj}, ${i.severity ? sevs[i.severity] : "null"}, now(), now())`);
    await run(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (${i.jid}, '${i.key}', 'Q6D')`);
    await run(`insert into jira_issue_history_coverage (jira_issue_id, status, histories_total, histories_fetched, source) values (${i.jid}, 'complete', 2, 2, 'changelog_endpoint')`);
    if (i.done) await run(`insert into jira_issue_field_events (jira_issue_id, history_id, item_index, field_key, from_value, to_value, event_at, source) values (${i.jid}, ${i.jid * 10}, 0, 'status', 'Q6D To Do', 'Q6D Done', '2026-10-25T00:00:00Z', 'changelog_endpoint'), (${i.jid}, ${i.jid * 10}, 1, 'resolution', null, 'Done', '2026-10-25T00:00:00Z', 'changelog_endpoint')`);
    for (const v of i.versions) await run(`insert into jira_issue_versions (jira_issue_id, jira_version_id, is_current, first_seen_at) values (${i.jid}, ${v}, true, '2026-10-01T00:00:00Z')`);
  }
  // defects are associated with their release through release links (fix_version evidence also needs the current fix-version row, which exists above)
  for (const [k, v] of [["Q6D-4", V.TARGET], ["Q6D-5", V.TARGET], ["Q6D-6", V.TARGET], ["Q6D-21", V.P2], ["Q6D-22", V.P1], ["Q6D-23", V.P1]] as const) {
    await run(`insert into quality_release_links (release_version_id, ref_kind, ref_key, evidence) values (${v}, 'defect', '${k}', 'fix_version')`);
  }
  // classification: Q6D-4 known and accepted, the escapes of the two earlier releases (0.9: 1, 1.0: 2); Q6D-5 and Q6D-6 stay unclassified
  const cls = (key: string, stage: string, impact: string, rel: number | null) => run(`insert into quality_defect_classifications (defect_key, stage, production_impact, release_version_id, basis, decided_by_user_id) values ('${key}', '${stage}', '${impact}', ${rel ?? "null"}, 'recorded by the release manager for the test', ${admin.id})`);
  await cls("Q6D-4", "known_accepted", "none", V.TARGET);
  await cls("Q6D-21", "production_escape", "confirmed", V.P2);
  await cls("Q6D-22", "production_escape", "confirmed", V.P1);
  await cls("Q6D-23", "production_escape", "confirmed", V.P1);

  // requirement evidence: Q6D-1 executed (visible execution), Q6D-2 planned only, Q6D-3 (hidden requirement) executed through a hidden execution
  const ref = (subject: string, source: string, state: string) => run(`insert into quality_evidence_refs (subject_key, source_key, evidence_kind, link_type, state, executed_at) values ('${subject}', '${source}', 'test_execution', 'Q6D Tests', '${state}', ${state === "executed" ? "'2026-11-01T00:00:00Z'" : "null"})`);
  await ref("Q6D-1", "Q6D-E1", "executed"); await ref("Q6D-2", "Q6D-E1", "planned"); await ref("Q6D-2", "Q6D-E2", "executed"); await ref("Q6D-3", "Q6D-E2", "executed");
  for (const ds of ["jira_links", "test_executions"]) await run(`insert into quality_source_coverage (scope_key, dataset, status, last_success_at, item_count) values ('global', '${ds}', 'complete', '2026-11-06T06:00:00Z', 10)`);

  const reportId = await one(`insert into test_reports (project_key, release, report, test_types, created_at, updated_at) values ('Q6D', 'Q6D Release 1.1', '{"overallStatus":"Pass","signoffs":[{"name":"Hidden Approver","role":"QA Lead","decision":"Approved","date":"2026-11-03"}],"exitCriteria":[{"criterion":"All P1 pass","target":"100%","actual":"100%","result":"Met"}]}'::jsonb, '[{"name":"Regression","status":"Completed"}]'::jsonb, now(), now()) returning id`);
  await run(`insert into jira_version_report_links (jira_version_id, test_report_id) values (${V.TARGET}, ${reportId})`);
  const snap = (type: string, day: string, planned: number, executed: number | null, passed: number | null, failed: number | null, blocked: number | null, skipped: number | null) =>
    run(`insert into quality_execution_snapshots (scope_kind, scope_ref, test_type, taken_at, planned, executed, passed, failed, blocked, skipped, evidence, source) values ('test_report', '${reportId}', '${type}', '${day}', ${planned}, ${executed ?? "null"}, ${passed ?? "null"}, ${failed ?? "null"}, ${blocked ?? "null"}, ${skipped ?? "null"}, 'reported', 'q6dtest')`);
  await snap("", "2026-11-02", 20, 16, null, null, 2, 1);
  await snap("regression", "2026-10-02", 10, 6, 5, 1, 2, 1);
  return { vis, hid, admin, manager, supervisor, granted, reportId };
}
