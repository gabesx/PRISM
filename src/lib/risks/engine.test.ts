import { describe, expect, it } from "vitest";
import { defaultRiskConfig, evaluateRisks, parseRiskConfig, recordAction, RISK_RULE_IDS, RISK_RULES, type RiskConfig, type RiskInputs, type RiskIssue, type RiskRuleId, type SprintFacts } from "./engine";

const AS_OF = "2026-03-30";
const issue = (o: Partial<RiskIssue> = {}): RiskIssue => ({ key: "R-1", priority: "Medium", assigneeId: 1, created: "2026-03-01", resolved: null, workflow: "in_progress", blocked: false, ...o });
const sprint = (n: number, carry: number, added: number, o: Partial<SprintFacts> = {}): SprintFacts => ({ id: n, name: `S${n}`, endDate: `2026-0${n}-15`, committedPoints: 100, carryOverPoints: carry, addedPoints: added, evidence: "reconstructed", ...o });
const inputs = (o: Partial<RiskInputs> = {}): RiskInputs => ({
  asOf: AS_OF, squad: "Alpha", seesUnassigned: true, wip: { issues: 10, assignees: 5, topSharePct: 30 }, active: [], blockedSignal: true, highPriorityOpen: [1, 1, 1, 1, 1],
  sprints: [sprint(1, 0, 0), sprint(2, 0, 0), sprint(3, 0, 0)], forecast: { status: "ok", outlook: "fits_all_scenarios", sprintName: "Next", reasons: [] }, dataAgeHours: 5, issuesInScope: 50, ...o,
});
const only = (id: RiskRuleId, patch: Partial<RiskConfig["rules"][RiskRuleId]> = {}): RiskConfig => {
  const c = defaultRiskConfig();
  c.rules[id] = { ...c.rules[id], enabled: true, ...patch };
  return c;
};
const run = (id: RiskRuleId, i: RiskInputs, patch = {}) => evaluateRisks(i, only(id, patch))[0];

describe("defaults and switches", () => {
  it("every rule is OFF by default and a disabled rule yields nothing", () => {
    const c = defaultRiskConfig();
    expect(RISK_RULE_IDS.every((id) => c.rules[id].enabled === false)).toBe(true);
    expect(evaluateRisks(inputs(), c)).toEqual([]);
  });
  it("documents every rule with a formula, interpretation, requirement, recommendation and limitation", () => {
    for (const id of RISK_RULE_IDS) for (const k of ["formula", "interpretation", "requires", "recommendation", "limitation"] as const) expect(RISK_RULES[id][k].length).toBeGreaterThan(10);
  });
});

describe("threshold boundaries (breached at >= limit, informational at >= 80%)", () => {
  it.each([
    ["excessive_wip", (v: number) => inputs({ wip: { issues: v * 5, assignees: 5, topSharePct: 10 } }), 3],
    ["concentrated_ownership", (v: number) => inputs({ wip: { issues: 10, assignees: 3, topSharePct: v } }), 60],
    ["stale_source_data", (v: number) => inputs({ dataAgeHours: v }), 48],
    ["unassigned_critical_issues", (v: number) => inputs({ active: Array.from({ length: v }, (_, k) => issue({ key: `U-${k}`, assigneeId: null, priority: "Critical" })) }), 1],
    ["aging_blocked_work", (v: number) => inputs({ active: Array.from({ length: v }, (_, k) => issue({ key: `B-${k}`, blocked: true, created: "2026-03-01" })) }), 1],
  ] as const)("%s", (id, make, limit) => {
    expect(run(id, make(limit)).status).toBe("breached");
    expect(run(id, make(limit)).severity).toBe(RISK_RULES[id].defaults.severity);
    expect(run(id, make(limit - 1)).status).not.toBe("breached");
    expect(run(id, make(limit + 1)).status).toBe("breached");
  });

  it("flags 'approaching' as informational, below the limit", () => {
    const f = run("stale_source_data", inputs({ dataAgeHours: 40 })); // 80% of 48 = 38.4
    expect(f).toMatchObject({ status: "approaching", severity: "informational" });
    expect(recordAction(f)).toBe("keep");
    expect(run("stale_source_data", inputs({ dataAgeHours: 30 }))).toMatchObject({ status: "ok", severity: "unknown" });
  });

  it("an issue exactly at the age limit counts; one a day younger does not", () => {
    const at = run("aging_blocked_work", inputs({ active: [issue({ blocked: true, created: "2026-03-16" })] })); // 14 days
    const under = run("aging_blocked_work", inputs({ active: [issue({ blocked: true, created: "2026-03-17" })] })); // 13 days
    expect(at.status).toBe("breached");
    expect(under.status).not.toBe("breached");
    expect(at.evidence.issueKeys).toEqual(["R-1"]);
  });
});

