import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Phase 6D quality rules against a real PostgreSQL: input loading with visibility, persistence through the Phase 4 store (one live record per rule and
// release, idempotent replay, no spam), lifecycle, restricted-viewer semantics, configuration audit and switch-off behaviour.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the quality rules database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { clean, seed, NOW, V, unrestricted, restrictedTo } = await import("../release/dbFixture");
const { evaluateQualityRules, defaultQualityConfig, QUALITY_RULE_IDS } = await import("./engine");
type RuleId = import("./engine").QualityRuleId;
const { loadRuleInputs } = await import("./load");
const store = await import("./store");
const { getSetting, setSetting, invalidateSettingsSnapshot } = await import("@/lib/settings");
type Seed = Awaited<ReturnType<typeof seed>>;
let s: Seed;
const run = (sql: string) => prisma.$executeRawUnsafe(sql);
const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as { status?: number }).status ?? 500; } };
const cfgWith = (ids: RuleId[], patch: Record<string, unknown> = {}) => {
  const c = defaultQualityConfig();
  for (const id of ids) c.rules[id] = { ...c.rules[id], enabled: true, ...patch };
  return c;
};
const ALL_ON = () => { const c = defaultQualityConfig(); for (const id of QUALITY_RULE_IDS) c.rules[id].enabled = true; return c; };
type Config = ReturnType<typeof defaultQualityConfig>;
const evaluate = async (scope: Parameters<typeof loadRuleInputs>[0], config: Config) => evaluateQualityRules(await loadRuleInputs(scope, config, NOW), config, NOW);
const live = (rule?: string) => prisma.riskRecord.findMany({ where: { ...(rule ? { ruleId: rule } : {}), dedupeKey: { endsWith: `|release|${V.TARGET}` }, status: { not: "resolved" } } });
const QA = () => cfgWith(["quality_missing_qa_signoff"]);
const mine = (fs: Awaited<ReturnType<typeof evaluate>>, rule: string, release = V.TARGET) => fs.find((f) => f.ruleId === rule && f.dedupeKey.endsWith(`|release|${release}`))!;

