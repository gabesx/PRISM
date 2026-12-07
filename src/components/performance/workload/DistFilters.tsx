"use client";

import { focusRing, type FilterKey } from "./distShared";

export const toggleValue = (selected: string[], v: string): string[] => (selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);

export function MultiSelect({ label, options, selected, onChange }: { label: string; options: { value: string; label: string }[]; selected: string[]; onChange: (v: string[]) => void }) {
  const toggle = (v: string) => onChange(toggleValue(selected, v));
  return (
    <details className="sm:relative">
      <summary className={`cursor-pointer list-none rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 ${focusRing}`}>
        {label}{selected.length > 0 ? ` (${selected.length})` : ""}
      </summary>
      <fieldset className="absolute inset-x-0 z-20 mt-1 max-h-64 sm:inset-x-auto sm:left-0 sm:min-w-48 sm:max-w-[80vw] overflow-auto rounded-lg border border-slate-200 bg-white p-2 shadow-lg">
        <legend className="sr-only">{label}</legend>
        {options.length === 0 ? <p className="px-1 text-xs text-slate-500">No options</p> : options.map((o) => (
          <label key={o.value} className="flex cursor-pointer items-center gap-2 px-1 py-0.5 text-sm text-slate-700">
            <input type="checkbox" checked={selected.includes(o.value)} onChange={() => toggle(o.value)} /> <span>{o.label}</span>
          </label>
        ))}
        {selected.length > 0 && <button type="button" onClick={() => onChange([])} className={`mt-1 text-xs text-blue-700 underline ${focusRing}`}>Clear</button>}
      </fieldset>
    </details>
  );
}

export type FilterDef = { key: FilterKey; label: string; options: { value: string; label: string }[] };

export default function DistFilters({ defs, values, start, end, onFilter, onPeriod, onReset }: {
  defs: FilterDef[]; values: Record<FilterKey, string[]>; start: string; end: string;
  onFilter: (k: FilterKey, v: string[]) => void; onPeriod: (s: string, e: string) => void; onReset: () => void;
}) {
  const input = `rounded-lg border border-slate-300 bg-white px-2 py-1 text-sm text-slate-700 ${focusRing}`;
  return (
    <div className="flex flex-wrap items-end gap-2" role="group" aria-label="Filters">
      <label className="text-xs text-slate-500">Capacity from<input type="date" className={`${input} mt-0.5 block`} value={start} onChange={(e) => onPeriod(e.target.value, end)} /></label>
      <label className="text-xs text-slate-500">to<input type="date" className={`${input} mt-0.5 block`} value={end} min={start || undefined} onChange={(e) => onPeriod(start, e.target.value)} /></label>
      {defs.map((d) => <MultiSelect key={d.key} label={d.label} options={d.options} selected={values[d.key]} onChange={(v) => onFilter(d.key, v)} />)}
      <button type="button" onClick={onReset} className={`rounded-lg px-2 py-1.5 text-sm text-blue-700 underline ${focusRing}`}>Reset filters</button>
    </div>
  );
}
