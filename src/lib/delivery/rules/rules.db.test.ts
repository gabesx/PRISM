import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";

// Phase 5D rules against a real PostgreSQL: input loading with visibility, persistence through the Phase 4 store (one live record per rule and
// repository, idempotent replay, no spam), lifecycle, restricted-viewer semantics, configuration audit and switch-off behaviour.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the delivery rules database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { cleanDb, seed, at } = await import("../flow/dbFixture");
const { evaluateDeliveryRules, defaultDeliveryConfig } = await import("./engine");
type RuleId = import("./engine").DeliveryRuleId;
const { loadRuleInputs } = await import("./load");
const store = await import("./store");
const { invalidateSettingsSnapshot, getSetting, setSetting } = await import("@/lib/settings");
type Seed = Awaited<ReturnType<typeof seed>>;

const ASOF = at(31); // 2026-11-01
const ALL = { restricted: false, repositoryIds: null, squads: null, visibleAuthors: null } as const;
let s: Seed, admin: User, manager: User, supervisor: User, granted: User;
const restricted = () => ({ restricted: true, repositoryIds: [s.A.id], squads: ["x"], visibleAuthors: new Set<string>() });
const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as { status?: number }).status ?? 500; } };
const cfgWith = (id: RuleId, patch: Record<string, unknown> = {}) => {
  const c = defaultDeliveryConfig();
  c.rules[id] = { ...c.rules[id], enabled: true, ...patch };
  return c;
};
const evaluate = async (scope: Parameters<typeof loadRuleInputs>[0], config: ReturnType<typeof defaultDeliveryConfig>) => evaluateDeliveryRules(await loadRuleInputs(scope, config, ASOF), config, ASOF);
const live = (rule = "delivery_aging_unmerged_prs") => prisma.riskRecord.findMany({ where: { ruleId: rule, scopeName: { startsWith: "p5d/" }, status: { not: "resolved" } } });
const AGING = () => cfgWith("delivery_aging_unmerged_prs", { threshold: 1, ageDays: 14 });

beforeAll(async () => { await cleanDb(); });
beforeEach(async () => {
  await cleanDb();
  s = await seed();
  const u = (name: string, role: string, extraPermissions: string | null = null) => prisma.user.create({ data: { name, email: `p5d-${name}@test.local`, role, extraPermissions } });
  [admin, manager, supervisor, granted] = await Promise.all([u("admin", "admin"), u("manager", "manager"), u("supervisor", "supervisor"), u("granted", "supervisor", JSON.stringify(["delivery_manage_risks"]))]);
});
afterAll(async () => { await cleanDb(); await prisma.$disconnect(); });