describe("rules that need history", () => {
  it("persistent carry-over requires ALL of the last N sprints over the limit", () => {
    const hot = [sprint(1, 30, 0), sprint(2, 31, 0), sprint(3, 45, 0)];
    expect(run("persistent_carry_over", inputs({ sprints: hot })).status).toBe("breached");
    expect(run("persistent_carry_over", inputs({ sprints: [sprint(1, 30, 0), sprint(2, 29.99, 0), sprint(3, 45, 0)] })).status).toBe("ok");
    expect(run("persistent_carry_over", inputs({ sprints: hot.slice(0, 2) })).status).toBe("unknown");
  });
  it("repeated scope increase works the same on added points", () => {
    expect(run("repeated_scope_increase", inputs({ sprints: [sprint(1, 0, 20), sprint(2, 0, 25), sprint(3, 0, 40)] })).status).toBe("breached");
    expect(run("repeated_scope_increase", inputs({ sprints: [sprint(1, 0, 20), sprint(2, 0, 19), sprint(3, 0, 40)] })).status).toBe("ok");
  });
  it("sprints with incomplete history are not used, so they cannot produce a green state", () => {
    const f = run("persistent_carry_over", inputs({ sprints: [sprint(1, 0, 0), sprint(2, 0, 0), sprint(3, 0, 0, { evidence: "incomplete" })] }));
    expect(f.status).toBe("unknown");
    expect(f.severity).toBe("unknown");
  });
  it("high-priority backlog needs growth in every week AND the limit", () => {
    expect(run("high_priority_backlog_growth", inputs({ highPriorityOpen: [1, 2, 3, 4, 5] })).status).toBe("breached");
    expect(run("high_priority_backlog_growth", inputs({ highPriorityOpen: [1, 2, 3, 4, 4] })).status).toBe("ok");
    expect(run("high_priority_backlog_growth", inputs({ highPriorityOpen: [1, 2, 3, 4, 4.9] })).status).toBe("approaching"); // rising and within 80% of the limit
    expect(run("high_priority_backlog_growth", inputs({ highPriorityOpen: [0, 0, 0, 0, 1] })).status).toBe("ok");
    expect(run("high_priority_backlog_growth", inputs({ highPriorityOpen: [1, 2, 3] })).status).toBe("unknown");
  });
  it("capacity shortfall maps the forecast outlook to severity and is unknown without a forecast", () => {
    const f = (outlook: NonNullable<RiskInputs["forecast"]>["outlook"]) => run("capacity_shortfall", inputs({ forecast: { status: "ok", outlook, sprintName: "Next", reasons: [] } }));
    expect(f("fits_typical")).toMatchObject({ status: "ok" });
    expect(f("needs_best_case")).toMatchObject({ status: "breached", severity: "warning" });
    expect(f("exceeds_all_scenarios")).toMatchObject({ status: "breached", severity: "critical" });
    expect(run("capacity_shortfall", inputs({ forecast: null })).status).toBe("unknown");
    expect(run("capacity_shortfall", inputs({ forecast: { status: "insufficient_data", outlook: null, sprintName: "Next", reasons: ["Needs at least 3 past sprints"] } })).explanation).toMatch(/insufficient data/);
  });
});

describe("missing data is never green", () => {
  it.each([
    ["excessive_wip", inputs({ wip: { issues: 2, assignees: 2, topSharePct: null } })],
    ["concentrated_ownership", inputs({ wip: { issues: 2, assignees: 2, topSharePct: null } })],
    ["aging_blocked_work", inputs({ blockedSignal: false })],
    ["unassigned_critical_issues", inputs({ seesUnassigned: false })],
    ["stale_source_data", inputs({ dataAgeHours: null })],
    ["stale_source_data", inputs({ issuesInScope: 0 })],
  ] as const)("%s is unknown", (id, i) => {
    const f = run(id, i);
    expect(f).toMatchObject({ status: "unknown", severity: "unknown", value: null });
    expect(recordAction(f)).toBe("keep"); // an existing record is neither closed nor reassuringly cleared
  });
});

describe("shape of a finding", () => {
  it("carries rule, scope, threshold, period, evidence, freshness, recommendation and a stable dedupe key", () => {
    const f = run("aging_blocked_work", inputs({ active: [issue({ blocked: true, created: "2026-01-01" })] }));
    expect(f).toMatchObject({ ruleId: "aging_blocked_work", scope: { type: "squad", name: "Alpha" }, threshold: 1, dedupeKey: "aging_blocked_work|squad|Alpha", dataFreshness: { asOf: AS_OF, dataAgeHours: 5 } });
    expect(f.evaluationPeriod).toMatch(/age >= 14/);
    expect(f.recommendation).toBeTruthy();
    expect(recordAction(f)).toBe("raise");
    expect(JSON.stringify(f.evidence)).not.toMatch(/assignee/i);
  });
  it("is deterministic", () => {
    const i = inputs({ active: [issue({ blocked: true })] });
    expect(evaluateRisks(i, only("aging_blocked_work", { ageDays: 1 }))).toEqual(evaluateRisks(structuredClone(i), only("aging_blocked_work", { ageDays: 1 })));
  });
});

describe("config parsing", () => {
  it("validates and rejects bad settings, never enabling by omission", () => {
    expect(parseRiskConfig(undefined)).toMatchObject({ ok: true });
    expect(parseRiskConfig({ rules: { excessive_wip: { enabled: true, threshold: 4 } } })).toMatchObject({ ok: true, config: { rules: { excessive_wip: { enabled: true, threshold: 4 }, concentrated_ownership: { enabled: false } } } });
    for (const bad of [{ rules: { nope: {} } }, { rules: { excessive_wip: { threshold: -1 } } }, { rules: { excessive_wip: { severity: "info" } } }, { rules: { excessive_wip: { ageDays: 3 } } }, { rules: { aging_blocked_work: { ageDays: 0 } } }, { rules: { excessive_wip: { enabled: "yes" } } }, "x"]) expect(parseRiskConfig(bad).ok).toBe(false);
  });
});
