import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";

// Phase 4D against a real PostgreSQL: no duplicate records, idempotent replay, concurrency, audit trail, authorization, and missing-data behaviour.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) throw new Error(`Refusing to run the risk database tests against host '${host}'.`);

const { prisma } = await import("@/lib/db");
const { getPerfConfig } = await import("@/lib/performance/config");
const { setSetting } = await import("@/lib/settings");
const store = await import("./store");
const run = await import("./run");
const eng = await import("./engine");
const PERF = await getPerfConfig();

let admin: User, manager: User, supervisor: User;
const A = { restricted: false };
const code = async (p: Promise<unknown>) => { try { await p; return 200; } catch (e) { return (e as { status?: number }).status ?? 500; } };
const finding = (o: Partial<import("./engine").RiskFinding> = {}): import("./engine").RiskFinding => ({
  ruleId: "excessive_wip", title: "Excessive work in progress", status: "breached", severity: "warning", scope: { type: "squad", name: "R4-Alpha" }, value: 4, threshold: 3, unit: "ratio",
  evaluationPeriod: "current", explanation: "8 issues in progress across 2 people, which reaches the limit of 3.", evidence: { issueKeys: [], facts: { inProgress: 8 } },
  dataFreshness: { asOf: "2026-03-30", dataAgeHours: 3 }, recommendation: "Review.", dedupeKey: "excessive_wip|squad|R4-Alpha", ...o,
});
const live = () => prisma.riskRecord.findMany({ where: { dedupeKey: { startsWith: "excessive_wip|squad|R4-" }, status: { not: "resolved" } } });