beforeAll(async () => { await clean(); });
beforeEach(async () => { s = await seed(); invalidateSettingsSnapshot(); });
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe("loading inputs and evaluating", () => {
  it("evaluates the enabled rules per release from the tables (bounded to unreleased releases and those released in the last 90 days)", async () => {
    const f = await evaluate(unrestricted(), ALL_ON());
    // the target and the hidden-worker release are unreleased; 1.0 (15 Aug) is 83 days before the as-of date, 0.9 (1 Jul) is older than 90 days
    const releases = [...new Set(f.map((x) => x.scope.name))].sort();
    expect(releases).toEqual(["Q6D: Q6D 1.0", "Q6D: Q6D 1.1", "Q6D: Q6D Hidden"]);
    const t = (rule: string) => mine(f, rule);
    expect(t("quality_missing_qa_signoff")).toMatchObject({ status: "ok", value: 0 });
    expect(t("quality_unexecuted_critical_regression")).toMatchObject({ status: "breached", value: 1 }); // 10 planned - 6 - 2 - 1
    expect(t("quality_stale_regression_evidence")).toMatchObject({ status: "breached", value: 35 });
    expect(t("quality_high_blocked_tests")).toMatchObject({ status: "breached", value: 10 }); // 2 of 20
    expect(t("quality_incomplete_defect_classification")).toMatchObject({ status: "breached" }); // 2 of 3 unclassified
    expect(t("quality_incomplete_requirement_coverage").status).toBe("unknown"); // 3 eligible requirements, minimum sample 5
    expect(mine(await evaluate(unrestricted(), cfgWith(["quality_incomplete_requirement_coverage"], { minSample: 1 })), "quality_incomplete_requirement_coverage")).toMatchObject({ status: "ok", value: 0 });
    expect(t("quality_unresolved_critical_defects")).toMatchObject({ status: "ok", value: 0 });
    expect(t("quality_missing_release_evidence")).toMatchObject({ status: "ok", value: 0 });
    expect(t("quality_rising_production_escapes").status).toBe("unknown"); // unclassified defects in the windows: no all-clear
    // a release with no report, no test evidence and no associated defects is breached (the evidence tables are materialised)
    expect(mine(f, "quality_missing_release_evidence", V.HIDDEN)).toMatchObject({ status: "breached", value: 3 });
  });
  it("is deterministic for a pinned as-of date", async () => {
    const a = JSON.stringify(await evaluate(unrestricted(), ALL_ON()));
    expect(JSON.stringify(await evaluate(unrestricted(), ALL_ON()))).toBe(a);
  });
  it("with every rule off nothing is evaluated or read", async () => {
    expect(await loadRuleInputs(unrestricted(), defaultQualityConfig(), NOW)).toEqual({ releases: [], truncated: false });
    expect(await evaluate(unrestricted(), defaultQualityConfig())).toEqual([]);
  });
  it("a restricted viewer's preview covers what they can see, and hidden data changes nothing", async () => {
    const before = JSON.stringify(await evaluate(restrictedTo(s.vis), ALL_ON()));
    for (const secret of ["Q6D-3", "Q6D-6", "Q6D-E2", "Hidden Approver", "Q6D Hidden", "Q6D-31"]) expect(before, secret).not.toContain(secret);
    expect(before).not.toContain("Q6D: Q6D Hidden");
    await run(`insert into quality_defect_classifications (defect_key, stage, production_impact, release_version_id, basis, decided_by_user_id) values ('Q6D-6', 'production_escape', 'confirmed', ${V.TARGET}, 'hidden defect confirmed as an escape', ${s.admin.id})`);
    await run(`update test_reports set report = '{"signoffs":[{"name":"x","role":"y","decision":"Rejected","date":""}]}'::jsonb where id = ${s.reportId}`);
    await run(`insert into quality_execution_snapshots (scope_kind, scope_ref, test_type, taken_at, planned, executed, passed, failed, blocked, skipped, evidence, source) values ('test_report', '${s.reportId}', 'regression', '2026-11-05', 50, 1, 1, 0, 40, 9, 'reported', 'q6dtest')`);
    expect(JSON.stringify(await evaluate(restrictedTo(s.vis), ALL_ON()))).toBe(before);
    const f = await evaluate(restrictedTo(s.vis), ALL_ON());
    for (const rule of ["quality_missing_qa_signoff", "quality_unexecuted_critical_regression", "quality_stale_regression_evidence", "quality_high_blocked_tests", "quality_missing_release_evidence"]) expect(mine(f, rule).status, rule).toBe("unknown");
    // ...while the unrestricted viewer sees the change
    expect(mine(await evaluate(unrestricted(), ALL_ON()), "quality_missing_qa_signoff")).toMatchObject({ status: "breached" });
  });
  it("evaluates at most 50 releases and says when it truncated", async () => {
    for (let i = 0; i < 51; i++) {
      const id = 970100 + i;
      await run(`insert into jira_versions (jira_version_id, project_key, name, released, archived, release_date, last_seen_at) values (${id}, 'Q6D', 'Q6D extra ${i}', false, false, '2027-01-01', now())`);
      await run(`insert into jira_issue_versions (jira_issue_id, jira_version_id, is_current, first_seen_at) values (97021, ${id}, true, now())`);
    }
    const inputs = await loadRuleInputs(unrestricted(), QA(), NOW);
    expect(inputs.releases).toHaveLength(50);
    expect(inputs.truncated).toBe(true);
    expect((await loadRuleInputs(unrestricted(), QA(), NOW)).releases.map((r) => r.releaseId)).not.toContain(V.P2);
  });
});

