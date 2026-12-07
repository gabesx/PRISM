// Shared vocabulary for Phase 5 (Engineering Delivery Intelligence). Pure types and constants: no database, no clock.

/** How we know something. Every metric input carries one of these; the UI shows it. */
export type Evidence = "observed" | "reconstructed" | "inferred" | "incomplete" | "unavailable";

export const DATASETS = ["pull_requests", "commits", "pipelines", "deployments", "incidents"] as const;
export type Dataset = (typeof DATASETS)[number];

export type EnvClass = "production" | "non_production" | "unknown";

/** A metric value that may be unknown. `unknown` always carries the reason; it is never rendered as zero or as healthy. */
export type Measured<T> = { status: "ok"; value: T } | { status: "unknown"; reason: string };
export const ok = <T>(value: T): Measured<T> => ({ status: "ok", value });
export const unknown = (reason: string): Measured<never> => ({ status: "unknown", reason });

export type DateRange = { from: Date; to: Date };

/** Coverage of one dataset for one scope, as the metrics layer sees it. */
export type Coverage = {
  dataset: Dataset;
  status: "complete" | "partial" | "failed" | "unavailable" | "none";
  coveredFrom: Date | null;
  coveredTo: Date | null;
  lastSuccessAt: Date | null;
  itemCount: number;
};

/** Hours between two instants, or null if either is missing or the order is impossible (never a negative or invented duration). */
export function hoursBetween(a: Date | null | undefined, b: Date | null | undefined): number | null {
  if (!a || !b) return null;
  const ms = b.getTime() - a.getTime();
  return ms >= 0 ? ms / 3_600_000 : null;
}

/** Median of a non-empty numeric list (average of the two middle values for an even count). Empty -> null. */
export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Nearest-rank percentile, p in (0,100]. Empty -> null. */
export function percentile(xs: number[], p: number): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
