// PRD §5 (default period: current quarter), §7 (working days & expected points), §8 (duration format)

// Indonesian public holidays (PRD §7) — the editable default; the effective
// list lives in the settings table ("performance.indonesian_holidays") so new
// SKB dates can be added without a deploy. 2026 Islamic dates are estimates.
export const DEFAULT_INDONESIAN_HOLIDAYS = [
  // 2025
  "2025-01-01", "2025-01-27", "2025-01-29", "2025-03-29", "2025-03-31",
  "2025-04-01", "2025-04-18", "2025-05-01", "2025-05-12", "2025-05-29",
  "2025-06-01", "2025-06-06", "2025-06-27", "2025-08-17", "2025-09-05",
  "2025-12-25",
  // 2026
  "2026-01-01", "2026-01-16", "2026-02-17", "2026-03-19", "2026-03-20",
  "2026-03-21", "2026-04-03", "2026-05-01", "2026-05-14", "2026-05-27",
  "2026-06-01", "2026-06-16", "2026-08-17", "2026-08-25", "2026-12-25",
];

/**
 * Cuti bersama (government-set collective leave) dates, 2025-2026, per the SKB 3 Menteri. They may appear in the
 * editable holiday list above, but they are working days that people take leave on, not red-calendar public holidays.
 * The Workload Analysis form leaves them out of its public-holiday count so they are counted as leave instead.
 */
export const CUTI_BERSAMA = new Set([
  // 2025
  "2025-01-28", "2025-03-28", "2025-04-02", "2025-04-03", "2025-04-04", "2025-04-07",
  "2025-05-13", "2025-05-30", "2025-06-09", "2025-12-26",
  // 2026
  "2026-02-16", "2026-03-18", "2026-03-20", "2026-03-23", "2026-03-24",
  "2026-05-15", "2026-05-28", "2026-12-24",
]);

/** The slice of PerfConfig that working-day math needs. */
export type HolidayConfig = { useIndonesianHolidays: boolean; indonesianHolidays: string[] };

/** Expected-SP math needs the per-week capacity on top of the holiday config. */
export type ExpectedConfig = HolidayConfig & { expectedSpPerWeek?: number };

// Expected SP is a flat per-week capacity (Settings → performance.expected_sp_per_week)
// pro-rated by working days, five working days to a week.
export const DEFAULT_EXPECTED_SP_PER_WEEK = 50;
const WORKING_DAYS_PER_WEEK = 5;

// PRD §12 — all date math in the application timezone (WIB has no DST).
export const APP_TIMEZONE = process.env.APP_TIMEZONE ?? "Asia/Jakarta";

/**
 * A `Date -> "YYYY-MM-DD"` formatter for one timezone. Output is identical to
 * `d.toLocaleDateString("en-CA", { timeZone })`, but the Intl.DateTimeFormat is built once instead of on every call:
 * constructing one costs microseconds, and this runs several times per issue row (about 200 ms of a 40k-ticket request).
 *
 * Behaviour that is kept on purpose:
 *  - an invalid Date gives "Invalid Date" (format() would throw RangeError instead);
 *  - an invalid timeZone throws RangeError at the first call, not at import, so a bad APP_TIMEZONE fails where it used to.
 */
export function createLocalDateStr(timeZone: string): (d: Date) => string {
  let formatter: Intl.DateTimeFormat | undefined;
  return (d) => {
    if (Number.isNaN(d.getTime())) return "Invalid Date";
    formatter ??= new Intl.DateTimeFormat("en-CA", { timeZone });
    return formatter.format(d);
  };
}

const formatLocalDate = createLocalDateStr(APP_TIMEZONE);

/** Y-m-d of a Date in the application timezone (not UTC). */
export function localDateStr(d: Date): string {
  return formatLocalDate(d);
}

export function todayStr(): string {
  return localDateStr(new Date());
}

