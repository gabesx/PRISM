// Phase 6D: ONE release-readiness engine, extended and not duplicated. Pure: no database, clock or randomness.
//
// assessQualityReadiness() calls the Phase 3 assessReadiness() UNCHANGED for its six factors (scope, critical_defects, qa_signoff, test_evidence,
// freshness, completeness) and APPENDS quality factors. The verdict is then recomputed with the SAME precedence through the shared verdictOf():
// Blocked (any fail) > At risk (any warn) > Unknown (any unknown) > Ready. Nothing here approves or rejects a release.
import { assessReadiness, DISCLAIMER, reasonsOf, verdictOf, type Factor, type FactorStatus, type Readiness, type ReadinessInput, type Verdict } from "@/lib/performance/releaseAnalytics/readiness";
import type { QualityEvidence } from "../types";

export { DISCLAIMER };
export type { FactorStatus, Verdict, ReadinessInput };

export const READINESS_POLICY = [
  "Release readiness is advisory. It never approves, rejects or authorizes a release, and no write path in this feature changes a release.",
  "The six base factors (scope completion, unresolved critical defects, QA sign-off, test evidence, data freshness, data completeness) keep their Phase 3 meaning and rules; quality factors are appended to them.",
  "The verdict uses one precedence: any fail makes it Blocked; otherwise any warn makes it At risk; otherwise any unknown makes it Unknown; otherwise it is Ready.",
  "Missing required evidence is Unknown, never Ready. An unresolved critical defect blocks (base factor).",
  "A factor marked 'required' follows that precedence in full. A factor that is NOT required (per-test regression results and automation evidence, for which no data source exists in this system) is shown, and when it is Unknown it is labelled 'not assessed' and does not hold the verdict at Unknown. Otherwise no release could ever be Ready. A warn or a fail from ANY factor, required or not, always counts.",
  "Every factor states its evidence class: observed (read from Jira data), reported (typed into a Test Completion Report or recorded by a person), reconstructed, inferred, incomplete, or unavailable.",
].join(" ");

export type QualityFactorId =
  | Factor["id"]
  | "requirement_coverage" | "test_execution" | "regression_results" | "known_accepted_defects" | "automation_evidence" | "escape_history" | "defect_classification";

export type QualityFactor = { id: QualityFactorId; label: string; status: FactorStatus; detail: string; evidence: QualityEvidence; required: boolean };

/** What the quality factors are computed from. Counts that the source did not state are null (Unknown), never zero. */
export type QualityInputs = {
  requirements: {
    state: "ok" | "unavailable"; reason: string | null;
    eligible: number; noEvidence: number | null; plannedOnly: number | null; executed: number | null;
    design: number | null; execution: number | null; truncated: boolean; hiddenEvidence: boolean;
  };
  execution: { state: "ok" | "unknown" | "restricted"; reason: string | null; planned: number | null; ran: number | null; blocked: number | null; skipped: number | null; takenAt: string | null; evidence: QualityEvidence };
  regression: { state: "ok" | "unavailable" | "restricted"; reason: string | null; passed: number | null; failed: number | null; blocked: number | null; skipped: number | null; takenAt: string | null; evidence: QualityEvidence };
  defects: {
    available: boolean; reason: string | null; associated: number; classified: number;
    knownAccepted: number; knownAcceptedCriticalOpen: number | null; criticalMapped: boolean; truncated: boolean; hiddenEvidence: boolean;
  };
  /** Confirmed production escapes of the project's previous releases, most recent first. */
  escapes: { state: "ok" | "unknown"; reason: string | null; prior: { releaseId: number; name: string; escapes: number }[] };
};

export const NOT_ASSESSED = "Not assessed";
const HIDDEN = "Part of this evidence is outside your visibility.";

// The evidence class a base factor draws on. A base factor whose status is Unknown is "unavailable" (the evidence is missing).
const BASE_EVIDENCE: Record<Factor["id"], QualityEvidence> = { scope: "observed", critical_defects: "observed", qa_signoff: "reported", test_evidence: "reported", freshness: "observed", completeness: "observed" };

const q = (id: QualityFactorId, label: string, status: FactorStatus, detail: string, evidence: QualityEvidence, required: boolean): QualityFactor => ({ id, label, status, detail, evidence: status === "unknown" ? "unavailable" : evidence, required });
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const pct = (v: number | null) => (v === null ? "Unknown" : `${Math.round(v * 1000) / 10}%`);

