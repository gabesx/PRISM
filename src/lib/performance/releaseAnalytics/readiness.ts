// Stage 3D (pure): an ADVISORY release-readiness assessment. It never authorizes a deployment, and "Ready" only means "nothing in the
// captured evidence argues against it". Every factor reports its own status and reason, so the verdict is explainable line by line.
//
// Precedence of the verdict:  any FAIL -> Blocked;  else any WARN -> At risk;  else any UNKNOWN -> Unknown;  else Ready.
// Missing evidence is UNKNOWN, never a pass: no linked report, no recorded sign-off, stale data, or a release only partly visible to the
// viewer can never produce "Ready". QA sign-off is never inferred from issues being Done, and release approval is never inferred from QA
// sign-off alone.
export type FactorStatus = "pass" | "warn" | "fail" | "unknown";
export type Verdict = "ready" | "at_risk" | "blocked" | "unknown";
export type Factor = { id: "scope" | "critical_defects" | "qa_signoff" | "test_evidence" | "freshness" | "completeness"; label: string; status: FactorStatus; detail: string };

export type Decision = "Pending" | "Approved" | "Approved with conditions" | "Rejected";
export type QaEvidence =
  | { access: "restricted" }
  | { access: "granted"; linked: false }
  | {
      access: "granted"; linked: true;
      overallStatus: "" | "Pass" | "Conditional Pass" | "Fail";
      signoffs: Array<{ decision: Decision }>;
      testTypes: Array<{ status: "Not Started" | "In Progress" | "Completed" | "Blocked" }>;
      exitCriteria: Array<{ result: "" | "Met" | "Partially met" | "Not met" }>;
    };

export type ReadinessInput = {
  scope: { total: number; delivered: number; cancelled: number; notDone: number; undetermined: number };
  criticalOpen: number;
  visibility: "full" | "partial";
  qa: QaEvidence;
  freshness: { syncAgeHours: number | null; maxAgeHours: number };
  versionDataStale: boolean;
};

export type Readiness = { verdict: Verdict; advisory: true; disclaimer: string; factors: Factor[]; reasons: string[] };

export const DISCLAIMER = "Advisory only. This does not approve or authorize a release or a deployment.";
export const DEFAULT_MAX_SYNC_AGE_HOURS = 36;

const f = (id: Factor["id"], label: string, status: FactorStatus, detail: string): Factor => ({ id, label, status, detail });

/** The verdict of a set of factors, with the precedence documented above. Shared so extensions (Phase 6 quality factors) use the SAME rule. */
export function verdictOf(factors: ReadonlyArray<{ status: FactorStatus }>): Verdict {
  const has = (s: FactorStatus) => factors.some((x) => x.status === s);
  return has("fail") ? "blocked" : has("warn") ? "at_risk" : has("unknown") ? "unknown" : "ready";
}

/** Every factor that is not a pass, worst first, as "Label: detail". The sort is stable, so equal statuses keep the factors' order. */
export function reasonsOf(factors: ReadonlyArray<{ status: FactorStatus; label: string; detail: string }>): string[] {
  const order: Record<FactorStatus, number> = { fail: 0, warn: 1, unknown: 2, pass: 3 };
  return factors.filter((x) => x.status !== "pass").sort((a, b) => order[a.status] - order[b.status]).map((x) => `${x.label}: ${x.detail}`);
}

