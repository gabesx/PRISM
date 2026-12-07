"use client";

import { useId, useRef, useState } from "react";

export type PickOption = { value: string; label: string };

/**
 * A multi-select as a disclosure with checkboxes (native controls: keyboard and screen-reader friendly), with a text filter for long lists.
 * Nothing selected means "all". Escape closes it and returns focus to the button.
 */
export default function MultiPick({ label, allLabel, options, selected, onChange, noun }: { label: string; allLabel: string; options: PickOption[]; selected: string[]; onChange: (next: string[]) => void; noun: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  const known = new Set(options.map((o) => o.value));
  const chosen = selected.filter((s) => known.has(s));
  const shown = options.filter((o) => o.label.toLowerCase().includes(q.trim().toLowerCase()));
  const summary = chosen.length === 0 ? allLabel : chosen.length === 1 ? (options.find((o) => o.value === chosen[0])?.label ?? chosen[0]) : `${chosen.length} ${noun}`;
  return (
    <div
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
          btn.current?.focus();
        }
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <span id={`${id}-l`} className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</span>
      <button
        ref={btn}
        type="button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={`${id}-p`}
        aria-labelledby={`${id}-l ${id}-b`}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 px-3 py-2 text-left text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-400"
      >
        <span id={`${id}-b`} className="truncate">{summary}</span>
        <span aria-hidden className="text-slate-400">▾</span>
      </button>
      {open && (
        <div id={`${id}-p`} className="absolute left-0 right-0 z-20 mt-1 rounded-lg border border-slate-200 bg-white p-2 shadow-lg">
          {options.length > 8 && (
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Find ${noun}…`} aria-label={`Find ${noun}`} className="mb-2 w-full rounded border border-slate-300 px-2 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-violet-400" />
          )}
          <div className="mb-1 flex gap-2 text-xs">
            <button type="button" onClick={() => onChange([])} className="rounded px-1.5 py-0.5 text-violet-700 hover:bg-violet-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400">Clear</button>
          </div>
          <ul className="max-h-60 overflow-y-auto" role="group" aria-label={label}>
            {shown.map((o) => (
              <li key={o.value}>
                <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={chosen.includes(o.value)}
                    onChange={(e) => onChange(e.target.checked ? [...chosen, o.value] : chosen.filter((v) => v !== o.value))}
                    className="h-4 w-4 accent-violet-600"
                  />
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                </label>
              </li>
            ))}
            {shown.length === 0 && <li className="px-1.5 py-1 text-xs text-slate-500">No match</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
