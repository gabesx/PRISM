import { describe, expect, it } from "vitest";
import { emptyMappings } from "../mappings";
import { deriveRef, deriveState, mapProgressPoints, type IssueFacts } from "./derive";
import { listTestResultsAdapters, registerTestResultsAdapter, resetTestResultsAdapters, resolveTestResultsAdapter, stubTestResultsAdapter, NO_TEST_RESULTS_REASON } from "./contracts";

const M = () => ({ ...emptyMappings(), link_tests: ["Test"], test_execution_type: ["Test Execution"], test_type: ["Test"], defect_type: ["Defect Task"] });
const issue = (key: string, over: Partial<IssueFacts> = {}): IssueFacts => ({ key, typeName: "Story", statusName: "To Do", statusCategory: "new", resolution: null, resolutionDate: null, statusExcluded: false, ...over });
const exec = (key: string, over: Partial<IssueFacts> = {}) => issue(key, { typeName: "Test Execution", ...over });
const D1 = new Date("2026-03-01T10:00:00Z");

describe("deriveState", () => {
  it("done category with a real resolution is executed (activity completed, not passed)", () => {
    expect(deriveState({ statusName: "Done", statusCategory: "done", resolution: "Done", statusExcluded: false })).toBe("executed");
  });
  it("done category with a cancel-family resolution is cancelled, whatever the apostrophe", () => {
    expect(deriveState({ statusName: "Done", statusCategory: "done", resolution: "Won’t Do", statusExcluded: false })).toBe("cancelled");
    expect(deriveState({ statusName: "Closed", statusCategory: "done", resolution: "Duplicate", statusExcluded: false })).toBe("cancelled");
  });
  it("an excluded status name is cancelled", () => {
    expect(deriveState({ statusName: "Cancelled", statusCategory: "new", resolution: null, statusExcluded: true })).toBe("cancelled");
  });
  it("other known categories are planned", () => {
    expect(deriveState({ statusName: "To Do", statusCategory: "new", resolution: null, statusExcluded: false })).toBe("planned");
    expect(deriveState({ statusName: "In Progress", statusCategory: "indeterminate", resolution: null, statusExcluded: false })).toBe("planned");
  });
  it("unmapped status, or Done with no known resolution, is unknown (never promoted)", () => {
    expect(deriveState({ statusName: "Weird", statusCategory: null, resolution: null, statusExcluded: false })).toBe("unknown");
    expect(deriveState({ statusName: null, statusCategory: null, resolution: null, statusExcluded: false })).toBe("unknown");
    expect(deriveState({ statusName: "Done", statusCategory: "done", resolution: null, statusExcluded: false })).toBe("unknown");
  });
});

