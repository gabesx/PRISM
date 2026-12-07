"use client";

import { LUNCH, WORKING_PRESETS, formatTimeOfDay, type WorkingMode, type WorkingPresetId } from "@/lib/performance/workingHours";

const OPTIONS: [WorkingMode, string][] = [
  ["elapsed", "Elapsed (24/7)"],
  ...(Object.keys(WORKING_PRESETS) as WorkingPresetId[]).map((id): [WorkingMode, string] => [id, WORKING_PRESETS[id].label]),
  ["custom", "Custom"],
];

/**
 * How In Progress time is counted: elapsed wall-clock, or only working time (Mon-Fri) inside a preset window or a custom
 * start-end, with lunch optionally taken out. One control, used by the form and the epic popup.
 */
export default function WorkingHoursToggle({
  mode,
  skipLunch,
  customStart,
  customEnd,
  customValid,
  skipHolidays,
  skipCutiBersama,
  onMode,
  onSkipLunch,
  onCustomStart,
  onCustomEnd,
  onSkipHolidays,
  onSkipCutiBersama,
}: {
  mode: WorkingMode;
  skipLunch: boolean;
  customStart: string;
  customEnd: string;
  /** Whether customStart is a time before customEnd. */
  customValid: boolean;
  skipHolidays: boolean;
  skipCutiBersama: boolean;
  onMode: (m: WorkingMode) => void;
  onSkipLunch: (v: boolean) => void;
  onCustomStart: (v: string) => void;
  onCustomEnd: (v: string) => void;
  onSkipHolidays: (v: boolean) => void;
  onSkipCutiBersama: (v: boolean) => void;
}) {
  const TIME = "rounded-md border border-slate-300 bg-white px-2 py-1 text-xs tabular-nums text-slate-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400";
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600 print:hidden">
      <span className="font-semibold uppercase tracking-wide text-slate-500">Count In Progress as</span>
      <div role="group" aria-label="How In Progress time is counted" className="inline-flex overflow-hidden rounded-lg border border-slate-200">
        {OPTIONS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={mode === id}
            onClick={() => onMode(id)}
            className={`px-3 py-1.5 font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
              mode === id ? "bg-slate-900 text-white" : "bg-white text-slate-600 hover:bg-slate-50"
            } ${id === "elapsed" ? "" : "border-l border-slate-200"}`}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === "custom" && (
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <label className="inline-flex items-center gap-1.5">
            From
            <input type="time" aria-label="Custom start time" value={customStart} onChange={(e) => onCustomStart(e.target.value)} aria-invalid={!customValid} className={TIME} />
          </label>
          <label className="inline-flex items-center gap-1.5">
            until
            <input type="time" aria-label="Custom end time" value={customEnd} onChange={(e) => onCustomEnd(e.target.value)} aria-invalid={!customValid} className={TIME} />
          </label>
          {!customValid && (
            <span role="alert" className="font-medium text-red-600">
              Start must be before end.
            </span>
          )}
        </span>
      )}
      <label className={`inline-flex items-center gap-1.5 ${mode === "elapsed" ? "opacity-50" : ""}`}>
        <input type="checkbox" checked={skipLunch} disabled={mode === "elapsed"} onChange={(e) => onSkipLunch(e.target.checked)} className="h-3.5 w-3.5 rounded border-slate-300" />
        Skip lunch ({formatTimeOfDay(LUNCH.startMin)}–{formatTimeOfDay(LUNCH.endMin)})
      </label>
      <label className={`inline-flex items-center gap-1.5 ${mode === "elapsed" ? "opacity-50" : ""}`}>
        <input type="checkbox" checked={skipHolidays} disabled={mode === "elapsed"} onChange={(e) => onSkipHolidays(e.target.checked)} className="h-3.5 w-3.5 rounded border-slate-300" />
        Skip public holidays
      </label>
      <label className={`inline-flex items-center gap-1.5 ${mode === "elapsed" || !skipHolidays ? "opacity-50" : ""}`}>
        <input type="checkbox" checked={skipCutiBersama} disabled={mode === "elapsed" || !skipHolidays} onChange={(e) => onSkipCutiBersama(e.target.checked)} className="h-3.5 w-3.5 rounded border-slate-300" />
        Also cuti bersama
      </label>
    </div>
  );
}