describe("loading inputs and evaluating", () => {
  it("evaluates enabled rules per repository from the tables; the hidden repository contributes nothing for a restricted viewer", async () => {
    const all = await evaluate(ALL, AGING());
    expect(all.map((f) => [f.scope.name, f.status, f.value])).toEqual([["p5d/alpha", "breached", 1], ["p5d/beta", "ok", 0]]);
    const some = await evaluate(restricted(), AGING());
    expect(some.map((f) => f.scope.name)).toEqual(["p5d/alpha"]);
    expect(JSON.stringify(some)).not.toContain("beta");
  });
  it("is deterministic for a pinned asOf", async () => {
    const a = JSON.stringify(await evaluate(ALL, AGING()));
    expect(JSON.stringify(await evaluate(ALL, AGING()))).toBe(a);
  });
  it("computes long review wait, deployment delay, change failure rate and recovery from the data", async () => {
    const c = defaultDeliveryConfig();
    for (const id of ["delivery_long_review_wait", "delivery_deployment_delay", "delivery_high_change_failure_rate", "delivery_long_recovery"] as const) c.rules[id] = { ...c.rules[id], enabled: true, minSample: 1, threshold: 1, windowDays: 60 };
    const f = await evaluate(ALL, c);
    const get = (rule: string, repo: string) => f.find((x) => x.ruleId === rule && x.scope.name === repo)!;
    expect(get("delivery_long_review_wait", "p5d/alpha")).toMatchObject({ status: "breached", value: 4 }); // a1 only: a2 has no review
    expect(get("delivery_deployment_delay", "p5d/alpha")).toMatchObject({ status: "breached", value: 21, evidence: { facts: { changesWithEvidence: 1, excludedWithoutAssociation: 1 } } });
    expect(get("delivery_high_change_failure_rate", "p5d/alpha")).toMatchObject({ status: "breached", value: 100 }); // d1 has a qualifying incident, d4 failed
    expect(get("delivery_long_recovery", "p5d/alpha")).toMatchObject({ status: "breached" });
    expect(get("delivery_long_recovery", "p5d/alpha").evidence.facts).toMatchObject({ completedRecoveries: 1, unresolvedOlderThanAge: 1 });
  });
  it("change failure rate and recovery are Unknown without an incident source", async () => {
    await prisma.$executeRawUnsafe(`delete from delivery_source_coverage where scope_key like 'source:p5d%'`);
    const c = defaultDeliveryConfig();
    for (const id of ["delivery_high_change_failure_rate", "delivery_long_recovery"] as const) c.rules[id] = { ...c.rules[id], enabled: true, minSample: 1 };
    const f = await evaluate(ALL, c);
    expect(f.every((x) => x.status === "unknown" && x.value === null)).toBe(true);
  });
  it("with every rule off nothing is evaluated or read", async () => {
    expect((await loadRuleInputs(ALL, defaultDeliveryConfig(), ASOF)).repos).toEqual([]);
    expect(await evaluate(ALL, defaultDeliveryConfig())).toEqual([]);
  });
  it("stale source data fires on missing and failed coverage as well as old data", async () => {
    let f = await evaluate(ALL, cfgWith("delivery_stale_source_data"));
    expect(f.every((x) => x.status === "ok")).toBe(true); // everything was fetched exactly at asOf
    await prisma.deliverySourceCoverage.update({ where: { scopeKey_dataset: { scopeKey: `repo:${s.A.id}`, dataset: "pipelines" } }, data: { status: "failed" } });
    await prisma.deliverySourceCoverage.update({ where: { scopeKey_dataset: { scopeKey: `repo:${s.B.id}`, dataset: "deployments" } }, data: { lastSuccessAt: at(1) } });
    f = await evaluate(ALL, cfgWith("delivery_stale_source_data"));
    expect(f.find((x) => x.scope.name === "p5d/beta")).toMatchObject({ status: "breached", value: 720 });
    await prisma.$executeRawUnsafe(`delete from delivery_source_coverage where scope_key like 'source:p5d%'`);
    f = await evaluate(ALL, cfgWith("delivery_stale_source_data"));
    expect(f.find((x) => x.scope.name === "p5d/beta")!.explanation).toMatch(/incidents \(never fetched\)/);
    const alpha = f.find((x) => x.scope.name === "p5d/alpha")!;
    expect(alpha.status).toBe("breached");
    expect(alpha.evidence.facts.datasetsAtFault).toMatch(/pipelines/);
  });
});

describe("persistence reuses the Phase 4 store", () => {
  it("raises one record per rule and repository, replay changes nothing, a changed value updates the same record", async () => {
    const t1 = await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF);
    expect(t1).toMatchObject({ raised: 1 });
    const rows = await live();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ dedupeKey: "delivery_aging_unmerged_prs|repository|p5d/alpha", scopeType: "repository", scopeName: "p5d/alpha", status: "open", version: 1 });
    for (let i = 0; i < 3; i++) expect(await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF)).toMatchObject({ raised: 0, updated: 0, resolved: 0 });
    expect(await live()).toHaveLength(1);
    expect((await live())[0].version).toBe(1); // no spam: nothing but last_seen moved
    await prisma.deliveryPullRequest.create({ data: { repositoryId: s.A.id, number: 9, externalId: "p5d-x9", state: "open", isDraft: false, headSha: "x9", createdAtSrc: at(4), sourceUpdatedAt: at(4) } });
    expect(await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF)).toMatchObject({ raised: 0, updated: 1 });
    const after = await live();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: rows[0].id, value: 2, version: 2 });
    expect(await prisma.riskRecord.count({ where: { scopeName: { startsWith: "p5d/" } } })).toBe(1);
  });
  it("resolves the record when the condition clears, and a later recurrence opens a new record", async () => {
    await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF);
    await prisma.deliveryPullRequest.updateMany({ where: { repositoryId: s.A.id, number: 3 }, data: { state: "closed", closedAt: at(5) } });
    expect(await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF)).toMatchObject({ resolved: 1 });
    expect(await live()).toHaveLength(0);
    await prisma.deliveryPullRequest.updateMany({ where: { repositoryId: s.A.id, number: 3 }, data: { state: "open", closedAt: null } });
    await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF);
    expect(await live()).toHaveLength(1);
    expect(await prisma.riskRecord.count({ where: { scopeName: "p5d/alpha" } })).toBe(2);
  });
  it("unknown (insufficient or missing data) neither closes a live record nor creates one", async () => {
    await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF);
    await prisma.deliverySourceCoverage.update({ where: { scopeKey_dataset: { scopeKey: `repo:${s.A.id}`, dataset: "pull_requests" } }, data: { status: "failed" } });
    const f = await evaluate(ALL, AGING());
    expect(f.find((x) => x.scope.name === "p5d/alpha")!.status).toBe("unknown");
    expect(await store.persistDeliveryFindings(manager, ALL, f, ASOF)).toMatchObject({ raised: 0, resolved: 0 });
    expect(await live()).toHaveLength(1);
  });
  it("switching a rule off leaves its stored records exactly as they are", async () => {
    await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF);
    const before = (await live())[0];
    const none = await evaluate(ALL, defaultDeliveryConfig());
    expect(none).toEqual([]);
    expect(await store.persistDeliveryFindings(manager, ALL, none, ASOF)).toEqual({ raised: 0, updated: 0, resolved: 0, unchanged: 0 });
    expect(await live()).toEqual([before]);
  });
  it("simultaneous evaluations leave exactly one live record", async () => {
    const f = await evaluate(ALL, AGING());
    await Promise.all([1, 2, 3].map(() => store.persistDeliveryFindings(manager, ALL, f, ASOF)));
    expect(await live()).toHaveLength(1);
  });
});

