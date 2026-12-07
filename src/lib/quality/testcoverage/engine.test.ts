import { describe, expect, it } from "vitest";
import { analyse, DEFINITIONS, paginate, selectRequirements, snapshotCoverage, type CoverageInput, type DefectLinkInput, type RefInput, type ReqInput, type SnapshotInput } from "./engine";
import { draftSnapshots, hashInputs } from "./snapshots";
import { snapshotScope } from "./params";

const ASOF = new Date("2026-11-06T12:00:00Z");
const req = (key: string, o: Partial<ReqInput> = {}): ReqInput => ({ key, summary: key, projectKey: "P", issueType: "Story", status: "In Progress", assigneeId: 1, assigneeName: "A", squad: "Alpha", deleted: false, delivery: "not_done", fixVersions: [], ...o });
const ref = (subjectKey: string, sourceKey: string, kind: RefInput["kind"], state: RefInput["state"], o: Partial<RefInput> = {}): RefInput => ({ subjectKey, sourceKey, kind, state, executedAt: null, linkType: "Test", visible: true, ...o });
const snap = (id: number, o: Partial<SnapshotInput> = {}): SnapshotInput => ({ id, testType: "", takenAt: "2026-11-01", planned: 10, executed: 8, passed: 6, failed: 2, blocked: 1, skipped: 1, evidence: "reported", source: "test_report", ...o });
const complete = { status: "complete" as const, lastSuccessAt: new Date("2026-11-06T06:00:00Z") };
const base = (o: Partial<CoverageInput> = {}): CoverageInput => ({
  asOf: ASOF, requirementGap: null, defectLinkGap: null, release: null, requirements: [], refs: [], links: complete, executions: complete,
  snapshots: { restricted: false, reportLinked: false, rows: [] }, defectLinks: [], confirmedEscapes: null, truncated: false, canSeeIndividuals: true, trend: { restricted: false, points: [] }, ...o,
});
const rel = { id: 7, name: "R1" };

