import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Release quality against a real, migrated PostgreSQL: the extended readiness (six unchanged Phase 3 factors plus quality factors), the visibility
// boundary, append-only readiness snapshots and the release comparison. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the release quality database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { clean, seed, NOW, V, unrestricted, restrictedTo } = await import("./dbFixture");
const load = await import("./load");
const { loadReleaseDetail } = await import("@/lib/performance/releaseAnalytics/load");
const { assessReadiness } = await import("@/lib/performance/releaseAnalytics/readiness");
const snaps = await import("./snapshots");
const { buildReleasePayload } = await import("./view");
const { trendOf } = await import("./comparison");
type Seed = Awaited<ReturnType<typeof seed>>;
let s: Seed;
const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as { status?: number }).status ?? 500; } };
const factor = (v: NonNullable<Awaited<ReturnType<typeof load.loadReleaseQuality>>>, id: string) => v.readiness.factors.find((f) => f.id === id)!;
const run = (sql: string) => prisma.$executeRawUnsafe(sql);

beforeAll(async () => { s = await seed(); });
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe("the extended readiness for an unrestricted viewer", () => {
  it("keeps the six Phase 3 factors exactly as Phase 3 computes them and appends the quality factors", async () => {
    const v = (await load.loadReleaseQuality(unrestricted(), V.TARGET, NOW))!;
    const d = (await loadReleaseDetail({ allowed: null }, V.TARGET, NOW))!;
    expect(v.readiness.factors.slice(0, 6).map((f) => [f.id, f.status, f.detail])).toEqual(d.readiness.factors.map((f) => [f.id, f.status, f.detail]));
    // the rebuilt Phase 3 input reproduces Phase 3's own assessment exactly
    expect(assessReadiness(load.baseInputOf(d, NOW))).toEqual(d.readiness);
    expect(v.readiness.baseVerdict).toBe(d.readiness.verdict);
    expect(v.phase3Verdict).toBe(d.readiness.verdict);
    expect(v.readiness.factors.map((f) => f.id).slice(6)).toEqual(["requirement_coverage", "test_execution", "regression_results", "known_accepted_defects", "automation_evidence", "escape_history", "defect_classification"]);
    expect(v.readiness.advisory).toBe(true);
  });
  it("computes each quality factor from the evidence", async () => {
    const v = (await load.loadReleaseQuality(unrestricted(), V.TARGET, NOW))!;
    expect(factor(v, "requirement_coverage")).toMatchObject({ status: "pass", required: true, evidence: "observed" }); // 1, 2 and 3 all have an executed execution for an unrestricted viewer
    expect(factor(v, "test_execution")).toMatchObject({ status: "warn", evidence: "reported" });
    expect(factor(v, "test_execution").detail).toMatch(/16 of 20 planned tests executed, 2 blocked, 1 skipped/);
    expect(factor(v, "regression_results")).toMatchObject({ status: "fail", required: false }); // regression snapshot: 5 passed, 1 failed
    expect(factor(v, "known_accepted_defects")).toMatchObject({ status: "pass" });
    expect(factor(v, "automation_evidence")).toMatchObject({ status: "unknown", required: false });
    expect(factor(v, "escape_history")).toMatchObject({ status: "warn" }); // 1.0 has 2 confirmed escapes, 0.9 has 1
    expect(factor(v, "escape_history").detail).toMatch(/Q6D 1\.0 2, Q6D 0\.9 1/);
    expect(factor(v, "defect_classification")).toMatchObject({ status: "warn" });
    expect(factor(v, "defect_classification").detail).toMatch(/1 of 3 associated defects classified/);
    expect(v.readiness.verdict).toBe("blocked"); // the failed regression always counts, required or not
    expect(v.readiness.reasons[0]).toMatch(/^Regression results:/);
  });
});

