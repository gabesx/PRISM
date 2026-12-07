import { ok, ratio, unknown, type Measured, type QualityEvidence } from "../types";

// Test coverage and effectiveness (Phase 6B). PURE: arrays in, summary out. No database, clock or randomness; the as-of instant is an input.
// Rules that shape everything below: missing data is Unknown/Unavailable (never 0, never 100%); design coverage (a test case exists) and execution
// coverage (an execution ran) are different questions and are never merged; a Done Test Execution issue means the ACTIVITY completed, not that tests
// passed; there are no per-test results in this repository, so pass/fail figures exist only where a person typed them into a Test Completion Report.

export type Definition = { label: string; formula: string; numerator: string; denominator: string; eligibility: string; exclusions: string; evidence: string; limitation: string };

export const DEFINITIONS: Record<string, Definition> = {
  eligible: {
    label: "Eligible requirements",
    formula: "Count of requirement issues in the selected scope after exclusions.",
    numerator: "Requirement issues that pass every rule below.",
    denominator: "Not a ratio.",
    eligibility: "An issue whose issue type an administrator mapped as a requirement type (Quality sources), that you are allowed to see, and that is inside the scope: project (key prefix), squad (assignee squad), release (current fix version) and, when chosen, a period by created date or resolved date.",
    exclusions: "Deleted issues; cancelled issues (Done category with a cancel-family resolution, the same rule sprint and release analytics use). Done issues whose resolution history is incomplete cannot be checked and stay in, and are counted separately.",
    evidence: "Jira issue rows. Observed.",
    limitation: "With no requirement type mapped nothing is eligible and every requirement figure is Unavailable. Which issue types are requirements is an administrator's decision, not a guess from names.",
  },
  design_coverage: {
    label: "Requirement design coverage",
    formula: "Eligible requirements with at least one test case evidence ref / eligible requirements.",
    numerator: "Eligible requirements with at least one test_case evidence ref that is visible to you and not cancelled (duplicates count once).",
    denominator: "Eligible requirements.",
    eligibility: "See Eligible requirements.",
    exclusions: "Cancelled evidence. Evidence from issues outside your visibility (flagged, never counted).",
    evidence: "Observed from Jira links when the evidence refs are complete; Incomplete when partial or truncated.",
    limitation: "It says a test case is linked, not that it is any good or that it ran. With no materialised evidence (coverage none) it is Unknown, not 0%.",
  },
  execution_coverage: {
    label: "Requirement execution coverage",
    formula: "Eligible requirements with at least one test execution ref in state executed / eligible requirements.",
    numerator: "Eligible requirements with at least one visible test_execution ref in state executed.",
    denominator: "Eligible requirements.",
    eligibility: "See Eligible requirements.",
    exclusions: "Planned, unknown-state and cancelled executions do not count. A requirement with only planned executions is not execution-covered.",
    evidence: "Observed from Jira links when complete; Incomplete when partial or truncated.",
    limitation: "Executed means the Test Execution issue reached a Done state in Jira: the activity completed. It does not mean the tests passed.",
  },
  buckets: {
    label: "Evidence buckets",
    formula: "No evidence + planned only + executed = eligible requirements.",
    numerator: "Executed: at least one executed test execution. Not shown as executed: some non-cancelled evidence (a test case, a planned or unknown-state execution) but no executed execution. No evidence: no non-cancelled evidence at all.",
    denominator: "Eligible requirements.",
    eligibility: "See Eligible requirements.",
    exclusions: "Cancelled evidence. Hidden evidence.",
    evidence: "As design and execution coverage.",
    limitation: "The buckets partition the requirements, so they always add up to the eligible count and the drilldown totals equal them. A requirement with a test case but no execution, or whose executions are planned or of unknown state, is \"Not shown as executed\". An execution whose state is Unknown (for example a Done Jira execution whose result cannot be established without Phase 3 history) is never counted as executed and never as failed; `stateUnknownOnly` says how many requirements are in that bucket ONLY because of such executions.",
  },
  test_execution_coverage: {
    label: "Test execution coverage (report snapshot)",
    formula: "Executed tests / planned tests, from the latest snapshot at or before the as-of date.",
    numerator: "Tests that ran to a result: passed + failed. When the snapshot has no passed/failed split, the reported executed count (the breakdown is then Unknown).",
    denominator: "Planned tests.",
    eligibility: "A release scope whose Jira version is linked to a Test Completion Report with a snapshot row; unrestricted viewers only, because report content is restricted. With only per-test-type rows, the latest row of each type is summed when all are complete.",
    exclusions: "Blocked, skipped and not-run tests are NOT in the numerator; they stay in the planned denominator and are reported separately.",
    evidence: "Reported: a person typed the counts into a Test Completion Report; no test tool supplied them.",
    limitation: "Zero planned is Unknown, never 100%. Executed above planned is rejected as inconsistent. Not-run is only shown when blocked and skipped are known.",
  },
  regression_pass_rate: {
    label: "Regression pass rate",
    formula: "Passed / (passed + failed), from the latest regression snapshot where both counts are known.",
    numerator: "Passed regression tests.",
    denominator: "Passed + failed regression tests (executed to a result).",
    eligibility: "A snapshot whose test type is regression with both passed and failed present, at or before the as-of date; unrestricted viewers only.",
    exclusions: "Blocked and skipped are reported separately and excluded from the rate. Unexecuted tests are never counted as passed.",
    evidence: "Reported.",
    limitation: "There is no per-test results source. Without a regression snapshot that has passed and failed counts the rate is Unavailable.",
  },
  automation_coverage: {
    label: "Automation coverage",
    formula: "Eligible scope with verified automated test evidence / eligible scope. Existence of an automated test and its successful execution are kept distinct.",
    numerator: "Eligible requirements with verified automated test evidence.",
    denominator: "Eligible requirements.",
    eligibility: "Needs a per-test automation flag and automated run results.",
    exclusions: "CI jobs are not treated as automation evidence.",
    evidence: "Unavailable.",
    limitation: "No source in this repository records whether a test is automated or how automated runs ended, so this is Unavailable rather than estimated.",
  },
  change_coverage: {
    label: "Change coverage",
    formula: "Delivered changes with at least one executed test execution / eligible delivered changes.",
    numerator: "Delivered changes with at least one executed test_execution ref.",
    denominator: "Eligible requirement-type issues in the release's current fix-version scope that are delivered (Done with a non-cancel resolution).",
    eligibility: "A release is selected (fix-version scope) and evidence refs have been materialised (complete or partial).",
    exclusions: "Cancelled and not-yet-delivered issues. Done issues with an ambiguous or unknown resolution are not counted as delivered.",
    evidence: "Reconstructed from fix versions, resolution history and link evidence.",
    limitation: "Executed means the execution activity completed; it says nothing about passing. Release scope uses the CURRENT fix version, not the one at release time.",
  },
  defects_found: {
    label: "Defects found during testing",
    formula: "Distinct defect issues linked from a test execution by a link type mapped as defect found.",
    numerator: "Defect-type issues (mapped) you can see, linked from a visible test execution that is evidence for an eligible requirement.",
    denominator: "Not a ratio.",
    eligibility: "Needs the defect-found link type and defect issue type mapped, and materialised evidence.",
    exclusions: "Defects not linked from an execution; hidden defects or executions.",
    evidence: "Observed from Jira links.",
    limitation: "A defect without such a link is not counted and is not 'found elsewhere': the other stages are Unknown here. Production escapes are owned by Defect Intelligence.",
  },
  repeat_failures: {
    label: "Repeat failure patterns",
    formula: "Subject issues with defects found by at least two distinct test executions.",
    numerator: "Candidate subjects.",
    denominator: "Not a ratio.",
    eligibility: "As defects found during testing.",
    exclusions: "Single-execution findings.",
    evidence: "Inferred: a candidate for a person to review, not a conclusion.",
    limitation: "Two executions may be two attempts of one plan. The pattern needs a human reading.",
  },
  regression_trend: {
    label: "Regression failure trend",
    formula: "Failed regression tests per snapshot date.",
    numerator: "Failed count per snapshot.",
    denominator: "Not a ratio.",
    eligibility: "Regression snapshots where the failed count is known.",
    exclusions: "Snapshots without a failed count are left out, not drawn as zero.",
    evidence: "Reported.",
    limitation: "Only dates a report was snapshotted appear; the series is irregular.",
  },
  production_escapes: {
    label: "Production escapes",
    formula: "Confirmed classifications with stage production_escape and production impact confirmed.",
    numerator: "Count of current confirmed classifications in scope.",
    denominator: "Not a ratio.",
    eligibility: "A person classified the defect with a written basis and a release.",
    exclusions: "Inferred candidates and any post-release defect without a confirmed classification.",
    evidence: "Reported by the person who classified.",
    limitation: "Owned by Defect Intelligence. With no confirmed classification this shows Unavailable, not zero escapes.",
  },
  coverage_trend: {
    label: "Coverage trend",
    formula: "Values as recorded in saved quality snapshots over time.",
    numerator: "As recorded.",
    denominator: "As recorded.",
    eligibility: "Unrestricted viewers; snapshots exist only where someone saved them.",
    exclusions: "Nothing is recomputed: a snapshot never changes when Jira changes later.",
    evidence: "As recorded at the time.",
    limitation: "Saving the same inputs twice adds nothing. A correction is a new row.",
  },
  grouping: {
    label: "Coverage by squad and by release",
    formula: "The same design and execution coverage within each group.",
    numerator: "As design and execution coverage.",
    denominator: "Eligible requirements of the group.",
    eligibility: "Squad is the assignee's squad. Release is the current fix version; an issue in several releases is counted in each, so release rows overlap and must not be added up.",
    exclusions: "A squad with fewer than 3 visible eligible requirements has its counts suppressed for viewers who cannot see individual issues.",
    evidence: "As design and execution coverage.",
    limitation: "Groups are listed alphabetically, never ranked. Suppression hides small cells, but totals minus other rows could still reveal one; do not use these figures to evaluate a person.",
  },
};

