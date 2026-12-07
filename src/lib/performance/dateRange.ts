import { NextResponse } from "next/server";
import { isValidDateStr, todayStr } from "./dates";

/**
 * `start_date` / `end_date` parsing for the performance API.
 *
 * Fifteen routes had spelled this out by hand, which is fifteen chances for the
 * 422 wording, the empty-string handling, or the `end >= start` check to drift
 * apart — and one route (the SCM dashboard) had drifted so far it used a
 * different parser entirely and silently substituted a default for input it
 * could not read.
 *
 * Two end-date conventions are genuinely in use and both are kept:
 *   - `null`  — "no end", meaning an open range (the team/detail reads)
 *   - today   — the trends and events reads, which always need a concrete end
 */

export type DateRangeError = { ok: false; response: NextResponse };
export type DateRangeOk<E extends string | null> = { ok: true; startDate: string; endDate: E };

const fail = (message: string): DateRangeError => ({
  ok: false,
  response: NextResponse.json({ success: false, message }, { status: 422 }),
});

export function parseYmdRange(
  params: URLSearchParams,
  opts: { endDefaultsToToday: true }
): DateRangeOk<string> | DateRangeError;
export function parseYmdRange(
  params: URLSearchParams,
  opts?: { endDefaultsToToday?: false }
): DateRangeOk<string | null> | DateRangeError;
export function parseYmdRange(
  params: URLSearchParams,
  opts: { endDefaultsToToday?: boolean } = {}
): DateRangeOk<string | null> | DateRangeError {
  const startDate = params.get("start_date") ?? "";
  if (!isValidDateStr(startDate)) {
    return fail("`start_date` is required (Y-m-d).");
  }

  const raw = params.get("end_date");
  const provided = raw !== null && raw !== "";
  if (!provided) {
    return { ok: true, startDate, endDate: opts.endDefaultsToToday ? todayStr() : null };
  }
  if (!isValidDateStr(raw) || raw < startDate) {
    return fail("`end_date` must be Y-m-d and ≥ start_date.");
  }
  return { ok: true, startDate, endDate: raw };
}

/** Inclusive UTC bounds for a Y-m-d range: start at 00:00:00.000Z, end at 23:59:59.999Z. */
export function inclusiveUtcRange(startYmd: string, endYmd: string): { start: Date; end: Date } {
  return {
    start: new Date(`${startYmd}T00:00:00.000Z`),
    end: new Date(`${endYmd}T23:59:59.999Z`),
  };
}

export function addUtcDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Start of the equally-sized window immediately before [start, end] (Y-m-d). */
export function previousWindowStart(startYmd: string, endYmd: string): string {
  const s = Date.parse(`${startYmd}T00:00:00Z`);
  const e = Date.parse(`${endYmd}T00:00:00Z`);
  return new Date(s - (e - s) - 86_400_000).toISOString().slice(0, 10);
}

/**
 * Optional date query param → Y-m-d. Empty/missing is distinct from malformed
 * so callers can default the former and 422 the latter.
 */
export function parseOptionalYmd(
  v: string | null
): { kind: "missing" } | { kind: "invalid" } | { kind: "ok"; ymd: string } {
  if (v === null || v === "") return { kind: "missing" };
  if (isValidDateStr(v)) return { kind: "ok", ymd: v };
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return { kind: "invalid" };
  const ymd = d.toISOString().slice(0, 10);
  return isValidDateStr(ymd) ? { kind: "ok", ymd } : { kind: "invalid" };
}