describe("deriveRef direction and gaps", () => {
  const link = { fromKey: "TE-1", toKey: "ST-1", linkType: "Test" };
  const done = { statusName: "Done", statusCategory: "done", resolution: "Done", resolutionDate: D1 };
  it("outward link: the execution is the source and the requirement the subject", () => {
    const r = deriveRef(link, exec("TE-1", done), issue("ST-1"), M());
    expect(r).toMatchObject({ ok: true, sourceKey: "TE-1", subjectKey: "ST-1", evidenceKind: "test_execution", state: "executed", executedAt: D1 });
  });
  it("inward link (execution on the to side) reads the same way", () => {
    const r = deriveRef({ fromKey: "ST-1", toKey: "TE-1", linkType: "test" }, issue("ST-1"), exec("TE-1", done), M());
    expect(r).toMatchObject({ ok: true, sourceKey: "TE-1", subjectKey: "ST-1" });
  });
  it("a test case is a test_case ref with unknown state and no executed_at", () => {
    const m = { ...M(), test_type: ["Test Case"] };
    const r = deriveRef({ fromKey: "T-1", toKey: "ST-1", linkType: "Test" }, issue("T-1", { typeName: "Test Case", ...done }), issue("ST-1"), m);
    expect(r).toMatchObject({ ok: true, evidenceKind: "test_case", state: "unknown", executedAt: null });
  });
  it("skips when both endpoints are test types, when neither is, when an issue is missing, or the link type is not mapped", () => {
    expect(deriveRef(link, exec("TE-1"), exec("TE-2"), M())).toEqual({ ok: false, skip: "both_test" });
    expect(deriveRef(link, exec("TE-1"), issue("T-1", { typeName: "Test" }), M())).toEqual({ ok: false, skip: "both_test" });
    expect(deriveRef(link, issue("A"), issue("B"), M())).toEqual({ ok: false, skip: "not_test" });
    expect(deriveRef(link, exec("TE-1"), undefined, M())).toEqual({ ok: false, skip: "missing_issue" });
    expect(deriveRef({ ...link, linkType: "Blocks" }, exec("TE-1"), issue("ST-1"), M())).toEqual({ ok: false, skip: "not_mapped_link" });
  });
  it("with no mapping nothing is derived", () => {
    expect(deriveRef(link, exec("TE-1"), issue("ST-1"), emptyMappings())).toEqual({ ok: false, skip: "not_mapped_link" });
  });
  it("planned execution has no executed_at even when a resolution date exists", () => {
    const r = deriveRef(link, exec("TE-1", { resolutionDate: D1 }), issue("ST-1"), M());
    expect(r).toMatchObject({ ok: true, state: "planned", executedAt: null });
  });
});

describe("Test Execution semantics: Done counts as completed activity (setting, default OFF)", () => {
  const ON = { doneCountsAsExecuted: true };
  const done = { statusName: "Done", statusCategory: "done" as const, statusExcluded: false };
  it("rule OFF (the strict default): Done with no resolution, or a cleared one, stays unknown", () => {
    expect(deriveState({ ...done, resolution: null })).toBe("unknown");
    expect(deriveState({ ...done, resolution: "" })).toBe("unknown");
    expect(deriveState({ ...done, resolution: null }, { doneCountsAsExecuted: false })).toBe("unknown");
  });
  it("rule ON: Done with no resolution (never set) or an empty one is executed, i.e. completed activity", () => {
    expect(deriveState({ ...done, resolution: null }, ON)).toBe("executed");
    expect(deriveState({ ...done, resolution: "" }, ON)).toBe("executed");
  });
  it("rule ON: explicit negative evidence in the history takes precedence and the state stays unknown", () => {
    expect(deriveState({ ...done, resolution: null, negativeResolutionSeen: true }, ON)).toBe("unknown");
  });
  it("rule ON: cancellation always wins (cancel-family resolution, excluded status)", () => {
    expect(deriveState({ ...done, resolution: "Won’t Do" }, ON)).toBe("cancelled");
    expect(deriveState({ statusName: "Cancelled", statusCategory: "done", resolution: null, statusExcluded: true }, ON)).toBe("cancelled");
    expect(deriveState({ ...done, resolution: "Won’t Do", negativeResolutionSeen: true }, ON)).toBe("cancelled");
  });
  it("rule ON changes nothing else: a real resolution is still executed, other categories planned, unmapped status unknown", () => {
    expect(deriveState({ ...done, resolution: "Done" }, ON)).toBe("executed");
    expect(deriveState({ statusName: "In Progress", statusCategory: "indeterminate", resolution: null, statusExcluded: false }, ON)).toBe("planned");
    expect(deriveState({ statusName: "To Do", statusCategory: "new", resolution: null, statusExcluded: false }, ON)).toBe("planned");
    expect(deriveState({ statusName: null, statusCategory: null, resolution: null, statusExcluded: false }, ON)).toBe("unknown");
    expect(deriveState({ statusName: "Weird", statusCategory: null, resolution: null, statusExcluded: false }, ON)).toBe("unknown");
  });
  it("deriveRef applies the rule to Test Execution sources only; a test case stays unknown and the subject is never touched", () => {
    const e = exec("E-1", { statusName: "Done", statusCategory: "done", resolution: null, resolutionDate: D1 });
    const on = deriveRef({ fromKey: "E-1", toKey: "S-1", linkType: "Test" }, e, issue("S-1", { statusName: "Done", statusCategory: "done" }), M(), ON);
    expect(on.ok && on.state).toBe("executed");
    expect(on.ok && on.executedAt).toEqual(D1);
    const off = deriveRef({ fromKey: "E-1", toKey: "S-1", linkType: "Test" }, e, issue("S-1"), M());
    expect(off.ok && off.state).toBe("unknown");
    const tc = deriveRef({ fromKey: "T-1", toKey: "S-1", linkType: "Test" }, issue("T-1", { typeName: "Test", statusName: "Done", statusCategory: "done", resolution: null }), issue("S-1"), M(), ON);
    expect(tc.ok && tc.evidenceKind).toBe("test_case");
    expect(tc.ok && tc.state).toBe("unknown");
    const neg = deriveRef({ fromKey: "E-2", toKey: "S-1", linkType: "Test" }, exec("E-2", { statusName: "Done", statusCategory: "done", resolution: null, negativeResolutionSeen: true }), issue("S-1"), M(), ON);
    expect(neg.ok && neg.state).toBe("unknown");
  });
  it("no state in the vocabulary can be passed or failed", () => {
    const states = new Set<string>();
    for (const resolution of [null, "", "Done", "Issue Still Found", "Won’t Do"]) for (const negativeResolutionSeen of [false, true]) for (const rule of [{ doneCountsAsExecuted: false }, ON]) {
      states.add(deriveState({ statusName: "Done", statusCategory: "done", resolution, statusExcluded: false, negativeResolutionSeen }, rule));
    }
    expect([...states].every((x) => ["planned", "executed", "cancelled", "unknown"].includes(x))).toBe(true);
  });
});

