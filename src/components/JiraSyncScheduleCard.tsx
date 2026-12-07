"use client";

import type { JiraSyncFrequency } from "@/lib/performance/syncSchedule";
import { SETTINGS_INPUT_CLASS } from "./settings/ui";

const WEEKDAYS: { value: number; label: string }[] = [
  { value: 1, label: "Mon" },
  { value: 2, label: "Tue" },
  { value: 3, label: "Wed" },
  { value: 4, label: "Thu" },
  { value: 5, label: "Fri" },
  { value: 6, label: "Sat" },
  { value: 7, label: "Sun" },
];

const SELECT_CLASS = SETTINGS_INPUT_CLASS;
const INPUT_CLASS = SELECT_CLASS;

export default function JiraSyncScheduleCard({
  values,
  onChange,
  readOnly,
}: {
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  readOnly: boolean;
}) {
  const enabled = Boolean(values["performance.auto_sync_enabled"]);
  const frequency = String(values["performance.auto_sync_frequency"] ?? "daily") as JiraSyncFrequency;
  const weekdays = Array.isArray(values["performance.auto_sync_weekdays"])
    ? (values["performance.auto_sync_weekdays"] as number[])
    : [];
  const customDays = Number(values["performance.auto_sync_custom_days"] ?? 3);
  const hour = Number(values["performance.auto_sync_hour"] ?? 8);

  // Permanent visibility (no dismiss path) for an install that had customized
  // the old setting — never silently discarded, the admin sees it and can
  // reconfigure below. A stored 0 meant auto-sync was explicitly disabled,
  // which is the one legacy value most likely to be silently flipped back on
  // by the new default (performance.auto_sync_enabled = true) — it gets its
  // own, more urgent message.
  const legacyMinutes = Number(values["performance.auto_sync_interval_minutes"]);
  const legacyWasDisabled = legacyMinutes === 0;
  const legacyWasCustomInterval =
    Number.isFinite(legacyMinutes) && legacyMinutes > 0 && legacyMinutes !== 1440;

  const toggleWeekday = (day: number) => {
    onChange(
      "performance.auto_sync_weekdays",
      weekdays.includes(day) ? weekdays.filter((d) => d !== day) : [...weekdays, day].sort()
    );
  };

  return (
    <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/50 p-4 sm:p-5">
      <h3 className="text-sm font-semibold text-slate-800 mb-1">Jira sync schedule</h3>
      <p className="text-sm text-slate-600 mb-4">
        Controls the automatic incremental sync (pulls only issues updated since the last sync).
        A manual sync from Settings → General always works regardless of this schedule.
      </p>

      {legacyWasDisabled && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          This install previously had auto-sync <strong>disabled</strong> (&ldquo;Auto-sync
          interval&rdquo; was set to 0). That setting is no longer used, and automated sync is now{" "}
          <strong>enabled by default</strong> — if you want to keep it off, uncheck &ldquo;Enable
          automated sync&rdquo; above.
        </div>
      )}
      {legacyWasCustomInterval && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          This install previously had &ldquo;Auto-sync interval&rdquo; set to {legacyMinutes} minutes. That
          setting is no longer used — pick the schedule you want below.
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex items-center gap-2">
          <input
            id="jira-sync-enabled"
            type="checkbox"
            disabled={readOnly}
            checked={enabled}
            onChange={(e) => onChange("performance.auto_sync_enabled", e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus-visible:outline-2 focus-visible:outline-indigo-600"
          />
          <label htmlFor="jira-sync-enabled" className="text-sm text-slate-700">
            Enable automated sync
          </label>
        </div>

        <div />

        <div>
          <label htmlFor="jira-sync-frequency" className="block text-sm font-medium text-slate-700 mb-1">
            Schedule frequency
          </label>
          <select
            id="jira-sync-frequency"
            disabled={readOnly || !enabled}
            value={frequency}
            onChange={(e) => onChange("performance.auto_sync_frequency", e.target.value)}
            className={SELECT_CLASS}
          >
            <option value="daily">Daily</option>
            <option value="weekly">Weekly</option>
            <option value="monthly">Monthly</option>
            <option value="custom">Custom (every X days)</option>
          </select>
        </div>

        <div>
          <label htmlFor="jira-sync-hour" className="block text-sm font-medium text-slate-700 mb-1">
            Run time (WIB hour)
          </label>
          <select
            id="jira-sync-hour"
            disabled={readOnly || !enabled}
            value={String(hour)}
            onChange={(e) => onChange("performance.auto_sync_hour", Number(e.target.value))}
            className={SELECT_CLASS}
          >
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
          <p className="text-xs text-slate-500 mt-1">
            Jakarta time. The sync runs once this hour arrives (the scheduler checks every hour).
          </p>
        </div>

        {frequency === "weekly" && (
          <div className="sm:col-span-2">
            <span className="block text-sm font-medium text-slate-700 mb-1">Run on</span>
            <div className="flex flex-wrap gap-2">
              {WEEKDAYS.map((d) => (
                <button
                  key={d.value}
                  type="button"
                  disabled={readOnly || !enabled}
                  onClick={() => toggleWeekday(d.value)}
                  aria-pressed={weekdays.includes(d.value)}
                  className={`rounded-full border px-3 py-1 text-xs font-medium disabled:opacity-40 ${
                    weekdays.includes(d.value)
                      ? "border-emerald-500 bg-emerald-50 text-emerald-700"
                      : "border-slate-300 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {d.label}
                </button>
              ))}
            </div>
            {weekdays.length === 0 && (
              <p className="text-xs text-amber-600 mt-1">
                No days selected — the schedule will never run until at least one is picked.
              </p>
            )}
          </div>
        )}

        {frequency === "custom" && (
          <div>
            <label htmlFor="jira-sync-custom-days" className="block text-sm font-medium text-slate-700 mb-1">
              Run every (days)
            </label>
            <input
              id="jira-sync-custom-days"
              type="number"
              min={1}
              disabled={readOnly || !enabled}
              value={customDays}
              onChange={(e) => onChange("performance.auto_sync_custom_days", Number(e.target.value))}
              className={INPUT_CLASS}
            />
          </div>
        )}
      </div>
    </div>
  );
}
