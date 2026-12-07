"use client";

import { useCallback, useEffect, useState } from "react";
import { api, BTN, BTN_PRIMARY, CARD, fmtDateTime, VERDICT_LABEL, type SnapshotRow } from "./shared";

// Saved readiness snapshots: append-only. A saved picture is shown exactly as stored and is never recomputed; a later save adds a new row.
type List = { s: "loading" } | { s: "error"; message: string } | { s: "ok"; rows: SnapshotRow[]; total: number };

export default function SnapshotsPanel({ releaseId, canSave, restricted }: { releaseId: number; canSave: boolean; restricted: boolean }) {
  const [list, setList] = useState<List>({ s: "loading" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const load = useCallback(async () => {
    if (restricted) return;
    const r = await api<{ rows: SnapshotRow[]; total: number }>(`/api/performance/quality/release/snapshots?release=${releaseId}`);
    setList(r.ok ? { s: "ok", rows: r.data.rows, total: r.data.total } : { s: "error", message: r.message });
  }, [releaseId, restricted]);
  useEffect(() => { const t = setTimeout(() => void load(), 0); return () => clearTimeout(t); }, [load]);
  async function save() {
    setBusy(true); setMsg(null);
    const r = await api<{ created: boolean; verdict: string }>("/api/performance/quality/release/snapshots", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ release: releaseId }) });
    setBusy(false);
    if (r.ok) { setMsg(r.data.created ? `Saved a snapshot (${VERDICT_LABEL[r.data.verdict] ?? r.data.verdict}).` : "Nothing changed since the last snapshot, so nothing new was saved."); void load(); } else setMsg(r.message);
  }
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="snap-h">
      <h2 id="snap-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Saved readiness snapshots</h2>
      <p className="text-sm text-slate-600">A snapshot stores the assessed readiness exactly as it is now, so a published picture never changes. Snapshots are added, never edited or recomputed. Saving advises nothing and approves nothing.</p>
      {restricted ? <p role="status" className="text-sm text-slate-700">Snapshots describe the whole release and are available to viewers who can see everyone.</p> : (
        <>
          {canSave && <div className="flex flex-wrap items-center gap-2"><button type="button" disabled={busy} onClick={() => void save()} className={BTN_PRIMARY}>{busy ? "Saving…" : "Save readiness snapshot"}</button><button type="button" onClick={() => void load()} className={BTN}>Refresh list</button></div>}
          <p role="status" aria-live="polite" className="text-sm text-slate-700">{msg}</p>
          {list.s === "loading" && <p aria-busy="true" className="text-sm text-slate-500">Loading snapshots…</p>}
          {list.s === "error" && <p role="alert" className="text-sm text-red-700">{list.message}</p>}
          {list.s === "ok" && (list.rows.length === 0 ? <p className="text-sm text-slate-600">No snapshot has been saved for this release.</p> : (
            <ul aria-label="Saved snapshots" className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
              {list.rows.map((r) => (
                <li key={r.id} className="p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2"><strong>{r.snapshot ? VERDICT_LABEL[r.snapshot.verdict] ?? r.snapshot.verdict : "Unreadable"}</strong><span className="text-xs text-slate-500">{fmtDateTime(r.takenAt)}{r.takenBy ? ` by ${r.takenBy}` : ""} · evidence {r.evidence}</span></div>
                  {r.snapshot && <details className="mt-1 text-xs text-slate-600"><summary className="cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">Factors as stored</summary><ul className="mt-1 list-disc space-y-0.5 pl-5">{r.snapshot.factors.map((f) => <li key={f.id}>{f.label}: {f.status}{!f.required && f.status === "unknown" ? " (not assessed)" : ""} - {f.detail}</li>)}</ul></details>}
                </li>
              ))}
            </ul>
          ))}
        </>
      )}
    </section>
  );
}
