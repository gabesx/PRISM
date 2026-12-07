"use client";

import { useEffect, useState } from "react";
import {
  TRACKER_MISSING_FIELD_KEYS,
  TRACKER_MISSING_FIELD_LABELS,
  type TrackerMissingFieldKey,
  type TrackerParams,
  type TrackerTab,
} from "@/lib/performance/qaTracker";

export type TrackerFilterOptions = {
  projects: string[];
  years: number[];
  missing_fields: { value: TrackerMissingFieldKey; label: string }[];
  reporters: string[];
  creators: string[];
  owners: string[];
};

export type ChipKey =
  | "year"
  | "issue_type"
  | "missing_field"
  | "q"
  | "project"
  | "exclude_projects"
  | "reporter"
  | "creator"
  | "owner";

const FIELD = "rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700";
const BTN = "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50";
const BTN_PRIMARY = "rounded-md border border-blue-700 bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50";

const TABS: { id: TrackerTab; label: string }[] = [
  { id: "missing_fields", label: "Incomplete Fields" },
  { id: "all", label: "All Issues" },
  { id: "potentially_deleted", label: "Potentially Deleted" },
  { id: "deleted", label: "Deleted Issues" },
  { id: "no_linked_test", label: "No Test Execution Link" },
];

export function TrackerTabs({
  active,
  counts,
  onChange,
  canManageDeletions = false,
}: {
  active: TrackerTab;
  counts: Record<TrackerTab, number>;
  onChange: (tab: TrackerTab) => void;
  /** Potentially Deleted is for administrators only (the server enforces it too). */
  canManageDeletions?: boolean;
}) {
  return (
    <nav className="flex flex-wrap gap-1.5" aria-label="Tracker views">
      {TABS.filter((tab) => tab.id !== "potentially_deleted" || canManageDeletions).map((tab) => (
        <button
          key={tab.id}
          type="button"
          onClick={() => onChange(tab.id)}
          className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm ${
            active === tab.id ? "border-blue-700 bg-blue-700 text-white" : "border-slate-300 bg-slate-50 text-slate-800"
          }`}
        >
          {tab.label}
          <span
            className={`rounded-full px-2 text-xs font-semibold tabular-nums text-slate-900 ${
              active === tab.id ? "bg-white/90" : "bg-slate-200"
            }`}
          >
            {counts[tab.id] ?? 0}
          </span>
        </button>
      ))}
    </nav>
  );
}

export function TrackerActiveChips({ state, onRemove }: { state: TrackerParams; onRemove: (key: ChipKey) => void }) {
  const chips: { key: ChipKey; label: string }[] = [];
  if (state.year === "all") chips.push({ key: "year", label: "All Years" });
  else chips.push({ key: "year", label: `Year: ${state.year}` });
  if (state.issueType === "bugs") chips.push({ key: "issue_type", label: "Issue Type: Bug" });
  if (state.issueType === "defects") chips.push({ key: "issue_type", label: "Issue Type: Defect Group" });
  if (state.missingField) {
    chips.push({ key: "missing_field", label: `Missing: ${TRACKER_MISSING_FIELD_LABELS[state.missingField]}` });
  }
  if (state.q) chips.push({ key: "q", label: `Search: ${state.q}` });
  if (state.project) chips.push({ key: "project", label: `Project: ${state.project}` });
  if (state.excludeProjects.length) {
    chips.push({ key: "exclude_projects", label: `Excluded: ${state.excludeProjects.join(", ")}` });
  }
  if (state.reporter) chips.push({ key: "reporter", label: `Reporter: ${state.reporter}` });
  if (state.creator) chips.push({ key: "creator", label: `Creator: ${state.creator}` });
  if (state.owner) chips.push({ key: "owner", label: `Owner: ${state.owner}` });

  return (
    <div className="flex flex-wrap gap-1.5">
      {chips.map((chip) => (
        <span
          key={chip.key + chip.label}
          className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs text-blue-800"
        >
          {chip.label}
          <button type="button" aria-label={`Remove ${chip.label}`} onClick={() => onRemove(chip.key)} className="text-base leading-none">
            ×
          </button>
        </span>
      ))}
    </div>
  );
}

function PeopleFilterField({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string | null;
  options: string[];
  onChange: (value: string | null) => void;
}) {
  const v = value ?? "";
  const selectValue = v === "Unassigned" || options.includes(v) ? v : "";
  return (
    <label className="flex flex-col gap-1.5 text-sm text-slate-700">
      <span>{label}</span>
      <select value={selectValue} onChange={(e) => onChange(e.target.value || null)} className={FIELD}>
        <option value="">All</option>
        <option value="Unassigned">Unassigned</option>
        {options.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <input type="search" placeholder="Or type to search…" value={v} onChange={(e) => onChange(e.target.value || null)} className={FIELD} />
    </label>
  );
}

export function TrackerFilters({
  draft,
  options,
  open,
  onDraftChange,
  onApply,
  onReset,
}: {
  draft: TrackerParams;
  options: TrackerFilterOptions;
  open: boolean;
  onDraftChange: (patch: Partial<TrackerParams>) => void;
  onApply: () => void;
  onReset: () => void;
}) {
  if (!open) return null;
  const excluded = new Set(draft.excludeProjects);
  const toggleExclude = (project: string) => {
    const next = new Set(excluded);
    if (next.has(project)) next.delete(project);
    else next.add(project);
    onDraftChange({ excludeProjects: [...next].sort((a, b) => a.localeCompare(b)), page: 1 });
  };

  return (
    <section className="mt-3 border-t border-slate-200 pt-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1.5 text-sm text-slate-700">
          Issue Type
          <select
            value={draft.issueType ?? ""}
            onChange={(e) => onDraftChange({ issueType: (e.target.value || null) as TrackerParams["issueType"], page: 1 })}
            className={FIELD}
          >
            <option value="">All Issues</option>
            <option value="bugs">Bug</option>
            <option value="defects">Defect Group</option>
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm text-slate-700">
          Missing Field
          <select
            value={draft.missingField ?? ""}
            onChange={(e) => onDraftChange({ missingField: (e.target.value || null) as TrackerMissingFieldKey | null, page: 1 })}
            className={FIELD}
          >
            <option value="">All Missing Fields</option>
            {options.missing_fields.map((opt) => (
              <option key={opt.value} value={opt.value}>
                Missing {opt.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm text-slate-700">
          Year
          <select
            value={String(draft.year)}
            onChange={(e) => onDraftChange({ year: e.target.value === "all" ? "all" : Number(e.target.value), page: 1 })}
            className={FIELD}
          >
            <option value="all">All Years</option>
            {options.years.map((y) => (
              <option key={y} value={String(y)}>
                {y}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 text-sm text-slate-700">
          Search
          <input
            type="search"
            placeholder="Search by JIRA key or summary"
            value={draft.q ?? ""}
            onChange={(e) => onDraftChange({ q: e.target.value || null, page: 1 })}
            className={FIELD}
          />
        </label>
        <PeopleFilterField label="Reporter" value={draft.reporter} options={options.reporters} onChange={(v) => onDraftChange({ reporter: v, page: 1 })} />
        <PeopleFilterField label="Creator" value={draft.creator} options={options.creators} onChange={(v) => onDraftChange({ creator: v, page: 1 })} />
        <PeopleFilterField label="Owner/Ownership" value={draft.owner} options={options.owners} onChange={(v) => onDraftChange({ owner: v, page: 1 })} />
      </div>

      {options.projects.length > 0 && (
        <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3">
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-700">
            <span aria-hidden>−</span> Exclude Projects
          </div>
          <div className="flex flex-wrap gap-2">
            {options.projects.map((project) => {
              const checked = excluded.has(project);
              return (
                <label
                  key={project}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
                    checked ? "border-red-300 bg-red-50 text-red-700" : "border-slate-300 bg-white text-slate-700"
                  }`}
                >
                  <input type="checkbox" checked={checked} onChange={() => toggleExclude(project)} />
                  <span>{project}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      <div className="mt-3 flex gap-2">
        <button type="button" className={BTN_PRIMARY} onClick={onApply}>
          Apply
        </button>
        <button type="button" className={BTN} onClick={onReset}>
          Reset
        </button>
      </div>
    </section>
  );
}

export function TrackerProjectNav({
  projects,
  active,
  total,
  onSelect,
}: {
  projects: { project: string; count: number }[];
  active: string | null;
  total: number;
  onSelect: (project: string | null) => void;
}) {
  const chip = (isActive: boolean) =>
    `inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${
      isActive ? "border-teal-700 bg-teal-700 text-white" : "border-slate-300 bg-white text-slate-800"
    }`;
  const count = (isActive: boolean) =>
    `rounded-full px-1.5 text-[0.72rem] font-semibold tabular-nums ${isActive ? "bg-white/25" : "bg-slate-900/10"}`;
  return (
    <div className="flex flex-wrap items-center gap-3">
      <span className="whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-slate-500">Filter by Project:</span>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className={chip(!active)} onClick={() => onSelect(null)}>
          All <span className={count(!active)}>{total}</span>
        </button>
        {projects.map((p) => (
          <button key={p.project} type="button" className={chip(active === p.project)} onClick={() => onSelect(p.project)}>
            {p.project} <span className={count(active === p.project)}>{p.count}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function TrackerFieldSettingsModal({
  open,
  excludedFields,
  canEdit,
  onClose,
  onSaved,
}: {
  open: boolean;
  excludedFields: string[];
  canEdit: boolean;
  onClose: () => void;
  onSaved: (excluded: string[]) => void;
}) {
  const [draft, setDraft] = useState<Set<string>>(new Set(excludedFields));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const reset = window.setTimeout(() => {
      setDraft(new Set(excludedFields));
      setError(null);
    }, 0);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(reset);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, excludedFields, onClose]);

  if (!open) return null;

  const toggle = (key: string) =>
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const save = async () => {
    setSaving(true);
    setError(null);
    const excluded = TRACKER_MISSING_FIELD_KEYS.filter((k) => draft.has(k));
    try {
      const res = await fetch("/api/qa/tracker/field-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ excluded_fields: excluded }),
      });
      const json = (await res.json()) as { success: boolean; message?: string; excluded_fields?: string[] };
      if (!json.success) {
        setError(json.message ?? "Failed to save field settings.");
        return;
      }
      onSaved(json.excluded_fields ?? excluded);
      onClose();
    } catch {
      setError("Failed to save field settings.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Incomplete Field Settings"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-xl bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Incomplete Field Settings</h2>
            <p className="mt-1 text-sm text-slate-500">
              Configure which fields should be tracked for incompleteness. Excluded fields will not appear in the Missing
              Fields column or filter options.
            </p>
          </div>
          <button type="button" className={BTN} onClick={onClose}>
            Close
          </button>
        </div>

        {!canEdit && (
          <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-800">
            Only admins and managers can change these settings.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <ul className="mt-4 space-y-2">
          {TRACKER_MISSING_FIELD_KEYS.map((key) => {
            const included = !draft.has(key);
            return (
              <li key={key}>
                <label className="flex items-center gap-2 text-sm text-slate-800">
                  <input type="checkbox" checked={included} disabled={!canEdit} onChange={() => toggle(key)} />
                  <span>{TRACKER_MISSING_FIELD_LABELS[key]}</span>
                  {!included && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">Excluded</span>
                  )}
                </label>
              </li>
            );
          })}
        </ul>

        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <button type="button" className={BTN} disabled={!canEdit} onClick={() => setDraft(new Set())}>
            Include All
          </button>
          <button type="button" className={BTN} disabled={!canEdit} onClick={() => setDraft(new Set(TRACKER_MISSING_FIELD_KEYS))}>
            Exclude All
          </button>
          <button type="button" className={BTN_PRIMARY} disabled={!canEdit || saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save Settings"}
          </button>
        </div>
      </div>
    </div>
  );
}
