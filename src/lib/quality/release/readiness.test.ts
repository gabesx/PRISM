import { describe, expect, it } from "vitest";
import { assessReadiness, DISCLAIMER, type QaEvidence, type ReadinessInput } from "@/lib/performance/releaseAnalytics/readiness";
import { assessQualityReadiness, countsTowardVerdict, READINESS_POLICY, type QualityInputs } from "./readiness";

const GOOD_QA: QaEvidence = { access: "granted", linked: true, overallStatus: "Pass", signoffs: [{ decision: "Approved" }], testTypes: [{ status: "Completed" }], exitCriteria: [{ result: "Met" }] };
const base = (over: Partial<ReadinessInput> = {}): ReadinessInput => ({
  scope: { total: 10, delivered: 10, cancelled: 0, notDone: 0, undetermined: 0 }, criticalOpen: 0, visibility: "full", qa: GOOD_QA,
  freshness: { syncAgeHours: 3, maxAgeHours: 36 }, versionDataStale: false, ...over,
});
/** Every quality factor passes or is a non-required Unknown (no data source exists for those two). */
const good = (): QualityInputs => ({
  requirements: { state: "ok", reason: null, eligible: 10, noEvidence: 0, plannedOnly: 0, executed: 10, design: 1, execution: 1, truncated: false, hiddenEvidence: false },
  execution: { state: "ok", reason: null, planned: 20, ran: 20, blocked: 0, skipped: 0, takenAt: "2026-11-01", evidence: "reported" },
  regression: { state: "unavailable", reason: "No per-test results source.", passed: null, failed: null, blocked: null, skipped: null, takenAt: null, evidence: "unavailable" },
  defects: { available: true, reason: null, associated: 4, classified: 4, knownAccepted: 0, knownAcceptedCriticalOpen: 0, criticalMapped: true, truncated: false, hiddenEvidence: false },
  escapes: { state: "ok", reason: null, prior: [{ releaseId: 2, name: "R2", escapes: 1 }, { releaseId: 1, name: "R1", escapes: 1 }] },
});
const status = (r: ReturnType<typeof assessQualityReadiness>, id: string) => r.factors.find((f) => f.id === id)!.status;
const withQ = (patch: (q: QualityInputs) => void, b: ReadinessInput = base()) => { const q = good(); patch(q); return assessQualityReadiness(b, q); };

describe("one engine, extended (regression against Phase 3)", () => {
  const inputs: [string, ReadinessInput][] = [
    ["all good", base()], ["critical defect", base({ criticalOpen: 2 })], ["no report", base({ qa: { access: "granted", linked: false } })], ["restricted QA", base({ qa: { access: "restricted" } })],
    ["unfinished scope", base({ scope: { total: 10, delivered: 6, cancelled: 1, notDone: 3, undetermined: 0 } })], ["no scope", base({ scope: { total: 0, delivered: 0, cancelled: 0, notDone: 0, undetermined: 0 } })],
    ["partial", base({ visibility: "partial" })], ["stale sync", base({ freshness: { syncAgeHours: 90, maxAgeHours: 36 } })], ["rejected", base({ qa: { ...GOOD_QA, signoffs: [{ decision: "Rejected" }] } as QaEvidence })],
    ["many problems", base({ criticalOpen: 1, versionDataStale: true, scope: { total: 4, delivered: 1, cancelled: 0, notDone: 3, undetermined: 0 } })],
  ];
  it.each(inputs)("with no quality inputs it reproduces assessReadiness verdict and reasons exactly: %s", (_n, i) => {
    const a = assessReadiness(i), b = assessQualityReadiness(i, null);
    expect(b.verdict).toBe(a.verdict);
    expect(b.reasons).toEqual(a.reasons);
    expect(b.disclaimer).toBe(a.disclaimer);
    expect(b.advisory).toBe(true);
    expect(b.factors.map((f) => [f.id, f.label, f.status, f.detail])).toEqual(a.factors.map((f) => [f.id, f.label, f.status, f.detail]));
    expect(b.baseVerdict).toBe(a.verdict);
  });
  it("the six base factors are the first six, unchanged, whatever the quality inputs are", () => {
    const i = base({ criticalOpen: 1 });
    const r = assessQualityReadiness(i, good());
    expect(r.factors.slice(0, 6).map((f) => [f.id, f.status, f.detail])).toEqual(assessReadiness(i).factors.map((f) => [f.id, f.status, f.detail]));
    expect(r.factors.slice(6).map((f) => f.id)).toEqual(["requirement_coverage", "test_execution", "regression_results", "known_accepted_defects", "automation_evidence", "escape_history", "defect_classification"]);
  });
  it("is advisory and carries the existing disclaimer", () => {
    const r = assessQualityReadiness(base(), good());
    expect(r.advisory).toBe(true);
    expect(r.disclaimer).toBe(DISCLAIMER);
    expect(READINESS_POLICY).toMatch(/never approves, rejects or authorizes/);
  });
});

