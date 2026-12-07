import { describe, expect, it } from "vitest";
import {
  APPROACHING, dedupeKeyFor, defaultQualityConfig, evaluateQualityRules, MAX_RELEASES_PER_EVALUATION, parseQualityConfig, QUALITY_RULE_IDS, QUALITY_RULES, recordAction, scopeNameOf, summarizeFindings,
  type QualityRuleId, type QualityRulesConfig, type ReleaseFacts,
} from "./engine";

const ASOF = new Date("2026-11-01T12:00:00Z");
const D = (iso: string) => new Date(`${iso}T00:00:00Z`);
const facts = (over: Partial<ReleaseFacts> = {}): ReleaseFacts => ({
  releaseId: 7, projectKey: "ALLO", name: "1.2.0", dataAgeHours: 3,
  regression: { state: "ok", takenAt: "2026-10-20", planned: 20, executed: 14, blocked: 2, skipped: 1 },
  defects: { available: true, criticalMapped: true, truncated: false, openCritical: 0, openCriticalKeys: [], associated: 8, unclassified: 0, items: [] },
  qa: { state: "report", approved: true },
  requirements: { state: "ok", reason: null, eligible: 10, withoutExecuted: 2 },
  execution: { state: "ok", reason: null, planned: 20, blocked: 2 },
  evidence: { reportLinked: true, evidenceRefs: 5, associatedDefects: 8, coverageReady: true }, ...over,
});
const cfg = (id: QualityRuleId, patch: Record<string, unknown> = {}): QualityRulesConfig => { const c = defaultQualityConfig(); c.rules[id] = { ...c.rules[id], enabled: true, ...patch }; return c; };
const run = (id: QualityRuleId, f: ReleaseFacts, patch: Record<string, unknown> = {}) => evaluateQualityRules({ releases: [f] }, cfg(id, patch), ASOF)[0];

describe("defaults and configuration", () => {
  it("every rule is OFF by default and nothing is produced", () => {
    expect(QUALITY_RULE_IDS).toHaveLength(9);
    expect(Object.values(defaultQualityConfig().rules).every((r) => !r.enabled)).toBe(true);
    expect(evaluateQualityRules({ releases: [facts()] }, defaultQualityConfig(), ASOF)).toEqual([]);
    expect(parseQualityConfig(undefined)).toMatchObject({ ok: true });
    expect(parseQualityConfig({})).toMatchObject({ ok: true });
  });
  it("is strict: unknown rule ids and settings, wrong types and out-of-range values are rejected", () => {
    expect(parseQualityConfig({ rules: { nope: { enabled: true } } })).toMatchObject({ ok: false, message: "Unknown rule nope." });
    expect(parseQualityConfig({ rules: { quality_missing_qa_signoff: { enabled: "yes" } } })).toMatchObject({ ok: false });
    expect(parseQualityConfig({ rules: { quality_missing_qa_signoff: { threshold: -1 } } })).toMatchObject({ ok: false });
    expect(parseQualityConfig({ rules: { quality_high_blocked_tests: { threshold: 101 } } })).toMatchObject({ ok: false }); // percent
    expect(parseQualityConfig({ rules: { quality_missing_qa_signoff: { bogus: 1 } } })).toMatchObject({ ok: false });
    expect(parseQualityConfig({ rules: { quality_missing_qa_signoff: { minSample: 3 } } })).toMatchObject({ ok: false }); // no minSample for this rule
    expect(parseQualityConfig({ rules: { quality_high_blocked_tests: { windowDays: 3 } } })).toMatchObject({ ok: false });
    expect(parseQualityConfig({ rules: { quality_rising_production_escapes: { windowDays: 0 } } })).toMatchObject({ ok: false });
    expect(parseQualityConfig({ rules: { quality_high_blocked_tests: { severity: "fatal" } } })).toMatchObject({ ok: false });
    expect(parseQualityConfig([])).toMatchObject({ ok: false });
    const ok = parseQualityConfig({ rules: { quality_high_blocked_tests: { enabled: true, threshold: 15, minSample: 20, severity: "critical" } } });
    expect(ok.ok && ok.config.rules.quality_high_blocked_tests).toMatchObject({ enabled: true, threshold: 15, minSample: 20, severity: "critical" });
  });
  it("persistence keys: scope name '<project>: <version>' truncated to 100, one dedupe key per rule and release", () => {
    expect(scopeNameOf("ALLO", "1.2.0")).toBe("ALLO: 1.2.0");
    expect(scopeNameOf("ALLO", "x".repeat(300))).toHaveLength(100);
    expect(dedupeKeyFor("quality_missing_qa_signoff", 7)).toBe("quality_missing_qa_signoff|release|7");
    const f = run("quality_missing_qa_signoff", facts({ qa: { state: "report", approved: false } }));
    expect(f.dedupeKey).toBe("quality_missing_qa_signoff|release|7");
    expect(f.scope).toEqual({ type: "release", name: "ALLO: 1.2.0" });
    expect(MAX_RELEASES_PER_EVALUATION).toBe(50);
    for (const id of QUALITY_RULE_IDS) expect(id.length).toBeLessThanOrEqual(40);
  });
  it("is deterministic and sorted by release then rule", () => {
    const c = defaultQualityConfig();
    for (const id of QUALITY_RULE_IDS) c.rules[id].enabled = true;
    const inputs = { releases: [facts({ releaseId: 9, name: "B" }), facts({ releaseId: 3, name: "A" })] };
    const a = evaluateQualityRules(inputs, c, ASOF);
    expect(JSON.stringify(evaluateQualityRules(inputs, c, ASOF))).toBe(JSON.stringify(a));
    expect(a.map((f) => f.scope.name).slice(0, 10)).toEqual([...Array(9).fill("ALLO: A"), "ALLO: B"]);
  });
  it("recommendations are advisory prompts, never causes", () => {
    for (const r of Object.values(QUALITY_RULES)) { expect(r.recommendation).toMatch(/^Prompt to investigate/); expect(r.recommendation).not.toMatch(/because|caused by|root cause/i); }
    expect(APPROACHING).toBe(0.8);
  });
});

