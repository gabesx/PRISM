"use client";

import type { DashboardQueryState, FilterOptions } from "@/lib/performance/bugBudgetDomain";
import { BTN, CARD } from "./DashboardParts";
import { DebouncedInput } from "./DebouncedInput";
import type { NavOptions } from "./bugBudgetUi";

const FIELD = "block text-xs font-semibold text-slate-600";
const INPUT = "mt-1 w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-800";

type Props = { state: DashboardQueryState; options: FilterOptions | null; activeCount: number; open: boolean; onToggle: () => void; onChange: (next: DashboardQueryState, opts?: NavOptions) => void; onReset: () => void };

export function FilterPanel({ state, options, activeCount, open, onToggle, onChange, onReset }: Props) {
  const set = (key: string, value: string, opts?: NavOptions) => {
    const next: DashboardQueryState = { ...state, page: "1" };
    if (!value) delete next[key];
    else next[key] = value;
    onChange(next, opts);
  };
  const setAge = (min?: string, max?: string) => {
    const next: DashboardQueryState = { ...state, page: "1" };
    if (min) next.age_min = min; else delete next.age_min;
    if (max) next.age_max = max; else delete next.age_max;
    onChange(next);
  };
  const select = (label: string, key: string, values: string[], opts?: { value: string; label: string }[]) => (
    <label className={FIELD}>
      {label}
      <select className={INPUT} value={state[key] ?? ""} onChange={(e) => set(key, e.target.value)}>
        <option value="">All</option>
        {opts ? opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>) : values.map((v) => <option key={v} value={v}>{v}</option>)}
      </select>
    </label>
  );
  const toggle = (label: string, key: string) => (
    <label className="flex items-center gap-2 text-sm text-slate-700">
      <input type="checkbox" checked={Boolean(state[key])} onChange={(e) => set(key, e.target.checked ? "1" : "")} />
      {label}
    </label>
  );
  return (
    <section className={CARD}>
      <button type="button" className={BTN} onClick={onToggle} aria-expanded={open}>Filters ({activeCount}) {open ? "▴" : "▾"}</button>
      {open && (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {select("Project", "project", options?.projects ?? [])}
          {select("Status", "status", options?.statuses ?? [])}
          {select("Status Category", "status_category", [], [{ value: "todo", label: "To Do" }, { value: "in_progress", label: "In Progress" }, { value: "done", label: "Done" }])}
          {select("Issue Type", "issue_type", options?.issue_types ?? [])}
          {select("Issue Group", "issue_type_group", [], [{ value: "bug", label: "Bug" }, { value: "defect", label: "Defect" }])}
          {select("Reporter", "reporter", options?.reporters ?? [])}
          {select("Year", "year", (options?.years ?? []).map(String))}
          {select("Quarter", "quarter", [], ["Q1", "Q2", "Q3", "Q4"].map((q) => ({ value: q, label: q })))}
          {select("AC Related", "ac_related", [], [{ value: "ac_related", label: "AC-related" }, { value: "non_ac_related", label: "Non-AC-related" }])}
          <label className={FIELD}>
            Assignee
            <DebouncedInput className={INPUT} type="text" initial={state.assignee ?? ""} placeholder="Contains…" onCommit={(v) => set("assignee", v, { replace: true })} />
          </label>
          <label className={FIELD}>
            Date From
            <input className={INPUT} type="date" value={state.date_from ?? ""} onChange={(e) => set("date_from", e.target.value)} />
          </label>
          <label className={FIELD}>
            Date To
            <input className={INPUT} type="date" value={state.date_to ?? ""} onChange={(e) => set("date_to", e.target.value)} />
          </label>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <span className="text-xs font-semibold text-slate-600">Age:</span>
            <button type="button" className={BTN} onClick={() => setAge(undefined, "6")}>&lt;7d</button>
            <button type="button" className={BTN} onClick={() => setAge("7", "30")}>7–30d</button>
            <button type="button" className={BTN} onClick={() => setAge("30", "120")}>30–120d</button>
            <button type="button" className={BTN} onClick={() => setAge("121", undefined)}>&gt;120d</button>
          </div>
          <div className="space-y-2 sm:col-span-2 lg:col-span-4">
            {toggle("Show all issue types", "show_all")}
            {toggle("Include excluded projects", "include_all_projects")}
            {toggle("Exclude Done statuses (Not Done)", "not_done")}
          </div>
          <div className="sm:col-span-2 lg:col-span-4">
            <button type="button" className={BTN} onClick={onReset}>Reset filters</button>
          </div>
        </div>
      )}
    </section>
  );
}
