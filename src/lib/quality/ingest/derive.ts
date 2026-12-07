import { deliveryState } from "@/lib/performance/sprintHistory";
import { mapped, type QualityMappings } from "../mappings";

// Pure derivation of quality evidence from rows the application ALREADY stores. No database, clock or randomness in here.
//
// DEFINITIONS
//  * A link row yields a quality_evidence_refs row when its link type is in the `link_tests` mapping and EXACTLY ONE endpoint's issue type is a test
//    type: `test_execution_type` (evidenceKind test_execution) or `test_type` (test_case). That endpoint is the SOURCE, the other one the SUBJECT.
//    Direction in Jira (outward/inward) does not matter: both directions are read the same way.
//  * Skipped, and counted, never guessed: both endpoints are test types; neither endpoint is a test type; an endpoint issue is not in jira_issues.
//  * state (test_execution sources only; a test case has no execution state, so it is `unknown`):
//      executed   the source issue's status is in the Done category (the app's status categories, as Phase 3 reads them) with a resolution that is
//                 NOT in the cancel family (sprintHistory.CANCEL_RESOLUTIONS)
//      cancelled  Done category with a cancel-family resolution, or a status the performance config excludes (cancel/reject/drop/declin patterns)
//      planned    any other known status category
//      unknown    status or status category not known, or Done with no resolution known (the resolution name comes from the changelog, which may
//                 not have been backfilled): never promoted to executed on a guess
//    EXECUTED MEANS THE JIRA EXECUTION ACTIVITY COMPLETED. It does NOT mean the tests passed: no source in this repository supplies pass/fail.
//    Setting quality.execution_done_counts_as_executed (default OFF) additionally lets a Done execution with no resolution count as executed (completed
//    activity), unless the changelog shows a configured negative resolution (default "Issue Still Found"). Cancellation always wins; it applies to
//    test execution types only; it never produces passed, failed or test-case coverage.
//  * executed_at = the source issue's resolution date, set ONCE the first time the state is executed and never cleared or moved afterwards.

export type EvidenceKind = "test_execution" | "test_case";
export type EvidenceState = "planned" | "executed" | "cancelled" | "unknown";

export type IssueFacts = {
  key: string;
  typeName: string | null;
  statusName: string | null;
  /** jira_statuses.status_category (new | indeterminate | done), null when the status is unmapped. */
  statusCategory: string | null;
  /** Latest resolution name from the changelog; null = none known. */
  resolution: string | null;
  resolutionDate: Date | null;
  /** True when the performance config excludes this status name (cancel/reject/drop/declin by default). */
  statusExcluded: boolean;
  /** True when the changelog shows the issue EVER carried a resolution configured as negative evidence (default: "Issue Still Found"). Only read for executions. */
  negativeResolutionSeen?: boolean;
};

/** Test Execution semantics. doneCountsAsExecuted=false is the strict default: Done with no resolution is Unknown. */
export type ExecutionRule = { doneCountsAsExecuted: boolean };
export const STRICT_EXECUTION_RULE: ExecutionRule = { doneCountsAsExecuted: false };
export type LinkRow = { fromKey: string; toKey: string; linkType: string };

export type RefDerivation =
  | { ok: true; sourceKey: string; subjectKey: string; evidenceKind: EvidenceKind; linkType: string; state: EvidenceState; executedAt: Date | null }
  | { ok: false; skip: "not_mapped_link" | "missing_issue" | "both_test" | "not_test" };

export function deriveState(f: Pick<IssueFacts, "statusCategory" | "resolution" | "statusExcluded" | "statusName"> & { negativeResolutionSeen?: boolean }, rule: ExecutionRule = STRICT_EXECUTION_RULE): EvidenceState {
  if (!f.statusName || !f.statusCategory) return "unknown";
  if (f.statusExcluded) return "cancelled"; // explicit cancellation always wins
  const d = deliveryState({ statusCategory: f.statusCategory, resolution: f.resolution });
  if (d === "delivered") return "executed";
  if (d === "cancelled") return "cancelled"; // a cancel-family resolution always wins
  if (d === "not_done") return "planned";
  // d === "ambiguous": Done category with no resolution (never set, or cleared). Strict by default. With the rule ON this is COMPLETED ACTIVITY, not a result,
  // and only when there is no explicit negative evidence in the history (a contradictory history stays Unknown).
  if (rule.doneCountsAsExecuted && !f.negativeResolutionSeen) return "executed";
  return "unknown";
}

export function deriveRef(link: LinkRow, from: IssueFacts | undefined, to: IssueFacts | undefined, m: QualityMappings, rule: ExecutionRule = STRICT_EXECUTION_RULE): RefDerivation {
  if (!mapped(m, "link_tests", link.linkType)) return { ok: false, skip: "not_mapped_link" };
  if (!from || !to) return { ok: false, skip: "missing_issue" };
  const kindOf = (f: IssueFacts): EvidenceKind | null => (mapped(m, "test_execution_type", f.typeName) ? "test_execution" : mapped(m, "test_type", f.typeName) ? "test_case" : null);
  const a = kindOf(from), b = kindOf(to);
  if (a && b) return { ok: false, skip: "both_test" };
  if (!a && !b) return { ok: false, skip: "not_test" };
  const [src, subject, kind] = a ? [from, to, a] : [to, from, b as EvidenceKind];
  const state = kind === "test_execution" ? deriveState(src, rule) : "unknown"; // the rule applies to executions only: a test case never has an execution state
  return { ok: true, sourceKey: src.key, subjectKey: subject.key, evidenceKind: kind, linkType: link.linkType, state, executedAt: state === "executed" ? src.resolutionDate : null };
}

// ---------------------------------------------------------------------------------------------------------------- test report progress

export type ProgressPoint = { date: string; planned: number; run: number };
export type SnapshotRow = { scopeKind: "test_report"; scopeRef: string; testType: ""; takenAt: string; planned: number; executed: number; passed: null; failed: null; blocked: null; skipped: null; evidence: "reported"; source: "test_report" };

const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/**
 * One snapshot per progress point. planned = planned, executed = run; passed/failed/blocked/skipped are NULL (a report does not say); progress is
 * not typed so testType is ''. Skipped and counted: a bad date, a non-integer or negative count, and run > planned (the table forbids executed >
 * planned; the point is `inconsistentPoints`, not repaired).
 */
export function mapProgressPoints(reportId: number, points: ProgressPoint[]): { rows: SnapshotRow[]; badPoints: number; inconsistentPoints: number } {
  const rows: SnapshotRow[] = [];
  let badPoints = 0, inconsistentPoints = 0;
  for (const p of points) {
    if (!isDate(p?.date) || !Number.isInteger(p.planned) || !Number.isInteger(p.run) || p.planned < 0 || p.run < 0) { badPoints++; continue; }
    if (p.run > p.planned) { inconsistentPoints++; continue; }
    rows.push({ scopeKind: "test_report", scopeRef: String(reportId), testType: "", takenAt: p.date, planned: p.planned, executed: p.run, passed: null, failed: null, blocked: null, skipped: null, evidence: "reported", source: "test_report" });
  }
  return { rows, badPoints, inconsistentPoints };
}