describe("requirement coverage", () => {
  const reqs = [req("P-1"), req("P-2"), req("P-3"), req("P-4"), req("P-5", { deleted: true }), req("P-6", { delivery: "cancelled" })];
  const refs = [
    ref("P-1", "T-1", "test_case", "unknown"), ref("P-1", "E-1", "test_execution", "executed"),
    ref("P-2", "E-2", "test_execution", "planned"), // planned only, no test case: design-NOT covered
    ref("P-3", "T-3", "test_case", "unknown"), // test case only: planned_only bucket, design covered
    ref("P-6", "T-6", "test_case", "unknown"),
  ];
  const a = analyse(base({ requirements: reqs, refs }));
  it("excludes deleted and cancelled and reconciles the buckets", () => {
    const r = a.summary.requirements;
    expect(r.eligible).toBe(4);
    expect(r.excluded).toEqual({ deleted: 1, cancelled: 1 });
    expect(r.buckets).toEqual({ noEvidence: 1, plannedOnly: 2, executed: 1 });
    expect(r.buckets!.noEvidence + r.buckets!.plannedOnly + r.buckets!.executed).toBe(r.eligible);
  });
  it("keeps design and execution coverage separate", () => {
    expect(a.summary.requirements.design.value).toEqual({ status: "ok", value: 2 / 4 });
    expect(a.summary.requirements.execution.value).toEqual({ status: "ok", value: 1 / 4 });
    expect(a.rows.find((x) => x.key === "P-2")).toMatchObject({ designCovered: false, executionCovered: false, bucket: "planned_only" });
    expect(a.rows.find((x) => x.key === "P-3")).toMatchObject({ designCovered: true, executionCovered: false, bucket: "planned_only" });
  });
  it("drilldown row totals equal the bucket counts", () => {
    const b = a.summary.requirements.buckets!;
    expect(selectRequirements(a, "no_evidence")).toHaveLength(b.noEvidence);
    expect(selectRequirements(a, "planned_only")).toHaveLength(b.plannedOnly);
    expect(selectRequirements(a, "executed")).toHaveLength(b.executed);
    expect(selectRequirements(a, null)).toHaveLength(a.summary.requirements.eligible);
    expect(selectRequirements(a, "no_evidence").map((x) => x.key)).toEqual(["P-4"]);
  });
  it("counts duplicate evidence rows once per requirement and ignores cancelled evidence", () => {
    const x = analyse(base({ requirements: [req("P-1"), req("P-2")], refs: [
      ref("P-1", "T-1", "test_case", "unknown"), ref("P-1", "T-1", "test_case", "planned"), ref("P-1", "E-1", "test_execution", "planned"), ref("P-1", "E-1", "test_execution", "executed", { linkType: "Other" }),
      ref("P-2", "T-2", "test_case", "cancelled"), ref("P-2", "E-2", "test_execution", "cancelled"),
    ] }));
    expect(x.rows[0]).toMatchObject({ testCases: 1, executionsExecuted: 1, executionsPlanned: 0 });
    expect(x.executionRefs.filter((r) => r.subjectKey === "P-1")).toHaveLength(1);
    expect(x.rows[1]).toMatchObject({ designCovered: false, bucket: "no_evidence" });
    expect(x.summary.requirements.design.value).toEqual({ status: "ok", value: 0.5 });
  });
  it("is deterministic and independent of input order", () => {
    const b = analyse(base({ requirements: [...reqs].reverse(), refs: [...refs].reverse() }));
    expect(JSON.stringify(b.summary)).toBe(JSON.stringify(a.summary));
    expect(b.rows.map((r) => r.key)).toEqual(a.rows.map((r) => r.key));
  });
  it("a zero-evidence scope is 0% only when coverage exists AND some test case is linked; with no test case anywhere design is Unknown, not 0%", () => {
    const z = analyse(base({ requirements: [req("P-1")] }));
    expect(z.summary.requirements.design.value.status).toBe("unknown");
    expect(z.summary.requirements.design.evidence).toBe("unavailable");
    expect((z.summary.requirements.design.value as { reason: string }).reason).toMatch(/No test case is linked to any requirement/);
    expect(z.summary.requirements.buckets).toEqual({ noEvidence: 1, plannedOnly: 0, executed: 0 });
    const some = analyse(base({ requirements: [req("P-1"), req("P-2")], refs: [ref("P-2", "T-2", "test_case", "unknown")] }));
    expect(some.summary.requirements.design.value).toEqual({ status: "ok", value: 1 / 2 });
    expect(some.rows.find((r) => r.key === "P-1")).toMatchObject({ designCovered: false });
    const none = analyse(base({ requirements: [req("P-1")], links: { status: "none", lastSuccessAt: null }, executions: { status: "none", lastSuccessAt: null } }));
    expect(none.summary.requirements.design.value.status).toBe("unknown");
    expect(none.summary.requirements.execution.value.status).toBe("unknown");
    expect(none.summary.requirements.buckets).toBeNull();
    expect(none.rows[0].bucket).toBeNull();
    expect(none.summary.warnings.map((w) => w.code)).toContain("no_evidence_coverage");
    expect(selectRequirements(none, "no_evidence")).toHaveLength(0);
  });
  it("design can be known while execution is Unknown", () => {
    const x = analyse(base({ requirements: [req("P-1")], refs: [ref("P-1", "T-1", "test_case", "unknown")], executions: { status: "none", lastSuccessAt: null } }));
    expect(x.summary.requirements.design.value).toEqual({ status: "ok", value: 1 });
    expect(x.summary.requirements.execution.value.status).toBe("unknown");
  });
  it("no requirement mapping is Unavailable with the reason; nothing is zero", () => {
    const x = analyse(base({ requirementGap: "No issue type is mapped as a requirement.", requirements: [req("P-1")], refs: [ref("P-1", "T", "test_case", "unknown")] }));
    expect(x.summary.requirements.state).toBe("unavailable");
    expect(x.summary.requirements.eligible).toBe(0);
    expect(x.summary.requirements.design.value).toEqual({ status: "unknown", reason: "No issue type is mapped as a requirement." });
    expect(x.summary.warnings[0].code).toBe("no_mapping");
    expect(x.summary.change.state).toBe("unavailable");
  });
  it("no eligible requirements is Unknown, not 100% or 0%", () => {
    expect(analyse(base()).summary.requirements.design.value.status).toBe("unknown");
  });
  it("partial coverage downgrades the evidence and warns; truncation does too", () => {
    const T = [ref("P-9", "T-9", "test_case", "unknown")]; // some test case is linked, so design coverage is computable
    const p = analyse(base({ requirements: [req("P-1")], refs: T, links: { status: "partial", lastSuccessAt: complete.lastSuccessAt } }));
    expect(p.summary.requirements.design.evidence).toBe("incomplete");
    expect(p.summary.warnings.map((w) => w.code)).toContain("partial_coverage");
    expect(analyse(base({ requirements: [req("P-1")], refs: T, truncated: true })).summary.requirements.design.evidence).toBe("incomplete");
    expect(analyse(base({ requirements: [req("P-1")], refs: T })).summary.requirements.design.evidence).toBe("observed");
  });
  it("hidden evidence is only a flag and never counted", () => {
    const hidden = analyse(base({ requirements: [req("P-1")], refs: [ref("P-1", "T-1", "test_case", "unknown", { visible: false })] }));
    expect(hidden.summary.requirements.hiddenEvidence).toBe(true);
    // hidden test-case evidence is not visible, so design coverage is Unknown exactly as when none exists (no leak through Unknown versus 0%)
    expect(hidden.summary.requirements.design.value.status).toBe("unknown");
    expect(hidden.summary.warnings.find((w) => w.code === "hidden_evidence")?.message).toBe("Part of this evidence is outside your visibility.");
    expect(JSON.stringify(hidden.summary)).not.toContain("T-1");
    const plain = analyse(base({ requirements: [req("P-1")] }));
    expect({ ...hidden.summary, warnings: [], requirements: { ...hidden.summary.requirements, hiddenEvidence: false } }).toEqual({ ...plain.summary, warnings: [] });
  });
  it("execution coverage is Incomplete (never a clean observed value) when any linked execution's state is unknown", () => {
    const unk = analyse(base({ requirements: [req("P-1"), req("P-2")], refs: [ref("P-1", "T-1", "test_case", "unknown"), ref("P-1", "E-1", "test_execution", "executed"), ref("P-2", "E-2", "test_execution", "unknown")] }));
    expect(unk.summary.requirements.execution.value).toEqual({ status: "ok", value: 1 / 2 });
    expect(unk.summary.requirements.execution.evidence).toBe("incomplete");
    expect(unk.summary.warnings.find((w) => w.code === "execution_state_unknown")?.message).toMatch(/1 linked execution\(s\) have an unknown state/);
    const known = analyse(base({ requirements: [req("P-1"), req("P-2")], refs: [ref("P-1", "T-1", "test_case", "unknown"), ref("P-1", "E-1", "test_execution", "executed"), ref("P-2", "E-2", "test_execution", "planned")] }));
    expect(known.summary.requirements.execution.evidence).toBe("observed");
    expect(known.summary.warnings.map((w) => w.code)).not.toContain("execution_state_unknown");
  });
  it("Done is never counted as executed: an all-unknown execution set is 0 of N, Incomplete, with the warning", () => {
    const x = analyse(base({ requirements: [req("P-1")], refs: [ref("P-1", "E-1", "test_execution", "unknown"), ref("P-1", "T-1", "test_case", "unknown")] }));
    expect(x.summary.requirements.execution.value).toEqual({ status: "ok", value: 0 });
    expect(x.summary.requirements.execution.evidence).toBe("incomplete");
  });
  it("only executions in scope count: an unknown execution on a cancelled or out-of-scope requirement does not downgrade the figure", () => {
    const x = analyse(base({ requirements: [req("P-1")], refs: [ref("P-1", "T-1", "test_case", "unknown"), ref("P-1", "E-1", "test_execution", "executed"), ref("OTHER-1", "E-9", "test_execution", "unknown")] }));
    expect(x.summary.requirements.execution.evidence).toBe("observed");
  });
  it("stale materialisation warns after 36 hours", () => {
    const stale = analyse(base({ requirements: [req("P-1")], links: { status: "complete", lastSuccessAt: new Date("2026-11-04T23:00:00Z") } }));
    expect(stale.summary.warnings.map((w) => w.code)).toContain("stale");
    expect(analyse(base({ requirements: [req("P-1")] })).summary.warnings.map((w) => w.code)).not.toContain("stale");
  });
  it("Done issues with unknown resolution are kept and reported", () => {
    const x = analyse(base({ requirements: [req("P-1", { delivery: "ambiguous" }), req("P-2", { delivery: "unavailable" })] }));
    expect(x.summary.requirements.eligible).toBe(2);
    expect(x.summary.requirements.deliveryUndetermined).toBe(2);
    expect(x.summary.warnings.map((w) => w.code)).toContain("delivery_undetermined");
  });
});