describe("persistence reuses the Phase 4 store", () => {
  it("raises one record per rule and release, replay changes nothing, the scope name and dedupe key follow the contract", async () => {
    const f = await evaluate(unrestricted(), cfgWith(["quality_incomplete_defect_classification"]));
    const t1 = await store.persistQualityFindings(s.manager, unrestricted(), f, NOW);
    expect(t1).toMatchObject({ raised: 1 });
    const rows = await live();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ dedupeKey: `quality_incomplete_defect_classification|release|${V.TARGET}`, scopeType: "release", scopeName: "Q6D: Q6D 1.1", status: "open", version: 1 });
    for (let i = 0; i < 3; i++) expect(await store.persistQualityFindings(s.manager, unrestricted(), await evaluate(unrestricted(), cfgWith(["quality_incomplete_defect_classification"])), NOW)).toMatchObject({ raised: 0, updated: 0, resolved: 0 });
    expect((await live())[0].version).toBe(1); // no spam: only last_seen moved
    expect(await prisma.riskRecord.count({ where: { scopeName: { startsWith: "Q6D" }, ruleId: "quality_incomplete_defect_classification", status: { not: "resolved" } } })).toBe(1);
    // a changed value updates the same record
    await run(`insert into quality_defect_classifications (defect_key, stage, production_impact, release_version_id, basis, decided_by_user_id) values ('Q6D-5', 'pre_release', 'none', ${V.TARGET}, 'fixed before the release candidate', ${s.admin.id})`);
    const t2 = await store.persistQualityFindings(s.manager, unrestricted(), await evaluate(unrestricted(), cfgWith(["quality_incomplete_defect_classification"], { threshold: 25 })), NOW);
    expect(t2).toMatchObject({ raised: 0, updated: 1 });
    expect((await live())[0]).toMatchObject({ id: rows[0].id, version: 2 });
  });
  it("concurrent evaluations leave exactly one live record", async () => {
    const f = await evaluate(unrestricted(), QA().rules.quality_missing_qa_signoff.enabled ? cfgWith(["quality_incomplete_defect_classification"]) : QA());
    await Promise.all([1, 2, 3, 4].map(() => store.persistQualityFindings(s.manager, unrestricted(), f, NOW)));
    expect(await live("quality_incomplete_defect_classification")).toHaveLength(1);
  });
  it("ok resolves the record; a later recurrence opens a new one", async () => {
    const c = () => cfgWith(["quality_incomplete_defect_classification"]);
    await store.persistQualityFindings(s.manager, unrestricted(), await evaluate(unrestricted(), c()), NOW);
    await run(`insert into quality_defect_classifications (defect_key, stage, production_impact, release_version_id, basis, decided_by_user_id) values ('Q6D-5', 'pre_release', 'none', ${V.TARGET}, 'fixed before the release candidate', ${s.admin.id}), ('Q6D-6', 'pre_release', 'none', ${V.TARGET}, 'fixed before the release candidate', ${s.admin.id})`);
    const f = await evaluate(unrestricted(), c());
    expect(mine(f, "quality_incomplete_defect_classification")).toMatchObject({ status: "ok", value: 0 });
    expect(await store.persistQualityFindings(s.manager, unrestricted(), f, NOW)).toMatchObject({ resolved: 1 });
    expect(await live()).toHaveLength(0);
    expect(await prisma.riskRecord.count({ where: { dedupeKey: `quality_incomplete_defect_classification|release|${V.TARGET}` } })).toBe(1);
  });
  it("unknown (missing evidence) neither closes a live record nor creates one", async () => {
    await run(`update test_reports set report = '{"signoffs":[{"name":"x","role":"y","decision":"Pending","date":""}]}'::jsonb where id = ${s.reportId}`);
    const f1 = await evaluate(unrestricted(), QA());
    expect(mine(f1, "quality_missing_qa_signoff").status).toBe("breached");
    await store.persistQualityFindings(s.manager, unrestricted(), f1, NOW);
    expect(await live()).toHaveLength(1);
    await run(`delete from jira_version_report_links where jira_version_id = ${V.TARGET}`);
    const f2 = await evaluate(unrestricted(), QA());
    expect(mine(f2, "quality_missing_qa_signoff").status).toBe("unknown");
    expect(await store.persistQualityFindings(s.manager, unrestricted(), f2, NOW)).toMatchObject({ raised: 0, resolved: 0 });
    expect(await live()).toHaveLength(1);
    expect((await live())[0].status).toBe("open");
  });
  it("switching a rule off leaves its stored records exactly as they are", async () => {
    await run(`update test_reports set report = '{"signoffs":[]}'::jsonb where id = ${s.reportId}`);
    await store.persistQualityFindings(s.manager, unrestricted(), await evaluate(unrestricted(), QA()), NOW);
    const before = await live();
    expect(before).toHaveLength(1);
    const none = await evaluate(unrestricted(), defaultQualityConfig());
    expect(none).toEqual([]);
    expect(await store.persistQualityFindings(s.manager, unrestricted(), none, NOW)).toEqual({ raised: 0, updated: 0, resolved: 0, unchanged: 0 });
    expect(await live()).toEqual(before);
  });
});

