import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { clearOrgTypesForTest, setNoOrgDefectTypesForTest, setOrgTypesForTest } from "../orgTypesTestkit";

// Phase 6A-2 evidence materialisation against a real, migrated PostgreSQL. Throwaway database only. No network: everything derives from local tables.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the quality ingestion database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const { setSetting, invalidateSettingsSnapshot } = await import("@/lib/settings");
const runs = await import("./runs");
const { createMapping, deleteMapping, MappingError } = await import("../sources/mappingsStore");
const { loadSeen, loadSources, SEEN_LIMIT } = await import("../sources/load");
const { EMPTY_REPORT } = await import("@/lib/performance/testReportSections");

const n = async (t: string) => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from ${t}`))[0].n);
const LONG = "L".repeat(90); // a mapped link type longer than quality_evidence_refs.link_type (varchar 80): that one row fails
let userId = 0, seq = 0;

async function clean() {
  for (const t of ["quality_sync_runs", "quality_evidence_refs", "quality_release_links", "quality_source_coverage", "quality_source_mappings", "quality_defect_classifications"]) await prisma.$executeRawUnsafe(`delete from ${t}`);
  await prisma.$executeRawUnsafe(`truncate quality_execution_snapshots`); // TRUNCATE does not fire the append-only row trigger
  await prisma.$executeRawUnsafe(`delete from audit_logs where category = 'quality'`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_links where from_key like 'QZ-%' or to_key like 'QZ-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key like 'QZ-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'QZ-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_versions where project_key = 'QZ'`);
  await prisma.$executeRawUnsafe(`delete from test_reports where project_key = 'QZ'`);
  await prisma.$executeRawUnsafe(`delete from settings where key = 'quality.ingestion_enabled'`);
  invalidateSettingsSnapshot();
  await clearOrgTypesForTest();
}

const MAPS: [string, string][] = [["link_tests", "Test"], ["test_execution_type", "Test Execution"], ["test_type", "Test Case"], ["defect_type", "Defect Task"]];
const mapAll = async (extra: [string, string][] = []) => { await setOrgTypesForTest({ test: ["Test Case"] }); for (const [kind, value] of [...MAPS, ...extra]) await prisma.qualitySourceMapping.create({ data: { kind, value } }); };

async function world() {
  const type = async (name: string) => (await prisma.jiraIssueType.upsert({ where: { name }, create: { name }, update: {} })).id;
  const status = async (name: string, statusCategory: string) => (await prisma.jiraStatus.upsert({ where: { name }, create: { name, statusCategory }, update: { statusCategory } })).id;
  const [story, te, tc, defect] = [await type("Story"), await type("Test Execution"), await type("Test Case"), await type("Defect Task")];
  const [done, todo] = [await status("Done", "done"), await status("To Do", "new")];
  const issues: [string, number, number, Date | null][] = [
    ["QZ-1", story, todo, null], ["QZ-2", story, todo, null],
    ["QZ-10", te, done, new Date("2026-03-01T10:00:00Z")], ["QZ-11", te, todo, null], ["QZ-12", te, done, new Date("2026-03-02T10:00:00Z")],
    ["QZ-13", tc, todo, null], ["QZ-20", defect, todo, null],
  ];
  let i = 0;
  for (const [issueKey, issueTypeId, statusId, resolutionDate] of issues) {
    await prisma.jiraIssue.create({ data: { issueKey, issueTypeId, statusId, resolutionDate } });
    await prisma.jiraIssueIdentity.create({ data: { jiraIssueId: BigInt(880000000 + seq * 100 + i++), issueKey, projectKey: "QZ" } });
  }
  const id = async (k: string) => (await prisma.jiraIssueIdentity.findFirstOrThrow({ where: { issueKey: k } })).jiraIssueId;
  const resolution = async (k: string, to: string, h: number) => prisma.jiraIssueFieldEvent.create({ data: { jiraIssueId: await id(k), historyId: BigInt(h), itemIndex: 0, fieldKey: "resolution", toValue: to, eventAt: new Date("2026-03-01T10:00:00Z"), source: "changelog_endpoint" } });
  await resolution("QZ-10", "Done", 1);
  await resolution("QZ-12", "Won't Do", 2);
  const link = (fromKey: string, toKey: string, linkType = "Test") => prisma.jiraIssueLink.create({ data: { fromKey, toKey, linkType, outwardLabel: "tests", inwardLabel: "is tested by", syncedAt: new Date() } });
  await link("QZ-10", "QZ-1"); await link("QZ-11", "QZ-2"); await link("QZ-12", "QZ-1");
  await link("QZ-10", "QZ-11"); // both endpoints are executions: skipped
  await link("QZ-13", "QZ-1"); // a test case
  await link("QZ-77", "QZ-1"); // QZ-77 is not in jira_issues: skipped
  await link("QZ-10", "QZ-2", "Blocks"); // not a mapped link type: never read
  await prisma.jiraVersion.create({ data: { jiraVersionId: 910001 + seq, projectKey: "QZ", name: "R1" } });
  await prisma.jiraIssueVersion.create({ data: { jiraIssueId: await id("QZ-20"), jiraVersionId: 910001 + seq, isCurrent: true } });
  await prisma.jiraIssueVersion.create({ data: { jiraIssueId: await id("QZ-10"), jiraVersionId: 910001 + seq, isCurrent: true } });
  await prisma.jiraIssueVersion.create({ data: { jiraIssueId: await id("QZ-11"), jiraVersionId: 910001 + seq, isCurrent: false } }); // left the version: not current
  return { id };
}

