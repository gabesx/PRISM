"use client";

import { useState } from "react";
import {
  DESCRIPTION_MAX_LENGTH,
  NAME_MAX_LENGTH,
  NOTE_MAX_LENGTH,
  ROW_CAP,
  TEST_STATUSES,
  effortTotals,
  type EffortRow,
  type TestStatus,
  type TestTypeRow,
} from "@/lib/performance/testReportTestingPerformed";

export type SavedTestingPerformed = { testTypes: TestTypeRow[]; effort: EffortRow[]; effortNote: string };

type EffortDraft = { activity: string; planned: string; actual: string };

const BUTTON = "rounded-full border border-slate-300 px-3 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const BUTTON_PRIMARY =
  "rounded-full border border-slate-900 bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-700 disabled:opacity-50";
const FIELD =
  "w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-800 placeholder:text-slate-400 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-400";
const SUBHEAD = "text-xs font-semibold uppercase tracking-wide text-slate-500";
const LABEL = "text-xs font-semibold uppercase tracking-wide text-slate-500";
const TH = "px-2 py-1.5 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";

const STATUS_BADGE: Record<TestStatus, string> = {
  "Not Started": "border-slate-200 bg-slate-50 text-slate-600",
  "In Progress": "border-blue-200 bg-blue-50 text-blue-700",
  Completed: "border-emerald-200 bg-emerald-50 text-emerald-700",
  Blocked: "border-red-200 bg-red-50 text-red-600",
};

const toDraft = (row: EffortRow): EffortDraft => ({
  activity: row.activity,
  planned: String(row.planned),
  actual: String(row.actual),
});
const toDays = (text: string) => (text.trim() === "" ? 0 : Number(text));