describe("authorization and restricted viewers", () => {
  it("persisting needs quality.manage_risks; an explicit grant is enough, a supervisor without it is refused", async () => {
    await run(`update test_reports set report = '{"signoffs":[]}'::jsonb where id = ${s.reportId}`);
    const f = await evaluate(unrestricted(), QA());
    expect(await code(store.persistQualityFindings(s.supervisor, unrestricted(), f, NOW))).toBe(403);
    expect(await code(store.persistQualityFindings(s.granted, unrestricted(), f, NOW))).toBe(200);
    expect(await live()).toHaveLength(1);
  });
  it("a restricted viewer never persists and gets no stored records; the preview is live only", async () => {
    await run(`update test_reports set report = '{"signoffs":[]}'::jsonb where id = ${s.reportId}`);
    const f = await evaluate(restrictedTo(s.vis), cfgWith(["quality_incomplete_defect_classification"]));
    expect(await code(store.persistQualityFindings(s.manager, restrictedTo(s.vis), f, NOW))).toBe(403);
    expect(await prisma.riskRecord.count({ where: { scopeName: { startsWith: "Q6D" } } })).toBe(0);
    await store.persistQualityFindings(s.manager, unrestricted(), await evaluate(unrestricted(), cfgWith(["quality_incomplete_defect_classification"])), NOW);
    expect(await store.listQualityRisks(s.manager, restrictedTo(s.vis), {}, 1, 50)).toMatchObject({ risks: [], total: 0 });
    const rec = (await live())[0];
    expect(await code(store.transitionQualityRisk(s.manager, restrictedTo(s.vis), { action: "acknowledge", id: rec.id, version: rec.version }))).toBe(403);
    expect(await code(store.qualityRiskHistory(s.manager, restrictedTo(s.vis), rec.id))).toBe(403);
    expect(await code(store.releaseRiskTimeline(s.manager, restrictedTo(s.vis), V.TARGET))).toBe(403);
  });
  it("only quality records can be changed through the quality store", async () => {
    const other = await prisma.riskRecord.create({ data: { dedupeKey: "excessive_wip|squad|Q6D other", ruleId: "excessive_wip", scopeType: "squad", scopeName: "Q6D other", severity: "warning", value: 1, threshold: 1, unit: "ratio", explanation: "x", evidence: { issueKeys: [], facts: {} }, evaluationPeriod: "now", dataAsOf: NOW, recommendation: "y" } });
    expect(await code(store.transitionQualityRisk(s.manager, unrestricted(), { action: "acknowledge", id: other.id, version: 1 }))).toBe(404);
    expect(await code(store.qualityRiskHistory(s.manager, unrestricted(), other.id))).toBe(404);
  });
});

describe("lifecycle", () => {
  it("acknowledge, dismiss (reason of at least 10 characters), reopen, resolve, with version conflicts, history and a per-release timeline", async () => {
    await store.persistQualityFindings(s.manager, unrestricted(), await evaluate(unrestricted(), cfgWith(["quality_incomplete_defect_classification"])), NOW);
    const rec = (await live())[0];
    expect(await store.transitionQualityRisk(s.manager, unrestricted(), { action: "acknowledge", id: rec.id, version: rec.version, note: "looking" })).toMatchObject({ status: "acknowledged", version: 2 });
    expect(await code(store.transitionQualityRisk(s.manager, unrestricted(), { action: "dismiss", id: rec.id, version: 2, reason: "short" }))).toBe(422);
    expect(await code(store.transitionQualityRisk(s.manager, unrestricted(), { action: "dismiss", id: rec.id, version: 1, reason: "a long enough reason" }))).toBe(409);
    expect(await store.transitionQualityRisk(s.manager, unrestricted(), { action: "dismiss", id: rec.id, version: 2, reason: "accepted: classification scheduled" })).toMatchObject({ status: "dismissed", dismissedReason: "accepted: classification scheduled" });
    // a dismissed record is still the one live record: the same breach does not add another
    await store.persistQualityFindings(s.manager, unrestricted(), await evaluate(unrestricted(), cfgWith(["quality_incomplete_defect_classification"])), NOW);
    expect(await live()).toHaveLength(1);
    expect(await store.transitionQualityRisk(s.manager, unrestricted(), { action: "reopen", id: rec.id, version: 3 })).toMatchObject({ status: "open" });
    expect(await store.transitionQualityRisk(s.manager, unrestricted(), { action: "resolve", id: rec.id, version: 4 })).toMatchObject({ status: "resolved" });
    expect((await store.qualityRiskHistory(s.manager, unrestricted(), rec.id)).map((e) => e.kind)).toEqual(["raised", "acknowledged", "dismissed", "reopened", "resolved"]);
    const timeline = await store.releaseRiskTimeline(s.manager, unrestricted(), V.TARGET);
    expect(timeline).toHaveLength(1);
    expect(timeline[0]).toMatchObject({ id: rec.id, status: "resolved" });
    expect(timeline[0].events.map((e) => e.kind)).toEqual(["raised", "acknowledged", "dismissed", "reopened", "resolved"]);
    expect(await code(store.releaseRiskTimeline(s.supervisor, unrestricted(), V.TARGET))).toBe(403); // quality.view_evidence needed
  });
  it("listing is paginated and filterable by rule and release", async () => {
    await run(`update test_reports set report = '{"signoffs":[]}'::jsonb where id = ${s.reportId}`);
    await store.persistQualityFindings(s.manager, unrestricted(), await evaluate(unrestricted(), cfgWith(["quality_incomplete_defect_classification", "quality_missing_qa_signoff"])), NOW);
    const page1 = await store.listQualityRisks(s.manager, unrestricted(), { releaseId: V.TARGET }, 1, 1);
    expect(page1.total).toBe(2);
    expect(page1.risks).toHaveLength(1);
    expect((await store.listQualityRisks(s.manager, unrestricted(), { ruleId: "quality_missing_qa_signoff" }, 1, 50)).total).toBe(1);
    expect((await store.listQualityRisks(s.manager, unrestricted(), { ruleId: "not_a_rule" }, 1, 50)).total).toBe(0);
    expect((await store.listQualityRisks(s.manager, unrestricted(), { releaseId: V.P1 }, 1, 50)).total).toBe(0);
  });
});