// ---------- inputs ----------

export type CoverageStatus = "complete" | "partial" | "failed" | "unavailable" | "none";
export type DatasetCoverage = { status: CoverageStatus; lastSuccessAt: Date | null };
export type DeliveryState = "delivered" | "cancelled" | "not_done" | "ambiguous" | "unknown" | "unavailable";

export type ReqInput = { key: string; summary: string | null; projectKey: string | null; issueType: string | null; status: string | null; assigneeId: number | null; assigneeName: string | null; squad: string | null; deleted: boolean; delivery: DeliveryState; fixVersions: string[] };
export type RefInput = { subjectKey: string; sourceKey: string; kind: "test_execution" | "test_case"; state: "planned" | "executed" | "cancelled" | "unknown"; executedAt: Date | null; linkType: string; visible: boolean };
export type SnapshotInput = { id: number; testType: string; takenAt: string; planned: number | null; executed: number | null; passed: number | null; failed: number | null; blocked: number | null; skipped: number | null; evidence: "reported" | "observed"; source: string };
export type DefectLinkInput = { executionKey: string; defectKey: string; defectSummary: string | null; defectStatus: string | null; linkType: string };
export type TrendPoint = { metric: string; takenAt: string; value: number | null; numerator: number | null; denominator: number | null; evidence: string };

