// Working-hours accounting for In Progress time (client-safe: no database or server imports).
//
// An issue's In Progress time is normally elapsed wall-clock time, so an issue left open overnight or over a weekend "works" for
// 60+ hours. The server therefore splits each issue's In Progress stretches into WEEKDAY SEGMENTS: [start, end] in minutes since local
// midnight, one per local calendar day, with weekends already dropped (`weekdaySegments`, the only place time-zone maths happens).
// The page then counts, for ANY window the user picks (a preset or a custom start-end), how much of those segments falls inside it
// and, optionally, outside the 12:00-13:00 lunch hour (`segmentHours`, plain arithmetic on minutes).

import { createLocalDateStr } from "./dates";
import { isWeekendYmd } from "./leaveAvailability";

export const WORKING_PRESETS = {
  "0817": { startMin: 8 * 60, endMin: 17 * 60, label: "08:00–17:00" },
  "0918": { startMin: 9 * 60, endMin: 18 * 60, label: "09:00–18:00" },
} as const;
export type WorkingPresetId = keyof typeof WORKING_PRESETS;
/** What the page counts: elapsed wall-clock time, one of the presets, or a custom start-end window. */
export type WorkingMode = "elapsed" | WorkingPresetId | "custom";

/** Office hours used to flag moves "before/after hours" while the page is still counting elapsed time. */
export const DEFAULT_OFFICE_WINDOW = { startMin: WORKING_PRESETS["0817"].startMin, endMin: WORKING_PRESETS["0817"].endMin } as const;

export const LUNCH = { startMin: 12 * 60, endMin: 13 * 60 } as const;

/** A window inside one day, in minutes since local midnight. */
export type Window = { startMin: number; endMin: number };

/** [start, end] in epoch milliseconds. */
export type Interval = readonly [number, number];
/** [start, end] in minutes since local midnight, on one weekday, and that day as YYYY-MM-DD (so holidays can be left out). */
export type Segment = readonly [number, number, string];

/** "08:30" -> 510. Null for anything that is not a time of day (also for 24:00 and beyond). */
export function parseTimeOfDay(v: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? h * 60 + min : null;
}

/** 510 -> "08:30". */
export const formatTimeOfDay = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/** A custom window is usable when it starts before it ends on the same day. */
export function parseWindow(start: string, end: string): Window | null {
  const s = parseTimeOfDay(start);
  const e = parseTimeOfDay(end);
  return s !== null && e !== null && s < e ? { startMin: s, endMin: e } : null;
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
/** Milliseconds the zone is ahead of UTC at this instant (+7h for Asia/Jakarta). */
function tzOffsetMs(tz: string, ms: number): number {
  let f = offsetFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" });
    offsetFormatters.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) if (part.type !== "literal") p[part.type] = Number(part.value);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** The instant at which the wall clock of `tz` reads midnight of that local date. Two passes settle zones with a clock change. */
function localMidnightMs(y: number, m: number, d: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - tzOffsetMs(tz, guess);
  return guess - tzOffsetMs(tz, first);
}

const nextYmd = (ymd: string): string => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
};

const localDateOf = new Map<string, (d: Date) => string>();
const localYmd = (tz: string, ms: number): string => {
  let f = localDateOf.get(tz);
  if (!f) localDateOf.set(tz, (f = createLocalDateStr(tz)));
  return f(new Date(ms));
};

/** Minute of the local day (0-1439) of an instant, in `tz`: what the wall clock there reads. */
export function localMinuteOfDay(ms: number, tz: string): number {
  const local = ms + tzOffsetMs(tz, ms);
  return Math.floor((((local % 86_400_000) + 86_400_000) % 86_400_000) / 60_000);
}

/** [start, end) in epoch milliseconds of the local calendar days `fromYmd`..`toYmd` inclusive in `tz`. */
export function periodBoundsMs(fromYmd: string, toYmd: string, tz: string): [number, number] {
  const [fy, fm, fd] = fromYmd.split("-").map(Number);
  const [ty, tm, td] = nextYmd(toYmd).split("-").map(Number);
  return [localMidnightMs(fy, fm, fd, tz), localMidnightMs(ty, tm, td, tz)];
}

const MAX_DAYS = 3660; // ten years: a guard against a corrupt interval, never reached by real data
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Split In Progress intervals into one [startMin, endMin] segment per local weekday they touch (weekends dropped),
 * in minutes since local midnight of `tz`. A stretch over a night becomes the evening of one day and the morning of the next.
 */
export function weekdaySegments(intervals: ReadonlyArray<Interval>, tz: string): Segment[] {
  const out: Segment[] = [];
  for (const [s, e] of intervals) {
    if (!(e > s)) continue;
    const last = localYmd(tz, e);
    let day = localYmd(tz, s);
    for (let n = 0; n < MAX_DAYS && day <= last; n++, day = nextYmd(day)) {
      if (isWeekendYmd(day)) continue;
      const [y, m, d] = day.split("-").map(Number);
      const dayStart = localMidnightMs(y, m, d, tz);
      const dayEnd = localMidnightMs(...(nextYmd(day).split("-").map(Number) as [number, number, number]), tz);
      const from = Math.max(s, dayStart);
      const to = Math.min(e, dayEnd);
      if (to > from) out.push([round2((from - dayStart) / 60_000), round2(Math.min(1440, (to - dayStart) / 60_000)), day]);
    }
  }
  return out;
}

const overlapMin = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * The calendar days that do not count as working days besides weekends: the national public holidays, and optionally the
 * cuti bersama (collective leave, a working day people take leave on). One Set, so a date in both lists, or a holiday on a
 * weekend, is only ever left out once.
 */
export function skipDaysOf(holidays: Iterable<string>, cutiBersama: Iterable<string>, includeCutiBersama: boolean): ReadonlySet<string> {
  const out = new Set<string>(holidays);
  if (includeCutiBersama) for (const d of cutiBersama) out.add(d);
  return out;
}

/**
 * Hours of `segments` that fall inside `window`, with the 12:00-13:00 lunch hour taken out when `skipLunch`.
 * Weekends are already absent from the segments; a segment on a day in `skipDays` (holidays) is left out too.
 */
export function segmentHours(segments: ReadonlyArray<Segment>, window: Window, skipLunch: boolean, skipDays?: ReadonlySet<string>): number {
  const parts: Array<[number, number]> = skipLunch
    ? [
        ...(window.startMin < LUNCH.startMin ? [[window.startMin, Math.min(window.endMin, LUNCH.startMin)] as [number, number]] : []),
        ...(window.endMin > LUNCH.endMin ? [[Math.max(window.startMin, LUNCH.endMin), window.endMin] as [number, number]] : []),
      ]
    : [[window.startMin, window.endMin]];
  let minutes = 0;
  for (const [s, e, day] of segments) {
    if (skipDays?.has(day)) continue;
    for (const [from, to] of parts) minutes += overlapMin(s, e, from, to);
  }
  return round2(minutes / 60);
}

export type HoursFlag = "before" | "after";
/** Whether a move at `minuteOfDay` (local) falls before or after the office window; null when inside it. */
export function hoursFlag(minuteOfDay: number, window: Window): HoursFlag | null {
  if (minuteOfDay < window.startMin) return "before";
  if (minuteOfDay >= window.endMin) return "after";
  return null;
}