beforeEach(async () => {
  await clean();
  seq++;
  userId = (await prisma.user.upsert({ where: { email: "q6a-admin@example.test" }, create: { name: "Q6A Admin", email: "q6a-admin@example.test", role: "admin" }, update: {} })).id;
  await setSetting("quality.ingestion_enabled", true);
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

const go = (dataset: "evidence_refs" | "execution_snapshots", over: Partial<Parameters<typeof runs.startRun>[0]> = {}, deps: Record<string, unknown> = {}) =>
  runs.startRun({ dataset, mode: "execute", userId: null, ...over }, { awaitCompletion: true, ...deps });
const refs = () => prisma.$queryRawUnsafe<{ source_key: string; subject_key: string; evidence_kind: string; state: string; executed_at: Date | null; first_seen_at: Date; last_seen_at: Date; last_run_id: number | null }[]>(`select * from quality_evidence_refs order by source_key, subject_key, evidence_kind`);
const cov = (scope: string, ds: string) => prisma.qualitySourceCoverage.findUnique({ where: { scopeKey_dataset: { scopeKey: scope, dataset: ds } } });
const run = async (id: number) => (await runs.listRuns(50)).find((r) => r.id === id)!;

describe("evidence_refs materialisation", () => {
  it("derives refs, states, executed_at, release links and coverage deterministically", async () => {
    await world(); await mapAll();
    const r = await go("evidence_refs");
    expect(r.status).toBe("completed");
    const rows = await refs();
    expect(rows.map((x) => `${x.source_key}>${x.subject_key}:${x.evidence_kind}:${x.state}`)).toEqual([
      "QZ-10>QZ-1:test_execution:executed", "QZ-11>QZ-2:test_execution:planned", "QZ-12>QZ-1:test_execution:cancelled", "QZ-13>QZ-1:test_case:unknown",
    ]);
    expect(rows[0].executed_at?.toISOString()).toBe("2026-03-01T10:00:00.000Z");
    expect(rows[2].executed_at).toBeNull(); // cancelled is not executed
    const c = (await run(r.id)).counters!;
    expect(c).toMatchObject({ examined: 8, refsNew: 4, skippedBothTest: 1, skippedMissingIssue: 1, releaseLinksNew: 2, itemErrors: 0 });
    const links = await prisma.qualityReleaseLink.findMany({ orderBy: { refKey: "asc" } });
    expect(links.map((l) => `${l.refKind}:${l.refKey}:${l.evidence}`)).toEqual(["test_execution:QZ-10:fix_version", "defect:QZ-20:fix_version"].sort((a, b) => a.split(":")[1].localeCompare(b.split(":")[1])));
    // coverage
    expect((await cov("global", "jira_links"))?.status).toBe("complete");
    expect((await cov("global", "test_executions"))).toMatchObject({ status: "complete", itemCount: 3 });
    expect((await cov("global", "defects"))).toMatchObject({ status: "complete", itemCount: 1 });
    expect((await cov("project:QZ", "defects"))?.status).toBe("complete");
    expect((await cov("project:QZ", "jira_links"))?.itemCount).toBe(4);
    expect((await cov("global", "history"))).toMatchObject({ status: "partial" }); // the defect has no captured history
    expect(await cov("global", "test_results")).toMatchObject({ status: "unavailable", note: "No source supplies per-test pass/fail results." });
  });

  it("a replay is idempotent: same rows and key fields; only last_seen_at / last_run_id move", async () => {
    await world(); await mapAll();
    const a = await go("evidence_refs");
    const before = await refs();
    const linksBefore = await n("quality_release_links");
    const b = await go("evidence_refs");
    const after = await refs();
    const key = (x: (typeof before)[number]) => ({ ...x, last_run_id: 0, last_seen_at: 0 });
    expect(after.map(key)).toEqual(before.map(key));
    expect(after.every((x, i) => x.last_seen_at >= before[i].last_seen_at)).toBe(true);
    expect(after.every((x) => x.last_run_id === b.id)).toBe(true);
    expect(before.every((x) => x.last_run_id === a.id)).toBe(true);
    expect(await n("quality_release_links")).toBe(linksBefore);
    expect((await run(b.id)).counters).toMatchObject({ refsNew: 0, refsSeen: 4, releaseLinksNew: 0, releaseLinksSeen: 2 });
  });

  it("executed_at is never cleared or moved when Jira later reopens or re-resolves the execution", async () => {
    await world(); await mapAll();
    await go("evidence_refs");
    const first = (await refs())[0].executed_at!.toISOString();
    const todo = await prisma.jiraStatus.findUniqueOrThrow({ where: { name: "To Do" } });
    await prisma.jiraIssue.update({ where: { issueKey: "QZ-10" }, data: { statusId: todo.id, resolutionDate: null } }); // reopened
    await go("evidence_refs");
    let row = (await refs())[0];
    expect(row.state).toBe("planned");
    expect(row.executed_at?.toISOString()).toBe(first);
    const done = await prisma.jiraStatus.findUniqueOrThrow({ where: { name: "Done" } });
    await prisma.jiraIssue.update({ where: { issueKey: "QZ-10" }, data: { statusId: done.id, resolutionDate: new Date("2026-02-01T00:00:00Z") } }); // re-resolved EARLIER
    await go("evidence_refs");
    row = (await refs())[0];
    expect(row.state).toBe("executed");
    expect(row.executed_at?.toISOString()).toBe(first);
  });

  it("with no mapping nothing is written and the coverage is unavailable with the reason", async () => {
    await world();
    await setNoOrgDefectTypesForTest(); // an organisation with no defect types configured, so no defect type is defined anywhere
    const r = await go("evidence_refs");
    expect(r.status).toBe("failed");
    expect(r.unavailable).toMatch(/test execution type and link type/);
    expect(await n("quality_evidence_refs")).toBe(0);
    expect(await n("quality_release_links")).toBe(0);
    expect(await cov("global", "jira_links")).toMatchObject({ status: "unavailable" });
    expect((await cov("global", "test_executions"))?.note).toMatch(/test execution type/);
    expect((await cov("global", "defects"))?.note).toMatch(/defect/i);
    expect(await cov("global", "test_results")).toMatchObject({ status: "unavailable" });
    const d = await go("evidence_refs", { mode: "dry_run" });
    expect(d.status).toBe("dry_run_done");
    expect(d.unavailable).toBeTruthy();
  });

  it("a defect-only mapping still derives release links but marks link coverage unavailable", async () => {
    await world();
    await prisma.qualitySourceMapping.create({ data: { kind: "defect_type", value: "Defect Task" } });
    const r = await go("evidence_refs");
    expect(r.status).toBe("completed");
    expect(await n("quality_evidence_refs")).toBe(0);
    expect(await n("quality_release_links")).toBe(1);
    expect((await cov("global", "jira_links"))?.status).toBe("unavailable");
    expect((await cov("global", "defects"))?.status).toBe("complete");
  });

  it("one bad row increments the error counter and the run continues; coverage is partial", async () => {
    await world(); await mapAll([["link_tests", LONG]]);
    await prisma.jiraIssueLink.create({ data: { fromKey: "QZ-11", toKey: "QZ-1", linkType: LONG, outwardLabel: "x", inwardLabel: "y", syncedAt: new Date() } });
    const r = await go("evidence_refs");
    expect(r.status).toBe("completed");
    const c = (await run(r.id)).counters!;
    expect(c.itemErrors).toBe(1);
    expect(c.refsNew).toBe(4);
    expect(c.notes[0]).toMatch(/link \d+/);
    expect(await n("quality_evidence_refs")).toBe(4);
    expect(await cov("global", "jira_links")).toMatchObject({ status: "partial" });
  });

  it("dry run counts what would be written and writes only the run row", async () => {
    await world(); await mapAll();
    const d = await go("evidence_refs", { mode: "dry_run" });
    expect(d.status).toBe("dry_run_done");
    expect(d.counters).toMatchObject({ refsNew: 4, releaseLinksNew: 2, skippedBothTest: 1 });
    expect(await n("quality_evidence_refs")).toBe(0);
    expect(await n("quality_release_links")).toBe(0);
    expect(await n("quality_source_coverage")).toBe(0);
    expect(await n("quality_sync_runs")).toBe(1);
    expect((await prisma.auditLog.findMany({ where: { category: "quality" } })).map((a) => a.action)).toEqual(["quality.ingest.dry_run"]);
    await go("evidence_refs");
    expect((await go("evidence_refs", { mode: "dry_run" })).counters).toMatchObject({ refsNew: 0, refsSeen: 4 });
  });
});

describe("runner control", () => {
  it("enforces one running run per dataset with a friendly 409, but not across datasets", async () => {
    await world(); await mapAll();
    await prisma.$executeRawUnsafe(`insert into quality_sync_runs (dataset, mode, status, row_budget, checkpoint, counters) values ('evidence_refs', 'execute', 'running', 100, '{"owner":"other"}'::jsonb, '{}'::jsonb)`);
    await expect(runs.startRun({ dataset: "evidence_refs", mode: "execute", userId: null })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already running/) });
    expect((await go("execution_snapshots")).status).toBe("completed");
  });

  it("pauses at the row budget with a checkpoint and a resume finishes with the same result as an unbudgeted run", async () => {
    await world(); await mapAll();
    const p = await go("evidence_refs", { rowBudget: 3 }, { batchSize: 1 });
    expect(p.status).toBe("paused");
    const paused = await run(p.id);
    expect(paused.pauseReason).toBe("row_budget");
    expect(paused.counters!.examined).toBe(3);
    expect(await cov("global", "jira_links")).toMatchObject({ status: "partial" });
    const res = await runs.resumeRun(null, p.id, { rowBudget: 100 }, { awaitCompletion: true });
    expect(res.ok).toBe(true);
    const done = await run(p.id);
    expect(done.status).toBe("completed");
    expect(done.counters).toMatchObject({ examined: 8, refsNew: 4, releaseLinksNew: 2 });
    expect(await n("quality_evidence_refs")).toBe(4);
    expect(await cov("global", "jira_links")).toMatchObject({ status: "complete" });
  });

  it("a paused run never downgrades an existing complete coverage row", async () => {
    await world(); await mapAll();
    await go("evidence_refs");
    const p = await go("evidence_refs", { rowBudget: 1 }, { batchSize: 1 });
    expect(p.status).toBe("paused");
    expect(await cov("global", "jira_links")).toMatchObject({ status: "complete" });
  });

  it("pause and stop take effect before the next batch; stop is final", async () => {
    await world(); await mapAll();
    let id = 0;
    const r1 = await runs.startRun({ dataset: "evidence_refs", mode: "execute", userId: null }, { awaitCompletion: true, batchSize: 1, beforeBatch: async () => { if (!id) id = (await prisma.qualitySyncRun.findFirstOrThrow({ orderBy: { id: "desc" } })).id; await runs.requestStop(null, id, "pause"); } });
    expect(r1.status).toBe("paused");
    expect((await run(r1.id)).pauseReason).toBe("requested");
    const stopped = await runs.resumeRun(null, r1.id, {}, { awaitCompletion: true, batchSize: 1, beforeBatch: async () => { await runs.requestStop(null, r1.id, "stop"); } });
    expect(stopped.ok).toBe(true);
    const s = await run(r1.id);
    expect(s).toMatchObject({ status: "failed", pauseReason: "stopped", lastError: "Stopped by an administrator." });
    expect(await runs.resumeRun(null, r1.id, {}, { awaitCompletion: true })).toMatchObject({ ok: false });
  });

  it("a paused run can be stopped for good", async () => {
    await world(); await mapAll();
    const p = await go("evidence_refs", { rowBudget: 1 }, { batchSize: 1 });
    expect(await runs.requestStop(null, p.id, "stop")).toBe(true);
    expect((await run(p.id)).status).toBe("failed");
    expect((await runs.resumeRun(null, p.id)).ok).toBe(false);
  });

  it("only paused or stale-heartbeat runs resume; the owner token stops a revived dead worker from writing", async () => {
    await world(); await mapAll();
    const mk = async (hb: string) => (await prisma.$queryRawUnsafe<{ id: number }[]>(`insert into quality_sync_runs (dataset, mode, status, row_budget, checkpoint, counters, heartbeat_at) values ('evidence_refs', 'execute', 'running', 100, '{"owner":"dead","phase":"links","cursor":null}'::jsonb, '{}'::jsonb, ${hb}) returning id`))[0].id;
    const fresh = await mk("now()");
    expect((await runs.resumeRun(null, fresh)).ok).toBe(false); // heartbeat is fresh
    await prisma.$executeRawUnsafe(`delete from quality_sync_runs`);
    const stale = await mk("now() - interval '10 minutes'");
    // the new owner takes over; the dead owner's token then writes nothing, whatever it does
    const resumed = await runs.resumeRun(null, stale, {}, { awaitCompletion: true });
    expect(resumed.ok).toBe(true);
    const rowsAfter = await n("quality_evidence_refs");
    expect(rowsAfter).toBe(4);
    await prisma.$executeRawUnsafe(`delete from quality_evidence_refs`);
    await runs.work(stale, "dead", { awaitCompletion: true });
    expect(await n("quality_evidence_refs")).toBe(0);
    expect((await runs.resumeRun(null, stale)).ok).toBe(false); // completed runs do not resume
    // and a worker that lost the run midway stops at its next batch
    const second = await mk("now() - interval '10 minutes'");
    await prisma.$executeRawUnsafe(`update quality_sync_runs set checkpoint = '{"owner":"new","phase":"links","cursor":null}'::jsonb, status='paused' where id = ${second}`);
    await runs.work(second, "dead", { awaitCompletion: true });
    expect(await n("quality_evidence_refs")).toBe(0);
  });

  it("refuses to start or resume while the ingestion switch is off", async () => {
    await world(); await mapAll();
    const p = await go("evidence_refs", { rowBudget: 1 }, { batchSize: 1 });
    await setSetting("quality.ingestion_enabled", false);
    const before = await n("quality_sync_runs");
    await expect(runs.startRun({ dataset: "evidence_refs", mode: "execute", userId: null })).rejects.toMatchObject({ status: 404 });
    await expect(runs.startRun({ dataset: "evidence_refs", mode: "dry_run", userId: null })).rejects.toMatchObject({ status: 404 });
    await expect(runs.resumeRun(null, p.id)).rejects.toMatchObject({ status: 404 });
    expect(await n("quality_sync_runs")).toBe(before);
  });

  it("validates dataset, mode and budget", async () => {
    await expect(runs.startRun({ dataset: "nope", mode: "execute", userId: null })).rejects.toMatchObject({ status: 422 });
    await expect(runs.startRun({ dataset: "evidence_refs", mode: "x", userId: null })).rejects.toMatchObject({ status: 422 });
    await expect(runs.startRun({ dataset: "evidence_refs", mode: "execute", rowBudget: 200001, userId: null })).rejects.toMatchObject({ status: 422 });
    await expect(runs.startRun({ dataset: "evidence_refs", mode: "execute", rowBudget: 0, userId: null })).rejects.toMatchObject({ status: 422 });
    expect(runs.validateStart({ dataset: "evidence_refs", mode: "execute", userId: null }).budget).toBe(20000);
  });

  it("writes started and finished audit rows in category quality, with no secrets", async () => {
    await world(); await mapAll();
    const r = await go("evidence_refs", {}, {});
    const rows = await prisma.auditLog.findMany({ where: { category: "quality" }, orderBy: { id: "asc" } });
    expect(rows.map((a) => a.action)).toEqual(["quality.ingest.started", "quality.ingest.finished"]);
    expect(rows.every((a) => a.resourceType === "quality_sync_run" && a.resourceId === String(r.id))).toBe(true);
    const all = rows.map((a) => a.details ?? "").join(" ");
    expect(all).not.toMatch(/token|secret|password|authorization|bearer/i);
    expect(JSON.parse(rows[1].details!)).toMatchObject({ status: "completed", dataset: "evidence_refs" });
  });
});