export type CoverageInput = {
  asOf: Date;
  /** Reason from mappingGaps(...).requirements, or null when a requirement type is mapped. */
  requirementGap: string | null;
  /** Reason when the defect-found link type or defect type is not mapped. */
  defectLinkGap: string | null;
  release: { id: number; name: string } | null;
  requirements: ReqInput[];
  refs: RefInput[];
  links: DatasetCoverage;
  executions: DatasetCoverage;
  snapshots: { restricted: boolean; reportLinked: boolean; rows: SnapshotInput[] };
  defectLinks: DefectLinkInput[];
  /** Confirmed production escapes (read only from classifications); null = could not be read. */
  confirmedEscapes: number | null;
  truncated: boolean;
  canSeeIndividuals: boolean;
  trend: { restricted: boolean; points: TrendPoint[] };
};

// ---------- outputs ----------

export type Bucket = "no_evidence" | "planned_only" | "executed";
export const BUCKETS: readonly Bucket[] = ["no_evidence", "planned_only", "executed"];
export const BUCKET_LABEL: Record<Bucket, string> = { no_evidence: "No evidence", planned_only: "Not shown as executed", executed: "Executed" };

export type RequirementRow = {
  key: string; summary: string | null; projectKey: string | null; issueType: string | null; status: string | null; squad: string | null; assigneeName: string | null; fixVersions: string[];
  delivery: DeliveryState; testCases: number; executionsPlanned: number; executionsExecuted: number; executionsOther: number;
  designCovered: boolean; executionCovered: boolean;
  /** null when evidence is not materialised, so the bucket is not known. */
  bucket: Bucket | null;
};

export type Warning = { code: string; severity: "info" | "warning"; message: string };
export type Rate = { value: Measured<number>; numerator: number | null; denominator: number | null; evidence: QualityEvidence };
export type GroupRow = { name: string; suppressed: boolean; eligible: number | null; noEvidence: number | null; plannedOnly: number | null; executed: number | null; designCovered: number | null; design: Measured<number>; execution: Measured<number> };

export type SnapshotCoverage = {
  state: "ok" | "unknown" | "restricted";
  reason: string | null;
  takenAt: string | null; planned: number | null; ran: number | null;
  passed: number | null; failed: number | null; blocked: number | null; skipped: number | null; notRun: number | null;
  rate: Measured<number>; breakdown: "known" | "unknown"; evidence: QualityEvidence; snapshotIds: number[];
};
export type RegressionRate = {
  state: "ok" | "unavailable" | "restricted"; reason: string | null; enabledBy: string | null;
  takenAt: string | null; passed: number | null; failed: number | null; blocked: number | null; skipped: number | null; rate: Measured<number>; evidence: QualityEvidence; snapshotId: number | null;
};

export type CoverageSummary = {
  asOf: string;
  requirements: {
    state: "ok" | "unavailable"; reason: string | null;
    eligible: number; excluded: { deleted: number; cancelled: number }; deliveryUndetermined: number;
    buckets: { noEvidence: number; plannedOnly: number; executed: number } | null;
    /** Requirements in the not-shown-as-executed bucket only because every execution evidence they have is of unknown state (no test case, none planned). */
    stateUnknownOnly: number | null;
    design: Rate; execution: Rate;
    designCovered: number | null;
    hiddenEvidence: boolean;
  };
  snapshotCoverage: SnapshotCoverage;
  regression: RegressionRate;
  automation: { state: "unavailable"; reason: string; enabledBy: string; evidence: "unavailable" };
  change: { state: "ok" | "unavailable"; reason: string | null; rate: Measured<number>; delivered: number | null; covered: number | null; evidence: QualityEvidence };
  effectiveness: {
    defectsFound: Measured<number>;
    distribution: { foundInTesting: Measured<number>; other: Measured<number> };
    repeatFailures: Measured<number>;
    regressionTrend: { state: "ok" | "unavailable" | "restricted"; reason: string | null; points: { takenAt: string; failed: number; passed: number | null }[]; evidence: QualityEvidence };
    productionEscapes: Measured<number>;
  };
  bySquad: GroupRow[];
  byRelease: GroupRow[];
  trend: { state: "ok" | "restricted"; points: TrendPoint[] };
  warnings: Warning[];
  truncated: boolean;
};

