import { QUALITY_DATASETS, type QualityDataset } from "../types";
import { coverageOf, type QualityCoverage } from "../coverage";
import type { FreshnessRow, FreshnessStatus } from "./types";

// Per-dataset coverage and freshness. PURE: the clock is an input. No row = never materialised (Unknown), not "nothing exists".
export const STALE_HOURS = 36;
export const DATASET_LABEL: Record<QualityDataset, string> = {
  jira_links: "Jira links", test_executions: "Test executions", defects: "Defects", history: "Changelog history", test_reports: "Test reports", test_results: "Test results",
};
export const STATUS_TEXT: Record<FreshnessStatus, string> = { complete: "Complete", partial: "Partial", failed: "Last run failed", unavailable: "Unavailable", none: "Not materialised yet", restricted: "Restricted" };

const age = (h: number): string => (h < 1 ? "under 1 h" : h < 48 ? `${Math.floor(h)} h` : `${Math.floor(h / 24)} d`);

export function freshnessRows(project: Map<QualityDataset, QualityCoverage> | undefined, global: Map<QualityDataset, QualityCoverage> | undefined, restricted: boolean, now: Date): FreshnessRow[] {
  return QUALITY_DATASETS.map((dataset): FreshnessRow => {
    const base = { dataset, label: DATASET_LABEL[dataset] };
    if (dataset === "test_reports" && restricted) {
      return { ...base, status: "restricted", statusText: STATUS_TEXT.restricted, lastSuccessAt: null, ageHours: null, stale: false, stalenessText: "Test report coverage is shown to unrestricted viewers only.", coveredFrom: null, coveredTo: null, itemCount: null, note: null };
    }
    const c = dataset === "test_results" ? coverageOf(undefined, dataset) : project?.get(dataset) ?? coverageOf(global, dataset);
    const hours = c.lastSuccessAt ? Math.max(0, (now.getTime() - c.lastSuccessAt.getTime()) / 3_600_000) : null;
    const stale = hours !== null && hours > STALE_HOURS;
    // The defect counts on this page are read live from Jira (jira_issues); this row only describes the optional quality snapshot of that dataset.
    const liveDefects = dataset === "defects" && c.status === "none";
    const stalenessText = dataset === "test_results" ? "No source supplies this."
      : liveDefects ? "No quality snapshot run is recorded. Defect counts above are read live from Jira and do not depend on it."
      : hours === null ? "No successful run recorded."
      : stale ? `Stale: last success ${age(hours)} ago.` : `Last success ${age(hours)} ago.`;
    return {
      ...base, status: c.status, statusText: liveDefects ? "No snapshot yet (counts are live)" : STATUS_TEXT[c.status], lastSuccessAt: c.lastSuccessAt?.toISOString() ?? null, ageHours: hours, stale, stalenessText,
      coveredFrom: c.coveredFrom?.toISOString() ?? null, coveredTo: c.coveredTo?.toISOString() ?? null,
      // A restricted viewer must not learn how many items exist outside their scope.
      itemCount: restricted ? null : c.itemCount, note: c.note,
    };
  });
}