describe("groups: design coverage follows the headline rule (Unknown, not 0%, without any visible test-case evidence)", () => {
  const rs = [req("P-1", { squad: "Alpha", fixVersions: ["R1"] }), req("P-2", { squad: "Alpha", fixVersions: ["R1"] }), req("P-3", { squad: "Alpha", fixVersions: ["R1"] })];
  it("no test-case evidence: every squad and release group is Unknown with the reason, the headline agrees", () => {
    const x = analyse(base({ requirements: rs, refs: [ref("P-1", "E-1", "test_execution", "executed")] }));
    expect(x.summary.requirements.design.value.status).toBe("unknown");
    for (const g of [...x.summary.bySquad, ...x.summary.byRelease]) {
      expect(g.design.status, g.name).toBe("unknown");
      expect((g.design as { reason: string }).reason).toMatch(/No test case is linked/);
      expect(g.designCovered, g.name).toBeNull();
    }
  });
  it("with test-case evidence the groups compute design coverage as before", () => {
    const x = analyse(base({ requirements: rs, refs: [ref("P-1", "T-1", "test_case", "unknown")] }));
    expect(x.summary.bySquad.find((g) => g.name === "Alpha")!.design).toEqual({ status: "ok", value: 1 / 3 });
    expect(x.summary.bySquad.find((g) => g.name === "Alpha")!.designCovered).toBe(1);
  });
  it("hidden test-case evidence does not change any group (no leak)", () => {
    const hidden = analyse(base({ requirements: rs, refs: [ref("P-1", "T-1", "test_case", "unknown", { visible: false })] }));
    const none = analyse(base({ requirements: rs }));
    expect(JSON.stringify(hidden.summary.bySquad)).toBe(JSON.stringify(none.summary.bySquad));
  });
});