export type Analysis = {
  summary: CoverageSummary;
  rows: RequirementRow[];
  /** Evidence rows for eligible requirements (visible, not cancelled), for the executions drilldown. */
  executionRefs: { sourceKey: string; subjectKey: string; state: RefInput["state"]; executedAt: string | null; linkType: string }[];
  defectRows: { defectKey: string; summary: string | null; status: string | null; executionKey: string; subjectKeys: string[] }[];
  repeatRows: { subjectKey: string; executions: string[]; defects: string[] }[];
  snapshotRows: SnapshotInput[];
};

export const STALE_HOURS = 36;
export const SMALL_GROUP = 3;
const AUTOMATION_ENABLED_BY = "A per-test automation flag (for example from a test management tool) plus automated run results per test. CI jobs alone are not accepted as evidence.";
const REGRESSION_ENABLED_BY = "A per-test results source, or a Test Completion Report snapshot with test type regression that records both passed and failed counts.";

const usableOf = (c: DatasetCoverage): boolean => c.status === "complete" || c.status === "partial";
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const day = (d: Date) => d.toISOString().slice(0, 10);

const notReady = (what: string, c: DatasetCoverage): string =>
  c.status === "none" ? `${what} has not been materialised yet, so coverage cannot be stated.` : `${what} is ${c.status}, so coverage cannot be stated.`;

/** Latest row per test type at or before the as-of date (date, then id, decide). */
function latestPerType(rows: SnapshotInput[], asOfDay: string): Map<string, SnapshotInput> {
  const out = new Map<string, SnapshotInput>();
  for (const r of rows) {
    if (r.takenAt > asOfDay) continue;
    const cur = out.get(r.testType);
    if (!cur || r.takenAt > cur.takenAt || (r.takenAt === cur.takenAt && r.id > cur.id)) out.set(r.testType, r);
  }
  return out;
}

const emptySnapshot = (state: SnapshotCoverage["state"], reason: string): SnapshotCoverage => ({
  state, reason, takenAt: null, planned: null, ran: null, passed: null, failed: null, blocked: null, skipped: null, notRun: null, rate: unknown(reason), breakdown: "unknown", evidence: "unavailable", snapshotIds: [],
});

export function snapshotCoverage(input: Pick<CoverageInput, "asOf" | "release" | "snapshots">): SnapshotCoverage {
  if (input.snapshots.restricted) return emptySnapshot("restricted", "Test report figures are shown to viewers with unrestricted visibility only.");
  if (!input.release) return emptySnapshot("unknown", "Select a release: report snapshots are kept per release's Test Completion Report.");
  if (!input.snapshots.reportLinked) return emptySnapshot("unknown", "No Test Completion Report is linked to this release.");
  const latest = latestPerType(input.snapshots.rows, day(input.asOf));
  if (latest.size === 0) return emptySnapshot("unknown", "No execution snapshot exists at or before the as-of date.");
  const whole = latest.get("");
  const parts = whole ? [whole] : [...latest.values()].sort((a, b) => cmp(a.testType, b.testType));
  if (parts.some((p) => p.planned === null || p.executed === null && (p.passed === null || p.failed === null))) return emptySnapshot("unknown", "The snapshot does not state the planned or executed counts.");
  const sum = (f: (r: SnapshotInput) => number | null): number | null => (parts.every((p) => f(p) !== null) ? parts.reduce((s, p) => s + (f(p) as number), 0) : null);
  const planned = sum((r) => r.planned);
  const split = parts.every((p) => p.passed !== null && p.failed !== null);
  const ran = split ? sum((r) => (r.passed as number) + (r.failed as number)) : sum((r) => r.executed);
  const ids = parts.map((p) => p.id);
  const takenAt = parts.reduce((m, p) => (p.takenAt > m ? p.takenAt : m), "");
  const passed = split ? sum((r) => r.passed) : null, failed = split ? sum((r) => r.failed) : null;
  const blocked = sum((r) => r.blocked), skipped = sum((r) => r.skipped);
  const evidence: QualityEvidence = parts.every((p) => p.evidence === "observed") ? "observed" : "reported";
  const base = { takenAt, planned, ran, passed, failed, blocked, skipped, breakdown: (split ? "known" : "unknown") as "known" | "unknown", evidence, snapshotIds: ids };
  if (planned === null || ran === null) return { ...emptySnapshot("unknown", "The snapshot does not state the planned or executed counts."), snapshotIds: ids };
  if (ran > planned) return { ...emptySnapshot("unknown", "The snapshot reports more executed than planned tests, which is inconsistent; no rate is stated."), snapshotIds: ids };
  const rate = ratio(ran, planned, "Executed tests / planned tests");
  const notRun = blocked !== null && skipped !== null && planned - ran - blocked - skipped >= 0 ? planned - ran - blocked - skipped : null;
  return { state: rate.status === "ok" ? "ok" : "unknown", reason: rate.status === "unknown" ? rate.reason : null, ...base, notRun, rate };
}

