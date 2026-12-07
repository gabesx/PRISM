"use client";

import { Calendar, Filter, RotateCcw, Users } from "lucide-react";
import type { DatePreset } from "./types";

type Person = { id: number; name: string; githubLogin: string | null };

const PILL_BASE =
  "rounded-lg px-3 py-1.5 text-xs font-semibold transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-1";
const SELECT_BASE =
  "h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none transition-[border-color,box-shadow] duration-150 ease-[var(--ease-out)] hover:border-slate-300 focus:border-blue-400 focus:ring-2 focus:ring-blue-100";

export function DashboardToolbar({
  divisions,
  division,
  onDivisionChange,
  people,
  personId,
  onPersonChange,
  preset,
  onPresetChange,
  start,
  end,
  onStartChange,
  onEndChange,
  datesDirty,
  onApplyDates,
  onReset,
}: {
  divisions: string[];
  division: string;
  onDivisionChange: (d: string) => void;
  people: Person[];
  personId: string;
  onPersonChange: (id: string) => void;
  preset: DatePreset;
  onPresetChange: (p: DatePreset) => void;
  start: string;
  end: string;
  onStartChange: (v: string) => void;
  onEndChange: (v: string) => void;
  datesDirty: boolean;
  onApplyDates: () => void;
  onReset: () => void;
}) {
  const pill = (selected: boolean) =>
    `${PILL_BASE} ${
      selected
        ? "bg-slate-900 text-white shadow-sm"
        : "bg-slate-100/80 text-slate-600 hover:bg-slate-200/80"
    }`;

  return (
    <div className="sticky top-0 z-20 rounded-2xl border border-slate-200/70 bg-white/85 px-4 py-3 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_12px_32px_-16px_rgba(15,23,42,0.16)] backdrop-blur-xl">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <span className="mr-1 inline-flex items-center gap-1.5 text-[0.7rem] font-semibold uppercase tracking-[0.06em] text-slate-400">
            <Filter className="h-3.5 w-3.5" aria-hidden />
            Dept
          </span>
          <button type="button" onClick={() => onDivisionChange("")} className={pill(!division)} aria-pressed={!division}>
            All
          </button>
          {divisions.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => onDivisionChange(d)}
              className={pill(division === d)}
              aria-pressed={division === d}
            >
              {d}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="person-filter">
            Person
          </label>
          <div className="relative">
            <Users className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" aria-hidden />
            <select
              id="person-filter"
              value={personId}
              onChange={(e) => onPersonChange(e.target.value)}
              className={`${SELECT_BASE} min-w-[160px] pl-8 pr-3`}
            >
              <option value="">All people</option>
              {people.map((p) => (
                <option key={p.id} value={String(p.id)}>
                  {p.name}
                  {p.githubLogin ? ` (@${p.githubLogin})` : ""}
                </option>
              ))}
            </select>
          </div>

          <label className="sr-only" htmlFor="date-preset">
            Date preset
          </label>
          <select
            id="date-preset"
            value={preset}
            onChange={(e) => onPresetChange(e.target.value as DatePreset)}
            className={SELECT_BASE}
          >
            <option value="this_month">This month</option>
            <option value="last_month">Last month</option>
            <option value="last_30_days">Last 30 days</option>
            <option value="custom">Custom</option>
          </select>

          <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50/80 px-2 py-1 transition-colors focus-within:border-blue-400 focus-within:bg-white">
            <Calendar className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
            <label className="sr-only" htmlFor="start-date">
              Start date
            </label>
            <input
              id="start-date"
              type="date"
              value={start}
              onChange={(e) => onStartChange(e.target.value)}
              className="h-7 w-[7.5rem] border-0 bg-transparent text-sm text-slate-900 outline-none focus:ring-0"
            />
            <span className="text-slate-300" aria-hidden>
              →
            </span>
            <label className="sr-only" htmlFor="end-date">
              End date
            </label>
            <input
              id="end-date"
              type="date"
              value={end}
              onChange={(e) => onEndChange(e.target.value)}
              className="h-7 w-[7.5rem] border-0 bg-transparent text-sm text-slate-900 outline-none focus:ring-0"
            />
            <button
              type="button"
              onClick={onApplyDates}
              disabled={!datesDirty || !start}
              className="ml-0.5 inline-flex h-7 items-center rounded-md bg-indigo-600 px-2.5 text-xs font-semibold text-white transition-colors disabled:cursor-default disabled:bg-slate-300"
            >
              Apply
            </button>
          </div>

          <button
            type="button"
            onClick={onReset}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-slate-200 px-3 text-sm font-medium text-slate-700 transition-[background-color,transform] duration-150 ease-[var(--ease-out)] hover:bg-slate-50 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            Reset
          </button>
        </div>
      </div>
    </div>
  );
}