export function isValidDateStr(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function toUtc(s: string): Date {
  return new Date(`${s}T00:00:00Z`);
}

function dateStr(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Inclusive YYYY-MM-DD walk. Empty when end is before start. */
export const MAX_LEAVE_RANGE_DAYS = 90;

/**
 * `enumerateInclusiveYmd(start, end).length` without building the array. Same result for every input, including the odd
 * ones: reversed ranges and unparseable dates (either end) are 0. UTC days are always 86 400 000 ms, so the walk's count is
 * floor((end - start) / day) + 1. Use this when only the number of days is needed (it ran once per ticket).
 */
export function countInclusiveYmd(start: string, end: string): number {
  if (end < start) return 0;
  const from = toUtc(start).getTime();
  const to = toUtc(end).getTime();
  if (!(from <= to)) return 0; // NaN on either side: the walk's `d <= endDate` is false at once
  return Math.floor((to - from) / 86_400_000) + 1;
}

export function enumerateInclusiveYmd(start: string, end: string): string[] {
  if (end < start) return [];
  const out: string[] = [];
  const d = toUtc(start);
  const endDate = toUtc(end);
  while (d <= endDate) {
    out.push(dateStr(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function workingDays(
  start: string,
  end: string,
  cfg: HolidayConfig,
  extraExcluded?: Iterable<string>
): number {
  if (end < start) return 0;
  const from = toUtc(start).getTime();
  const to = toUtc(end).getTime();
  if (!(from <= to)) return 0; // NaN on either side: a day-by-day walk would not run at all
  // Weekdays in the inclusive range without walking it: whole weeks hold 5, the remaining 0-6 days are checked one by one.
  // (This used to walk every day and build the holiday Set per call; the Bug Budget page calls it once per issue, ~5 s for 40 000 issues.)
  const days = Math.floor((to - from) / 86_400_000) + 1;
  const startDow = new Date(from).getUTCDay();
  let count = Math.floor(days / 7) * 5;
  for (let i = 0, rest = days % 7; i < rest; i++) {
    const dow = (startDow + i) % 7;
    if (dow !== 0 && dow !== 6) count++;
  }
  // Then remove each distinct excluded date that is a real weekday inside the range (a date listed twice, or in both lists, counts once).
  const excluded = new Set<string>(cfg.useIndonesianHolidays ? cfg.indonesianHolidays : []);
  if (extraExcluded) for (const d of extraExcluded) excluded.add(d);
  for (const h of excluded) {
    const t = toUtc(h).getTime();
    if (!(t >= from && t <= to)) continue; // outside the range, or not a date
    const d = new Date(t);
    if (dateStr(d) !== h) continue; // parses, but is not the canonical YYYY-MM-DD the walk would produce
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) count--;
  }
  return count;
}

/** True when the date is a weekday and not a configured public holiday. */
export function isWorkingDay(ymd: string, cfg: HolidayConfig): boolean {
  return workingDays(ymd, ymd, cfg) === 1;
}

/** The most recent working day strictly before `ymd`. Walks back at most a
 *  fortnight so a misconfigured holiday list cannot loop forever. */
export function previousWorkingDay(ymd: string, cfg: HolidayConfig): string {
  const d = toUtc(ymd);
  for (let i = 0; i < 14; i++) {
    d.setUTCDate(d.getUTCDate() - 1);
    const candidate = dateStr(d);
    if (isWorkingDay(candidate, cfg)) return candidate;
  }
  return dateStr(d);
}

// Expected SP = per-week capacity × (working days ÷ 5). A full five-day week
// yields exactly the configured value (default 50); two weeks → 100, etc.
export function expectedPoints(
  start: string,
  end: string | null,
  cfg: ExpectedConfig,
  extraExcluded?: Iterable<string>
): number {
  const e = end ?? todayStr();
  if (e < start) return 0;
  const perWeek = cfg.expectedSpPerWeek ?? DEFAULT_EXPECTED_SP_PER_WEEK;
  return round2((perWeek * workingDays(start, e, cfg, extraExcluded)) / WORKING_DAYS_PER_WEEK);
}

/** First day of the calendar quarter containing `date` (Y-m-d): Jan 1, Apr 1, Jul 1 or Oct 1. */
export function quarterStartFor(date: string): string {
  const year = date.slice(0, 4);
  const quarterFirstMonth = Math.floor((Number(date.slice(5, 7)) - 1) / 3) * 3 + 1;
  return `${year}-${String(quarterFirstMonth).padStart(2, "0")}-01`;
}

/**
 * Default period start for every dashboard: the first day of the current calendar quarter (Jan 1 in Q1, Apr 1 in Q2, Jul 1 in Q3,
 * Oct 1 in Q4), so the default follows the date by itself. There is deliberately no fallback to the previous quarter: a quarter that
 * has just begun shows its (small) data, and the API's empty-state suggestion points at the quarter of the newest synced task.
 */
export function defaultStartDate(): string {
  return quarterStartFor(todayStr());
}

/** How far back a first/fallback Jira sync pulls when no start date is given. */
export const JIRA_SYNC_DEFAULT_LOOKBACK_DAYS = 14;

function addCalendarDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Jakarta calendar day `days` before `now`. Used as the Jira sync default. */
export function defaultJiraSyncStartDate(now: Date = new Date()): string {
  return addCalendarDays(localDateStr(now), -JIRA_SYNC_DEFAULT_LOOKBACK_DAYS);
}

/** One working day for duration display (8h), not 24 calendar hours. */
export const WORKING_DAY_SECONDS = 8 * 3600;

/** How In Progress time is labeled outside the default wall-clock formatter. */
export type DurationDisplayMode = "wall" | "hours" | "working_days";

// PRD §8
export function formatDuration(
  seconds: number | null | undefined,
  mode: DurationDisplayMode = "wall"
): string | null {
  if (seconds == null || seconds <= 0) return null;
  if (mode === "hours") {
    if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
    return `${Math.round((seconds / 3600) * 10) / 10}h`;
  }
  if (mode === "working_days") {
    if (seconds >= WORKING_DAY_SECONDS) {
      return `${Math.round((seconds / WORKING_DAY_SECONDS) * 10) / 10}d`;
    }
    if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
    return `${Math.round((seconds / 3600) * 10) / 10}h`;
  }
  if (seconds >= 86400) return `${Math.round((seconds / 86400) * 10) / 10}d`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${Math.round((seconds / 3600) * 10) / 10}h`;
}

/**
 * How long ago a sync ran, as a short label: `3d ago`, `5h ago`, `12m ago`.
 * Shared by every header that reports data freshness so the SCM Dashboard,
 * Team, and Trends cannot drift into three different phrasings.
 */
export function syncAgeLabel(at: Date | string | null | undefined, now: Date = new Date()): string {
  if (!at) return "No sync yet";
  const when = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(when.getTime())) return "No sync yet";
  const ageMs = now.getTime() - when.getTime();
  if (ageMs < 0) return "just now";
  const days = Math.floor(ageMs / 86_400_000);
  if (days >= 1) return `${days}d ago`;
  const hours = Math.floor(ageMs / 3_600_000);
  if (hours >= 1) return `${hours}h ago`;
  return `${Math.max(1, Math.floor(ageMs / 60_000))}m ago`;
}

/** Whole hours since a sync, or null when it has never run — the number the
 *  headers compare against their staleness threshold. */
export function syncAgeHours(at: Date | string | null | undefined, now: Date = new Date()): number | null {
  if (!at) return null;
  const when = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(when.getTime())) return null;
  return Math.max(0, (now.getTime() - when.getTime()) / 3_600_000);
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
export const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** ISO weekday in Jakarta: 1=Monday … 7=Sunday. */
export function weekdayJakarta(now: Date): number {
  const dow = new Date(`${localDateStr(now)}T00:00:00Z`).getUTCDay(); // 0=Sun..6=Sat
  return ((dow + 6) % 7) + 1;
}

/** Wall-clock hour in Jakarta, 0–23. */
export function hourJakarta(now: Date): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { timeZone: APP_TIMEZONE, hour: "2-digit", hour12: false }).format(now)
  );
}