describe("the visibility boundary", () => {
  it("a restricted viewer gets a partly visible release: completeness Unknown, report-based factors Unknown, counts from what they can see", async () => {
    const v = (await load.loadReleaseQuality(restrictedTo(s.vis), V.TARGET, NOW))!;
    expect(v.partlyVisible).toBe(true);
    expect(factor(v, "completeness")).toMatchObject({ status: "unknown" });
    expect(factor(v, "completeness").detail).toMatch(/Part of this release is outside your visibility/);
    expect(factor(v, "qa_signoff").status).toBe("unknown");
    expect(factor(v, "test_execution").status).toBe("unknown");
    expect(factor(v, "regression_results")).toMatchObject({ status: "unknown", required: false });
    expect(factor(v, "escape_history").status).toBe("unknown");
    expect(factor(v, "requirement_coverage")).toMatchObject({ status: "warn" }); // Q6D-2's executed evidence comes from a hidden execution
    expect(factor(v, "requirement_coverage").detail).toMatch(/Part of this evidence is outside your visibility\./);
    expect(factor(v, "defect_classification").detail).toMatch(/1 of 2 associated defects classified/);
    expect(v.readiness.verdict).not.toBe("ready");
    expect(v.reportId).toBeNull();
  });
  it("nothing hidden leaks into a restricted viewer's payload, and hidden changes alter nothing", async () => {
    const payload = async () => JSON.stringify(await buildReleasePayload(s.manager, restrictedTo(s.vis), V.TARGET, NOW));
    const before = await payload();
    for (const secret of ["Q6D-3", "Q6D-6", "Q6D-E2", "Hidden Approver", "Q6D Hidden", "Q6D-31"]) expect(before, secret).not.toContain(secret);
    // hidden defect, hidden execution evidence, hidden requirement, a new report snapshot and a classification of a hidden defect
    await run(`insert into jira_issues (issue_key, summary, created_date, assignee_id, status_id, issue_type_id, project_id, severity_id, created_at, updated_at)
      select 'Q6D-7', 'hidden defect', '2026-10-24T00:00:00Z', ${s.hid}, (select id from jira_statuses where name = 'Q6D To Do'), (select id from jira_issue_types where name = 'Q6D Bug'), (select id from jira_projects where project_key = 'Q6D'), (select id from jira_severities where name = 'Q6D Critical'), now(), now()`);
    await run(`insert into jira_issue_identity (jira_issue_id, issue_key, project_key) values (97007, 'Q6D-7', 'Q6D')`);
    await run(`insert into jira_issue_versions (jira_issue_id, jira_version_id, is_current, first_seen_at) values (97007, ${V.TARGET}, true, now())`);
    await run(`insert into quality_release_links (release_version_id, ref_kind, ref_key, evidence) values (${V.TARGET}, 'defect', 'Q6D-7', 'fix_version')`);
    await run(`insert into quality_evidence_refs (subject_key, source_key, evidence_kind, link_type, state) values ('Q6D-3', 'Q6D-E2', 'test_case', 'Q6D Tests', 'unknown')`);
    await run(`insert into quality_execution_snapshots (scope_kind, scope_ref, test_type, taken_at, planned, executed, passed, failed, blocked, skipped, evidence, source) values ('test_report', '${s.reportId}', 'regression', '2026-11-05', 10, 10, 10, 0, 0, 0, 'reported', 'q6dtest')`);
    await run(`insert into quality_defect_classifications (defect_key, stage, production_impact, release_version_id, basis, decided_by_user_id) values ('Q6D-6', 'production_escape', 'confirmed', ${V.P1}, 'a hidden defect classified as an escape', ${s.admin.id})`);
    expect(await payload()).toBe(before);
    // ...while the unrestricted viewer does see the change
    const all = (await load.loadReleaseQuality(unrestricted(), V.TARGET, NOW))!;
    expect(all.partlyVisible).toBe(false);
    expect(factor(all, "regression_results")).toMatchObject({ status: "pass" }); // the newest regression snapshot is clean
    // restore the shared world (the extra regression snapshot is append-only and stays: the newest regression snapshot is now clean)
    await run(`delete from quality_defect_classifications where defect_key = 'Q6D-6'`);
    await run(`delete from quality_release_links where ref_key = 'Q6D-7'`);
    await run(`delete from jira_issue_versions where jira_issue_id = 97007`);
    await run(`delete from jira_issue_identity where issue_key = 'Q6D-7'`);
    await run(`delete from jira_issues where issue_key = 'Q6D-7'`);
  });
  it("a release the viewer cannot see at all is not found, identical to a missing one", async () => {
    expect(await load.loadVisibleRelease(restrictedTo(s.vis), V.HIDDEN)).toBeNull();
    expect(await load.loadVisibleRelease(restrictedTo(s.vis), 999999)).toBeNull();
    expect(await load.loadReleaseQuality(restrictedTo(s.vis), V.HIDDEN, NOW)).toBeNull();
    expect(await buildReleasePayload(s.manager, restrictedTo(s.vis), V.HIDDEN, NOW)).toBe("not_found");
    expect(await buildReleasePayload(s.manager, restrictedTo(s.vis), 999999, NOW)).toBe("not_found");
    expect(await buildReleasePayload(s.manager, unrestricted(), V.HIDDEN, NOW)).not.toBe("not_found");
  });
  it("the selector lists visible releases only", async () => {
    const p = await buildReleasePayload(s.manager, restrictedTo(s.vis), null, NOW);
    expect(p).not.toBe("not_found");
    if (p === "not_found") return;
    expect(p.options.map((o) => o.versionId).sort()).toEqual([V.P2, V.P1, V.TARGET].sort());
    expect(p.selected).toBeNull();
    expect(p.restricted).toBe(true);
    expect(p.capabilities).toMatchObject({ manage: false, snapshot: false });
    const all = await buildReleasePayload(s.admin, unrestricted(), null, NOW);
    expect(all !== "not_found" && all.options.map((o) => o.versionId)).toContain(V.HIDDEN);
  });
  it("the payload links to the Phase 3 release page and, for unrestricted viewers, the report", async () => {
    const p = await buildReleasePayload(s.admin, unrestricted(), V.TARGET, NOW);
    if (p === "not_found" || !p.selected) throw new Error("expected a release");
    expect(p.selected.links.phase3).toBe("/performance/releases");
    expect(p.selected.links.report).toBe(`/qa/test-report-completion?id=${s.reportId}`);
    expect(p.selected.readiness.policy).toMatch(/Missing required evidence is Unknown, never Ready/);
    const r = await buildReleasePayload(s.manager, restrictedTo(s.vis), V.TARGET, NOW);
    if (r === "not_found" || !r.selected) throw new Error("expected a release");
    expect(r.selected.links.report).toBeNull();
    expect(r.selected.visibilityNote).toMatch(/Part of this release is outside your visibility/);
  });
});