describe("execution_snapshots from test reports", () => {
  const report = (points: { date: string; planned: number; run: number }[], release = "r1") =>
    prisma.testReport.create({ data: { projectKey: "QZ", release, report: { ...EMPTY_REPORT, progress: { note: "", points } } as never } });

  it("one append-only row per progress point; inconsistent points are skipped and counted; a replay inserts nothing", async () => {
    const a = await report([{ date: "2026-01-05", planned: 10, run: 4 }, { date: "2026-01-06", planned: 10, run: 12 }, { date: "2026-01-07", planned: 10, run: 10 }]);
    await report([], "r2"); // no progress points
    const r = await go("execution_snapshots");
    expect(r.status).toBe("completed");
    const c = (await run(r.id)).counters!;
    expect(c).toMatchObject({ reports: 2, reportsWithPoints: 1, points: 3, snapshotsNew: 2, inconsistentPoints: 1 });
    const rows = await prisma.qualityExecutionSnapshot.findMany({ orderBy: { takenAt: "asc" } });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ scopeKind: "test_report", scopeRef: String(a.id), testType: "", planned: 10, executed: 4, passed: null, failed: null, blocked: null, skipped: null, evidence: "reported", source: "test_report" });
    expect(rows[0].takenAt.toISOString().slice(0, 10)).toBe("2026-01-05");
    expect(await cov("global", "test_reports")).toMatchObject({ status: "partial", itemCount: 1 });
    const again = await go("execution_snapshots");
    expect((await run(again.id)).counters).toMatchObject({ snapshotsNew: 0, snapshotsSeen: 2 });
    expect(await n("quality_execution_snapshots")).toBe(2);
    await expect(prisma.$executeRawUnsafe(`update quality_execution_snapshots set executed = 1`)).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe(`delete from quality_execution_snapshots`)).rejects.toThrow(/append-only/);
  });

  it("complete when every point maps; unavailable when no report has progress points", async () => {
    expect((await go("execution_snapshots")).status).toBe("completed");
    expect(await cov("global", "test_reports")).toMatchObject({ status: "unavailable" });
    await report([{ date: "2026-01-05", planned: 10, run: 4 }]);
    await go("execution_snapshots");
    expect(await cov("global", "test_reports")).toMatchObject({ status: "complete", itemCount: 1 });
    expect(await cov("global", "test_results")).toMatchObject({ status: "unavailable" });
  });

  it("dry run counts snapshots and stores none", async () => {
    await report([{ date: "2026-01-05", planned: 10, run: 4 }]);
    const d = await go("execution_snapshots", { mode: "dry_run" });
    expect(d.counters).toMatchObject({ snapshotsNew: 1 });
    expect(await n("quality_execution_snapshots")).toBe(0);
  });
});