describe("quality_unexecuted_critical_regression", () => {
  const id = "quality_unexecuted_critical_regression";
  it("not executed = planned - executed - blocked - skipped; below / approaching / at / above the threshold", () => {
    const f = (executed: number) => facts({ regression: { state: "ok", takenAt: "2026-10-20", planned: 20, executed, blocked: 2, skipped: 1 } });
    expect(run(id, f(16), { threshold: 3 })).toMatchObject({ status: "ok", value: 1 });
    expect(run(id, f(14), { threshold: 3 })).toMatchObject({ status: "breached", value: 3 });
    expect(run(id, f(13), { threshold: 3 })).toMatchObject({ status: "breached", value: 4 });
    expect(run(id, f(14), { threshold: 3.5 })).toMatchObject({ status: "approaching", value: 3 }); // 3 >= 0.8 * 3.5
  });
  it("says criticality is not available", () => {
    const f = run(id, facts(), { threshold: 1 });
    expect(f.explanation).toMatch(/Criticality of a test is not available/);
    expect(f.evidence.facts.criticalityKnown).toBe("no");
  });
  it("unknown without a snapshot, for restricted viewers, with unstated counts, below minSample, or inconsistent counts", () => {
    expect(run(id, facts({ regression: { state: "none", takenAt: null, planned: null, executed: null, blocked: null, skipped: null } })).status).toBe("unknown");
    expect(run(id, facts({ regression: { state: "restricted", takenAt: null, planned: null, executed: null, blocked: null, skipped: null } })).status).toBe("unknown");
    expect(run(id, facts({ regression: { state: "ok", takenAt: "2026-10-20", planned: 20, executed: 10, blocked: null, skipped: 1 } })).status).toBe("unknown");
    expect(run(id, facts(), { minSample: 30 }).status).toBe("unknown");
    expect(run(id, facts({ regression: { state: "ok", takenAt: "2026-10-20", planned: 5, executed: 5, blocked: 1, skipped: 1 } })).status).toBe("unknown");
  });
});