export function requirementCoverageFactor(r: QualityInputs["requirements"]): QualityFactor {
  const label = "Requirement coverage";
  const ev: QualityEvidence = r.truncated ? "incomplete" : "observed";
  const hidden = r.hiddenEvidence ? ` ${HIDDEN}` : "";
  if (r.state === "unavailable") return q("requirement_coverage", label, "unknown", `${r.reason ?? "Requirement coverage cannot be stated."}${hidden}`, ev, true);
  if (r.eligible === 0) return q("requirement_coverage", label, "unknown", `No eligible requirement is linked to this release, so coverage cannot be stated.${hidden}`, ev, true);
  if (r.noEvidence === null || r.plannedOnly === null || r.executed === null) return q("requirement_coverage", label, "unknown", `Test evidence has not been materialised for this release's requirements, so execution coverage cannot be stated.${hidden}`, ev, true);
  const counts = `${plural(r.eligible, "eligible requirement")}: ${r.executed} executed, ${r.plannedOnly} planned only, ${r.noEvidence} with no evidence (design coverage ${pct(r.design)}, execution coverage ${pct(r.execution)}).`;
  if (r.noEvidence > 0) return q("requirement_coverage", label, "warn", `${counts} ${plural(r.noEvidence, "requirement")} have no test evidence.${hidden}`, ev, true);
  if (r.plannedOnly > 0) return q("requirement_coverage", label, "warn", `${counts} ${plural(r.plannedOnly, "requirement")} are planned but not executed.${hidden}`, ev, true);
  return q("requirement_coverage", label, "pass", `${counts} Execution is a Jira activity state; it does not mean the tests passed.${hidden}`, ev, true);
}

export function testExecutionFactor(e: QualityInputs["execution"]): QualityFactor {
  const label = "Test execution";
  if (e.state === "restricted") return q("test_execution", label, "unknown", "Test report figures are shown to viewers with unrestricted visibility only.", "unavailable", true);
  if (e.state !== "ok" || e.planned === null || e.ran === null) return q("test_execution", label, "unknown", e.reason ?? "No report snapshot states planned and executed tests.", "unavailable", true);
  if (e.planned === 0) return q("test_execution", label, "unknown", "The latest report snapshot plans no tests, so no completion rate can be stated.", e.evidence, true);
  const notRun = e.planned - e.ran;
  const parts = [`${e.ran} of ${e.planned} planned tests executed`, e.blocked !== null && `${e.blocked} blocked`, e.skipped !== null && `${e.skipped} skipped`].filter(Boolean).join(", ");
  const text = `${parts} (snapshot ${e.takenAt ?? "date unknown"}). Executed does not mean passed.`;
  if (notRun > 0 || (e.blocked ?? 0) > 0 || (e.skipped ?? 0) > 0) return q("test_execution", label, "warn", `${text} ${notRun > 0 ? `${notRun} planned test(s) are not executed. ` : ""}${(e.blocked ?? 0) > 0 ? "Some tests are blocked. " : ""}${(e.skipped ?? 0) > 0 ? "Some tests are skipped." : ""}`.trim(), e.evidence, true);
  return q("test_execution", label, "pass", text, e.evidence, true);
}

export function regressionResultsFactor(r: QualityInputs["regression"]): QualityFactor {
  const label = "Regression results";
  const none = (why: string) => q("regression_results", label, "unknown", `${NOT_ASSESSED}: ${why}`, "unavailable", false);
  if (r.state === "restricted") return none("test report figures are shown to viewers with unrestricted visibility only.");
  if (r.state !== "ok" || r.passed === null || r.failed === null) return none("No per-test results source. A regression snapshot with passed and failed counts would enable this factor.");
  const text = `Latest regression snapshot (${r.takenAt ?? "date unknown"}): ${r.passed} passed, ${r.failed} failed${r.blocked !== null ? `, ${r.blocked} blocked` : ""}${r.skipped !== null ? `, ${r.skipped} skipped` : ""}.`;
  if (r.failed > 0) return q("regression_results", label, "fail", text, r.evidence, false);
  if ((r.blocked ?? 0) > 0 || (r.skipped ?? 0) > 0) return q("regression_results", label, "warn", text, r.evidence, false);
  if (r.blocked === null || r.skipped === null) return q("regression_results", label, "unknown", `${text} The snapshot does not state blocked or skipped tests, so a clean run cannot be asserted.`, "unavailable", false);
  return q("regression_results", label, "pass", text, r.evidence, false);
}

export function knownAcceptedFactor(d: QualityInputs["defects"]): QualityFactor {
  const label = "Known and accepted defects";
  const hidden = d.hiddenEvidence ? ` ${HIDDEN}` : "";
  if (!d.available) return q("known_accepted_defects", label, "unknown", d.reason ?? "No issue type is mapped as a defect.", "unavailable", true);
  if (d.truncated) return q("known_accepted_defects", label, "unknown", `There are more defects than can be analysed at once, so this cannot be stated.${hidden}`, "incomplete", true);
  if (d.knownAccepted === 0) return q("known_accepted_defects", label, "pass", `No defect of this release is classified as known and accepted. Unclassified defects are covered by the classification factor.${hidden}`, "reported", true);
  const base = `${plural(d.knownAccepted, "defect")} classified as known and accepted (informational).`;
  if (!d.criticalMapped || d.knownAcceptedCriticalOpen === null) return q("known_accepted_defects", label, "unknown", `${base} No severity is mapped as critical, so whether any is critical cannot be stated.${hidden}`, "reported", true);
  if (d.knownAcceptedCriticalOpen > 0) return q("known_accepted_defects", label, "warn", `${base} ${d.knownAcceptedCriticalOpen} of them are critical and unresolved; confirm the acceptance is still valid.${hidden}`, "reported", true);
  return q("known_accepted_defects", label, "pass", `${base} None is both critical and unresolved.${hidden}`, "reported", true);
}

