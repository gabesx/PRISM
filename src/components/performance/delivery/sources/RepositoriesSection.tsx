"use client";

import { useState } from "react";
import Dialog from "./Dialog";
import { BTN, BTN_PRIMARY, CARD, INPUT, TD, TH, api, fmtDate, mappingPayload, validateMappingForm, type ApiResult, type MappingBrief, type RepoRow } from "./shared";

type Write = (method: "POST" | "PATCH" | "DELETE", url: string, body?: unknown) => Promise<ApiResult<unknown>>;
const MAPPINGS = "/api/performance/delivery/sources/mappings";

export function MappingDialog({ repo, squads, today, write, onClose }: { repo: RepoRow; squads: string[]; today: string; write: Write; onClose: () => void }) {
  const [squad, setSquad] = useState(repo.current?.squad ?? "");
  const [from, setFrom] = useState(today);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const problems = validateMappingForm({ repositoryId: repo.id, squad, effectiveFrom: from }, squads);
  async function submit() {
    if (problems.length) return;
    setBusy(true); setErr(null);
    const r = await write("POST", MAPPINGS, mappingPayload({ repositoryId: repo.id, squad, effectiveFrom: from }));
    setBusy(false);
    if (r.ok) onClose(); else setErr(r.message);
  }
  return (
    <Dialog title={`Set squad for ${repo.fullName}`} id={`map-${repo.id}-h`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="mt-3 space-y-3 text-sm" noValidate>
        <p className="text-slate-600">The new mapping starts on the date below and ends the current one the day before. Past deployments keep the squad that applied on their own date.</p>
        <label className="block text-xs text-slate-600">Squad
          <select className={`${INPUT} mt-0.5`} value={squad} onChange={(e) => setSquad(e.target.value)} required aria-invalid={problems.length > 0 && !squad}>
            <option value="">Choose a squad</option>
            {squads.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label className="block text-xs text-slate-600">Effective from
          <input type="date" className={`${INPUT} mt-0.5`} value={from} onChange={(e) => setFrom(e.target.value)} required />
        </label>
        {problems.length > 0 && <ul className="list-disc pl-5 text-xs text-slate-600" aria-live="polite">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        {err && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={BTN_PRIMARY} disabled={busy || problems.length > 0}>{busy ? "Saving…" : "Save mapping"}</button>
        </div>
      </form>
    </Dialog>
  );
}

export function EndDialog({ repo, mapping, today, write, onClose }: { repo: RepoRow; mapping: MappingBrief; today: string; write: Write; onClose: () => void }) {
  const [to, setTo] = useState(today < mapping.effectiveFrom ? mapping.effectiveFrom : today);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit() {
    setBusy(true); setErr(null);
    const r = await write("PATCH", MAPPINGS, { id: mapping.id, effectiveTo: to });
    setBusy(false);
    if (r.ok) onClose(); else setErr(r.message);
  }
  return (
    <Dialog title={`End mapping for ${repo.fullName}`} id={`end-${repo.id}-h`} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }} className="mt-3 space-y-3 text-sm">
        <p className="text-slate-600">After this date the repository is Unknown again (never guessed). Earlier days keep {mapping.squad}.</p>
        <label className="block text-xs text-slate-600">Last day mapped to {mapping.squad}
          <input type="date" className={`${INPUT} mt-0.5`} value={to} min={mapping.effectiveFrom} onChange={(e) => setTo(e.target.value)} required />
        </label>
        {err && <p role="alert" className="rounded-lg bg-red-50 p-2 text-sm text-red-700">{err}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={BTN} onClick={onClose}>Cancel</button>
          <button type="submit" className={BTN_PRIMARY} disabled={busy}>{busy ? "Saving…" : "End mapping"}</button>
        </div>
      </form>
    </Dialog>
  );
}

function History({ repoId }: { repoId: number }) {
  const [rows, setRows] = useState<{ id: number; squad: string; effectiveFrom: string; effectiveTo: string | null }[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div className="mt-1">
      {rows === null && !err && <button type="button" className="text-xs text-blue-700 underline" onClick={() => void api<{ mappings: NonNullable<typeof rows> }>(`${MAPPINGS}?repositoryId=${repoId}`).then((r) => (r.ok ? setRows(r.data.mappings) : setErr(r.message)))}>History</button>}
      {err && <span role="alert" className="text-xs text-red-700">{err}</span>}
      {rows && <ul className="text-xs text-slate-500">{rows.length === 0 ? <li>No mappings.</li> : rows.map((m) => <li key={m.id}>{m.squad}: {fmtDate(m.effectiveFrom)} to {m.effectiveTo ? fmtDate(m.effectiveTo) : "open"}</li>)}</ul>}
    </div>
  );
}

export default function RepositoriesSection({ repos, total, page, pageSize, unmapped, visible, squads, canConfigure, today, write, search, onSearch, onPage }: {
  repos: RepoRow[]; total: number; page: number; pageSize: number; unmapped: number; visible: number; squads: string[]; canConfigure: boolean; today: string; write: Write;
  search: string; onSearch: (s: string) => void; onPage: (p: number) => void;
}) {
  const [setFor, setSetFor] = useState<RepoRow | null>(null);
  const [endFor, setEndFor] = useState<RepoRow | null>(null);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="repos-h">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="repos-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Repositories ({visible} visible, {unmapped} unmapped)</h2>
        <label className="text-xs text-slate-600">
          <span className="sr-only">Search repositories</span>
          <input type="search" placeholder="Search repositories" className={`${INPUT} w-56`} value={search} onChange={(e) => onSearch(e.target.value)} maxLength={100} />
        </label>
      </div>
      <p className="text-sm text-slate-600">Only an explicit mapping gives a repository a squad. Unmapped repositories stay Unknown; names are never matched or guessed.</p>
      {repos.length === 0 ? <p className="text-sm text-slate-500">No repositories match.</p> : (
        <div className="relative overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <caption className="sr-only">Repository to squad mapping</caption>
            <thead><tr><th scope="col" className={TH}>Repository</th><th scope="col" className={TH}>Squad</th><th scope="col" className={TH}>Since</th><th scope="col" className={TH}>Actions</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {repos.map((r) => (
                <tr key={r.id}>
                  <th scope="row" className={`${TD} font-medium text-slate-900`}>{r.fullName}{r.archived && <span className="ml-1 text-xs font-normal text-slate-500">(archived)</span>}<History repoId={r.id} /></th>
                  <td className={TD}>{r.squad ?? <span className="text-slate-500">Unknown (unmapped)</span>}{r.upcoming && <div className="text-xs text-slate-500">From {fmtDate(r.upcoming.effectiveFrom)}: {r.upcoming.squad}</div>}</td>
                  <td className={TD}>{r.current ? fmtDate(r.current.effectiveFrom) : "-"}</td>
                  <td className={TD}>
                    {canConfigure ? (
                      <div className="flex flex-wrap gap-2">
                        <button type="button" className={BTN} onClick={() => setSetFor(r)}>{r.current ? "Change squad" : "Set squad"}</button>
                        {(r.current && !r.current.effectiveTo ? r.current : r.upcoming) && <button type="button" className={BTN} onClick={() => setEndFor(r)}>End mapping</button>}
                      </div>
                    ) : <span className="text-xs text-slate-500">Read only</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex items-center justify-between text-sm text-slate-600">
        <span>{total} repositories, page {page} of {pages}</span>
        <span className="flex gap-2">
          <button type="button" className={BTN} disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
          <button type="button" className={BTN} disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
        </span>
      </div>
      {setFor && <MappingDialog repo={setFor} squads={squads} today={today} write={write} onClose={() => setSetFor(null)} />}
      {endFor && (() => { const m = endFor.current && !endFor.current.effectiveTo ? endFor.current : endFor.upcoming; return m ? <EndDialog repo={endFor} mapping={m} today={today} write={write} onClose={() => setEndFor(null)} /> : null; })()}
    </section>
  );
}