describe("policy", () => {
  it("everything passing with only non-required Unknowns is Ready, and those two are listed as not assessed", () => {
    const r = assessQualityReadiness(base(), good());
    expect(r.verdict).toBe("ready");
    expect(status(r, "regression_results")).toBe("unknown");
    expect(status(r, "automation_evidence")).toBe("unknown");
    expect(r.notAssessed).toHaveLength(2);
    expect(r.reasons).toEqual([]);
    expect(r.factors.filter((f) => !f.required).map((f) => f.id)).toEqual(["regression_results", "automation_evidence"]);
  });
  it("a required Unknown holds the verdict at Unknown, never Ready", () => {
    for (const patch of [
      (q: QualityInputs) => { q.requirements.state = "unavailable"; },
      (q: QualityInputs) => { q.execution.state = "unknown"; },
      (q: QualityInputs) => { q.defects.available = false; },
      (q: QualityInputs) => { q.escapes = { state: "unknown", reason: "x", prior: [] }; },
      (q: QualityInputs) => { q.defects.associated = 0; q.defects.classified = 0; },
    ]) expect(withQ(patch).verdict).toBe("unknown");
  });
  it("a non-required Unknown does not hold the verdict, but a warn or fail from it always counts", () => {
    expect(withQ(() => {}).verdict).toBe("ready");
    expect(withQ((q) => { q.regression = { state: "ok", reason: null, passed: 9, failed: 1, blocked: 0, skipped: 0, takenAt: "2026-11-01", evidence: "reported" }; }).verdict).toBe("blocked");
    expect(withQ((q) => { q.regression = { state: "ok", reason: null, passed: 10, failed: 0, blocked: 2, skipped: 0, takenAt: "2026-11-01", evidence: "reported" }; }).verdict).toBe("at_risk");
  });
  it("a warn outranks an unknown, a fail outranks a warn (same precedence as Phase 3)", () => {
    const r = withQ((q) => { q.requirements.noEvidence = 2; q.requirements.executed = 8; q.execution.state = "unknown"; });
    expect(r.verdict).toBe("at_risk");
    expect(withQ((q) => { q.requirements.noEvidence = 2; q.requirements.executed = 8; }, base({ criticalOpen: 1 })).verdict).toBe("blocked");
  });
  it("a critical unresolved defect blocks (base factor) whatever the quality evidence", () => {
    expect(assessQualityReadiness(base({ criticalOpen: 1 }), good()).verdict).toBe("blocked");
  });
  it("missing required evidence is never Ready", () => {
    const q = good();
    q.requirements = { ...q.requirements, state: "unavailable", reason: "No evidence" };
    q.execution = { ...q.execution, state: "unknown" };
    expect(assessQualityReadiness(base(), q).verdict).not.toBe("ready");
    expect(assessQualityReadiness(base({ qa: { access: "granted", linked: false } }), good()).verdict).not.toBe("ready");
    expect(assessQualityReadiness(base({ visibility: "partial" }), good()).verdict).toBe("unknown");
  });
  it("countsTowardVerdict: only a non-required Unknown is left out", () => {
    expect(countsTowardVerdict({ required: false, status: "unknown" })).toBe(false);
    expect(countsTowardVerdict({ required: false, status: "warn" })).toBe(true);
    expect(countsTowardVerdict({ required: true, status: "unknown" })).toBe(true);
  });
});

