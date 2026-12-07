import { describe, expect, it } from "vitest";
import { assessReadiness, DISCLAIMER, type QaEvidence, type ReadinessInput } from "./readiness";

const GOOD_QA: QaEvidence = { access: "granted", linked: true, overallStatus: "Pass", signoffs: [{ decision: "Approved" }], testTypes: [{ status: "Completed" }], exitCriteria: [{ result: "Met" }] };
const base = (over: Partial<ReadinessInput> = {}): ReadinessInput => ({
  scope: { total: 10, delivered: 10, cancelled: 0, notDone: 0, undetermined: 0 }, criticalOpen: 0, visibility: "full", qa: GOOD_QA,
  freshness: { syncAgeHours: 3, maxAgeHours: 36 }, versionDataStale: false, ...over,
});
const status = (r: ReturnType<typeof assessReadiness>, id: string) => r.factors.find((x) => x.id === id)!.status;

describe("verdict", () => {
  it("is Ready only when every factor passes, and is always advisory", () => {
    const r = assessReadiness(base());
    expect(r.verdict).toBe("ready");
    expect(r.advisory).toBe(true);
    expect(r.disclaimer).toBe(DISCLAIMER);
    expect(r.reasons).toEqual([]);
  });
  it("an unresolved critical defect blocks, whatever else is true", () => {
    expect(assessReadiness(base({ criticalOpen: 1 })).verdict).toBe("blocked");
    expect(assessReadiness(base({ criticalOpen: 1, qa: { access: "restricted" } })).verdict).toBe("blocked");
  });
  it("a rejected sign-off or a Fail overall status blocks", () => {
    expect(assessReadiness(base({ qa: { ...GOOD_QA, signoffs: [{ decision: "Approved" }, { decision: "Rejected" }] } as QaEvidence })).verdict).toBe("blocked");
    expect(assessReadiness(base({ qa: { ...GOOD_QA, overallStatus: "Fail" } as QaEvidence })).verdict).toBe("blocked");
  });
  it("unfinished scope is At risk, and outranks missing evidence", () => {
    expect(assessReadiness(base({ scope: { total: 10, delivered: 8, cancelled: 0, notDone: 2, undetermined: 0 } })).verdict).toBe("at_risk");
    expect(assessReadiness(base({ scope: { total: 10, delivered: 8, cancelled: 0, notDone: 2, undetermined: 0 }, qa: { access: "granted", linked: false } })).verdict).toBe("at_risk");
  });
  it("pending sign-off, approval with conditions, unmet exit criteria and open test types are At risk", () => {
    for (const qa of [
      { ...GOOD_QA, signoffs: [{ decision: "Pending" }] },
      { ...GOOD_QA, signoffs: [{ decision: "Approved with conditions" }] },
      { ...GOOD_QA, exitCriteria: [{ result: "Not met" }] },
      { ...GOOD_QA, exitCriteria: [{ result: "Partially met" }] },
      { ...GOOD_QA, testTypes: [{ status: "In Progress" }] },
      { ...GOOD_QA, testTypes: [{ status: "Blocked" }] },
      { ...GOOD_QA, overallStatus: "Conditional Pass" },
    ] as QaEvidence[]) expect(assessReadiness(base({ qa })).verdict).toBe("at_risk");
  });
});

describe("missing evidence is Unknown, never Ready", () => {
  it.each([
    ["no linked report", base({ qa: { access: "granted", linked: false } })],
    ["QA outside the viewer's visibility", base({ qa: { access: "restricted" } })],
    ["a linked report with no sign-off", base({ qa: { ...GOOD_QA, signoffs: [] } as QaEvidence })],
    ["a linked report with no test evidence", base({ qa: { ...GOOD_QA, overallStatus: "", testTypes: [], exitCriteria: [] } as QaEvidence })],
    ["no issues in the version", base({ scope: { total: 0, delivered: 0, cancelled: 0, notDone: 0, undetermined: 0 } })],
    ["issues whose state cannot be established", base({ scope: { total: 10, delivered: 9, cancelled: 0, notDone: 0, undetermined: 1 } })],
    ["no sync on record", base({ freshness: { syncAgeHours: null, maxAgeHours: 36 } })],
    ["a stale sync", base({ freshness: { syncAgeHours: 80, maxAgeHours: 36 } })],
    ["a partly visible release", base({ visibility: "partial" })],
    ["stale version data", base({ versionDataStale: true })],
  ])("%s", (_n, input) => {
    const r = assessReadiness(input);
    expect(r.verdict).toBe("unknown");
    expect(r.reasons.length).toBeGreaterThan(0);
  });
  it("Done issues alone never produce a QA pass, and QA sign-off alone never produces Ready without scope evidence", () => {
    const noQa = assessReadiness(base({ qa: { access: "granted", linked: false } }));
    expect(status(noQa, "qa_signoff")).toBe("unknown");
    const noScope = assessReadiness(base({ scope: { total: 0, delivered: 0, cancelled: 0, notDone: 0, undetermined: 0 } }));
    expect(noScope.verdict).not.toBe("ready");
  });
});

describe("denominator and explanation", () => {
  it("cancelled work leaves the denominator and is stated", () => {
    const r = assessReadiness(base({ scope: { total: 10, delivered: 8, cancelled: 2, notDone: 0, undetermined: 0 } }));
    expect(r.verdict).toBe("ready");
    expect(r.factors.find((x) => x.id === "scope")!.detail).toMatch(/8 of 8 .*2 cancelled excluded/);
  });
  it("lists reasons worst first", () => {
    const r = assessReadiness(base({ criticalOpen: 2, scope: { total: 10, delivered: 5, cancelled: 0, notDone: 5, undetermined: 0 }, versionDataStale: true }));
    expect(r.reasons[0]).toMatch(/^Unresolved critical defects/);
    expect(r.reasons[1]).toMatch(/^Scope completion/);
    expect(r.reasons[2]).toMatch(/^Data completeness/);
  });
  it("QA 'Approved' says it is QA's decision, not release approval", () => {
    expect(assessReadiness(base()).factors.find((x) => x.id === "qa_signoff")!.detail).toMatch(/not release approval/);
  });
});
