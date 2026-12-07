"use client";

import { useState } from "react";
import { BTN, BTN_PRIMARY, CARD, DEFAULT_ROW_BUDGET, INGEST_DATASETS, INGEST_LABEL, INPUT, TD, TH, fmtDateTime, ingestPayload, runActions, validateIngestForm, type ApiResult, type IngestDataset, type IngestForm as Form, type RunRow } from "./shared";

export function IngestForm({ enabled, canIngest, onSubmit }: { enabled: boolean; canIngest: boolean; onSubmit: (body: ReturnType<typeof ingestPayload>) => Promise<ApiResult<unknown>> }) {
  const [f, setF] = useState<Form>({ dataset: "evidence_refs", rowBudget: String(DEFAULT_ROW_BUDGET) });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const off = !enabled || !canIngest;
  const problems = validateIngestForm(f);
  async function submit(mode: "dry_run" | "execute") {
    if (validateIngestForm(f).length) return;
    setBusy(true); setMsg(null);
    const r = await onSubmit(ingestPayload(f, mode));
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: mode === "dry_run" ? "Dry run recorded. No evidence was written." : "Materialisation started." } : { ok: false, text: r.message });
  }
  return (
    <form className="space-y-3" noValidate onSubmit={(e) => e.preventDefault()} aria-describedby="qs-ingest-help">
      <p id="qs-ingest-help" className="text-sm text-slate-600">Materialisation derives evidence from data the application already holds: it calls nothing outside. A dry run counts what would be written and stores only the run record. A run is bounded by its row budget and pauses when the budget is used up. Nothing runs on a schedule.</p>
      {!enabled && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Ingestion is switched off (setting quality.ingestion_enabled), so this form is disabled. An administrator can turn it on in Settings.</p>}
      {enabled && !canIngest && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">You do not have permission to start a materialisation run.</p>}
      <fieldset disabled={off} className="grid gap-3 sm:grid-cols-2">
        <legend className="sr-only">Materialisation run</legend>
        <label className="text-xs text-slate-600">Dataset
          <select className={`${INPUT} mt-0.5`} value={f.dataset} onChange={(e) => setF({ ...f, dataset: e.target.value as IngestDataset })}>
            {INGEST_DATASETS.map((d) => <option key={d} value={d}>{INGEST_LABEL[d]}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-600">Row budget (1 to 200000)
          <input inputMode="numeric" className={`${INPUT} mt-0.5`} value={f.rowBudget} onChange={(e) => setF({ ...f, rowBudget: e.target.value })} />
        </label>
      </fieldset>
      {!off && problems.length > 0 && <ul className="list-disc pl-5 text-xs text-slate-600" aria-live="polite">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN} disabled={off || busy || problems.length > 0} onClick={() => void submit("dry_run")}>Dry run</button>
        <button type="button" className={BTN_PRIMARY} disabled={off || busy || problems.length > 0} onClick={() => void submit("execute")}>Run materialisation</button>
        <span role="status" aria-live="polite" className={`text-xs ${msg && !msg.ok ? "text-red-700" : "text-slate-600"}`}>{msg?.text}</span>
      </div>
    </form>
  );
}

const summary = (r: RunRow): string => {
  const c = r.counters;
  if (!c) return "-";
  const n = (k: string) => Number(c[k] ?? 0);
  if (c.unavailable) return `Unavailable: ${String(c.unavailable)}`;
  const parts = r.dataset === "evidence_refs"
    ? [`${n("examined")} examined`, `${n("refsNew")} refs new`, `${n("releaseLinksNew")} release links new`, n("itemErrors") ? `${n("itemErrors")} errors` : ""]
    : [`${n("reports")} reports`, `${n("snapshotsNew")} snapshots new`, n("inconsistentPoints") ? `${n("inconsistentPoints")} inconsistent points skipped` : "", n("itemErrors") ? `${n("itemErrors")} errors` : ""];
  return parts.filter(Boolean).join(", ");
};

export function RunsTable({ runs, canIngest, onAction }: { runs: RunRow[]; canIngest: boolean; onAction: (id: number, action: "pause" | "stop" | "resume") => void }) {
  if (runs.length === 0) return <p className="text-sm text-slate-500">No materialisation runs yet.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-200">
        <caption className="sr-only">Materialisation runs</caption>
        <thead><tr>{["Run", "Dataset", "Mode", "Status", "Result", "Budget", "Started", "Actions"].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">
          {runs.map((r) => (
            <tr key={r.id}>
              <td className={TD}>#{r.id}</td>
              <td className={TD}>{INGEST_LABEL[r.dataset as IngestDataset] ?? r.dataset}</td>
              <td className={TD}>{r.mode === "dry_run" ? "Dry run" : "Execute"}</td>
              <td className={TD}>{r.status}{r.pauseReason && r.status === "paused" ? ` (${r.pauseReason})` : ""}{r.lastError && <div className="text-xs text-red-700">{r.lastError}</div>}</td>
              <td className={TD}>{summary(r)}</td>
              <td className={TD}>{r.rowBudget}</td>
              <td className={TD}>{fmtDateTime(r.startedAt)}</td>
              <td className={TD}>
                <div className="flex flex-wrap gap-2">
                  {canIngest && runActions(r.status).map((a) => <button key={a} type="button" className={BTN} onClick={() => onAction(r.id, a)}>{a === "pause" ? "Pause" : a === "stop" ? "Stop" : "Resume"}</button>)}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function IngestionSection({ runs, enabled, canIngest, onSubmit, onAction, actionMsg }: { runs: RunRow[]; enabled: boolean; canIngest: boolean; onSubmit: (body: ReturnType<typeof ingestPayload>) => Promise<ApiResult<unknown>>; onAction: (id: number, action: "pause" | "stop" | "resume") => void; actionMsg: string | null }) {
  return (
    <section className={`${CARD} space-y-4`} aria-labelledby="qs-ing-h">
      <h2 id="qs-ing-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Materialisation</h2>
      <IngestForm enabled={enabled} canIngest={canIngest} onSubmit={onSubmit} />
      <div>
        <h3 className="text-sm font-medium text-slate-700">Runs</h3>
        {actionMsg && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{actionMsg}</p>}
        <RunsTable runs={runs} canIngest={canIngest && enabled} onAction={onAction} />
      </div>
    </section>
  );
}