export function assessReadiness(i: ReadinessInput): Readiness {
  const factors: Factor[] = [];

  // Scope: what the captured issues say, with cancelled work out of the denominator.
  const { total, delivered, cancelled, notDone, undetermined } = i.scope;
  const denom = total - cancelled;
  if (total === 0) factors.push(f("scope", "Scope completion", "unknown", "No issues are linked to this version in the captured data."));
  else if (undetermined > 0) factors.push(f("scope", "Scope completion", "unknown", `${undetermined} issue(s) have a status or resolution that cannot be established, so completion cannot be stated.`));
  else if (notDone > 0) factors.push(f("scope", "Scope completion", "warn", `${delivered} of ${denom} issues delivered; ${notDone} not done${cancelled ? ` (${cancelled} cancelled excluded)` : ""}.`));
  else factors.push(f("scope", "Scope completion", "pass", `${delivered} of ${denom} issues delivered${cancelled ? ` (${cancelled} cancelled excluded)` : ""}.`));

  factors.push(
    i.criticalOpen > 0
      ? f("critical_defects", "Unresolved critical defects", "fail", `${i.criticalOpen} critical or blocker defect(s) are unresolved.`)
      : f("critical_defects", "Unresolved critical defects", "pass", "No unresolved critical or blocker defects among the captured issues.")
  );

  const qa = i.qa;
  if (qa.access === "restricted") {
    factors.push(f("qa_signoff", "QA sign-off", "unknown", "QA reports are outside your visibility."));
    factors.push(f("test_evidence", "Test evidence", "unknown", "QA reports are outside your visibility."));
  } else if (!qa.linked) {
    factors.push(f("qa_signoff", "QA sign-off", "unknown", "No Test Completion Report is linked to this version. An issue being Done is not QA approval."));
    factors.push(f("test_evidence", "Test evidence", "unknown", "No Test Completion Report is linked to this version."));
  } else {
    const d = qa.signoffs.map((s) => s.decision);
    if (d.length === 0) factors.push(f("qa_signoff", "QA sign-off", "unknown", "The linked report records no sign-off."));
    else if (d.includes("Rejected")) factors.push(f("qa_signoff", "QA sign-off", "fail", "A sign-off was rejected."));
    else if (d.includes("Pending")) factors.push(f("qa_signoff", "QA sign-off", "warn", `${d.filter((x) => x === "Pending").length} sign-off(s) pending.`));
    else if (d.includes("Approved with conditions")) factors.push(f("qa_signoff", "QA sign-off", "warn", "Approved with conditions; the conditions need review."));
    else factors.push(f("qa_signoff", "QA sign-off", "pass", "Signed off. This is QA's decision, not release approval."));

    const notMet = qa.exitCriteria.filter((c) => c.result === "Not met").length;
    const partial = qa.exitCriteria.filter((c) => c.result === "Partially met").length;
    const open = qa.testTypes.filter((t) => t.status !== "Completed").length;
    const blocked = qa.testTypes.filter((t) => t.status === "Blocked").length;
    if (qa.overallStatus === "Fail") factors.push(f("test_evidence", "Test evidence", "fail", "The report's overall status is Fail."));
    else if (qa.testTypes.length === 0 && qa.exitCriteria.length === 0 && qa.overallStatus === "") factors.push(f("test_evidence", "Test evidence", "unknown", "The linked report holds no test evidence yet."));
    else if (notMet > 0 || blocked > 0 || open > 0 || partial > 0 || qa.overallStatus === "Conditional Pass" || qa.overallStatus === "")
      factors.push(f("test_evidence", "Test evidence", "warn", [notMet && `${notMet} exit criteria not met`, partial && `${partial} partially met`, blocked && `${blocked} test type(s) blocked`, open - blocked > 0 && `${open - blocked} test type(s) not completed`, qa.overallStatus === "Conditional Pass" && "conditional pass", qa.overallStatus === "" && "overall status not set"].filter(Boolean).join("; ") + "."));
    else factors.push(f("test_evidence", "Test evidence", "pass", "All test types completed and all exit criteria met."));
  }

  const age = i.freshness.syncAgeHours;
  if (age === null) factors.push(f("freshness", "Data freshness", "unknown", "No successful Jira sync is on record."));
  else if (age > i.freshness.maxAgeHours) factors.push(f("freshness", "Data freshness", "unknown", `The last successful Jira sync was ${Math.round(age)} hours ago (limit ${i.freshness.maxAgeHours}); current state cannot be asserted.`));
  else factors.push(f("freshness", "Data freshness", "pass", `Last successful Jira sync ${Math.max(0, Math.round(age))} hour(s) ago.`));

  if (i.visibility === "partial") factors.push(f("completeness", "Data completeness", "unknown", "Part of this release is outside your visibility, so it cannot be assessed as a whole."));
  else if (i.versionDataStale) factors.push(f("completeness", "Data completeness", "unknown", "This version's details have not been refreshed recently."));
  else factors.push(f("completeness", "Data completeness", "pass", "All issues linked to this version are visible and the version data is current."));

  const verdict = verdictOf(factors);
  const reasons = reasonsOf(factors);
  return { verdict, advisory: true, disclaimer: DISCLAIMER, factors, reasons };
}