export default function TestingPerformedSection({
  initial,
  documentId,
  target,
  onSaved,
}: {
  initial: SavedTestingPerformed;
  documentId: number | null;
  target: string | null;
  onSaved: (data: SavedTestingPerformed) => void;
}) {
  const [testTypes, setTestTypes] = useState(initial.testTypes);
  const [effort, setEffort] = useState(initial.effort.map(toDraft));
  const [effortNote, setEffortNote] = useState(initial.effortNote);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const totals = effortTotals(effort.map((row) => ({ activity: row.activity, planned: toDays(row.planned) || 0, actual: toDays(row.actual) || 0 })));

  const rows = () => ({
    testTypes,
    effort: effort.map((row) => ({ activity: row.activity, planned: toDays(row.planned), actual: toDays(row.actual) })),
    effortNote,
  });
  const patchType = (i: number, patch: Partial<TestTypeRow>) =>
    setTestTypes((rows) => rows.map((row, j) => (j === i ? { ...row, ...patch } : row)));
  const patchEffort = (i: number, patch: Partial<EffortDraft>) =>
    setEffort((rows) => rows.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  async function save() {
    setBusy(true);
    setNotice(null);
    try {
      const res = await fetch("/api/qa/test-report-completion/testing-performed", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: documentId,
          ...rows(),
        }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        onSaved(rows());
        setNotice({ ok: true, text: "Saved." });
      } else {
        setNotice({ ok: false, text: json.message ?? "Failed to save." });
      }
    } catch {
      setNotice({ ok: false, text: "Network error. Please try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 space-y-6">
      <div className="overflow-x-auto">
        <h3 className={`${SUBHEAD} mb-2`}>2.1 Test levels &amp; types</h3>
        <table className="w-full min-w-[720px] text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <th className={TH}>Test Level / Type</th>
              <th className={TH}>Description &amp; Target</th>
              <th className={TH}>Environment</th>
              <th className={`${TH} w-40`}>Execution Status</th>
              <th className={TH} />
            </tr>
          </thead>
          <tbody>
            {testTypes.map((row, i) => (
              <tr key={i} className="border-b border-slate-100 align-top">
                <td className="p-1">
                  <input className={FIELD} value={row.name} maxLength={NAME_MAX_LENGTH} onChange={(e) => patchType(i, { name: e.target.value })} />
                </td>
                <td className="p-1">
                  <input className={FIELD} value={row.description} maxLength={DESCRIPTION_MAX_LENGTH} onChange={(e) => patchType(i, { description: e.target.value })} />
                </td>
                <td className="p-1">
                  <input className={FIELD} value={row.environment} maxLength={NAME_MAX_LENGTH} onChange={(e) => patchType(i, { environment: e.target.value })} />
                </td>
                <td className="p-1">
                  <select
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_BADGE[row.status]}`}
                    value={row.status}
                    onChange={(e) => patchType(i, { status: e.target.value as TestStatus })}
                  >
                    {TEST_STATUSES.map((status) => (
                      <option key={status}>{status}</option>
                    ))}
                  </select>
                </td>
                <td className="p-1">
                  <button type="button" className={BUTTON} onClick={() => setTestTypes((rows) => rows.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <button
          type="button"
          className={`${BUTTON} mt-2`}
          disabled={testTypes.length >= ROW_CAP}
          onClick={() => setTestTypes((rows) => [...rows, { name: "", description: "", environment: "", status: "Not Started" }])}
        >
          Add test type
        </button>
      </div>

      <div className="overflow-x-auto">
        <h3 className={`${SUBHEAD} mb-2`}>2.2 Effort</h3>
        <table className="w-full min-w-[520px] text-sm">
          <thead>
            <tr className="border-b border-slate-200">
              <th className={TH}>Activity</th>
              <th className={`${TH} w-40`}>Planned (days)</th>
              <th className={`${TH} w-40`}>Actual (days)</th>
              <th className={TH} />
            </tr>
          </thead>
          <tbody>
            {effort.map((row, i) => (
              <tr key={i} className="border-b border-slate-100 align-top">
                <td className="p-1">
                  <input className={FIELD} value={row.activity} maxLength={NAME_MAX_LENGTH} onChange={(e) => patchEffort(i, { activity: e.target.value })} />
                </td>
                <td className="p-1">
                  <input className={FIELD} type="number" min={0} step={0.1} value={row.planned} onChange={(e) => patchEffort(i, { planned: e.target.value })} />
                </td>
                <td className="p-1">
                  <input className={FIELD} type="number" min={0} step={0.1} value={row.actual} onChange={(e) => patchEffort(i, { actual: e.target.value })} />
                </td>
                <td className="p-1">
                  <button type="button" className={BUTTON} onClick={() => setEffort((rows) => rows.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </td>
              </tr>
            ))}
            <tr className="bg-slate-50 font-semibold text-slate-900">
              <td className="px-2 py-1.5">Total Days Effort</td>
              <td className="px-2 py-1.5 tabular-nums">{totals.planned}</td>
              <td className="px-2 py-1.5 tabular-nums">{totals.actual}</td>
              <td />
            </tr>
          </tbody>
        </table>
        <button
          type="button"
          className={`${BUTTON} mt-2`}
          disabled={effort.length >= ROW_CAP}
          onClick={() => setEffort((rows) => [...rows, { activity: "", planned: "0", actual: "0" }])}
        >
          Add activity
        </button>
      </div>

      <label className="block space-y-1">
        <span className={LABEL}>Note (optional)</span>
        <textarea className={FIELD} rows={2} maxLength={NOTE_MAX_LENGTH} value={effortNote} onChange={(e) => setEffortNote(e.target.value)} />
      </label>

      <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
        <button type="button" className={BUTTON_PRIMARY} disabled={busy || documentId === null} onClick={save}>
          {busy ? "Saving…" : "Save"}
        </button>
        {target ? (
          <span className="text-xs text-slate-500">Saving to: {target}</span>
        ) : (
          <span className="text-xs text-slate-500">Save Scope first.</span>
        )}
        {notice && <span className={`text-xs ${notice.ok ? "text-emerald-700" : "text-red-600"}`}>{notice.text}</span>}
      </div>
    </div>
  );
}