describe("readiness snapshots are append-only and idempotent", () => {
  it("saves the full assessed readiness once; the same inputs add nothing", async () => {
    const a = await snaps.saveReadinessSnapshot(s.manager, unrestricted(), V.TARGET, NOW);
    expect(a).toMatchObject({ created: true, verdict: "at_risk" });
    const b = await snaps.saveReadinessSnapshot(s.manager, unrestricted(), V.TARGET, new Date(NOW.getTime() + 3_600_000));
    expect(b).toMatchObject({ created: false, id: a.id, inputsHash: a.inputsHash });
    expect(await prisma.qualityMetricSnapshot.count({ where: { scopeKind: "release", scopeRef: String(V.TARGET), metric: "release_readiness" } })).toBe(1);
    const row = await prisma.qualityMetricSnapshot.findFirstOrThrow({ where: { id: a.id! } });
    const value = row.value as { verdict: string; factors: { id: string; required: boolean; evidence: string }[]; advisory: boolean; disclaimer: string; release: { id: number } };
    expect(value.verdict).toBe("at_risk");
    expect(value.advisory).toBe(true);
    expect(value.release.id).toBe(V.TARGET);
    expect(value.factors).toHaveLength(13);
    expect(value.factors.every((f) => typeof f.required === "boolean" && !!f.evidence)).toBe(true);
    expect(await prisma.auditLog.count({ where: { action: "quality.release_readiness_snapshot.saved", resourceId: `release:${V.TARGET}` } })).toBe(1);
  });
  it("a stored snapshot can never be updated or deleted; a change in the evidence adds a NEW row and the old one stays as it was", async () => {
    const first = await prisma.qualityMetricSnapshot.findFirstOrThrow({ where: { scopeKind: "release", scopeRef: String(V.TARGET), metric: "release_readiness" } });
    await expect(prisma.qualityMetricSnapshot.update({ where: { id: first.id }, data: { evidence: "observed" } })).rejects.toThrow();
    await expect(prisma.qualityMetricSnapshot.delete({ where: { id: first.id } })).rejects.toThrow();
    await run(`insert into quality_defect_classifications (defect_key, stage, production_impact, release_version_id, basis, decided_by_user_id) values ('Q6D-5', 'pre_release', 'none', ${V.TARGET}, 'fixed before the release candidate', ${s.admin.id})`);
    const second = await snaps.saveReadinessSnapshot(s.manager, unrestricted(), V.TARGET, new Date(NOW.getTime() + 7_200_000));
    expect(second.created).toBe(true);
    expect(second.id).not.toBe(first.id);
    const again = await prisma.qualityMetricSnapshot.findFirstOrThrow({ where: { id: first.id } });
    expect(JSON.stringify(again.value)).toBe(JSON.stringify(first.value));
    const list = await snaps.listReadinessSnapshots(s.manager, unrestricted(), V.TARGET, 1, 50);
    expect(list.total).toBe(2);
    expect(list.rows.map((r) => r.id)).toEqual([second.id, first.id]); // newest first, exactly as stored
    expect(list.rows[1].snapshot?.factors.find((f) => f.id === "defect_classification")?.detail).toMatch(/1 of 3 associated defects classified/); // the old picture did not change
    expect(list.rows[0].snapshot?.factors.find((f) => f.id === "defect_classification")?.detail).toMatch(/2 of 3 associated defects classified/);
  });
  it("only unrestricted viewers with quality.snapshot can save or list; a hidden release is 404", async () => {
    expect(await code(snaps.saveReadinessSnapshot(s.supervisor, unrestricted(), V.TARGET, NOW))).toBe(403);
    expect(await code(snaps.saveReadinessSnapshot(s.manager, restrictedTo(s.vis), V.TARGET, NOW))).toBe(403);
    expect(await code(snaps.saveReadinessSnapshot(s.granted, unrestricted(), 999999, NOW))).toBe(404);
    expect(await code(snaps.listReadinessSnapshots(s.manager, restrictedTo(s.vis), V.TARGET, 1, 50))).toBe(403);
    expect(await code(snaps.saveReadinessSnapshot(s.granted, unrestricted(), V.TARGET, new Date(NOW.getTime() + 9_000_000)))).toBe(200);
  });
});