export function regressionRate(input: Pick<CoverageInput, "asOf" | "snapshots">): { rate: RegressionRate; trend: CoverageSummary["effectiveness"]["regressionTrend"] } {
  const none = (state: RegressionRate["state"], reason: string): RegressionRate => ({ state, reason, enabledBy: state === "restricted" ? null : REGRESSION_ENABLED_BY, takenAt: null, passed: null, failed: null, blocked: null, skipped: null, rate: unknown(reason), evidence: "unavailable", snapshotId: null });
  if (input.snapshots.restricted) {
    const r = "Test report figures are shown to viewers with unrestricted visibility only.";
    return { rate: none("restricted", r), trend: { state: "restricted", reason: r, points: [], evidence: "unavailable" } };
  }
  const asOfDay = day(input.asOf);
  const reg = input.snapshots.rows.filter((r) => r.testType.trim().toLowerCase() === "regression" && r.takenAt <= asOfDay);
  const withBoth = reg.filter((r) => r.passed !== null && r.failed !== null).sort((a, b) => cmp(a.takenAt, b.takenAt) || a.id - b.id);
  const withFailed = reg.filter((r) => r.failed !== null).sort((a, b) => cmp(a.takenAt, b.takenAt) || a.id - b.id);
  const trend: CoverageSummary["effectiveness"]["regressionTrend"] = withFailed.length
    ? { state: "ok", reason: null, points: withFailed.map((r) => ({ takenAt: r.takenAt, failed: r.failed as number, passed: r.passed })), evidence: "reported" }
    : { state: "unavailable", reason: "No regression snapshot states a failed count.", points: [], evidence: "unavailable" };
  const last = withBoth[withBoth.length - 1];
  if (!last) return { rate: none("unavailable", "No regression snapshot records both passed and failed counts, and no per-test results source exists."), trend };
  const executed = (last.passed as number) + (last.failed as number);
  const rate = ratio(last.passed, executed, "Regression pass rate");
  return { rate: { state: "ok", reason: null, enabledBy: null, takenAt: last.takenAt, passed: last.passed, failed: last.failed, blocked: last.blocked, skipped: last.skipped, rate, evidence: last.evidence, snapshotId: last.id }, trend };
}

const group = (name: string, rows: RequirementRow[], bucketsKnown: boolean, designReady: boolean, designReason: string, execReady: boolean, hide: boolean): GroupRow => {
  if (hide) return { name, suppressed: true, eligible: null, noEvidence: null, plannedOnly: null, executed: null, designCovered: null, design: unknown("Suppressed: fewer than 3 visible requirements."), execution: unknown("Suppressed: fewer than 3 visible requirements.") };
  const n = rows.length, dc = rows.filter((r) => r.designCovered).length, ex = rows.filter((r) => r.executionCovered).length;
  return {
    name, suppressed: false, eligible: n,
    noEvidence: bucketsKnown ? rows.filter((r) => r.bucket === "no_evidence").length : null,
    plannedOnly: bucketsKnown ? rows.filter((r) => r.bucket === "planned_only").length : null,
    executed: bucketsKnown ? rows.filter((r) => r.bucket === "executed").length : null,
    designCovered: designReady ? dc : null,
    design: designReady ? ratio(dc, n, "Design coverage") : unknown(designReason),
    execution: execReady ? ratio(ex, n, "Execution coverage") : unknown("Execution evidence is not materialised."),
  };
};

