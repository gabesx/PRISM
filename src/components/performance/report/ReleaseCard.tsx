"use client";

import { CalendarCheck, CircleCheck, Clock, Plus, Rocket, X } from "lucide-react";
import { useState } from "react";
import { formatYmd } from "@/lib/performance/formatDates";
import { CHECKLIST_LABEL_MAX, CHECKLIST_MAX_ITEMS, checklistProgress, releaseState, type ChecklistItem } from "@/lib/performance/testReportRelease";

const todayInTimeZone = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });

const BTN = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50";

/**
 * Whether the release this report covers has shipped: a date picker and a short checklist, right on the read-only report. Each
 * change is saved straight away to its own two columns, so it can be done without opening the editor, and the editor can never
 * overwrite it.
 */
export default function ReleaseCard({ reportId, initialReleasedOn, initialChecklist }: { reportId: number; initialReleasedOn: string; initialChecklist: ChecklistItem[] }) {
  const [releasedOn, setReleasedOn] = useState(initialReleasedOn);
  const [checklist, setChecklist] = useState(initialChecklist);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newItem, setNewItem] = useState("");

  const state = releaseState(releasedOn || null, todayInTimeZone());
  const { done, total } = checklistProgress(checklist);

  async function save(next: { releasedOn: string; checklist: ChecklistItem[] }) {
    const before = { releasedOn, checklist };
    setReleasedOn(next.releasedOn);
    setChecklist(next.checklist);
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      const res = await fetch("/api/qa/test-report-completion/release", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: reportId, releasedOn: next.releasedOn, checklist: next.checklist }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.message ?? "Could not save.");
      setSaved(true);
    } catch (e) {
      setReleasedOn(before.releasedOn);
      setChecklist(before.checklist);
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setSaving(false);
    }
  }

  const badge =
    state.kind === "released"
      ? { Icon: CircleCheck, text: `Released on ${formatYmd(state.date)}`, tone: "bg-emerald-50 text-emerald-700" }
      : state.kind === "scheduled"
        ? { Icon: Clock, text: `Scheduled for ${formatYmd(state.date)}`, tone: "bg-blue-50 text-blue-700" }
        : { Icon: Clock, text: "Not released yet", tone: "bg-slate-100 text-slate-600" };

  return (
    <section aria-labelledby="release-title" className="rounded-2xl border border-slate-200/70 bg-white px-7 py-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="release-title" className="flex items-center gap-3 text-xl font-semibold text-slate-950">
          <Rocket aria-hidden className="h-6 w-6 text-slate-700" strokeWidth={1.6} />
          Release
        </h2>
        <div className="flex items-center gap-3">
          <span role="status" className="text-xs text-slate-500">
            {saving ? "Saving…" : saved ? "Saved" : ""}
          </span>
          <span className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium ${badge.tone}`}>
            <badge.Icon aria-hidden className="h-[18px] w-[18px]" />
            {badge.text}
          </span>
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      )}

      <div className="mt-4 grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <div className="space-y-2">
          <label className="block">
            <span className="mb-1 flex items-center gap-1.5 text-sm text-slate-500">
              <CalendarCheck aria-hidden className="h-4 w-4" /> Release date
            </span>
            <input
              type="date"
              value={releasedOn}
              disabled={saving}
              onChange={(e) => void save({ releasedOn: e.target.value, checklist })}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-800 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-400 disabled:opacity-60"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={BTN} disabled={saving || releasedOn === todayInTimeZone()} onClick={() => void save({ releasedOn: todayInTimeZone(), checklist })}>
              Released today
            </button>
            <button type="button" className={BTN} disabled={saving || !releasedOn} onClick={() => void save({ releasedOn: "", checklist })}>
              Clear date
            </button>
          </div>
          <p className="text-xs text-slate-500">A date today or earlier means released; a later date means scheduled.</p>
        </div>

        <div>
          <div className="mb-2 flex items-center justify-between text-sm">
            <h3 className="font-semibold text-slate-950">Release checklist</h3>
            <span className="tabular-nums text-slate-500">
              {done} of {total} done
            </span>
          </div>
          <div className="mb-3 h-1.5 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-label="Checklist progress">
            <div className="h-full rounded-full bg-emerald-500" style={{ width: total === 0 ? "0%" : `${(done / total) * 100}%` }} />
          </div>
          <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
            {checklist.map((item, i) => (
              <li key={`${item.label}-${i}`} className="group flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-50">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    checked={item.done}
                    disabled={saving}
                    onChange={() => void save({ releasedOn, checklist: checklist.map((c, j) => (j === i ? { ...c, done: !c.done } : c)) })}
                    className="h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 accent-slate-900"
                  />
                  <span className={`min-w-0 break-words text-[15px] ${item.done ? "text-slate-500 line-through" : "text-slate-900"}`}>{item.label}</span>
                </label>
                <button
                  type="button"
                  aria-label={`Remove “${item.label}”`}
                  title="Remove"
                  disabled={saving}
                  onClick={() => void save({ releasedOn, checklist: checklist.filter((_, j) => j !== i) })}
                  className="rounded p-1 text-slate-400 opacity-0 hover:bg-slate-100 hover:text-slate-700 focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <X aria-hidden className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
          {checklist.length === 0 && <p className="text-sm italic text-slate-500">No items. Add one below.</p>}
          {checklist.length < CHECKLIST_MAX_ITEMS && (
            <form
              className="mt-3 flex gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const label = newItem.trim();
                if (!label) return;
                setNewItem("");
                void save({ releasedOn, checklist: [...checklist, { label, done: false }] });
              }}
            >
              <input
                value={newItem}
                maxLength={CHECKLIST_LABEL_MAX}
                disabled={saving}
                onChange={(e) => setNewItem(e.target.value)}
                placeholder="Add a checklist item"
                aria-label="New checklist item"
                className="min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm placeholder:text-slate-400 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-400"
              />
              <button type="submit" className={`${BTN} inline-flex items-center gap-1.5`} disabled={saving || !newItem.trim()}>
                <Plus aria-hidden className="h-4 w-4" /> Add
              </button>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
