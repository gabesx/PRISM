// The working-hours choice a browser remembers (client-safe, no storage access here: the caller reads and writes the string).

import { formatTimeOfDay, parseTimeOfDay, type WorkingMode } from "./workingHours";

export const WORKING_PREFS_KEY = "performance.workload.workingHours.v1";

export type WorkingPrefs = {
  mode: WorkingMode;
  skipLunch: boolean;
  customStart: string;
  customEnd: string;
  /** Leave the national public holidays out of the working-hours count. */
  skipHolidays: boolean;
  /** Also leave the cuti bersama out (a working day people take leave on, so off by default). */
  skipCutiBersama: boolean;
};

export const DEFAULT_WORKING_PREFS: WorkingPrefs = { mode: "elapsed", skipLunch: false, customStart: "08:00", customEnd: "17:00", skipHolidays: true, skipCutiBersama: false };

const MODES: ReadonlySet<string> = new Set(["elapsed", "0817", "0918", "custom"]);

/**
 * Turn what the browser had stored into a usable choice. Anything missing, malformed or out of range falls back to the default
 * for that field (08:00-17:00 for the custom times), never throws, so a corrupt entry cannot break the page.
 */
export function parseWorkingPrefs(raw: string | null | undefined): WorkingPrefs {
  const d = DEFAULT_WORKING_PREFS;
  if (!raw) return { ...d };
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ...d };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ...d };
  const o = v as Record<string, unknown>;
  const time = (x: unknown, fallback: string) => {
    const m = typeof x === "string" ? parseTimeOfDay(x) : null;
    return m === null ? fallback : formatTimeOfDay(m); // "8:00" -> "08:00", the form a time input takes
  };
  const bool = (x: unknown, fallback: boolean) => (typeof x === "boolean" ? x : fallback);
  return {
    mode: typeof o.mode === "string" && MODES.has(o.mode) ? (o.mode as WorkingMode) : d.mode,
    skipLunch: bool(o.skipLunch, d.skipLunch),
    customStart: time(o.customStart, d.customStart),
    customEnd: time(o.customEnd, d.customEnd),
    skipHolidays: bool(o.skipHolidays, d.skipHolidays),
    skipCutiBersama: bool(o.skipCutiBersama, d.skipCutiBersama),
  };
}

export const serializeWorkingPrefs = (p: WorkingPrefs): string => JSON.stringify(p);
