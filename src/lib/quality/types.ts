// Shared vocabulary for Phase 6 (Quality Engineering Intelligence). Pure: no database, clock or randomness.
// Measured/ok/unknown, Evidence and the statistics helpers are the ones Phase 5 introduced; they are re-exported so quality code has one import.
export { ok, unknown, hoursBetween, median, percentile } from "@/lib/delivery/types";
export type { Measured, DateRange } from "@/lib/delivery/types";

/** How we know something. `reported` = typed into a Test Completion Report by a person (not read from a test tool). */
export type QualityEvidence = "observed" | "reconstructed" | "inferred" | "incomplete" | "reported" | "unavailable";

export const QUALITY_DATASETS = ["jira_links", "test_executions", "defects", "history", "test_reports", "test_results"] as const;
export type QualityDataset = (typeof QUALITY_DATASETS)[number];

export type DefectStage = "pre_release" | "known_accepted" | "post_release" | "production_escape" | "unclassified";
export type ProductionImpact = "confirmed" | "none" | "unknown";

/** Test execution counts for one scope. null = the source did not say (Unknown), never zero. */
export type ExecutionCounts = { planned: number | null; executed: number | null; passed: number | null; failed: number | null; blocked: number | null; skipped: number | null };

/** A ratio that is only a number when the denominator is positive and every input is known; otherwise Unknown with the reason. */
export function ratio(numerator: number | null, denominator: number | null, what: string): import("@/lib/delivery/types").Measured<number> {
  if (numerator === null || denominator === null) return { status: "unknown", reason: `${what}: a required count is not known.` };
  if (denominator <= 0) return { status: "unknown", reason: `${what}: there is nothing in the denominator, so no rate can be stated.` };
  return { status: "ok", value: numerator / denominator };
}