describe("groups", () => {
  const reqs = [req("P-1", { squad: "Alpha", fixVersions: ["R1", "R2"] }), req("P-2", { squad: "Alpha", fixVersions: ["R1"] }), req("P-3", { squad: "Alpha" }), req("P-4", { squad: "Tiny", fixVersions: ["R2"] }), req("P-5", { squad: null })];
  const refs = [ref("P-1", "E-1", "test_execution", "executed"), ref("P-4", "E-4", "test_execution", "executed")];
  it("suppresses squads under 3 for viewers who cannot see individuals, alphabetical order, no ranking", () => {
    const x = analyse(base({ requirements: reqs, refs, canSeeIndividuals: false }));
    expect(x.summary.bySquad.map((g) => g.name)).toEqual(["(no squad)", "Alpha", "Tiny"]);
    const tiny = x.summary.bySquad.find((g) => g.name === "Tiny")!;
    expect(tiny).toMatchObject({ suppressed: true, eligible: null, executed: null });
    expect(tiny.execution.status).toBe("unknown");
    expect(x.summary.bySquad.find((g) => g.name === "Alpha")).toMatchObject({ suppressed: false, eligible: 3, executed: 1 });
    const open = analyse(base({ requirements: reqs, refs, canSeeIndividuals: true }));
    expect(open.summary.bySquad.find((g) => g.name === "Tiny")).toMatchObject({ suppressed: false, eligible: 1 });
  });
  it("by release counts a requirement in each fix version and the no-version group", () => {
    const x = analyse(base({ requirements: reqs, refs }));
    expect(x.summary.byRelease.map((g) => [g.name, g.eligible])).toEqual([["(no fix version)", 2], ["R1", 2], ["R2", 2]]);
  });
});

