"use client";

import { useCallback, useEffect, useState } from "react";
import { BTN, BTN_PRIMARY, CARD, INPUT, TD, TH, api, fmtDateTime, type IncidentRow, type IncidentsPayload } from "./shared";

const BASE = "/api/performance/delivery/incidents";

export function IncidentList({ incidents, connected, canConfigure, onLink, onUnlink, busyKey }: {
  incidents: IncidentRow[]; connected: boolean; canConfigure: boolean; onLink: (incidentId: number, deploymentId: number) => void; onUnlink: (incidentId: number, deploymentId: number) => void; busyKey: string | null;
}) {
  if (incidents.length === 0) {
    return (
      <p className="text-sm text-slate-600">
        No incidents to show.{" "}
        {connected ? "None are visible to you." : "No incident source is connected, so no incidents are imported and nothing can be linked. A CI failure is never treated as an incident."}
      </p>
    );
  }
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full divide-y divide-slate-200">
        <caption className="sr-only">Incidents with linked and candidate deployments</caption>
        <thead><tr>{["Incident", "Opened", "Linked deployments", "Candidates (not evidence)"].map((h) => <th key={h} scope="col" className={TH}>{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">
          {incidents.map((i) => (
            <tr key={i.id}>
              <th scope="row" className={`${TD} font-medium text-slate-900`}>{i.title ?? `${i.source} ${i.externalId}`}<div className="text-xs font-normal text-slate-500">{i.severity ?? "severity unknown"}, {i.status}{i.repository ? `, ${i.repository}` : ", no repository"}</div></th>
              <td className={TD}>{fmtDateTime(i.openedAt)}</td>
              <td className={TD}>
                {i.links.length === 0 ? <span className="text-slate-500">None. Not counted as caused by a deployment.</span> : (
                  <ul className="space-y-1">
                    {i.links.map((l) => (
                      <li key={l.deploymentId} className="text-xs">
                        #{l.deploymentId} {l.environment} {l.sha.slice(0, 7)} ({l.evidence}{l.qualifying ? ", qualifying" : ", not qualifying"})
                        {l.attributionNote && <span className="block text-slate-500">Evidence given: {l.attributionNote}{l.attributedAt ? ` (${fmtDateTime(l.attributedAt)})` : ""}</span>}
                        {canConfigure && l.evidence === "explicit_link" && <button type="button" className="ml-2 text-blue-700 underline" disabled={busyKey === `${i.id}:${l.deploymentId}`} onClick={() => onUnlink(i.id, l.deploymentId)}>Remove link</button>}
                      </li>
                    ))}
                  </ul>
                )}
              </td>
              <td className={TD}>
                {i.candidates.length === 0 ? <span className="text-xs text-slate-500">{i.candidateNote}</span> : (
                  <>
                    <p className="text-xs text-slate-500">{i.candidateNote}</p>
                    <ul className="mt-1 space-y-1">
                      {i.candidates.map((c) => (
                        <li key={c.deploymentId} className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="rounded-full border border-dashed border-slate-400 bg-slate-100 px-2 py-0.5 text-slate-600">time_window_candidate</span>
                          #{c.deploymentId} {c.environment} {c.sha.slice(0, 7)} at {fmtDateTime(c.createdAt)}
                          {canConfigure && <button type="button" className={BTN} disabled={busyKey === `${i.id}:${c.deploymentId}`} onClick={() => onLink(i.id, c.deploymentId)}>Confirm as cause</button>}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function IncidentsSection({ canConfigure }: { canConfigure: boolean }) {
  const [data, setData] = useState<IncidentsPayload | null>(null);
  const [page, setPage] = useState(1);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const load = useCallback(() => setNonce((n) => n + 1), []);
  useEffect(() => {
    let cancelled = false;
    api<IncidentsPayload>(`${BASE}?page=${page}&pageSize=20`).then((r) => {
      if (cancelled) return;
      if (r.ok) { setData(r.data); setErr(null); } else setErr(r.message);
    });
    return () => { cancelled = true; };
  }, [page, nonce]);
  const [confirming, setConfirming] = useState<{ incidentId: number; deploymentId: number } | null>(null);
  const [note, setNote] = useState("");
  async function write(method: "POST" | "DELETE", incidentId: number, deploymentId: number, evidenceNote?: string) {
    setBusy(`${incidentId}:${deploymentId}`); setErr(null);
    const r = await api<unknown>(`${BASE}/link`, { method, body: method === "POST" ? { incidentId, deploymentId, evidence: "explicit_link", note: evidenceNote } : { incidentId, deploymentId } });
    setBusy(null);
    if (!r.ok) setErr(r.message);
    else { setConfirming(null); setNote(""); }
    load();
  }
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="inc-h">
      <h2 id="inc-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Incident links</h2>
      <p className="text-sm text-slate-600">Only an explicit link you confirm makes a deployment count as having caused an incident. Time-window candidates are suggestions and are never counted. Incidents are not imported here.</p>
      {err && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{err}</p>}
      {!data && !err && <p className="text-sm text-slate-500" role="status">Loading incidents…</p>}
      {confirming && (
        <form role="group" aria-label="Record this deployment as the cause" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3" onKeyDown={(e) => e.key === "Escape" && setConfirming(null)} onSubmit={(e) => { e.preventDefault(); void write("POST", confirming.incidentId, confirming.deploymentId, note.trim()); }}>
          <p className="text-sm text-slate-700">Recording deployment #{confirming.deploymentId} as a cause of incident #{confirming.incidentId} counts it as a failure in change failure rate. Being close in time is not evidence: say what links them.</p>
          <label className="block text-xs text-slate-600">Supporting evidence (required, 10 to 500 characters)
            <textarea autoFocus required minLength={10} maxLength={500} rows={3} value={note} onChange={(e) => setNote(e.target.value)} className={`${INPUT} mt-1`} />
          </label>
          <div className="flex gap-2"><button type="submit" className={BTN_PRIMARY} disabled={note.trim().length < 10 || busy !== null}>Record as cause</button><button type="button" className={BTN} onClick={() => setConfirming(null)}>Cancel</button></div>
        </form>
      )}
      {data && <IncidentList incidents={data.incidents} connected={data.incidentSourceConnected} canConfigure={canConfigure} busyKey={busy} onLink={(i, d) => { setConfirming({ incidentId: i, deploymentId: d }); setNote(""); }} onUnlink={(i, d) => void write("DELETE", i, d)} />}
      {data && data.total > data.pageSize && (
        <div className="flex items-center justify-between text-sm text-slate-600">
          <span>{data.total} incidents, page {page} of {pages}</span>
          <span className="flex gap-2"><button type="button" className={BTN} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><button type="button" className={BTN} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></span>
        </div>
      )}
    </section>
  );
}
