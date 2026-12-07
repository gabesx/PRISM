/**
 * Strict parsing of a stored timestamp. `Date.parse` is far too forgiving for a security boundary: it turns the number 12345
 * or the string "2026" or "Nov 5" into some date. A stored cutoff is only believed if it is exactly what the application writes:
 * an ISO 8601 UTC string with milliseconds ("2026-11-09T04:00:00.000Z") that round-trips unchanged.
 */
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function parseIsoUtc(value: unknown): Date | null {
  if (typeof value !== "string" || !ISO_UTC.test(value)) return null;
  const d = new Date(value);
  return !Number.isNaN(d.getTime()) && d.toISOString() === value ? d : null;
}
