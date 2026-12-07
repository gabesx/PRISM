// Previous-period comparison for the summary KPIs: the window of the same length that ends the day before the
// current one starts, so "last 30 days" is compared with the 30 days before it.

const DAY_MS = 86_400_000;
const day = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`) / DAY_MS;
const ymd = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

export function previousRange(start: string, end: string): { start: string; end: string } | null {
  const s = day(start);
  const e = day(end);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return null;
  const length = e - s + 1;
  return { start: ymd(s - length), end: ymd(s - 1) };
}

export type Delta = { previous: number; change: number; percent: number | null };

// `percent` is null when the previous value is 0 (no meaningful base); the absolute change is still reported.
export function deltaOf(current: number | null | undefined, previous: number | null | undefined): Delta | null {
  if (typeof current !== "number" || typeof previous !== "number") return null;
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  const change = current - previous;
  return { previous, change, percent: previous === 0 ? null : change / Math.abs(previous) };
}

export const COMPARE_KEYS = [
  "team_completion_rate",
  "total_completed_point",
  "total_assigned_point",
  "total_expected_points",
  "avg_carry_over_rate",
  "avg_score",
] as const;
export type CompareKey = (typeof COMPARE_KEYS)[number];