describe("execution snapshot coverage", () => {
  const s = (rows: SnapshotInput[], o: Partial<CoverageInput> = {}) => snapshotCoverage({ asOf: ASOF, release: rel, snapshots: { restricted: false, reportLinked: true, rows }, ...o });
  it("executed counts passed + failed; blocked, skipped and not-run stay in the denominator", () => {
    const c = s([snap(1)]);
    expect(c).toMatchObject({ state: "ok", planned: 10, ran: 8, passed: 6, failed: 2, blocked: 1, skipped: 1, notRun: 0, breakdown: "known", evidence: "reported" });
    expect(c.rate).toEqual({ status: "ok", value: 0.8 });
  });
  it("all skipped is 0% executed, not 100% and not Unknown", () => {
    const c = s([snap(1, { planned: 5, executed: 0, passed: 0, failed: 0, blocked: 0, skipped: 5 })]);
    expect(c.rate).toEqual({ status: "ok", value: 0 });
    expect(c.skipped).toBe(5);
    expect(c.notRun).toBe(0);
  });
  it("without a pass/fail split reports executed/planned and marks the breakdown Unknown", () => {
    const c = s([snap(1, { passed: null, failed: null, blocked: null, skipped: null })]);
    expect(c).toMatchObject({ state: "ok", ran: 8, passed: null, failed: null, breakdown: "unknown", notRun: null, evidence: "reported" });
    expect(c.rate).toEqual({ status: "ok", value: 0.8 });
  });
  it("zero planned is Unknown", () => {
    const c = s([snap(1, { planned: 0, executed: 0, passed: 0, failed: 0 })]);
    expect(c.state).toBe("unknown");
    expect(c.rate.status).toBe("unknown");
  });
  it("executed above planned is rejected as inconsistent", () => {
    const c = s([snap(1, { planned: 5, executed: 9, passed: null, failed: null })]);
    expect(c.state).toBe("unknown");
    expect(c.reason).toMatch(/inconsistent/);
  });
  it("uses the latest snapshot at or before the as-of date and never a later one", () => {
    const rows = [snap(1, { takenAt: "2026-10-01", planned: 10, executed: 2, passed: 2, failed: 0 }), snap(2, { takenAt: "2026-10-20", planned: 10, executed: 5, passed: 5, failed: 0 }), snap(3, { takenAt: "2026-12-01", planned: 10, executed: 10, passed: 10, failed: 0 })];
    expect(s(rows).takenAt).toBe("2026-10-20");
    expect(s(rows, { asOf: new Date("2026-10-10T00:00:00Z") }).takenAt).toBe("2026-10-01");
    expect(s(rows, { asOf: new Date("2026-09-01T00:00:00Z") }).state).toBe("unknown");
  });
  it("sums the latest row of each test type when there is no unsplit row, and prefers the unsplit row", () => {
    const typed = [snap(1, { testType: "functional", planned: 4, executed: 4, passed: 3, failed: 1, blocked: 0, skipped: 0 }), snap(2, { testType: "regression", planned: 6, executed: 3, passed: 3, failed: 0, blocked: 2, skipped: 1 })];
    expect(s(typed)).toMatchObject({ planned: 10, ran: 7, passed: 6, failed: 1, blocked: 2, skipped: 1, notRun: 0 });
    expect(s([...typed, snap(3, { planned: 20, executed: 1, passed: 1, failed: 0 })]).planned).toBe(20);
    expect(s([snap(1, { testType: "a" }), snap(2, { testType: "b", planned: null })]).state).toBe("unknown");
  });
  it("is Restricted for restricted viewers, Unknown with no release or no report", () => {
    expect(snapshotCoverage({ asOf: ASOF, release: rel, snapshots: { restricted: true, reportLinked: false, rows: [] } }).state).toBe("restricted");
    expect(s([], { release: null }).state).toBe("unknown");
    expect(snapshotCoverage({ asOf: ASOF, release: rel, snapshots: { restricted: false, reportLinked: false, rows: [] } }).state).toBe("unknown");
    expect(s([]).state).toBe("unknown");
  });
});

