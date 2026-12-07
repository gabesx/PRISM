"use client";

/**
 * Shared Settings UI primitives. Presentation only: no data fetching, no persistence. Every Settings page
 * composes these so spacing, colour and focus treatment live in one place.
 */

import { useRef, type KeyboardEvent, type ReactNode } from "react";

/** Form-control classes (8px radius, indigo focus) shared by every Settings input, select and textarea. */
export const SETTINGS_INPUT_CLASS =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/40 disabled:bg-slate-50 disabled:text-slate-500";
export const SETTINGS_CHECKBOX_CLASS =
  "h-4 w-4 shrink-0 rounded border-slate-300 text-indigo-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600";
export const SETTINGS_HINT_CLASS = "text-xs leading-relaxed text-slate-500";

/** A small badge (e.g. "PRD 511", "Jira Integration"). `tone` marks status; the text always says what it is. */
export function SettingsStatusBadge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "success" | "warning" | "danger" }) {
  const tones = {
    neutral: "border-slate-200 bg-slate-50 text-slate-600",
    success: "border-emerald-200 bg-emerald-50 text-emerald-700",
    warning: "border-amber-200 bg-amber-50 text-amber-800",
    danger: "border-red-200 bg-red-50 text-red-700",
  } as const;
  return <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

/** Page title block: title, optional badge, description (which may carry metadata), and a thin divider. */
export function SettingsPageHeader({ title, badge, children }: { title: string; badge?: string; children?: ReactNode }) {
  return (
    <header className="mb-6 border-b border-slate-200 pb-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
        {badge && <SettingsStatusBadge>{badge}</SettingsStatusBadge>}
      </div>
      {children && <p className="mt-2 text-sm text-slate-600">{children}</p>}
    </header>
  );
}

/** White card with an icon + uppercase heading, optional right-hand badge, and a divider above the content. */
export function SettingsSectionCard({
  title,
  icon,
  badge,
  children,
}: {
  title: string;
  icon?: ReactNode;
  badge?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="mb-5 flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
        <h2 className="flex items-center gap-2.5 text-sm font-bold uppercase tracking-wide text-slate-900">
          {icon && <span className="text-indigo-600">{icon}</span>}
          {title}
        </h2>
        {badge}
      </div>
      {children}
    </section>
  );
}

/** Label + control + helper text. `htmlFor` ties the label to the control. */
export function SettingsField({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-semibold text-slate-800">
        {label}
      </label>
      {children}
      {hint && <p className={`mt-1.5 ${SETTINGS_HINT_CLASS}`}>{hint}</p>}
    </div>
  );
}

/** A checkbox presented as a bordered card with label and helper text; the whole card is the label. */
export function SettingsCheckboxCard({
  id,
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label
      htmlFor={id}
      className={`flex h-full items-start gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-4 transition-colors ${
        disabled ? "" : "cursor-pointer hover:border-indigo-200 hover:bg-indigo-50/40"
      } has-[:checked]:border-indigo-200`}
    >
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className={`mt-0.5 ${SETTINGS_CHECKBOX_CLASS}`} />
      <span className="min-w-0">
        <span className="block text-sm font-semibold text-slate-800">{label}</span>
        {hint && <span className={`mt-1 block ${SETTINGS_HINT_CLASS}`}>{hint}</span>}
      </span>
    </label>
  );
}

/**
 * Rounded tab strip with a contextual description beneath. Implements the WAI-ARIA tabs pattern: roving tabindex,
 * Arrow/Home/End keys. The caller renders the panel with id `settings-tabpanel` and aria-labelledby the active tab id.
 */
export function SettingsTabs<T extends string>({
  tabs,
  active,
  onSelect,
  description,
  idPrefix = "settings-tab",
}: {
  tabs: readonly T[];
  active: T;
  onSelect: (tab: T) => void;
  description?: string;
  idPrefix?: string;
}) {
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const last = tabs.length - 1;
    const next = e.key === "ArrowRight" ? (i === last ? 0 : i + 1) : e.key === "ArrowLeft" ? (i === 0 ? last : i - 1) : e.key === "Home" ? 0 : e.key === "End" ? last : null;
    if (next === null) return;
    e.preventDefault();
    onSelect(tabs[next]);
    refs.current[tabs[next]]?.focus();
  };
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-2.5 shadow-sm sm:p-3">
      <div role="tablist" aria-label="Settings sections" className="flex gap-1 overflow-x-auto">
        {tabs.map((t, i) => {
          const selected = t === active;
          return (
            <button
              key={t}
              ref={(el) => {
                refs.current[t] = el;
              }}
              id={`${idPrefix}-${t}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls="settings-tabpanel"
              tabIndex={selected ? 0 : -1}
              onClick={() => onSelect(t)}
              onKeyDown={(e) => onKeyDown(e, i)}
              className={`shrink-0 rounded-xl border px-4 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 sm:px-5 ${
                selected ? "border-indigo-200 bg-indigo-50 text-indigo-700" : "border-transparent text-slate-600 hover:bg-slate-50 hover:text-slate-900"
              }`}
            >
              {t}
            </button>
          );
        })}
      </div>
      {description && <p className="mt-2.5 px-2 text-sm text-slate-600">{description}</p>}
    </div>
  );
}

export type SaveState = "saved" | "unsaved" | "saving" | "error";

/**
 * Sticky save bar. Status text sits in a polite live region so screen readers hear saved / failed outcomes; the
 * button is disabled while saving to block duplicate submits. `scope` states honestly what Save writes.
 */
export function SettingsSaveBar({
  state,
  message,
  scope,
  onSave,
}: {
  state: SaveState;
  message?: string;
  scope: string;
  onSave: () => void;
}) {
  const text =
    state === "saving" ? "Saving…" : state === "error" ? (message ?? "Failed to save settings.") : state === "unsaved" ? `Unsaved changes. ${scope}` : (message ?? scope);
  const tone = state === "error" ? "text-red-700" : state === "unsaved" ? "text-amber-800" : state === "saved" && message ? "text-emerald-700" : "text-slate-600";
  const iconTone = state === "error" ? "text-red-600" : state === "unsaved" ? "text-amber-600" : "text-emerald-600";
  return (
    <div className="sticky bottom-4 z-20 mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-lg shadow-slate-900/5">
      <p role="status" aria-live="polite" className={`flex min-w-0 items-center gap-2.5 text-sm ${tone}`}>
        <svg aria-hidden="true" viewBox="0 0 24 24" className={`h-5 w-5 shrink-0 ${iconTone}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" />
          <path d="M17 21v-8H7v8M7 3v5h8" />
        </svg>
        <span>{text}</span>
      </p>
      <button
        type="button"
        onClick={onSave}
        disabled={state === "saving"}
        className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700 disabled:opacity-60"
      >
        Save settings
      </button>
    </div>
  );
}