describe("quality_unresolved_critical_defects", () => {
  const id = "quality_unresolved_critical_defects";
  const d = (n: number, over: Partial<ReleaseFacts["defects"]> = {}) => facts({ defects: { ...facts().defects, openCritical: n, openCriticalKeys: Array.from({ length: n }, (_, i) => `A-${i + 1}`), ...over } });
  it("below / at / above, approaching at 80%", () => {
    expect(run(id, d(0), { threshold: 5 })).toMatchObject({ status: "ok", value: 0 });
    expect(run(id, d(3), { threshold: 5 })).toMatchObject({ status: "ok" });
    expect(run(id, d(4), { threshold: 5 })).toMatchObject({ status: "approaching", severity: "informational" });
    expect(run(id, d(5), { threshold: 5 })).toMatchObject({ status: "breached", severity: "critical" });
    expect(run(id, d(6), { threshold: 5 })).toMatchObject({ status: "breached" });
    expect(run(id, d(2), { threshold: 5 }).evidence.issueKeys).toEqual(["A-1", "A-2"]);
  });
  it("unknown when severity_critical is unmapped or no defect type is mapped; a truncated set can only raise", () => {
    expect(run(id, d(0, { criticalMapped: false })).status).toBe("unknown");
    expect(run(id, d(0, { available: false })).status).toBe("unknown");
    expect(run(id, d(0, { truncated: true })).status).toBe("unknown");
    expect(run(id, d(2, { truncated: true }), { threshold: 1 }).status).toBe("breached");
  });
});

describe("quality_missing_qa_signoff", () => {
  const id = "quality_missing_qa_signoff";
  it("breached without an approving sign-off, ok with one, unknown for restricted viewers or without a report", () => {
    expect(run(id, facts({ qa: { state: "report", approved: false } }))).toMatchObject({ status: "breached", value: 1 });
    expect(run(id, facts({ qa: { state: "report", approved: true } }))).toMatchObject({ status: "ok", value: 0 });
    expect(run(id, facts({ qa: { state: "restricted", approved: false } })).status).toBe("unknown");
    expect(run(id, facts({ qa: { state: "no_report", approved: false } })).status).toBe("unknown");
  });
});

describe("quality_incomplete_requirement_coverage", () => {
  const id = "quality_incomplete_requirement_coverage";
  const r = (eligible: number, without: number | null) => facts({ requirements: { state: "ok", reason: null, eligible, withoutExecuted: without } });
  it("percent boundaries: below, approaching at 80%, at, above", () => {
    expect(run(id, r(10, 1), { threshold: 50, minSample: 5 })).toMatchObject({ status: "ok", value: 10 });
    expect(run(id, r(10, 4), { threshold: 50, minSample: 5 })).toMatchObject({ status: "approaching", value: 40 });
    expect(run(id, r(10, 5), { threshold: 50, minSample: 5 })).toMatchObject({ status: "breached", value: 50 });
    expect(run(id, r(10, 8), { threshold: 50, minSample: 5 })).toMatchObject({ status: "breached" });
  });
  it("minSample and missing evidence give unknown, never ok and never 100%", () => {
    expect(run(id, r(4, 4), { minSample: 5 }).status).toBe("unknown");
    expect(run(id, r(10, null)).status).toBe("unknown");
    expect(run(id, facts({ requirements: { state: "unavailable", reason: "No evidence", eligible: 0, withoutExecuted: null } })).status).toBe("unknown");
    expect(run(id, r(0, 0), { minSample: 1 }).status).toBe("unknown");
    expect(run(id, r(10, null)).value).toBeNull();
  });
});

describe("quality_high_blocked_tests", () => {
  const id = "quality_high_blocked_tests";
  const e = (planned: number | null, blocked: number | null, state: "ok" | "unknown" | "restricted" = "ok") => facts({ execution: { state, reason: "n/a", planned, blocked } });
  it("percent boundaries with minSample on planned", () => {
    expect(run(id, e(20, 1), { threshold: 10, minSample: 10 })).toMatchObject({ status: "ok", value: 5 });
    expect(run(id, e(20, 2), { threshold: 10, minSample: 10 })).toMatchObject({ status: "breached", value: 10 });
    expect(run(id, e(100, 8), { threshold: 10, minSample: 10 })).toMatchObject({ status: "approaching", value: 8 });
    expect(run(id, e(100, 9), { threshold: 10, minSample: 10 })).toMatchObject({ status: "approaching", value: 9 });
    expect(run(id, e(9, 9), { threshold: 10, minSample: 10 }).status).toBe("unknown");
  });
  it("unknown without a snapshot, for restricted viewers, or with unstated blocked; zero planned is Unknown, not 0%", () => {
    expect(run(id, e(null, null, "unknown")).status).toBe("unknown");
    expect(run(id, e(20, 2, "restricted")).status).toBe("unknown");
    expect(run(id, e(20, null)).status).toBe("unknown");
    expect(run(id, e(0, 0), { minSample: 1 })).toMatchObject({ status: "unknown", value: null });
  });
});