export function analyse(input: CoverageInput): Analysis {
  const warnings: Warning[] = [];
  const warn = (code: string, severity: Warning["severity"], message: string) => warnings.push({ code, severity, message });
  const linksReady = usableOf(input.links);
  const execReady = linksReady && usableOf(input.executions);
  const mapped = input.requirementGap === null;

  const reqs = [...input.requirements].sort((a, b) => cmp(a.key, b.key));
  const deleted = reqs.filter((r) => r.deleted).length;
  const cancelled = reqs.filter((r) => !r.deleted && r.delivery === "cancelled").length;
  const eligible = mapped ? reqs.filter((r) => !r.deleted && r.delivery !== "cancelled") : [];
  const eligibleKeys = new Set(eligible.map((r) => r.key));
  const deliveryUndetermined = eligible.filter((r) => r.delivery === "ambiguous" || r.delivery === "unknown" || r.delivery === "unavailable").length;

  // Evidence per requirement: distinct sources only, cancelled excluded, hidden never counted (only flagged).
  const caseSrc = new Map<string, Set<string>>(), execSrc = new Map<string, Map<string, RefInput["state"]>>();
  let hiddenEvidence = false;
  const executionRefs: Analysis["executionRefs"] = [];
  const execSeen = new Set<string>();
  const subjectsOfExec = new Map<string, Set<string>>();
  for (const r of input.refs) {
    if (!eligibleKeys.has(r.subjectKey)) continue;
    if (!r.visible) { hiddenEvidence = true; continue; }
    if (r.state === "cancelled") continue;
    if (r.kind === "test_case") {
      const s = caseSrc.get(r.subjectKey) ?? new Set<string>(); s.add(r.sourceKey); caseSrc.set(r.subjectKey, s);
    } else {
      const m = execSrc.get(r.subjectKey) ?? new Map<string, RefInput["state"]>();
      // The same execution seen twice: executed wins over planned/unknown (an execution that ran, ran).
      const prev = m.get(r.sourceKey);
      if (prev === undefined || (prev !== "executed" && r.state === "executed")) m.set(r.sourceKey, r.state);
      execSrc.set(r.subjectKey, m);
      const id = `${r.sourceKey}|${r.subjectKey}`;
      if (!execSeen.has(id)) { execSeen.add(id); executionRefs.push({ sourceKey: r.sourceKey, subjectKey: r.subjectKey, state: r.state, executedAt: r.executedAt ? r.executedAt.toISOString() : null, linkType: r.linkType }); }
      else if (r.state === "executed") { const e = executionRefs.find((x) => x.sourceKey === r.sourceKey && x.subjectKey === r.subjectKey); if (e) { e.state = "executed"; e.executedAt = r.executedAt ? r.executedAt.toISOString() : e.executedAt; } }
      const set = subjectsOfExec.get(r.sourceKey) ?? new Set<string>(); set.add(r.subjectKey); subjectsOfExec.set(r.sourceKey, set);
    }
  }
  executionRefs.sort((a, b) => cmp(a.sourceKey, b.sourceKey) || cmp(a.subjectKey, b.subjectKey));

  const rows: RequirementRow[] = eligible.map((r) => {
    const cases = caseSrc.get(r.key)?.size ?? 0;
    const ex = [...(execSrc.get(r.key)?.values() ?? [])];
    const executed = ex.filter((s) => s === "executed").length, planned = ex.filter((s) => s === "planned").length;
    const designCovered = cases > 0, executionCovered = executed > 0;
    const bucket: Bucket | null = !execReady ? null : executionCovered ? "executed" : cases + ex.length > 0 ? "planned_only" : "no_evidence";
    return { key: r.key, summary: r.summary, projectKey: r.projectKey, issueType: r.issueType, status: r.status, squad: r.squad, assigneeName: r.assigneeName, fixVersions: r.fixVersions, delivery: r.delivery, testCases: cases, executionsPlanned: planned, executionsExecuted: executed, executionsOther: ex.length - executed - planned, designCovered, executionCovered, bucket };
  });

  const evClass = (c: DatasetCoverage[]): QualityEvidence => (c.every((x) => x.status === "complete") && !input.truncated ? "observed" : "incomplete");
  const n = rows.length;
  const reason = !mapped ? (input.requirementGap as string) : n === 0 ? "There are no eligible requirements in this scope, so no coverage can be stated." : null;
  // Design coverage asks "does a test CASE exist". If the viewer can see no test-case evidence at all (nothing of that kind is linked by the mapped link
  // type), a 0% would read as a measured result when it is really "this source cannot say". Unknown, with why. Only VISIBLE evidence counts, so the
  // answer is identical whether hidden test-case evidence exists or not (no leak through Unknown versus 0%).
  const anyCaseRef = input.refs.some((r) => r.kind === "test_case" && r.visible);
  const unknownExecCount = executionRefs.filter((e) => e.state === "unknown").length; // executions whose state is unknown: never counted as executed
  const NO_CASE_REASON = "No test case is linked to any requirement by the mapped test link type, so design coverage cannot be stated. This is not 0%: test cases may exist but be related to requirements another way.";
  const designRate = (): Rate => {
    if (reason) return { value: unknown(reason), numerator: null, denominator: null, evidence: "unavailable" };
    if (!linksReady) { const r = notReady("Test evidence", input.links); return { value: unknown(r), numerator: null, denominator: null, evidence: "unavailable" }; }
    if (!anyCaseRef) return { value: unknown(NO_CASE_REASON), numerator: null, denominator: null, evidence: "unavailable" };
    const dc = rows.filter((r) => r.designCovered).length;
    return { value: ratio(dc, n, "Design coverage"), numerator: dc, denominator: n, evidence: evClass([input.links]) };
  };
  const execRate = (): Rate => {
    if (reason) return { value: unknown(reason), numerator: null, denominator: null, evidence: "unavailable" };
    if (!execReady) { const r = notReady(linksReady ? "Test execution evidence" : "Test evidence", linksReady ? input.executions : input.links); return { value: unknown(r), numerator: null, denominator: null, evidence: "unavailable" }; }
    const ex = rows.filter((r) => r.executionCovered).length;
    // An execution whose state is unknown (for example Done with no resolution known because changelog history is missing) is NOT counted as executed,
    // so the figure can only understate. It is therefore Incomplete, never a clean observed value.
    const unknownExec = unknownExecCount;
    if (unknownExec > 0) warn("execution_state_unknown", "info", `${unknownExec} linked execution(s) have an unknown state (for example Done with no recorded resolution), so they are not counted as executed and the execution coverage may be understated.`);
    return { value: ratio(ex, n, "Execution coverage"), numerator: ex, denominator: n, evidence: unknownExec > 0 ? "incomplete" : evClass([input.links, input.executions]) };
  };
  const design = designRate(), execution = execRate();
  const buckets = mapped && execReady && n > 0 ? { noEvidence: rows.filter((r) => r.bucket === "no_evidence").length, plannedOnly: rows.filter((r) => r.bucket === "planned_only").length, executed: rows.filter((r) => r.bucket === "executed").length } : null;

  // Groups. Alphabetical (never ranked); small squads are suppressed for viewers who cannot see individuals.
  const bySquadMap = new Map<string, RequirementRow[]>(), byRelMap = new Map<string, RequirementRow[]>();
  for (const r of rows) {
    const s = r.squad ?? "(no squad)"; bySquadMap.set(s, [...(bySquadMap.get(s) ?? []), r]);
    for (const v of r.fixVersions.length ? r.fixVersions : ["(no fix version)"]) byRelMap.set(v, [...(byRelMap.get(v) ?? []), r]);
  }
  const grp = (m: Map<string, RequirementRow[]>, hideSmall: boolean) =>
    [...m.entries()].sort((a, b) => cmp(a[0], b[0])).map(([name, rs]) => group(name, rs, buckets !== null, linksReady && anyCaseRef, linksReady ? NO_CASE_REASON : "Evidence is not materialised.", execReady, hideSmall && !input.canSeeIndividuals && rs.length < SMALL_GROUP));
  const bySquad = mapped ? grp(bySquadMap, true) : [], byRelease = mapped ? grp(byRelMap, false) : [];

  // Snapshot-based coverage and regression.
  const snap = snapshotCoverage(input);
  const reg = regressionRate(input);

  // Change coverage.
  let change: CoverageSummary["change"];
  if (!input.release) change = { state: "unavailable", reason: "Select a release: change coverage is measured against a release's fix-version scope.", rate: unknown("No release selected."), delivered: null, covered: null, evidence: "unavailable" };
  else if (!mapped) change = { state: "unavailable", reason: input.requirementGap, rate: unknown(input.requirementGap as string), delivered: null, covered: null, evidence: "unavailable" };
  else if (!execReady) { const r = notReady("Test execution evidence", linksReady ? input.executions : input.links); change = { state: "unavailable", reason: r, rate: unknown(r), delivered: null, covered: null, evidence: "unavailable" }; }
  else {
    const delivered = rows.filter((r) => r.delivery === "delivered");
    const covered = delivered.filter((r) => r.executionCovered).length;
    change = { state: "ok", reason: null, rate: ratio(covered, delivered.length, "Change coverage"), delivered: delivered.length, covered, evidence: input.links.status === "complete" && input.executions.status === "complete" && !input.truncated && unknownExecCount === 0 ? "reconstructed" : "incomplete" };
  }

  // Effectiveness indicators (links only; everything else is Unknown).
  const subjectExecs = new Map<string, Set<string>>(), subjectDefects = new Map<string, Set<string>>();
  const defectRows: Analysis["defectRows"] = [];
  const dedupe = new Set<string>(), defectKeys = new Set<string>();
  let defectsFound: Measured<number>;
  if (input.defectLinkGap) defectsFound = unknown(input.defectLinkGap);
  else if (!execReady) defectsFound = unknown(notReady("Test execution evidence", linksReady ? input.executions : input.links));
  else if (!mapped) defectsFound = unknown(input.requirementGap as string);
  else {
    for (const l of [...input.defectLinks].sort((a, b) => cmp(a.defectKey, b.defectKey) || cmp(a.executionKey, b.executionKey))) {
      const subjects = subjectsOfExec.get(l.executionKey);
      if (!subjects) continue; // not evidence for an eligible requirement in scope (or hidden)
      const id = `${l.executionKey}|${l.defectKey}`;
      if (dedupe.has(id)) continue;
      dedupe.add(id); defectKeys.add(l.defectKey);
      defectRows.push({ defectKey: l.defectKey, summary: l.defectSummary, status: l.defectStatus, executionKey: l.executionKey, subjectKeys: [...subjects].sort(cmp) });
      for (const s of subjects) {
        const e = subjectExecs.get(s) ?? new Set<string>(); e.add(l.executionKey); subjectExecs.set(s, e);
        const d = subjectDefects.get(s) ?? new Set<string>(); d.add(l.defectKey); subjectDefects.set(s, d);
      }
    }
    defectsFound = ok(defectKeys.size);
  }
  const repeatRows: Analysis["repeatRows"] = [...subjectExecs.entries()].filter(([, e]) => e.size >= 2).map(([s, e]) => ({ subjectKey: s, executions: [...e].sort(cmp), defects: [...(subjectDefects.get(s) ?? [])].sort(cmp) })).sort((a, b) => cmp(a.subjectKey, b.subjectKey));
  const repeatFailures: Measured<number> = defectsFound.status === "ok" ? ok(repeatRows.length) : unknown(defectsFound.reason);
  const escapes: Measured<number> = input.confirmedEscapes !== null && input.confirmedEscapes > 0 ? ok(input.confirmedEscapes) : unknown("No confirmed production escape classification exists in this scope. Production escapes are owned by Defect Intelligence: see Defect Intelligence.");

  // Warnings (missing data is said, never hidden behind a number).
  if (!mapped) warn("no_mapping", "warning", input.requirementGap as string);
  if (mapped && !linksReady) warn("no_evidence_coverage", "warning", `${notReady("Test evidence", input.links)} Coverage figures are Unknown, not 0%.`);
  else if (mapped && !execReady) warn("no_evidence_coverage", "warning", `${notReady("Test execution evidence", input.executions)} Execution coverage is Unknown, not 0%.`);
  if (mapped && (input.links.status === "partial" || (linksReady && input.executions.status === "partial"))) warn("partial_coverage", "warning", "Evidence coverage is partial: figures are incomplete and the real values may differ.");
  if (hiddenEvidence) warn("hidden_evidence", "info", "Part of this evidence is outside your visibility.");
  const stale = [input.links, input.executions].filter((c) => usableOf(c) && c.lastSuccessAt && (input.asOf.getTime() - c.lastSuccessAt.getTime()) / 3_600_000 > STALE_HOURS);
  if (stale.length) warn("stale", "warning", `Evidence was last materialised more than ${STALE_HOURS} hours ago; recent changes in Jira are not reflected.`);
  if (input.release && !input.snapshots.restricted && (!input.snapshots.reportLinked || input.snapshots.rows.length === 0)) warn("no_snapshots", "info", "There are no execution snapshots for this release, so report-based figures are Unknown.");
  if (input.truncated) warn("truncated", "warning", "The selection holds more requirements than can be analysed at once, so figures are incomplete. Narrow the scope.");
  if (mapped && deliveryUndetermined > 0) warn("delivery_undetermined", "info", `${deliveryUndetermined} requirement${deliveryUndetermined === 1 ? "" : "s"} could not be checked for cancellation or delivery because the status or resolution history is incomplete; they are included in coverage and not counted as delivered.`);

  const summary: CoverageSummary = {
    asOf: input.asOf.toISOString(),
    requirements: {
      state: mapped ? "ok" : "unavailable", reason: !mapped ? input.requirementGap : null, eligible: n, excluded: { deleted, cancelled }, deliveryUndetermined,
      buckets, stateUnknownOnly: buckets ? rows.filter((r) => r.bucket === "planned_only" && r.testCases === 0 && r.executionsPlanned === 0 && r.executionsOther > 0).length : null,
      design, execution, designCovered: design.numerator, hiddenEvidence,
    },
    snapshotCoverage: snap, regression: reg.rate,
    automation: { state: "unavailable", reason: "No automation evidence exists: there is no per-test automation flag and no automated run results, and CI jobs are not inferred to be test automation.", enabledBy: AUTOMATION_ENABLED_BY, evidence: "unavailable" },
    change,
    effectiveness: {
      defectsFound,
      distribution: { foundInTesting: defectsFound, other: unknown("Defects not linked from a test execution cannot be staged from links alone; a person's classification is needed.") },
      repeatFailures, regressionTrend: reg.trend, productionEscapes: escapes,
    },
    bySquad, byRelease,
    trend: input.trend.restricted ? { state: "restricted", points: [] } : { state: "ok", points: [...input.trend.points].sort((a, b) => cmp(a.takenAt, b.takenAt) || cmp(a.metric, b.metric)) },
    warnings, truncated: input.truncated,
  };
  return { summary, rows, executionRefs, defectRows, repeatRows, snapshotRows: input.snapshots.restricted ? [] : [...input.snapshots.rows].sort((a, b) => cmp(b.takenAt, a.takenAt) || b.id - a.id) };
}

// ---------- drilldown (pure selection and paging) ----------

export const DRILL_KINDS = ["requirements", "untested", "executions", "defects-found", "snapshots", "tcms-requirements"] as const;
export type DrillKind = (typeof DRILL_KINDS)[number];
export const BUCKET_FILTERS: readonly string[] = ["no_evidence", "planned_only", "executed"];

export type Page<T> = { rows: T[]; total: number; page: number; pageSize: number; pages: number };
export function paginate<T>(all: T[], page: number, pageSize: number): Page<T> {
  const total = all.length, pages = Math.max(1, Math.ceil(total / pageSize));
  const p = Math.min(Math.max(1, page), pages);
  return { rows: all.slice((p - 1) * pageSize, p * pageSize), total, page: p, pageSize, pages };
}

/** The requirement rows of a bucket (or all). `untested` is always the no-evidence bucket. Order: issue key. */
export function selectRequirements(a: Analysis, bucket: string | null): RequirementRow[] {
  return a.rows.filter((r) => !bucket || r.bucket === bucket);
}