export const automationFactor = (): QualityFactor => q("automation_evidence", "Automation evidence", "unknown", `${NOT_ASSESSED}: no per-test automation flag or automated run results exist in this system. CI jobs alone are not accepted as evidence.`, "unavailable", false);

export function escapeHistoryFactor(e: QualityInputs["escapes"]): QualityFactor {
  const label = "Production escape history";
  if (e.state !== "ok") return q("escape_history", label, "unknown", e.reason ?? "Escape history cannot be stated.", "unavailable", true);
  if (e.prior.length < 2) return q("escape_history", label, "unknown", `At least 2 previous releases of the project are needed; ${e.prior.length} found.`, "unavailable", true);
  const [latest, before] = e.prior;
  const text = `Confirmed production escapes: ${latest.name} ${latest.escapes}, ${before.name} ${before.escapes}. Only escapes confirmed through a written classification are counted; a defect that was never classified is not.`;
  return latest.escapes > before.escapes
    ? q("escape_history", label, "warn", `${text} The latest previous release has more than the one before it; this is a prompt to investigate, not a cause.`, "reported", true)
    : q("escape_history", label, "pass", text, "reported", true);
}

export function classificationFactor(d: QualityInputs["defects"]): QualityFactor {
  const label = "Defect classification";
  const hidden = d.hiddenEvidence ? ` ${HIDDEN}` : "";
  if (!d.available) return q("defect_classification", label, "unknown", d.reason ?? "No issue type is mapped as a defect.", "unavailable", true);
  if (d.truncated) return q("defect_classification", label, "unknown", `There are more defects than can be analysed at once, so this cannot be stated.${hidden}`, "incomplete", true);
  if (d.associated === 0) return q("defect_classification", label, "unknown", `No defect is associated with this release, so classification completeness cannot be stated.${hidden}`, "unavailable", true);
  const un = d.associated - d.classified;
  const text = `${d.classified} of ${plural(d.associated, "associated defect")} classified.`;
  return un > 0
    ? q("defect_classification", label, "warn", `${text} ${un} unclassified: escape and known-defect figures may be understated.${hidden}`, "reported", true)
    : q("defect_classification", label, "pass", `${text}${hidden}`, "reported", true);
}

export function qualityFactors(i: QualityInputs): QualityFactor[] {
  return [requirementCoverageFactor(i.requirements), testExecutionFactor(i.execution), regressionResultsFactor(i.regression), knownAcceptedFactor(i.defects), automationFactor(), escapeHistoryFactor(i.escapes), classificationFactor(i.defects)];
}

export type QualityReadiness = Omit<Readiness, "factors"> & {
  factors: QualityFactor[];
  /** Verdict of the six Phase 3 factors alone, for comparison. */
  baseVerdict: Verdict;
  /** Non-required factors that are Unknown: shown, but they do not hold the verdict. */
  notAssessed: string[];
  policy: string;
};

/** Does this factor take part in the verdict? A non-required factor that is Unknown does not; every other factor does. */
export const countsTowardVerdict = (f: Pick<QualityFactor, "required" | "status">): boolean => f.required || f.status !== "unknown";

/**
 * Base factors (unchanged assessReadiness) plus quality factors. With `quality === null` no factor is appended and the result carries exactly the
 * verdict and reasons of assessReadiness(base).
 */
export function assessQualityReadiness(base: ReadinessInput, quality: QualityInputs | null): QualityReadiness {
  const b = assessReadiness(base);
  const baseFactors: QualityFactor[] = b.factors.map((f) => ({ ...f, evidence: f.status === "unknown" ? "unavailable" : BASE_EVIDENCE[f.id], required: true }));
  const extra = quality ? qualityFactors(quality) : [];
  const factors = [...baseFactors, ...extra];
  const counted = factors.filter(countsTowardVerdict);
  const verdict = verdictOf(counted);
  return {
    verdict, advisory: true, disclaimer: DISCLAIMER, factors, reasons: reasonsOf(counted),
    baseVerdict: b.verdict, notAssessed: factors.filter((f) => !countsTowardVerdict(f)).map((f) => `${f.label}: ${f.detail}`), policy: READINESS_POLICY,
  };
}
