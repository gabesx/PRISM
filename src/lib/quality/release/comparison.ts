// Phase 6D: release-to-release comparison. Pure. A comparison is only as good as its weakest row, so every row and every neighbouring pair says whether
// it is COMPARABLE and why not; a trend that passes through an incomparable row always carries the limitation text. Releases are never ranked.
import type { QualityEvidence } from "../types";

export const MAX_COMPARED_RELEASES = 12;
export const SCOPE_RATIO_LIMIT = 2;

export type ComparisonInput = {
  releaseId: number; projectKey: string; name: string; released: boolean; date: string | null;
  /** Issues linked to the release that the viewer can see. */
  scopeSize: number;
  coverage: { design: number | null; execution: number | null; source: "snapshot" | "current" | "none"; takenAt: string | null; evidence: QualityEvidence };
  regression: { state: "ok" | "restricted" | "unavailable"; completion: number | null; takenAt: string | null };
  defects: { available: boolean; total: number | null; bySeverity: { name: string; count: number }[] };
  escapes: number | null;
  classification: { share: number | null; classified: number | null; total: number | null };
  verdictHistory: { takenAt: string; verdict: string }[];
  /** Why this release's evidence is incomplete (empty = complete). */
  incompleteReasons: string[];
};

export type ComparisonRow = ComparisonInput & { comparable: boolean; reasons: string[] };
export type ComparisonPair = { fromId: number; toId: number; comparable: boolean; reason: string | null };
export type Comparison = {
  rows: ComparisonRow[]; pairs: ComparisonPair[];
  /** Always present when any row or pair is incomparable; shown with every trend. */
  limitation: string | null;
  note: string;
};

export const NO_RANKING_NOTE = "Releases are shown side by side for context. They are not ranked, and a difference between two releases is not a verdict on either.";

const hasData = (r: ComparisonInput): boolean => r.scopeSize > 0 || (r.defects.total ?? 0) > 0 || r.coverage.source !== "none";
const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const differByMoreThan = (a: number, b: number, k = SCOPE_RATIO_LIMIT): boolean => a > 0 && b > 0 && Math.max(a, b) > k * Math.min(a, b);

/** Oldest first, by release date (undated last), then id, so a trend reads left to right in time. */
export function chronological<T extends { date: string | null; releaseId: number }>(xs: T[]): T[] {
  return [...xs].sort((a, b) => (a.date ?? "9999-12-31").localeCompare(b.date ?? "9999-12-31") || a.releaseId - b.releaseId);
}

export function compareReleases(inputs: ComparisonInput[]): Comparison {
  const ordered = chronological(inputs).slice(-MAX_COMPARED_RELEASES);
  const withData = ordered.filter(hasData);
  const med = median(withData.map((r) => r.scopeSize).filter((n) => n > 0));
  const rows: ComparisonRow[] = ordered.map((r) => {
    const reasons: string[] = [];
    if (!hasData(r)) reasons.push("This release has no data in your view.");
    if (r.incompleteReasons.length > 0) reasons.push(`Evidence is incomplete: ${r.incompleteReasons.join("; ")}.`);
    if (med !== null && withData.length > 1 && r.scopeSize > 0 && differByMoreThan(r.scopeSize, med)) reasons.push(`Scope size (${r.scopeSize} issues) differs by more than ${SCOPE_RATIO_LIMIT}x from the typical release (median ${med}), so raw counts are not comparable.`);
    return { ...r, comparable: reasons.length === 0, reasons };
  });
  const pairs: ComparisonPair[] = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1], b = rows[i];
    let reason: string | null = null;
    if (!hasData(a) || !hasData(b)) reason = "One of the two releases has no data.";
    else if (a.incompleteReasons.length > 0 || b.incompleteReasons.length > 0) reason = "Evidence is incomplete for at least one of the two releases.";
    else if (differByMoreThan(a.scopeSize, b.scopeSize)) reason = `Scope sizes differ by more than ${SCOPE_RATIO_LIMIT}x (${a.scopeSize} and ${b.scopeSize} issues).`;
    pairs.push({ fromId: a.releaseId, toId: b.releaseId, comparable: reason === null, reason });
  }
  const bad = rows.filter((r) => !r.comparable).length, badPairs = pairs.filter((p) => !p.comparable).length;
  const limitation = rows.length < 2
    ? (rows.length === 0 ? "No release is available to compare." : "Only one release is available, so there is nothing to compare.")
    : bad === 0 && badPairs === 0 ? null
      : `${bad > 0 ? `${bad} of ${rows.length} releases are not comparable (see the reason on each row). ` : ""}${badPairs > 0 ? `${badPairs} of ${pairs.length} neighbouring pairs cannot be compared. ` : ""}Do not read a trend through those rows as an improvement or a decline.`;
  return { rows, pairs, limitation, note: NO_RANKING_NOTE };
}

export type TrendMetric = "design" | "execution" | "regression" | "defects" | "escapes" | "classification";
export type TrendPoint = { releaseId: number; name: string; date: string | null; value: number | null; comparableToPrevious: boolean | null };
export type Trend = {
  metric: TrendMetric; points: TrendPoint[];
  /** Non-null whenever a point is Unknown or any step is not comparable. A UI must show it next to the trend. */
  limitation: string | null;
};

const VALUE: Record<TrendMetric, (r: ComparisonRow) => number | null> = {
  design: (r) => r.coverage.design, execution: (r) => r.coverage.execution, regression: (r) => r.regression.completion,
  defects: (r) => r.defects.total, escapes: (r) => r.escapes, classification: (r) => r.classification.share,
};

/** A trend of one metric across the compared releases. Unknown points stay Unknown (never zero); incomparable steps are marked and explained. */
export function trendOf(c: Comparison, metric: TrendMetric): Trend {
  const points: TrendPoint[] = c.rows.map((r, i) => ({
    releaseId: r.releaseId, name: r.name, date: r.date, value: VALUE[metric](r),
    comparableToPrevious: i === 0 ? null : c.pairs[i - 1].comparable,
  }));
  const unknown = points.filter((p) => p.value === null).length;
  const broken = points.filter((p) => p.comparableToPrevious === false).length;
  const counts = metric === "defects" || metric === "escapes";
  const parts: string[] = [];
  if (points.length < 2) parts.push(points.length === 0 ? "No release to show." : "A single release is not a trend.");
  if (unknown > 0) parts.push(`${unknown} release${unknown === 1 ? " has" : "s have"} no value for this measure (Unknown, not zero).`);
  if (broken > 0) parts.push(`${broken} step${broken === 1 ? " is" : "s are"} between releases that cannot be compared${counts ? "; raw counts depend on scope size" : ""}. Do not read the line through them as an improvement or a decline.`);
  return { metric, points, limitation: parts.length ? parts.join(" ") : null };
}