describe("release comparison", () => {
  it("lists the project's releases oldest first with escapes, classification, saved verdict history and an explicit limitation", async () => {
    const ctx = await load.loadCtx(unrestricted(), NOW);
    const { comparison, includesSelected } = await load.loadComparison(ctx, { versionId: V.TARGET, projectKey: "Q6D" });
    expect(includesSelected).toBe(true);
    expect(comparison.rows.map((r) => r.releaseId)).toEqual([V.P2, V.P1, V.TARGET, V.HIDDEN]);
    const by = (id: number) => comparison.rows.find((r) => r.releaseId === id)!;
    expect(by(V.P2)).toMatchObject({ escapes: 1, scopeSize: 2 });
    expect(by(V.P1)).toMatchObject({ escapes: 2, scopeSize: 3 });
    expect(by(V.TARGET).verdictHistory.length).toBeGreaterThanOrEqual(2);
    expect(by(V.TARGET).verdictHistory.map((h) => h.verdict)).toContain("at_risk");
    expect(by(V.TARGET).regression.state).toBe("ok");
    expect(by(V.TARGET).classification).toMatchObject({ total: 3 });
    // the target is several times larger than the typical release, and several releases have unclassified defects: never presented as comparable
    expect(comparison.rows.some((r) => !r.comparable)).toBe(true);
    expect(comparison.limitation).toMatch(/Do not read a trend/);
    for (const m of ["design", "execution", "defects", "escapes", "classification"] as const) expect(trendOf(comparison, m).limitation, m).toBeTruthy();
  });
  it("prefers a persisted coverage snapshot over the current figure, for unrestricted viewers only", async () => {
    await run(`insert into quality_metric_snapshots (scope_kind, scope_ref, metric, value, evidence, inputs_hash) values ('release', '${V.P1}', 'requirement_design_coverage', '{"value": 0.5, "numerator": 1, "denominator": 2, "unit": "ratio"}'::jsonb, 'observed', 'q6d-hash-1'), ('release', '${V.P1}', 'requirement_execution_coverage', '{"value": 0.25, "numerator": 1, "denominator": 4, "unit": "ratio"}'::jsonb, 'observed', 'q6d-hash-2')`);
    const all = await load.loadComparison(await load.loadCtx(unrestricted(), NOW), { versionId: V.TARGET, projectKey: "Q6D" });
    expect(all.comparison.rows.find((r) => r.releaseId === V.P1)!.coverage).toMatchObject({ design: 0.5, execution: 0.25, source: "snapshot" });
    expect(all.comparison.rows.find((r) => r.releaseId === V.TARGET)!.coverage.source).toBe("current");
    const some = await load.loadComparison(await load.loadCtx(restrictedTo(s.vis), NOW), { versionId: V.TARGET, projectKey: "Q6D" });
    expect(some.comparison.rows.find((r) => r.releaseId === V.P1)!.coverage.source).not.toBe("snapshot");
    expect(some.comparison.rows.every((r) => r.regression.state === "restricted" && r.verdictHistory.length === 0)).toBe(true);
    expect(some.comparison.rows.map((r) => r.releaseId)).not.toContain(V.HIDDEN);
  });
  it("is bounded to the 12 most recent releases", async () => {
    for (let i = 0; i < 13; i++) {
      const id = 970100 + i;
      await run(`insert into jira_versions (jira_version_id, project_key, name, released, archived, release_date, last_seen_at) values (${id}, 'Q6D', 'Q6D extra ${i}', true, false, '2026-09-${String(i + 1).padStart(2, "0")}', now())`);
      await run(`insert into jira_issue_versions (jira_issue_id, jira_version_id, is_current, first_seen_at) values (97021, ${id}, true, now())`);
    }
    const r = await load.loadComparison(await load.loadCtx(restrictedTo(s.vis), NOW), { versionId: V.TARGET, projectKey: "Q6D" });
    expect(r.comparison.rows).toHaveLength(12);
    expect(r.includesSelected).toBe(true); // the target (20 Nov) is among the 12 most recent
    const old = await load.loadComparison(await load.loadCtx(restrictedTo(s.vis), NOW), { versionId: V.P2, projectKey: "Q6D" });
    expect(old.includesSelected).toBe(false);
    await run(`delete from jira_issue_versions where jira_version_id between 970100 and 970199`);
    await run(`delete from jira_versions where jira_version_id between 970100 and 970199`);
  });
});
