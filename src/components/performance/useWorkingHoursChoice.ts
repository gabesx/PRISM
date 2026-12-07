"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ProgressView } from "@/lib/performance/workloadAnalysis";
import { parseWindow, skipDaysOf, type Window, type WorkingMode } from "@/lib/performance/workingHours";
import { DEFAULT_WORKING_PREFS, WORKING_PREFS_KEY, parseWorkingPrefs, serializeWorkingPrefs } from "@/lib/performance/workingHoursPrefs";

/**
 * The working-hours choice (elapsed, 08-17, 09-18, custom; lunch, public holidays, cuti bersama) for a page that shows In Progress time.
 * Same stored preference as the person form (one key), so the choice follows the user between the two pages. The stored value is read once
 * after mount, so the server HTML matches, and saved on every change.
 */
export function useWorkingHoursChoice(holidays: string[], cutiBersama: string[]) {
  const [mode, setMode] = useState<WorkingMode>(DEFAULT_WORKING_PREFS.mode);
  const [skipLunch, setSkipLunch] = useState(DEFAULT_WORKING_PREFS.skipLunch);
  const [customStart, setCustomStart] = useState(DEFAULT_WORKING_PREFS.customStart);
  const [customEnd, setCustomEnd] = useState(DEFAULT_WORKING_PREFS.customEnd);
  const [skipHolidays, setSkipHolidays] = useState(DEFAULT_WORKING_PREFS.skipHolidays);
  const [skipCutiBersama, setSkipCutiBersama] = useState(DEFAULT_WORKING_PREFS.skipCutiBersama);
  // Memoised so the view keeps its identity until the choice really changes: pages that derive figures from it (the trend chart) can memoise on it.
  const custom: Window | null = useMemo(() => parseWindow(customStart, customEnd), [customStart, customEnd]); // null while it is not a start before an end
  const skipDays = useMemo(() => (skipHolidays ? skipDaysOf(holidays, cutiBersama, skipCutiBersama) : undefined), [skipHolidays, holidays, cutiBersama, skipCutiBersama]);
  const view: ProgressView = useMemo(() => ({ mode, skipLunch, custom, skipDays }), [mode, skipLunch, custom, skipDays]);

  const loaded = useRef(false);
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const p = parseWorkingPrefs(window.localStorage.getItem(WORKING_PREFS_KEY));
        setMode(p.mode);
        setSkipLunch(p.skipLunch);
        setCustomStart(p.customStart);
        setCustomEnd(p.customEnd);
        setSkipHolidays(p.skipHolidays);
        setSkipCutiBersama(p.skipCutiBersama);
      } catch {
        /* storage unavailable: keep the defaults */
      }
      loaded.current = true;
    }, 0);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      window.localStorage.setItem(WORKING_PREFS_KEY, serializeWorkingPrefs({ mode, skipLunch, customStart, customEnd, skipHolidays, skipCutiBersama }));
    } catch {
      /* storage unavailable or full: the choice lasts until reload */
    }
  }, [mode, skipLunch, customStart, customEnd, skipHolidays, skipCutiBersama]);

  return {
    view,
    mode,
    custom,
    skipLunch,
    skipHolidays,
    skipCutiBersama,
    toggleProps: {
      mode,
      skipLunch,
      customStart,
      customEnd,
      customValid: custom !== null,
      skipHolidays,
      skipCutiBersama,
      onMode: setMode,
      onSkipLunch: setSkipLunch,
      onCustomStart: setCustomStart,
      onCustomEnd: setCustomEnd,
      onSkipHolidays: setSkipHolidays,
      onSkipCutiBersama: setSkipCutiBersama,
    },
  };
}
