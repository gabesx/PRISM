"use client";

import { useState } from "react";
import { MAX_ROWS_PER_SECTION, type TemplateConfig } from "@/lib/performance/workloadAnalysis";

const INPUT =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400";

export default function WorkloadAnalysisSettingsForm({
  initial,
  defaults,
}: {
  initial: TemplateConfig;
  defaults: TemplateConfig;
}) {
  const [template, setTemplate] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  const typedSections = template.sections.filter((s) => s.id !== "project");
  const setItem = (id: string, patch: Partial<TemplateConfig["standardItems"][number]>) =>
    setTemplate((t) => ({ ...t, standardItems: t.standardItems.map((it) => (it.id === id ? { ...it, ...patch } : it)) }));

  const setEra = (i: number, patch: Partial<TemplateConfig["storyPointEras"][number]>) =>
    setTemplate((t) => ({ ...t, storyPointEras: t.storyPointEras.map((e, j) => (j === i ? { ...e, ...patch } : e)) }));

  const setSection = (id: string, patch: Partial<TemplateConfig["sections"][number]>) =>
    setTemplate((t) => ({ ...t, sections: t.sections.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));

  async function save() {
    setSaving(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/workload-analysis", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ template }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setStatus({ ok: false, text: data.message ?? "Could not save." });
      } else {
        setTemplate(data.template);
        setStatus({ ok: true, text: "Saved." });
      }
    } catch {
      setStatus({ ok: false, text: "Network error. Please try again." });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="bg-white rounded-xl shadow-sm px-6 py-5 space-y-5">
      <div className="max-w-xs">
        <label htmlFor="wa-work-hours" className="block text-sm font-medium text-slate-700 mb-1">
          Total work hours per month
        </label>
        <input
          id="wa-work-hours"
          type="number"
          min={1}
          max={744}
          value={template.workHoursPerMonth}
          onChange={(e) => setTemplate((t) => ({ ...t, workHoursPerMonth: Number(e.target.value) }))}
          className={INPUT}
        />
        <p className="mt-1 text-xs text-slate-500">Divides total man hours to get man power needed (22 days × 8 h = 176).</p>
      </div>

      <div className="max-w-xs">
        <label htmlFor="wa-hours-per-sp" className="block text-sm font-medium text-slate-700 mb-1">
          Hours per story point (current scale)
        </label>
        <input
          id="wa-hours-per-sp"
          type="number"
          min={0}
          max={1000}
          step="any"
          value={template.hoursPerStoryPoint}
          onChange={(e) => setTemplate((t) => ({ ...t, hoursPerStoryPoint: Number(e.target.value) }))}
          className={INPUT}
        />
        <p className="mt-1 text-xs text-slate-500">
          PROJECT BASIC hours = a person&rsquo;s story points on an epic × this (1 SP = 1 hour by default). It applies to
          every year after the earlier-year rules below. Hours typed on the form still override it.
        </p>
      </div>

      <div className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-900">Earlier years on a different scale</h2>
        <p className="text-xs text-slate-500">
          Story points used to be estimated by complexity (about a day each). Years up to and including the year you set
          use their own hours per story point; later years use the current scale above.
        </p>
        {template.storyPointEras.length === 0 && (
          <p className="text-xs text-slate-400">None — every year uses the current scale.</p>
        )}
        {template.storyPointEras.map((era, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
            <span>Years up to and including</span>
            <input
              aria-label={`Rule ${i + 1} through year`}
              type="number"
              min={2000}
              max={2100}
              value={era.throughYear}
              onChange={(e) => setEra(i, { throughYear: Number(e.target.value) })}
              className={`${INPUT} !w-24`}
            />
            <span>use</span>
            <input
              aria-label={`Rule ${i + 1} hours per story point`}
              type="number"
              min={0}
              max={1000}
              step="any"
              value={era.hours}
              onChange={(e) => setEra(i, { hours: Number(e.target.value) })}
              className={`${INPUT} !w-24`}
            />
            <span>hours per story point</span>
            <button
              type="button"
              onClick={() => setTemplate((t) => ({ ...t, storyPointEras: t.storyPointEras.filter((_, j) => j !== i) }))}
              className="rounded px-2 py-1 text-xs text-red-700 hover:bg-red-50"
              aria-label={`Remove rule ${i + 1}`}
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() =>
            setTemplate((t) => ({
              ...t,
              // First rule: two years back (so last year and this one stay on the current scale);
              // each further rule reaches one year earlier than the earliest so far.
              storyPointEras: [
                ...t.storyPointEras,
                {
                  throughYear: t.storyPointEras.length
                    ? Math.min(...t.storyPointEras.map((e) => e.throughYear)) - 1
                    : new Date().getFullYear() - 2,
                  hours: 8,
                },
              ],
            }))
          }
          disabled={template.storyPointEras.length >= 10}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          + Add earlier-year rule
        </button>
      </div>

      <div className="space-y-2">
        <h2 className="text-sm font-semibold text-slate-900">Standard recurring items</h2>
        <p className="text-xs text-slate-500">
          Things every employee has, such as 1-on-1s or the performance appraisal. They appear first in their section on
          each person&rsquo;s form (read-only, marked &ldquo;Standard&rdquo;) and count toward the hours, for every year the
          person was employed — from their First Join date until their Resign Date. Avoid also having the same meeting in a
          person&rsquo;s calendar import, or it is counted twice.
        </p>
        {template.standardItems.length === 0 && <p className="text-xs text-slate-400">None yet.</p>}
        {template.standardItems.map((it, i) => (
          <div key={it.id} className="grid gap-2 sm:grid-cols-[9rem_1fr_6rem_12rem_auto] sm:items-center">
            <select
              aria-label={`Standard item ${i + 1} section`}
              value={it.sectionId}
              onChange={(e) => setItem(it.id, { sectionId: e.target.value })}
              className={INPUT}
            >
              {typedSections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title}
                </option>
              ))}
            </select>
            <input
              aria-label={`Standard item ${i + 1} description`}
              placeholder="e.g. 1-on-1 with manager"
              value={it.text}
              maxLength={200}
              onChange={(e) => setItem(it.id, { text: e.target.value })}
              className={INPUT}
            />
            <input
              aria-label={`Standard item ${i + 1} hours`}
              type="number"
              min={0}
              step="any"
              placeholder="Hours"
              value={it.hour}
              onChange={(e) => setItem(it.id, { hour: Number(e.target.value) })}
              className={INPUT}
            />
            <input
              aria-label={`Standard item ${i + 1} remarks`}
              placeholder="Remarks (optional)"
              value={it.remark}
              maxLength={200}
              onChange={(e) => setItem(it.id, { remark: e.target.value })}
              className={INPUT}
            />
            <button
              type="button"
              aria-label={`Remove standard item ${i + 1}`}
              onClick={() => setTemplate((t) => ({ ...t, standardItems: t.standardItems.filter((x) => x.id !== it.id) }))}
              className="rounded px-2 py-1 text-xs text-red-700 hover:bg-red-50"
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() =>
            setTemplate((t) => ({
              ...t,
              standardItems: [
                ...t.standardItems,
                { id: `item-${Math.random().toString(36).slice(2, 8)}`, sectionId: typedSections[0]?.id ?? "daily", text: "", hour: 1, remark: "" },
              ],
            }))
          }
          disabled={template.standardItems.length >= 30}
          className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          + Add standard item
        </button>
        <p className="text-xs text-slate-500">Items left without a description are dropped when you save.</p>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] text-sm">
          <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
            <tr>
              <th scope="col" className="py-2 pr-3 font-semibold">Section title</th>
              <th scope="col" className="py-2 pr-3 font-semibold w-28">Frequency</th>
              <th scope="col" className="py-2 pr-3 font-semibold w-28">Blank rows</th>
              <th scope="col" className="py-2 font-semibold">Sub-total label</th>
            </tr>
          </thead>
          <tbody>
            {template.sections.map((s) => (
              <tr key={s.id} className="align-top">
                <td className="py-1.5 pr-3">
                  <input
                    aria-label={`${s.id} section title`}
                    value={s.title}
                    onChange={(e) => setSection(s.id, { title: e.target.value })}
                    className={INPUT}
                  />
                </td>
                <td className="py-1.5 pr-3">
                  <input
                    aria-label={`${s.id} frequency`}
                    type="number"
                    min={0}
                    max={366}
                    value={s.frequency}
                    onChange={(e) => setSection(s.id, { frequency: Number(e.target.value) })}
                    className={INPUT}
                  />
                </td>
                <td className="py-1.5 pr-3">
                  <input
                    aria-label={`${s.id} blank rows`}
                    type="number"
                    min={0}
                    max={MAX_ROWS_PER_SECTION}
                    value={s.rows}
                    onChange={(e) => setSection(s.id, { rows: Number(e.target.value) })}
                    className={INPUT}
                  />
                </td>
                <td className="py-1.5">
                  <input
                    aria-label={`${s.id} sub-total label`}
                    value={s.subtotalLabel}
                    onChange={(e) => setSection(s.id, { subtotalLabel: e.target.value })}
                    className={INPUT}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">
        PROJECT BASIC always lists every epic of the selected person; its blank-row count is only the minimum.
      </p>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
        >
          {saving ? "Saving…" : "Save template"}
        </button>
        <button
          type="button"
          onClick={() => {
            setTemplate(defaults);
            setStatus(null);
          }}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
        >
          Reset to defaults
        </button>
        {status && (
          <span role={status.ok ? "status" : "alert"} className={`text-xs font-medium ${status.ok ? "text-slate-600" : "text-red-600"}`}>
            {status.text}
          </span>
        )}
      </div>
    </div>
  );
}