describe("quality_stale_regression_evidence", () => {
  const id = "quality_stale_regression_evidence";
  const at = (takenAt: string | null, state: "ok" | "none" | "restricted" = "ok") => facts({ regression: { state, takenAt, planned: 10, executed: 10, blocked: 0, skipped: 0 } });
  it("breached only when strictly older than the threshold; approaching from 80%", () => {
    expect(run(id, at("2026-10-12"), { threshold: 20 })).toMatchObject({ status: "approaching", value: 20 }); // exactly at the limit is not yet stale
    expect(run(id, at("2026-10-11"), { threshold: 20 })).toMatchObject({ status: "breached", value: 21 });
    expect(run(id, at("2026-10-16"), { threshold: 20 })).toMatchObject({ status: "approaching", value: 16 });
    expect(run(id, at("2026-10-17"), { threshold: 20 })).toMatchObject({ status: "ok", value: 15 });
    expect(run(id, at("2026-11-01"), { threshold: 20 })).toMatchObject({ status: "ok", value: 0 });
  });
  it("missing evidence is Unknown, not stale", () => {
    expect(run(id, at(null, "none")).status).toBe("unknown");
    expect(run(id, at(null, "restricted")).status).toBe("unknown");
  });
});

describe("quality_rising_production_escapes", () => {
  const id = "quality_rising_production_escapes";
  // asOf 2026-11-01, window 30: recent = [10-02, 11-01), previous = [09-02, 10-02)
  const item = (iso: string, escape: boolean, classified = true) => ({ createdAt: D(iso), escape, classified });
  const withItems = (items: ReturnType<typeof item>[], over: Partial<ReleaseFacts["defects"]> = {}) => facts({ defects: { ...facts().defects, items, ...over } });
  const recent = (n: number, esc: number) => Array.from({ length: n }, (_, i) => item("2026-10-10", i < esc));
  const prev = (n: number, esc: number) => Array.from({ length: n }, (_, i) => item("2026-09-10", i < esc));
  it("increase against the previous equal window: below / at / above", () => {
    expect(run(id, withItems([...recent(3, 1), ...prev(3, 1)]), { threshold: 2, minSample: 3 })).toMatchObject({ status: "ok", value: 0 });
    expect(run(id, withItems([...recent(3, 2), ...prev(3, 1)]), { threshold: 2, minSample: 3 })).toMatchObject({ status: "ok", value: 1 });
    expect(run(id, withItems([...recent(3, 3), ...prev(3, 1)]), { threshold: 2, minSample: 3 })).toMatchObject({ status: "breached", value: 2 });
    expect(run(id, withItems([...recent(4, 4), ...prev(3, 0)]), { threshold: 2, minSample: 3 })).toMatchObject({ status: "breached", value: 4 });
  });
  it("approaching at 80% of the threshold", () => {
    expect(run(id, withItems([...recent(5, 4), ...prev(3, 0)]), { threshold: 5, minSample: 3 })).toMatchObject({ status: "approaching", value: 4 });
  });
  it("minSample over both windows; below it is unknown", () => {
    expect(run(id, withItems([...recent(1, 1), ...prev(1, 0)]), { threshold: 1, minSample: 3 }).status).toBe("unknown");
    expect(run(id, withItems([item("2026-06-01", true), item("2026-06-02", true), item("2026-06-03", true)]), { minSample: 1 }).status).toBe("unknown"); // outside both windows
  });
  it("unclassified defects in the windows can raise but never clear (no all-clear on incomplete evidence)", () => {
    const items = [...recent(3, 0), item("2026-10-12", false, false), ...prev(2, 0)];
    expect(run(id, withItems(items), { threshold: 2, minSample: 3 }).status).toBe("unknown");
    const breach = [...recent(3, 3), item("2026-10-12", false, false), ...prev(2, 0)];
    expect(run(id, withItems(breach), { threshold: 2, minSample: 3 }).status).toBe("breached");
    expect(run(id, withItems([...recent(3, 0), ...prev(2, 0)], { truncated: true }), { minSample: 3 }).status).toBe("unknown");
    expect(run(id, withItems([], { available: false })).status).toBe("unknown");
  });
  it("respects windowDays", () => {
    const items = [item("2026-10-25", true), item("2026-10-26", true), item("2026-10-20", false), item("2026-10-05", false)];
    expect(run(id, withItems(items), { threshold: 2, minSample: 3, windowDays: 10 })).toMatchObject({ status: "breached", value: 2 });
  });
});