describe("mapProgressPoints", () => {
  it("maps planned and run, leaves passed/failed/blocked/skipped null, untyped and reported", () => {
    const r = mapProgressPoints(7, [{ date: "2026-01-05", planned: 10, run: 4 }]);
    expect(r.rows).toEqual([{ scopeKind: "test_report", scopeRef: "7", testType: "", takenAt: "2026-01-05", planned: 10, executed: 4, passed: null, failed: null, blocked: null, skipped: null, evidence: "reported", source: "test_report" }]);
  });
  it("skips bad dates and counts run > planned as inconsistent, never repairing it", () => {
    const r = mapProgressPoints(1, [
      { date: "2026-02-30", planned: 5, run: 1 }, { date: "nope", planned: 5, run: 1 }, { date: "2026-01-01", planned: 3, run: 5 },
      { date: "2026-01-02", planned: -1, run: 0 }, { date: "2026-01-03", planned: 0, run: 0 },
    ]);
    expect(r.badPoints).toBe(3);
    expect(r.inconsistentPoints).toBe(1);
    expect(r.rows.map((x) => x.takenAt)).toEqual(["2026-01-03"]);
  });
});

describe("test results contract", () => {
  it("the registered stub answers Unavailable with the reason and is not live", async () => {
    resetTestResultsAdapters();
    const a = resolveTestResultsAdapter();
    expect(a).toBe(stubTestResultsAdapter);
    expect(a.live).toBe(false);
    expect(await a.fetchResults({ releaseVersionId: 1 })).toEqual({ available: false, adapter: "none", reason: NO_TEST_RESULTS_REASON });
  });
  it("a registered adapter is listed and can be reset", () => {
    registerTestResultsAdapter({ id: "x", live: false, summary: "t", fetchResults: async () => ({ available: false, adapter: "x", reason: "r" }) });
    expect(listTestResultsAdapters().map((x) => x.id).sort()).toEqual(["none", "x"]);
    resetTestResultsAdapters();
    expect(listTestResultsAdapters()).toHaveLength(1);
  });
});