describe("authorization and restricted viewers", () => {
  it("persisting needs delivery.manage_risks; an explicit grant is enough, a supervisor without it is refused", async () => {
    const f = await evaluate(ALL, AGING());
    expect(await code(store.persistDeliveryFindings(supervisor, ALL, f, ASOF))).toBe(403);
    expect(await code(store.persistDeliveryFindings(granted, ALL, f, ASOF))).toBe(200);
    expect(await live()).toHaveLength(1);
  });
  it("a restricted viewer never persists and gets no stored records; the preview covers visible repositories only", async () => {
    const f = await evaluate(restricted(), AGING());
    expect(await code(store.persistDeliveryFindings(manager, restricted(), f, ASOF))).toBe(403);
    expect(await prisma.riskRecord.count({ where: { scopeName: { startsWith: "p5d/" } } })).toBe(0);
    await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF);
    expect(await store.listDeliveryRisks(manager, restricted(), {}, 1, 50)).toMatchObject({ risks: [], total: 0 });
    const rec = (await live())[0];
    expect(await code(store.transitionDeliveryRisk(manager, restricted(), { action: "acknowledge", id: rec.id, version: rec.version }))).toBe(403);
    expect(await code(store.deliveryRiskHistory(manager, restricted(), rec.id))).toBe(403);
  });
  it("only delivery records can be changed through the delivery store", async () => {
    const other = await prisma.riskRecord.create({ data: { dedupeKey: "excessive_wip|squad|p5d/other", ruleId: "excessive_wip", scopeType: "squad", scopeName: "p5d/other", severity: "warning", value: 1, threshold: 1, unit: "ratio", explanation: "x", evidence: {}, evaluationPeriod: "current", dataAsOf: ASOF, recommendation: "r" } });
    expect(await code(store.transitionDeliveryRisk(manager, ALL, { action: "acknowledge", id: other.id, version: 1 }))).toBe(404);
    expect(await code(store.deliveryRiskHistory(manager, ALL, other.id))).toBe(404);
  });
});