describe("quality_incomplete_defect_classification", () => {
  const id = "quality_incomplete_defect_classification";
  const d = (associated: number, unclassified: number, over: Partial<ReleaseFacts["defects"]> = {}) => facts({ defects: { ...facts().defects, associated, unclassified, ...over } });
  it("percent boundaries and minSample", () => {
    expect(run(id, d(10, 1), { threshold: 30, minSample: 3 })).toMatchObject({ status: "ok", value: 10 });
    expect(run(id, d(10, 3), { threshold: 35, minSample: 3 })).toMatchObject({ status: "approaching", value: 30 }); // 30 >= 0.8 * 35
    expect(run(id, d(10, 2), { threshold: 40, minSample: 3 }).status).toBe("ok");
    expect(run(id, d(10, 4), { threshold: 40, minSample: 3 })).toMatchObject({ status: "breached", value: 40 });
    expect(run(id, d(10, 5), { threshold: 40, minSample: 3 })).toMatchObject({ status: "breached" });
    expect(run(id, d(2, 2), { minSample: 3 }).status).toBe("unknown");
    expect(run(id, d(0, 0), { minSample: 1 }).status).toBe("unknown");
    expect(run(id, d(10, 0), { threshold: 25 })).toMatchObject({ status: "ok", value: 0 });
  });
  it("unknown when unmapped; a truncated set can only raise", () => {
    expect(run(id, d(10, 0, { available: false })).status).toBe("unknown");
    expect(run(id, d(10, 0, { truncated: true })).status).toBe("unknown");
    expect(run(id, d(10, 9, { truncated: true }), { threshold: 25 }).status).toBe("breached");
  });
});

describe("quality_missing_release_evidence", () => {
  const id = "quality_missing_release_evidence";
  const e = (linked: boolean | null, refs: number, defects: number, ready = true, avail = true) =>
    facts({ evidence: { reportLinked: linked, evidenceRefs: refs, associatedDefects: defects, coverageReady: ready }, defects: { ...facts().defects, available: avail } });
  it("nothing at all is breached; partly present is a warning (approaching), everything present is ok", () => {
    expect(run(id, e(false, 0, 0))).toMatchObject({ status: "breached", value: 3 });
    expect(run(id, e(true, 0, 0))).toMatchObject({ status: "approaching", value: 2, severity: "informational" });
    expect(run(id, e(false, 4, 0))).toMatchObject({ status: "approaching", value: 2 });
    expect(run(id, e(false, 4, 2))).toMatchObject({ status: "approaching", value: 1 });
    expect(run(id, e(true, 4, 2))).toMatchObject({ status: "ok", value: 0 });
  });
  it("coverage rows missing, restricted viewer or unmapped defect type: unknown, never breached", () => {
    expect(run(id, e(false, 0, 0, false)).status).toBe("unknown");
    expect(run(id, e(null, 0, 0)).status).toBe("unknown");
    expect(run(id, e(false, 0, 0, true, false)).status).toBe("unknown");
  });
});

describe("lifecycle semantics and summary", () => {
  it("breached raises, ok clears, unknown and approaching leave a record alone", () => {
    expect(recordAction({ status: "breached" })).toBe("raise");
    expect(recordAction({ status: "ok" })).toBe("clear");
    expect(recordAction({ status: "unknown" })).toBe("keep");
    expect(recordAction({ status: "approaching" })).toBe("keep");
  });
  it("evidence carries the release id used to find a release's records, and no person names", () => {
    const f = run("quality_unresolved_critical_defects", facts({ defects: { ...facts().defects, openCritical: 1, openCriticalKeys: ["A-1"] } }), { threshold: 1 });
    expect(f.evidence.facts.releaseId).toBe(7);
    expect(JSON.stringify(f)).not.toMatch(/assignee|tester/i);
  });
  it("summarizes findings by status", () => {
    const c = defaultQualityConfig(); c.rules.quality_missing_qa_signoff.enabled = true;
    const fs = evaluateQualityRules({ releases: [facts({ qa: { state: "report", approved: false } }), facts({ releaseId: 8, name: "x", qa: { state: "no_report", approved: false } })] }, c, ASOF);
    expect(summarizeFindings(c, fs)).toEqual({ enabledRules: 1, breached: 1, approaching: 0, ok: 0, unknown: 1 });
  });
});
