import { ok, unknown } from "../types";
import type { DefectSummary } from "../defects/engine";
import type { CoverageSummary } from "../testcoverage/engine";
import type { AutomationPart, DefectScope, DefectsPart, RegressionPart, ReportsPart, RequirementsPart } from "./types";

// Narrowing of engine summaries into overview parts. PURE: nothing is recomputed, only selected and carried with its evidence and reason.

export function requirementsPart(s: CoverageSummary): RequirementsPart {
  const r = s.requirements;
  return { state: r.state, reason: r.reason, eligible: r.eligible, excluded: r.excluded, deliveryUndetermined: r.deliveryUndetermined, buckets: r.buckets, stateUnknownOnly: r.stateUnknownOnly, design: r.design, execution: r.execution, truncated: s.truncated };
}
export function reportsPart(s: CoverageSummary): ReportsPart {
  const c = s.snapshotCoverage;
  return { state: c.state, reason: c.reason, takenAt: c.takenAt, planned: c.planned, ran: c.ran, rate: c.rate, evidence: c.evidence };
}
export function regressionPart(s: CoverageSummary): RegressionPart {
  const r = s.regression;
  return { state: r.state, reason: r.reason, takenAt: r.takenAt, passed: r.passed, failed: r.failed, rate: r.rate, evidence: r.evidence };
}
export const automationPart = (s: CoverageSummary): AutomationPart => ({ state: "unavailable", reason: s.automation.reason, enabledBy: s.automation.enabledBy, evidence: "unavailable" });

const NO_SCOPE = "No people are visible to you, so no defect can be attributed to your scope. This is not an organisation-wide zero.";

export function defectsPart(s: DefectSummary, scope: DefectScope = "organisation"): DefectsPart {
  const truncated = s.warnings.some((w) => w.startsWith("There are more defects than can be analysed"));
  if (!s.available || scope === "none") {
    // An unresolved scope is never reported as a measured zero, whatever the loader returned.
    const reason = scope === "none" ? NO_SCOPE : s.unavailableReason ?? "Defect metrics are unavailable.";
    const u = unknown(reason);
    return { scope, available: false, reason, evidence: "unavailable", truncated: false, volume: u, openNow: u, openUnknownCategory: 0, criticalOpen: u, reopen: { rate: u, evidence: "unavailable", reopened: 0, resolvedWithHistory: 0 }, escapes: { confirmed: u, caveat: null, evidence: "unavailable", basis: "no_defects" }, classified: { rate: u, classified: null, total: null } };
  }
  const total = s.stages.total;
  const unclassified = s.stages.buckets.find((b) => b.stage === "unclassified")?.count ?? 0;
  const classified = total - unclassified;
  const critical = s.aging.critical;
  const caveat = total === 0 ? null : classified === 0
    ? `No defect created in this period is classified, so this count does not say that none escaped.`
    : classified < total ? `${classified} of ${total} defects created in this period are classified; unclassified defects may include escapes.` : null;
  const basis = total === 0 ? "no_defects" : classified === 0 ? "unclassified" : classified < total ? "partial" : "classified";
  return {
    scope, available: true, reason: null, evidence: s.evidence, truncated,
    volume: ok(s.totals.createdInPeriod), openNow: ok(s.aging.open), openUnknownCategory: s.aging.unknownCategory,
    criticalOpen: critical.status === "ok" ? ok(critical.value.open) : critical,
    reopen: { rate: s.reopen.rate, evidence: s.reopen.evidence, reopened: s.reopen.reopened, resolvedWithHistory: s.reopen.resolvedWithHistory },
    escapes: { confirmed: ok(s.escapes.confirmed), caveat, evidence: truncated || basis === "partial" ? "incomplete" : "reported", basis },
    classified: { rate: s.escapes.classifiedShare, classified: total === 0 ? null : classified, total: total === 0 ? null : total },
  };
}