async function clean() {
  await prisma.$executeRawUnsafe(`delete from risk_records where scope_name like 'R4-%'`);
  await prisma.$executeRawUnsafe(`delete from audit_logs where resource_type in ('risk_record', 'risk_config')`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'R4-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_users where name like 'R4 %'`);
  await prisma.$executeRawUnsafe(`delete from jira_statuses where name like 'R4 %'`);
  await prisma.$executeRawUnsafe(`delete from settings where key = 'risks.config'`);
  await prisma.$executeRawUnsafe(`delete from users where email like 'r4-%@test.local'`);
}
beforeEach(async () => {
  await clean();
  const u = (name: string, role: string) => prisma.user.create({ data: { name, email: `r4-${name}@test.local`, role } });
  [admin, manager, supervisor] = await Promise.all([u("admin", "admin"), u("manager", "manager"), u("supervisor", "supervisor")]);
});
afterAll(async () => { await clean(); await prisma.$disconnect(); });

describe("stored risks", () => {
  it("raises once, updates in place on re-evaluation, and never duplicates", async () => {
    const a = { user: manager, ...A };
    expect(await store.persistFindings(a, [finding()])).toMatchObject({ raised: 1 });
    expect(await store.persistFindings(a, [finding()])).toMatchObject({ raised: 0, unchanged: 1 }); // identical replay: nothing changes
    expect(await store.persistFindings(a, [finding({ value: 5, evidence: { issueKeys: [], facts: { inProgress: 10 } } })])).toMatchObject({ updated: 1 });
    expect(await store.persistFindings(a, [finding({ value: 5, evidence: { issueKeys: [], facts: { inProgress: 10 } }, dataFreshness: { asOf: "2026-03-31", dataAgeHours: 3 } })])).toMatchObject({ raised: 0 });
    const rows = await live();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ occurrences: 2, value: 5 });
  });

  it("two simultaneous evaluations still leave exactly one live record", async () => {
    const a = { user: manager, ...A };
    await Promise.all([store.persistFindings(a, [finding()]), store.persistFindings(a, [finding()]), store.persistFindings(a, [finding()])]);
    expect(await live()).toHaveLength(1);
  });

  it("records severity changes and clears a risk only on an explicit 'ok', never on unknown", async () => {
    const a = { user: manager, ...A };
    await store.persistFindings(a, [finding()]);
    await store.persistFindings(a, [finding({ severity: "critical" })]);
    const rec = (await live())[0];
    expect(rec.severity).toBe("critical");
    expect((await prisma.riskEvent.findMany({ where: { riskId: rec.id }, orderBy: { id: "asc" } })).map((e) => e.kind)).toEqual(["raised", "severity_changed"]);
    // missing data: record untouched
    const unknown = finding({ status: "unknown", severity: "unknown", value: null });
    expect(await store.persistFindings(a, [unknown])).toMatchObject({ unchanged: 1, resolved: 0 });
    expect((await live())).toHaveLength(1);
    // approaching (below the limit) does not close it either
    await store.persistFindings(a, [finding({ status: "approaching", severity: "informational" })]);
    expect((await live())).toHaveLength(1);
    // the condition clears
    expect(await store.persistFindings(a, [finding({ status: "ok", severity: "unknown" })])).toMatchObject({ resolved: 1 });
    expect(await live()).toHaveLength(0);
    // recurrence is a NEW record; the old one stays as history
    await store.persistFindings(a, [finding()]);
    expect(await prisma.riskRecord.count({ where: { scopeName: "R4-Alpha" } })).toBe(2);
  });

  it("acknowledge, dismiss (reason required), reopen and resolve are attributed, versioned and audited", async () => {
    const a = { user: manager, ...A };
    await store.persistFindings(a, [finding()]);
    let r = (await store.listRisks(a))[0];
    r = await store.acknowledgeRisk(a, r.id, r.version, "looking");
    expect(r.status).toBe("acknowledged");
    expect(await code(store.dismissRisk(a, r.id, r.version, "short"))).toBe(422);
    r = await store.dismissRisk(a, r.id, r.version, "Known and planned for next quarter");
    expect(r).toMatchObject({ status: "dismissed", dismissedReason: "Known and planned for next quarter" });
    // a dismissed risk is not duplicated by the next evaluation
    await store.persistFindings(a, [finding()]);
    expect(await live()).toHaveLength(1);
    expect(await code(store.acknowledgeRisk(a, r.id, r.version, null))).toBe(409); // cannot acknowledge a dismissed risk
    r = await store.reopenRisk(a, r.id, r.version);
    expect(r.status).toBe("open");
    // stale version loses
    expect(await code(store.resolveRisk(a, r.id, r.version - 1, null))).toBe(409);
    r = await store.resolveRisk(a, r.id, r.version, "done");
    expect(r.status).toBe("resolved");
    const hist = await store.riskHistory(a, r.id);
    expect(hist.map((h) => h.kind)).toEqual(["raised", "acknowledged", "dismissed", "reopened", "resolved"]);
    expect(hist.find((h) => h.kind === "dismissed")).toMatchObject({ by: "manager", note: "Known and planned for next quarter" });
    expect(await prisma.auditLog.count({ where: { resourceType: "risk_record", resourceId: String(r.id) } })).toBeGreaterThanOrEqual(5);
  });

  it("two people acting on the same version: one wins", async () => {
    const a = { user: manager, ...A };
    await store.persistFindings(a, [finding()]);
    const r = (await store.listRisks(a))[0];
    const res = (await Promise.all([code(store.acknowledgeRisk(a, r.id, r.version, null)), code(store.dismissRisk({ user: admin, ...A }, r.id, r.version, "A valid long enough reason"))])).sort();
    expect(res).toEqual([200, 409]);
  });

  it("enforces authorization: supervisors view only, restricted viewers get no stored records", async () => {
    await store.persistFindings({ user: admin, ...A }, [finding()]);
    const r = (await store.listRisks({ user: supervisor, ...A }))[0];
    expect(await code(store.acknowledgeRisk({ user: supervisor, ...A }, r.id, r.version, null))).toBe(403);
    expect(await code(store.persistFindings({ user: supervisor, ...A }, [finding()]))).toBe(403);
    expect(await code(store.listRisks({ user: manager, restricted: true }))).toBe(403);
    expect(await code(store.persistFindings({ user: manager, restricted: true }, [finding()]))).toBe(403);
    expect(await code(store.riskHistory({ user: manager, restricted: true }, r.id))).toBe(403);
  });

  it("filters by severity and status and reports the squad distribution", async () => {
    const a = { user: manager, ...A };
    await store.persistFindings(a, [finding(), finding({ ruleId: "concentrated_ownership", severity: "critical", dedupeKey: "concentrated_ownership|squad|R4-Alpha" }), finding({ scope: { type: "squad", name: "R4-Beta" }, dedupeKey: "excessive_wip|squad|R4-Beta" })]);
    expect((await store.listRisks(a, { severity: ["critical"] })).map((r) => r.ruleId)).toEqual(["concentrated_ownership"]);
    expect((await store.listRisks(a, { squad: "R4-Beta" }))).toHaveLength(1);
    expect((await store.riskDistribution(a)).filter((d) => d.squad.startsWith("R4-")).reduce((s, d) => s + d.count, 0)).toBe(3);
  });
});