describe("quality factors", () => {
  it("requirement_coverage: unknown without eligible requirements or evidence, warn with counts when any has no evidence, pass when all executed", () => {
    expect(withQ((q) => { q.requirements.eligible = 0; }).factors.find((f) => f.id === "requirement_coverage")!.status).toBe("unknown");
    expect(withQ((q) => { q.requirements.noEvidence = null; q.requirements.plannedOnly = null; q.requirements.executed = null; }).factors.find((f) => f.id === "requirement_coverage")!.status).toBe("unknown");
    const w = withQ((q) => { q.requirements.noEvidence = 3; q.requirements.executed = 7; }).factors.find((f) => f.id === "requirement_coverage")!;
    expect(w.status).toBe("warn");
    expect(w.detail).toMatch(/7 executed, 0 planned only, 3 with no evidence/);
    expect(withQ(() => {}).factors.find((f) => f.id === "requirement_coverage")!.status).toBe("pass");
    expect(withQ((q) => { q.requirements.plannedOnly = 2; q.requirements.executed = 8; }).factors.find((f) => f.id === "requirement_coverage")!.status).toBe("warn");
  });
  it("test_execution: unknown without a snapshot / restricted / zero planned; warn for not executed, blocked or skipped; pass when complete", () => {
    const ex = (patch: (q: QualityInputs) => void) => withQ(patch).factors.find((f) => f.id === "test_execution")!.status;
    expect(ex((q) => { q.execution.state = "unknown"; q.execution.planned = null; })).toBe("unknown");
    expect(ex((q) => { q.execution.state = "restricted"; })).toBe("unknown");
    expect(ex((q) => { q.execution.planned = 0; q.execution.ran = 0; })).toBe("unknown");
    expect(ex((q) => { q.execution.ran = 15; })).toBe("warn");
    expect(ex((q) => { q.execution.blocked = 1; })).toBe("warn");
    expect(ex((q) => { q.execution.skipped = 1; })).toBe("warn");
    expect(ex(() => {})).toBe("pass");
  });
  it("regression_results: Unknown 'No per-test results source' by default; fail on failures; warn on blocked; pass when clean; never required", () => {
    const reg = (patch: Partial<QualityInputs["regression"]>) => withQ((q) => { q.regression = { state: "ok", reason: null, passed: 10, failed: 0, blocked: 0, skipped: 0, takenAt: "2026-11-01", evidence: "reported", ...patch }; }).factors.find((f) => f.id === "regression_results")!;
    const none = withQ(() => {}).factors.find((f) => f.id === "regression_results")!;
    expect(none.status).toBe("unknown");
    expect(none.detail).toMatch(/No per-test results source/);
    expect(none.required).toBe(false);
    expect(reg({ failed: 1 }).status).toBe("fail");
    expect(reg({ blocked: 1 }).status).toBe("warn");
    expect(reg({}).status).toBe("pass");
    expect(reg({ blocked: null }).status).toBe("unknown");
  });
  it("known_accepted_defects: informational; warn only when one is critical and unresolved; unknown when severity is unmapped", () => {
    const k = (patch: (q: QualityInputs) => void) => withQ(patch).factors.find((f) => f.id === "known_accepted_defects")!;
    expect(k(() => {}).status).toBe("pass");
    expect(k((q) => { q.defects.knownAccepted = 2; q.defects.knownAcceptedCriticalOpen = 0; }).status).toBe("pass");
    expect(k((q) => { q.defects.knownAccepted = 2; q.defects.knownAcceptedCriticalOpen = 1; }).status).toBe("warn");
    expect(k((q) => { q.defects.knownAccepted = 2; q.defects.knownAcceptedCriticalOpen = null; q.defects.criticalMapped = false; }).status).toBe("unknown");
  });
  it("automation_evidence is always Unknown and not assessed", () => {
    const a = withQ(() => {}).factors.find((f) => f.id === "automation_evidence")!;
    expect(a).toMatchObject({ status: "unknown", required: false, evidence: "unavailable" });
    expect(a.detail).toMatch(/Not assessed/);
  });
  it("escape_history: needs 2 prior releases; warns when the latest has more escapes than the one before", () => {
    const e = (prior: { escapes: number }[]) => withQ((q) => { q.escapes = { state: "ok", reason: null, prior: prior.map((p, i) => ({ releaseId: i + 1, name: `R${i + 1}`, escapes: p.escapes })) }; }).factors.find((f) => f.id === "escape_history")!.status;
    expect(e([{ escapes: 2 }])).toBe("unknown");
    expect(e([])).toBe("unknown");
    expect(e([{ escapes: 3 }, { escapes: 1 }])).toBe("warn");
    expect(e([{ escapes: 1 }, { escapes: 1 }])).toBe("pass");
    expect(e([{ escapes: 0 }, { escapes: 4 }])).toBe("pass");
  });
  it("defect_classification: unknown with no defects, warn when any is unclassified, pass when all are", () => {
    const c = (a: number, k: number) => withQ((q) => { q.defects.associated = a; q.defects.classified = k; }).factors.find((f) => f.id === "defect_classification")!.status;
    expect(c(0, 0)).toBe("unknown");
    expect(c(4, 3)).toBe("warn");
    expect(c(4, 4)).toBe("pass");
  });
  it("hidden evidence is mentioned as a boolean, never as a count", () => {
    const r = withQ((q) => { q.defects.hiddenEvidence = true; q.defects.associated = 5; q.defects.classified = 4; });
    expect(r.factors.find((f) => f.id === "defect_classification")!.detail).toMatch(/Part of this evidence is outside your visibility\./);
  });
  it("every factor states an evidence class and a required flag; Unknown factors are 'unavailable'", () => {
    const r = withQ(() => {});
    for (const f of r.factors) { expect(typeof f.required).toBe("boolean"); expect(f.evidence).toBeTruthy(); if (f.status === "unknown") expect(f.evidence).toBe("unavailable"); }
  });
});
