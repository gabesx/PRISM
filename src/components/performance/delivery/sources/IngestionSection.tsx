"use client";

import { useCallback, useEffect, useState } from "react";
import { BTN, BTN_PRIMARY, DATASET_LABEL, INGEST_DATASETS, INPUT, TD, TH, api, fmtDateTime, ingestPayload, runActions, validateIngestForm, type Dataset, type IngestForm, type RepoRow, type RunRow } from "./shared";

const INGEST = "/api/performance/delivery/ingest";

export function IngestForm({ repos, enabled, canIngest, today, onDone }: { repos: Pick<RepoRow, "id" | "fullName">[]; enabled: boolean; canIngest: boolean; today: string; onDone: () => void }) {
  const [f, setF] = useState<IngestForm>({ dataset: "pull_requests", repositoryId: null, from: "", to: today, mode: "dry_run", requestBudget: "200" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const off = !enabled || !canIngest;
  const problems = validateIngestForm(f, today);
  async function submit(mode: "dry_run" | "execute") {
    const next = { ...f, mode };
    if (validateIngestForm(next, today).length) return;
    setBusy(true); setMsg(null);
    const r = await api<unknown>(INGEST, { method: "POST", body: ingestPayload(next) });
    setBusy(false);
    if (r.ok) { setMsg({ ok: true, text: mode === "dry_run" ? "Dry run started. Nothing is stored." : "Ingestion started." }); onDone(); } else setMsg({ ok: false, text: r.message });
  }
  return (
    <form className="space-y-3" noValidate onSubmit={(e) => e.preventDefault()} aria-describedby="ingest-help">
      <p id="ingest-help" className="text-sm text-slate-600">A dry run counts what would be requested and stores nothing. Executing fetches from GitHub, bounded by the request budget; when the budget is used up the run stops partial and the coverage says so. Nothing runs on a schedule.</p>
      {!enabled && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">Ingestion is switched off (setting delivery.ingestion_enabled), so this form is disabled. An administrator can turn it on in Settings.</p>}
      {enabled && !canIngest && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800">You do not have permission to start an ingestion run.</p>}
      <fieldset disabled={off} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <legend className="sr-only">Ingestion run</legend>
        <label className="text-xs text-slate-600">Dataset
          <select className={`${INPUT} mt-0.5`} value={f.dataset} onChange={(e) => setF({ ...f, dataset: e.target.value as Dataset })}>
            {INGEST_DATASETS.map((d) => <option key={d} value={d}>{DATASET_LABEL[d]}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-600">Repository
          <select className={`${INPUT} mt-0.5`} value={f.repositoryId ?? ""} onChange={(e) => setF({ ...f, repositoryId: e.target.value ? Number(e.target.value) : null })}>
            <option value="">Choose a repository</option>
            {repos.map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}
          </select>
        </label>
        <label className="text-xs text-slate-600">Request budget (1 to 5000)
          <input inputMode="numeric" className={`${INPUT} mt-0.5`} value={f.requestBudget} onChange={(e) => setF({ ...f, requestBudget: e.target.value })} />
        </label>
        <label className="text-xs text-slate-600">From
          <input type="date" className={`${INPUT} mt-0.5`} value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} />
        </label>
        <label className="text-xs text-slate-600">To
          <input type="date" className={`${INPUT} mt-0.5`} value={f.to} max={today} onChange={(e) => setF({ ...f, to: e.target.value })} />
        </label>
      </fieldset>
      {!off && problems.length > 0 && <ul className="list-disc pl-5 text-xs text-slate-600" aria-live="polite">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN} disabled={off || busy || problems.length > 0} onClick={() => void submit("dry_run")}>Dry run</button>
        <button type="button" className={BTN_PRIMARY} disabled={off || busy || problems.length > 0} onClick={() => void submit("execute")}>Execute (fetches from GitHub)</button>
        <span role="status" aria-live="polite" className={`text-xs ${msg && !msg.ok ? "text-red-700" : "text-slate-600"}`}>{msg?.text}</span>
      </div>
    </form>
  );
}

export function RunsTable({ runs, canIngest, onAction, repoNames }: { runs: RunRow[]; canIngest: boolean; onAction: (id: number, action: "pause" | "stop" | "resume") => void; repoNames: Map<number, string> }) {
  if (runs.length === 0) return <p className="text-sm text-slate-500">No ingestion runs yet.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-200">
        <caption className="sr-only">Ingestion runs</caption>
        <thead><tr>{["Run", "Dataset", "Repository", "Mode", "Status", "Window", "Budget", "Started", "Actions"].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">
          {runs.map((r) => (
            <tr key={r.id}>
              <td className={TD}>#{r.id}</td>
              <td className={TD}>{DATASET_LABEL[r.dataset as Dataset] ?? r.dataset}</td>
              <td className={TD}>{r.repositoryId === null ? "-" : repoNames.get(r.repositoryId) ?? `#${r.repositoryId}`}</td>
              <td className={TD}>{r.mode === "dry_run" ? "Dry run" : "Execute"}</td>
              <td className={TD}>{r.status}{r.lastError && <div className="text-xs text-red-700">{r.lastError}</div>}</td>
              <td className={TD}>{r.windowFrom.slice(0, 10)} to {r.windowTo.slice(0, 10)}</td>
              <td className={TD}>{r.requestBudget}</td>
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

export default function IngestionSection({ repos, enabled, canIngest, today }: { repos: Pick<RepoRow, "id" | "fullName">[]; enabled: boolean; canIngest: boolean; today: string }) {
  const [runs, setRuns] = useState<RunRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const load = useCallback(() => setNonce((n) => n + 1), []);
  useEffect(() => {
    let cancelled = false;
    api<{ runs?: RunRow[] }>(INGEST).then((r) => {
      if (cancelled) return;
      if (r.ok) { setRuns(r.data.runs ?? []); setErr(null); } else { setRuns([]); setErr(r.status === 404 ? "The ingestion service is not available yet, so runs cannot be listed." : r.message); }
    });
    return () => { cancelled = true; };
  }, [nonce]);
  async function act(id: number, action: "pause" | "stop" | "resume") {
    setActionMsg(null);
    const r = await api<unknown>(INGEST, { method: "PATCH", body: { id, action } });
    if (!r.ok) setActionMsg(r.message);
    load();
  }
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4" aria-labelledby="ing-h">
      <h2 id="ing-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Ingestion</h2>
      <IngestForm repos={repos} enabled={enabled} canIngest={canIngest} today={today} onDone={load} />
      <div>
        <h3 className="text-sm font-medium text-slate-700">Runs</h3>
        {err && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{err}</p>}
        {actionMsg && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{actionMsg}</p>}
        {runs === null ? <p className="text-sm text-slate-500" role="status">Loading runs…</p> : <RunsTable runs={runs} canIngest={canIngest} onAction={(id, a) => void act(id, a)} repoNames={new Map(repos.map((r) => [r.id, r.fullName]))} />}
      </div>
    </section>
  );
}
