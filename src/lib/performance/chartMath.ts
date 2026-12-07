// Axis maths shared by the on-screen line chart and the PDF export, so both draw the same gridlines.

/** Round the top of the y axis up to 1, 2, 2.5 or 5 times a power of ten so the gridlines land on round numbers. */
export function niceMax(max: number): number {
  if (max <= 4) return Math.max(4, Math.ceil(max));
  const magnitude = 10 ** Math.floor(Math.log10(max));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (max <= step * magnitude) return step * magnitude;
  }
  return 10 * magnitude;
}

/** Days since the epoch for a Y-m-d date, for a real time scale on the x axis. */
export const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** Up to `limit` evenly spaced labels from the sorted unique dates, always including the first. */
export function pickTicks(dates: string[], limit: number): string[] {
  const unique = [...new Set(dates)].sort();
  const stride = Math.max(1, Math.ceil(unique.length / limit));
  return unique.filter((_, i) => i % stride === 0);
}