describe("regression pass rate and trend", () => {
  const run = (rows: SnapshotInput[], restricted = false) => analyse(base({ release: rel, snapshots: { restricted, reportLinked: true, rows } })).summary;
  it("passed / (passed + failed); blocked and skipped reported, excluded", () => {
    const r = run([snap(1, { testType: "regression", passed: 18, failed: 2, blocked: 4, skipped: 3, planned: 40, executed: 20 })]).regression;
    expect(r).toMatchObject({ state: "ok", passed: 18, failed: 2, blocked: 4, skipped: 3, evidence: "reported" });
    expect(r.rate).toEqual({ status: "ok", value: 0.9 });
  });
  it("blocked-only regression (no passed/failed) is Unavailable with the enabling evidence", () => {
    const r = run([snap(1, { testType: "regression", passed: null, failed: null, blocked: 9 })]).regression;
    expect(r.state).toBe("unavailable");
    expect(r.rate.status).toBe("unknown");
    expect(r.enabledBy).toMatch(/passed and failed/);
    expect(run([snap(1, { testType: "functional" })]).regression.state).toBe("unavailable");
    expect(run([]).regression.state).toBe("unavailable");
  });
  it("zero passed and zero failed is Unknown, never 100%", () => {
    const r = run([snap(1, { testType: "regression", passed: 0, failed: 0, blocked: 5, skipped: 0, executed: 0 })]).regression;
    expect(r.rate.status).toBe("unknown");
  });
  it("restricted viewers get Restricted", () => {
    const s = run([snap(1, { testType: "regression" })], true);
    expect(s.regression.state).toBe("restricted");
    expect(s.effectiveness.regressionTrend.state).toBe("restricted");
    expect(s.snapshotCoverage.state).toBe("restricted");
  });
  it("trend lists only dates with a known failed count, oldest first", () => {
    const t = run([snap(3, { testType: "regression", takenAt: "2026-10-20", failed: 1, passed: null }), snap(1, { testType: "regression", takenAt: "2026-10-01", failed: 4 }), snap(2, { testType: "regression", takenAt: "2026-10-10", failed: null, passed: null })]).effectiveness.regressionTrend;
    expect(t.points).toEqual([{ takenAt: "2026-10-01", failed: 4, passed: 6 }, { takenAt: "2026-10-20", failed: 1, passed: null }]);
  });
});