describe("mappings and seen names", () => {
  it("creates and deletes a mapping with an audit row in the same transaction; evidence rows survive a delete", async () => {
    const m = await createMapping(userId, "severity_critical", " Critical ");
    expect(m.value).toBe("Critical");
    await expect(createMapping(userId, "severity_critical", "critical")).rejects.toMatchObject({ status: 409 });
    await expect(createMapping(userId, "nope", "x")).rejects.toBeInstanceOf(MappingError);
    await expect(createMapping(userId, "link_tests", "a<b")).rejects.toMatchObject({ status: 422 });
    await world(); await mapAll();
    await go("evidence_refs");
    expect(await n("quality_evidence_refs")).toBe(4);
    await deleteMapping(userId, "link_tests", "TEST");
    expect(await n("quality_evidence_refs")).toBe(4);
    await expect(deleteMapping(userId, "link_tests", "Test")).rejects.toMatchObject({ status: 404 });
    const rows = await prisma.auditLog.findMany({ where: { action: { startsWith: "quality.mapping." } }, orderBy: { id: "asc" } });
    expect(rows.map((a) => a.action)).toEqual(["quality.mapping.created", "quality.mapping.deleted"]);
    expect(rows[0]).toMatchObject({ category: "quality", userId, beforeState: null });
    expect(JSON.parse(rows[0].afterState!)).toEqual({ kind: "severity_critical", value: "Critical" });
    expect(JSON.parse(rows[1].beforeState!)).toEqual({ kind: "link_tests", value: "Test" });
    expect(rows[1].afterState).toBeNull();
    // deleting the only link mapping means a new run reports the gap instead of reading anything
    const r = await go("evidence_refs");
    expect(r.status).toBe("completed"); // versions phase still runs (defect/execution types are mapped)
    expect((await cov("global", "jira_links"))?.status).toBe("unavailable");
  });

  it("unrestricted viewers see the names in use with counts; a restricted viewer gets empty lists", async () => {
    await world();
    await prisma.jiraIssue.update({ where: { issueKey: "QZ-1" }, data: { labels: "prod-impact, regression" } });
    await prisma.jiraIssue.update({ where: { issueKey: "QZ-2" }, data: { labels: "regression" } });
    const scope = (restricted: boolean) => ({ jira: { allowed: restricted ? [1] : null }, restricted, reportsVisible: !restricted }) as never;
    const seen = await loadSeen(scope(false));
    expect(seen.issueTypes.find((t) => t.name === "Test Execution")?.count).toBe(3);
    expect(seen.linkTypes.find((t) => t.name === "Test")).toMatchObject({ outward: "tests", count: 6 });
    expect(seen.labels.slice(0, 2)).toEqual([{ name: "regression", count: 2 }, { name: "prod-impact", count: 1 }]);
    expect(seen.labels.length).toBeLessThanOrEqual(SEEN_LIMIT);
    expect(await loadSeen(scope(true))).toEqual({ issueTypes: [], linkTypes: [], severities: [], labels: [], truncated: false });
    const payload = await loadSources({ role: "admin", extraPermissions: null } as never, scope(true));
    expect(payload.seen.issueTypes).toEqual([]);
    expect(payload.seenRestricted).toBe(true);
    expect(payload.coverage.every((c) => c.itemCount === null)).toBe(true);
    // a project row names a project: a restricted viewer must not learn it exists; an unrestricted viewer sees it
    await prisma.qualitySourceCoverage.upsert({ where: { scopeKey_dataset: { scopeKey: "project:HIDDEN", dataset: "defects" } }, create: { scopeKey: "project:HIDDEN", dataset: "defects", status: "complete" }, update: {} });
    const restrictedWithProject = await loadSources({ role: "admin", extraPermissions: null } as never, scope(true));
    expect(restrictedWithProject.coverage.every((c) => c.scopeKey === "global")).toBe(true);
    expect(JSON.stringify(restrictedWithProject)).not.toContain("HIDDEN");
    expect((await loadSources({ role: "admin", extraPermissions: null } as never, scope(false))).coverage.some((c) => c.scopeKey === "project:HIDDEN")).toBe(true);
    await prisma.qualitySourceCoverage.deleteMany({ where: { scopeKey: "project:HIDDEN" } });
    expect(payload.capabilities.find((c) => c.dataset === "test_results")?.status).toBe("unavailable");
    expect(payload.capabilities.find((c) => c.dataset === "test_reports")?.status).toBe("unavailable"); // reports are for unrestricted viewers
    expect(payload.gaps.tests).toBeTruthy();
  });

  it("the payload carries coverage with staleness for every dataset (Unknown when never materialised) and the switch state", async () => {
    await world(); await mapAll();
    await go("evidence_refs");
    const p = await loadSources({ role: "admin", extraPermissions: null } as never, { jira: { allowed: null }, restricted: false, reportsVisible: true } as never);
    const global = p.coverage.filter((c) => c.scopeKey === "global");
    expect(global.map((c) => c.dataset).sort()).toEqual(["defects", "history", "jira_links", "test_executions", "test_reports", "test_results"]);
    expect(global.find((c) => c.dataset === "test_reports")?.status).toBe("none");
    expect(global.find((c) => c.dataset === "jira_links")?.staleHours).toBe(0);
    expect(p.ingestion).toEqual({ enabled: true, canIngest: true });
    expect(p.runs).toHaveLength(1);
    expect(p.capabilities.find((c) => c.dataset === "test_reports")?.status).toBe("no_data");
    expect(p.mappings.link_tests).toEqual(["Test"]);
  });
});