describe("rule configuration", () => {
  it("is all OFF until saved; saving needs quality.configure and is audited (category quality) with before and after", async () => {
    expect(Object.values((await store.loadQualityConfig()).rules).every((r) => !r.enabled)).toBe(true);
    expect(await store.saveQualityConfig(s.manager, { rules: { quality_missing_qa_signoff: { enabled: true } } })).toMatchObject({ ok: false, status: 403 });
    expect(await store.saveQualityConfig(s.admin, { rules: { nope: { enabled: true } } })).toMatchObject({ ok: false, status: 422 });
    expect(await store.saveQualityConfig(s.admin, { rules: { quality_high_blocked_tests: { threshold: -5 } } })).toMatchObject({ ok: false, status: 422 });
    expect(await store.saveQualityConfig(s.admin, { rules: { quality_missing_qa_signoff: { minSample: 3 } } })).toMatchObject({ ok: false, status: 422 });
    expect(await store.saveQualityConfig(s.admin, { rules: { quality_high_blocked_tests: { enabled: true, threshold: 15 } } })).toMatchObject({ ok: true });
    await store.saveQualityConfig(s.admin, { rules: { quality_rising_production_escapes: { enabled: true } } });
    const c = await store.loadQualityConfig();
    expect(c.rules.quality_high_blocked_tests).toMatchObject({ enabled: true, threshold: 15, minSample: 10 }); // partial update keeps the other settings
    expect(c.rules.quality_rising_production_escapes.enabled).toBe(true);
    expect(c.rules.quality_missing_qa_signoff.enabled).toBe(false);
    const audit = await prisma.auditLog.findMany({ where: { resourceType: "quality_rules_config" }, orderBy: { id: "asc" } });
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ category: "quality", action: "quality.rules_config_changed", userId: s.admin.id });
    expect(JSON.parse(audit[0].beforeState as string).rules.quality_high_blocked_tests.enabled).toBe(false);
    expect(JSON.parse(audit[0].afterState as string).rules.quality_high_blocked_tests).toMatchObject({ enabled: true, threshold: 15 });
  });
  it("a corrupt stored value falls back to everything OFF", async () => {
    await setSetting("quality.rules.config", { rules: { quality_high_blocked_tests: { enabled: true, threshold: "high" } } });
    invalidateSettingsSnapshot();
    expect(Object.values((await store.loadQualityConfig()).rules).every((r) => !r.enabled)).toBe(true);
    expect(await getSetting("quality.rules.config")).toBeDefined();
  });
});

describe("rules that have no sample-size setting", () => {
  it("can be switched on with only { enabled: true } (a default minSample must not be merged in and rejected)", async () => {
    for (const id of ["quality_unresolved_critical_defects", "quality_missing_qa_signoff", "quality_stale_regression_evidence", "quality_missing_release_evidence"] as const) {
      expect(await store.saveQualityConfig(s.admin, { rules: { [id]: { enabled: true } } }), id).toMatchObject({ ok: true });
      expect((await store.loadQualityConfig()).rules[id].enabled, id).toBe(true);
    }
    // a minSample sent for such a rule is still refused
    expect(await store.saveQualityConfig(s.admin, { rules: { quality_missing_qa_signoff: { minSample: 3 } } })).toMatchObject({ ok: false, status: 422 });
  });
});