describe("configuration and evaluation", () => {
  const ctx = (user: User, ids: number[], restricted = false) => ({ user, visibleIds: restricted ? ids : null, restricted, people: ids.map((id) => ({ id, name: `R4 ${id}`, squad: "R4-Alpha" as string | null })), cfg: { useIndonesianHolidays: false, indonesianHolidays: [] }, perf: PERF });

  it("defaults to everything OFF, evaluates and reads nothing when nothing is on", async () => {
    expect((await run.loadRiskConfig()).rules.excessive_wip.enabled).toBe(false);
    expect(await run.evaluateSquads(ctx(admin, []), await run.loadRiskConfig())).toEqual([]);
  });

  it("only an administrator can change settings, and the change is audited with before and after", async () => {
    const cfg = { rules: { excessive_wip: { enabled: true, threshold: 4 } } };
    expect(await run.saveRiskConfig(manager, cfg)).toMatchObject({ ok: false, status: 403 });
    expect(await run.saveRiskConfig(admin, { rules: { excessive_wip: { threshold: -5 } } })).toMatchObject({ ok: false, status: 422 });
    expect(await run.saveRiskConfig(admin, cfg)).toMatchObject({ ok: true });
    expect((await run.loadRiskConfig()).rules.excessive_wip).toMatchObject({ enabled: true, threshold: 4 });
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "risks.config_changed" } });
    expect(JSON.parse(log.beforeState!).rules.excessive_wip.enabled).toBe(false);
    expect(JSON.parse(log.afterState!).rules.excessive_wip.enabled).toBe(true);
    await setSetting("risks.config", "garbage");
    expect((await run.loadRiskConfig()).rules.excessive_wip.enabled).toBe(false); // unreadable settings mean OFF
  });

  it("evaluates an enabled rule from the viewer's visible issues only", async () => {
    const st = await prisma.jiraStatus.create({ data: { name: "R4 In Progress", statusCategory: "indeterminate" } });
    const mk = (n: string) => prisma.jiraUser.create({ data: { name: `R4 ${n}`, squad: "R4-Alpha" } });
    const [vis, hid] = [await mk("vis"), await mk("hid")];
    for (let n = 1; n <= 6; n++) await prisma.jiraIssue.create({ data: { issueKey: `R4-${n}`, assigneeId: n <= 3 ? vis.id : hid.id, statusId: st.id, createdDate: new Date("2026-03-20T00:00:00Z") } });
    const config = eng.parseRiskConfig({ rules: { excessive_wip: { enabled: true, threshold: 3, minSample: 3 } } });
    if (!config.ok) throw new Error(config.message);
    const full = await run.evaluateSquads(ctx(admin, [vis.id, hid.id]), config.config, "2026-03-30");
    expect(full.find((f) => f.scope.name === "R4-Alpha")).toMatchObject({ status: "breached", value: 3 }); // 6 issues / 2 people
    const restricted = await run.evaluateSquads(ctx(manager, [vis.id], true), config.config, "2026-03-30");
    expect(restricted.find((f) => f.scope.name === "R4-Alpha")).toMatchObject({ status: "breached", value: 3, evidence: { facts: { inProgress: 3, people: 1 } } }); // only the visible 3 issues / 1 person
  });
});