describe("automation, change coverage and effectiveness", () => {
  it("automation is Unavailable with the definition and what would enable it", () => {
    const a = analyse(base()).summary.automation;
    expect(a).toMatchObject({ state: "unavailable", evidence: "unavailable" });
    expect(a.enabledBy).toMatch(/automation flag/);
    expect(DEFINITIONS.automation_coverage.formula).toMatch(/verified automated test evidence/);
  });
  const reqs = [req("P-1", { delivery: "delivered", fixVersions: ["R1"] }), req("P-2", { delivery: "delivered", fixVersions: ["R1"] }), req("P-3", { delivery: "not_done", fixVersions: ["R1"] }), req("P-4", { delivery: "ambiguous", fixVersions: ["R1"] })];
  const refs = [ref("P-1", "E-1", "test_execution", "executed"), ref("P-2", "E-2", "test_execution", "planned"), ref("P-3", "E-3", "test_execution", "executed")];
  it("change coverage counts only delivered changes with an executed execution, reconstructed", () => {
    const c = analyse(base({ release: rel, requirements: reqs, refs })).summary.change;
    expect(c).toMatchObject({ state: "ok", delivered: 2, covered: 1, evidence: "reconstructed" });
    expect(c.rate).toEqual({ status: "ok", value: 0.5 });
  });
  it("change coverage evidence is Incomplete, not reconstructed, while a linked execution's state is unknown", () => {
    const d = [req("P-1", { delivery: "delivered" })];
    const clean = analyse(base({ release: rel, requirements: d, refs: [ref("P-1", "E-1", "test_execution", "executed")] })).summary.change;
    expect(clean.evidence).toBe("reconstructed");
    const unk = analyse(base({ release: rel, requirements: d, refs: [ref("P-1", "E-1", "test_execution", "executed"), ref("P-1", "E-2", "test_execution", "unknown")] })).summary.change;
    expect(unk.evidence).toBe("incomplete");
    expect(unk.rate).toEqual({ status: "ok", value: 1 }); // the figure itself is unchanged; only its evidence label is
  });
  it("change coverage needs a release and execution evidence", () => {
    expect(analyse(base({ requirements: reqs, refs })).summary.change.state).toBe("unavailable");
    expect(analyse(base({ release: rel, requirements: reqs, refs, executions: { status: "none", lastSuccessAt: null } })).summary.change.state).toBe("unavailable");
    expect(analyse(base({ release: rel, requirements: [req("P-3", { delivery: "not_done" })], refs })).summary.change.rate.status).toBe("unknown");
    expect(analyse(base({ release: rel, requirements: reqs, refs, links: { status: "partial", lastSuccessAt: complete.lastSuccessAt } })).summary.change.evidence).toBe("incomplete");
  });
  const dl = (executionKey: string, defectKey: string): DefectLinkInput => ({ executionKey, defectKey, defectSummary: defectKey, defectStatus: "Open", linkType: "Defect" });
  it("defects found are distinct defects linked from in-scope executions; others Unknown", () => {
    const r = [req("P-1"), req("P-2")];
    const rf = [ref("P-1", "E-1", "test_execution", "executed"), ref("P-1", "E-2", "test_execution", "executed"), ref("P-2", "E-2", "test_execution", "executed"), ref("P-2", "E-9", "test_execution", "executed", { visible: false })];
    const a = analyse(base({ requirements: r, refs: rf, defectLinks: [dl("E-1", "D-1"), dl("E-2", "D-1"), dl("E-2", "D-2"), dl("E-1", "D-1"), dl("E-OUT", "D-3"), dl("E-9", "D-4")] }));
    const e = a.summary.effectiveness;
    expect(e.defectsFound).toEqual({ status: "ok", value: 2 });
    expect(e.distribution.foundInTesting).toEqual({ status: "ok", value: 2 });
    expect(e.distribution.other.status).toBe("unknown");
    // P-1 has defects from E-1 and E-2: a repeat candidate; P-2 only from E-2
    expect(e.repeatFailures).toEqual({ status: "ok", value: 1 });
    expect(a.repeatRows).toEqual([{ subjectKey: "P-1", executions: ["E-1", "E-2"], defects: ["D-1", "D-2"] }]);
    expect(a.defectRows.map((x) => `${x.defectKey}<-${x.executionKey}`)).toEqual(["D-1<-E-1", "D-1<-E-2", "D-2<-E-2"]);
  });
  it("missing links mapping makes defect indicators Unknown, not zero", () => {
    const e = analyse(base({ requirements: [req("P-1")], refs: [ref("P-1", "E-1", "test_execution", "executed")], defectLinkGap: "No link type is mapped." })).summary.effectiveness;
    expect(e.defectsFound).toEqual({ status: "unknown", reason: "No link type is mapped." });
    expect(e.repeatFailures.status).toBe("unknown");
    expect(analyse(base({ requirements: [req("P-1")], refs: [ref("P-1", "E-1", "test_execution", "executed")] })).summary.effectiveness.defectsFound).toEqual({ status: "ok", value: 0 });
  });
  it("production escapes are Unavailable (see Defect Intelligence) unless confirmed classifications exist", () => {
    const none = analyse(base({ confirmedEscapes: 0 })).summary.effectiveness.productionEscapes;
    expect(none.status).toBe("unknown");
    expect(none.status === "unknown" && none.reason).toMatch(/Defect Intelligence/);
    expect(analyse(base({ confirmedEscapes: 3 })).summary.effectiveness.productionEscapes).toEqual({ status: "ok", value: 3 });
  });
});

