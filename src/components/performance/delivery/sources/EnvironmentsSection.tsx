"use client";

import { useState } from "react";
import { BTN, BTN_PRIMARY, CARD, INPUT, api, classOf, classifyName, envChanged, validateEnvName, type EnvConfig, type EnvTarget, type SeenEnv } from "./shared";

function Chips({ title, names, tone, onRemove, disabled }: { title: string; names: string[]; tone: string; onRemove: (n: string) => void; disabled: boolean }) {
  return (
    <div>
      <h3 className="text-sm font-medium text-slate-700">{title}</h3>
      {names.length === 0 ? <p className="text-xs text-slate-500">None listed.</p> : (
        <ul className="mt-1 flex flex-wrap gap-2">
          {names.map((n) => (
            <li key={n} className={`flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs ${tone}`}>
              {n}
              {!disabled && <button type="button" className="rounded px-1 hover:bg-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500" aria-label={`Remove ${n}`} onClick={() => onRemove(n)}>×</button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function EnvironmentsSection({ saved, seen, truncated, canConfigure, onSaved }: { saved: EnvConfig; seen: SeenEnv[]; truncated: boolean; canConfigure: boolean; onSaved: () => void }) {
  const [draft, setDraft] = useState<EnvConfig>(saved);
  const [name, setName] = useState("");
  const [target, setTarget] = useState<"production" | "nonProduction">("production");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const nameProblem = name ? validateEnvName(draft, name) : null;
  const dirty = envChanged(saved, draft);
  async function save() {
    setBusy(true); setMsg(null);
    const r = await api<unknown>("/api/performance/delivery/sources/environments", { method: "PUT", body: draft });
    setBusy(false);
    if (r.ok) { setMsg({ ok: true, text: "Saved." }); onSaved(); } else setMsg({ ok: false, text: r.message });
  }
  const set = (n: string, to: EnvTarget) => setDraft((d) => classifyName(d, n, to));
  return (
    <section className={`${CARD} space-y-3`} aria-labelledby="env-h">
      <h2 id="env-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Production environments</h2>
      <p className="text-sm text-slate-600">Only environments listed as production count as production. Anything not classified is Unknown and excluded from delivery metrics, and the exclusion is reported. Nothing is classified automatically.</p>
      <Chips title="Production" names={draft.production} tone="border-emerald-200 bg-emerald-50 text-emerald-800" onRemove={(n) => set(n, "unknown")} disabled={!canConfigure} />
      <Chips title="Non-production" names={draft.nonProduction} tone="border-slate-300 bg-slate-100 text-slate-700" onRemove={(n) => set(n, "unknown")} disabled={!canConfigure} />
      {canConfigure && (
        <form className="flex flex-wrap items-end gap-3" noValidate onSubmit={(e) => { e.preventDefault(); if (name && !nameProblem) { set(name, target); setName(""); } }}>
          <label className="text-xs text-slate-600">Environment name
            <input className={`${INPUT} mt-0.5 w-56`} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} aria-invalid={!!nameProblem} aria-describedby="env-name-err" />
          </label>
          <label className="text-xs text-slate-600">Classify as
            <select className={`${INPUT} mt-0.5 w-44`} value={target} onChange={(e) => setTarget(e.target.value === "nonProduction" ? "nonProduction" : "production")}>
              <option value="production">Production</option>
              <option value="nonProduction">Non-production</option>
            </select>
          </label>
          <button type="submit" className={BTN} disabled={!name || !!nameProblem}>Add name</button>
          <span id="env-name-err" role="status" className="text-xs text-red-700">{nameProblem}</span>
        </form>
      )}
      <div>
        <h3 className="text-sm font-medium text-slate-700">Environment names seen in deployments</h3>
        {seen.length === 0 ? <p className="text-xs text-slate-500">No deployments have been ingested yet, so there are no names to classify.</p> : (
          <div className="relative overflow-x-auto">
            <table className="mt-1 min-w-full divide-y divide-slate-200 text-sm">
              <caption className="sr-only">Environment names seen in deployments and their classification</caption>
              <thead><tr><th scope="col" className="px-3 py-1 text-left text-xs text-slate-500">Name</th><th scope="col" className="px-3 py-1 text-left text-xs text-slate-500">Deployments</th><th scope="col" className="px-3 py-1 text-left text-xs text-slate-500">Classification</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {seen.map((s) => {
                  const cls = classOf(draft, s.name);
                  return (
                    <tr key={s.name}>
                      <td className="px-3 py-1 font-mono text-xs">{s.name}</td>
                      <td className="px-3 py-1">{s.deployments}</td>
                      <td className="px-3 py-1">
                        {canConfigure ? (
                          <select aria-label={`Classification of ${s.name}`} className={`${INPUT} w-44`} value={cls === "non_production" ? "nonProduction" : cls} onChange={(e) => set(s.name, e.target.value as EnvTarget)}>
                            <option value="unknown">Unknown (excluded)</option>
                            <option value="production">Production</option>
                            <option value="nonProduction">Non-production</option>
                          </select>
                        ) : cls === "production" ? "Production" : cls === "non_production" ? "Non-production" : "Unknown (excluded)"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {truncated && <p className="text-xs text-slate-500">Only the most common names are listed.</p>}
      </div>
      {canConfigure && (
        <div className="flex items-center gap-3">
          <button type="button" className={BTN_PRIMARY} disabled={busy || !dirty} onClick={() => void save()}>{busy ? "Saving…" : "Save environments"}</button>
          {dirty && <button type="button" className={BTN} onClick={() => setDraft(saved)}>Discard changes</button>}
          <span role="status" aria-live="polite" className={`text-xs ${msg && !msg.ok ? "text-red-700" : "text-slate-600"}`}>{msg?.text}</span>
        </div>
      )}
    </section>
  );
}