describe("lifecycle", () => {
  it("acknowledge, dismiss (reason of at least 10 characters), reopen, resolve, with version conflicts and history", async () => {
    await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF);
    const rec = (await live())[0];
    const ack = await store.transitionDeliveryRisk(manager, ALL, { action: "acknowledge", id: rec.id, version: rec.version, note: "looking" });
    expect(ack).toMatchObject({ status: "acknowledged", version: 2 });
    expect(await code(store.transitionDeliveryRisk(manager, ALL, { action: "dismiss", id: rec.id, version: 2, reason: "short" }))).toBe(422);
    expect(await code(store.transitionDeliveryRisk(manager, ALL, { action: "dismiss", id: rec.id, version: 1, reason: "a long enough reason" }))).toBe(409);
    expect(await store.transitionDeliveryRisk(manager, ALL, { action: "dismiss", id: rec.id, version: 2, reason: "accepted: long-running branch" })).toMatchObject({ status: "dismissed", dismissedReason: "accepted: long-running branch" });
    // a dismissed record is still the one live record: re-evaluating the same breach does not add another
    await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, AGING()), ASOF);
    expect(await live()).toHaveLength(1);
    expect(await store.transitionDeliveryRisk(manager, ALL, { action: "reopen", id: rec.id, version: 3 })).toMatchObject({ status: "open" });
    expect(await store.transitionDeliveryRisk(manager, ALL, { action: "resolve", id: rec.id, version: 4 })).toMatchObject({ status: "resolved" });
    const h = await store.deliveryRiskHistory(manager, ALL, rec.id);
    expect(h.map((e) => e.kind)).toEqual(["raised", "acknowledged", "dismissed", "reopened", "resolved"]);
    const audits = await prisma.auditLog.count({ where: { resourceType: "risk_record", resourceId: String(rec.id) } });
    expect(audits).toBeGreaterThanOrEqual(5);
  });
  it("listing is paginated and filterable by rule", async () => {
    const c = defaultDeliveryConfig();
    for (const id of ["delivery_aging_unmerged_prs", "delivery_stale_source_data"] as const) c.rules[id] = { ...c.rules[id], enabled: true, threshold: id === "delivery_aging_unmerged_prs" ? 1 : 48 };
    await prisma.deliverySourceCoverage.updateMany({ where: { dataset: "pipelines" }, data: { lastSuccessAt: at(1) } });
    await store.persistDeliveryFindings(manager, ALL, await evaluate(ALL, c), ASOF);
    const page1 = await store.listDeliveryRisks(manager, ALL, {}, 1, 1);
    expect(page1.total).toBe(3); // aging alpha + stale alpha + stale beta (pipelines last fetched 30 days before asOf)
    expect(page1.risks).toHaveLength(1);
    expect((await store.listDeliveryRisks(manager, ALL, { ruleId: "delivery_stale_source_data" }, 1, 50)).total).toBe(2);
    expect((await store.listDeliveryRisks(manager, ALL, { ruleId: "not_a_rule" }, 1, 50)).total).toBe(0);
  });
});

describe("rule configuration", () => {
  it("is all OFF until saved; saving needs delivery.configure and is audited with before and after", async () => {
    expect(Object.values((await store.loadDeliveryConfig()).rules).every((r) => !r.enabled)).toBe(true);
    expect(await store.saveDeliveryConfig(manager, { rules: { delivery_aging_unmerged_prs: { enabled: true } } })).toMatchObject({ ok: false, status: 403 });
    expect(await store.saveDeliveryConfig(admin, { rules: { nope: { enabled: true } } })).toMatchObject({ ok: false, status: 422 });
    expect(await store.saveDeliveryConfig(admin, { rules: { delivery_aging_unmerged_prs: { threshold: -5 } } })).toMatchObject({ ok: false, status: 422 });
    const r = await store.saveDeliveryConfig(admin, { rules: { delivery_aging_unmerged_prs: { enabled: true, threshold: 7 } } });
    expect(r).toMatchObject({ ok: true });
    // partial update keeps other settings of the rule and other rules
    await store.saveDeliveryConfig(admin, { rules: { delivery_long_review_wait: { enabled: true } } });
    const c = await store.loadDeliveryConfig();
    expect(c.rules.delivery_aging_unmerged_prs).toMatchObject({ enabled: true, threshold: 7, ageDays: 14 });
    expect(c.rules.delivery_long_review_wait.enabled).toBe(true);
    expect(c.rules.delivery_stale_source_data.enabled).toBe(false);
    const audit = await prisma.auditLog.findMany({ where: { resourceType: "delivery_rules_config" }, orderBy: { id: "asc" } });
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ category: "delivery", action: "delivery.rules_config_changed", userId: admin.id });
    expect(JSON.parse(audit[0].beforeState as string).rules.delivery_aging_unmerged_prs.enabled).toBe(false);
    expect(JSON.parse(audit[0].afterState as string).rules.delivery_aging_unmerged_prs).toMatchObject({ enabled: true, threshold: 7 });
  });
  it("a corrupt stored value falls back to everything OFF", async () => {
    await setSetting("delivery.rules.config", { rules: { delivery_aging_unmerged_prs: { enabled: true, threshold: "high" } } });
    invalidateSettingsSnapshot();
    expect(Object.values((await store.loadDeliveryConfig()).rules).every((r) => !r.enabled)).toBe(true);
    expect(await getSetting("delivery.rules.config")).toBeDefined();
  });
});