describe("snapshots and trend", () => {
  it("drafts skip Unknown metrics and hash the sorted input ids and counts", () => {
    const x = analyse(base({ requirements: [req("P-2"), req("P-1")], refs: [ref("P-1", "T", "test_case", "unknown")] }));
    const { drafts, skipped } = draftSnapshots(x, { kind: "project", ref: "P" }, { period: null, basis: "created" });
    expect(drafts.map((d) => d.metric)).toEqual(["requirement_design_coverage", "requirement_execution_coverage"]);
    expect(skipped.map((s) => s.metric)).toEqual(["test_execution_coverage"]);
    expect(drafts[0].value).toEqual({ value: 0.5, numerator: 1, denominator: 2, unit: "ratio" });
    const again = draftSnapshots(analyse(base({ requirements: [req("P-1"), req("P-2")], refs: [ref("P-1", "T", "test_case", "unknown")] })), { kind: "project", ref: "P" }, { period: null, basis: "created" });
    expect(again.drafts.map((d) => d.inputsHash)).toEqual(drafts.map((d) => d.inputsHash));
    const other = draftSnapshots(analyse(base({ requirements: [req("P-1"), req("P-2")], refs: [ref("P-2", "T", "test_case", "unknown")] })), { kind: "project", ref: "P" }, { period: null, basis: "created" });
    expect(other.drafts[0].inputsHash).not.toBe(drafts[0].inputsHash);
    expect(hashInputs({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
  it("an Unknown design coverage is never stored as a number", () => {
    const x = analyse(base({ requirements: [req("P-1")], links: { status: "none", lastSuccessAt: null } }));
    expect(draftSnapshots(x, { kind: "project", ref: "P" }, { period: null, basis: "created" }).drafts).toHaveLength(0);
  });
  it("test execution coverage snapshot is drafted from the report snapshot ids", () => {
    const x = analyse(base({ release: rel, snapshots: { restricted: false, reportLinked: true, rows: [snap(5)] } }));
    const d = draftSnapshots(x, { kind: "release", ref: "7" }, { period: null, basis: "created" }).drafts.find((m) => m.metric === "test_execution_coverage")!;
    expect(d.value).toMatchObject({ value: 0.8, numerator: 8, denominator: 10 });
    expect(d.evidence).toBe("reported");
  });
  it("snapshot scope needs exactly one dimension; the trend is restricted for restricted viewers", () => {
    expect(snapshotScope({ project: null, squad: null, release: null })).toHaveProperty("error");
    expect(snapshotScope({ project: "P", squad: "A", release: null })).toHaveProperty("error");
    expect(snapshotScope({ project: "P", squad: null, release: 3 })).toEqual({ kind: "release", ref: "3" });
    expect(analyse(base({ trend: { restricted: true, points: [{ metric: "m", takenAt: "x", value: 1, numerator: 1, denominator: 1, evidence: "observed" }] } })).summary.trend).toEqual({ state: "restricted", points: [] });
  });
});

describe("paging and definitions", () => {
  it("clamps pages and reports totals", () => {
    const rows = Array.from({ length: 7 }, (_, i) => i);
    expect(paginate(rows, 1, 3)).toMatchObject({ rows: [0, 1, 2], total: 7, pages: 3 });
    expect(paginate(rows, 99, 3)).toMatchObject({ rows: [6], page: 3 });
    expect(paginate([], 1, 50)).toMatchObject({ total: 0, pages: 1, rows: [] });
  });
  it("every definition documents formula, numerator, denominator, eligibility, exclusions, evidence and limitation", () => {
    for (const d of Object.values(DEFINITIONS)) for (const k of ["formula", "numerator", "denominator", "eligibility", "exclusions", "evidence", "limitation"] as const) expect(d[k].length).toBeGreaterThan(5);
  });
});

describe("executions of unknown state (a Done Jira execution without proof that testing ran)", () => {
  const reqs = [req("U-1"), req("U-2"), req("U-3"), req("U-4")];
  const refs = [
    ref("U-1", "E-1", "test_execution", "unknown"), // only unknown-state evidence
    ref("U-2", "E-2", "test_execution", "unknown"), ref("U-2", "T-2", "test_case", "unknown"), // a test case too: not "only because of unknown"
    ref("U-3", "E-3", "test_execution", "executed"),
  ];
  const a = analyse(base({ requirements: reqs, refs }));
  it("never counts unknown as executed or as failed, and says how many requirements are not executed only because of it", () => {
    const r = a.summary.requirements;
    expect(r.buckets).toEqual({ noEvidence: 1, plannedOnly: 2, executed: 1 });
    expect(r.stateUnknownOnly).toBe(1);
    expect(r.execution.value).toEqual({ status: "ok", value: 1 / 4 }); // only U-3 is executed; the two unknown ones are not in the numerator
    expect(a.rows.find((x) => x.key === "U-1")).toMatchObject({ executionCovered: false, bucket: "planned_only", executionsExecuted: 0, executionsOther: 1 });
  });
  it("keeps the denominator the eligible count and the drilldown equal to the bucket", () => {
    expect(selectRequirements(a, "planned_only")).toHaveLength(a.summary.requirements.buckets!.plannedOnly);
    expect(a.summary.requirements.eligible).toBe(4);
  });
  it("is null when the buckets are not known", () => {
    expect(analyse(base({ requirements: reqs, refs, executions: { status: "none", lastSuccessAt: null } })).summary.requirements.stateUnknownOnly).toBeNull();
  });
});
