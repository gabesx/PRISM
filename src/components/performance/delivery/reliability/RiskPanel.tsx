"use client";

import { useState } from "react";
import {
  api, availableActions, BTN, BTN_PRIMARY, CARD, failureMessage, fmtDateTime, fmtValue, FINDING_ORDER, reasonValid,
  type DeliveryFinding, type EvalPayload, type Payload, type RiskView, type RuleRow,
} from "./shared";

// Delivery risks: stored records (unrestricted viewers), a live evaluation (preview for restricted viewers, never saved) and advisory recommendations.
// A risk is a prompt to investigate, not a conclusion about a cause or a person.

const FINDING_LABEL = { breached: "Breached", approaching: "Approaching the limit", ok: "Within the limit", unknown: "Unknown (not evaluated)" } as const;
const FINDING_STYLE = {
  breached: "border-red-200 bg-red-50 text-red-800", approaching: "border-sky-200 bg-sky-50 text-sky-800",
  ok: "border-slate-200 bg-slate-50 text-slate-700", unknown: "border-dashed border-slate-400 bg-slate-100 text-slate-600",
} as const;

function Facts({ facts }: { facts: Record<string, string | number | null> }) {
  const e = Object.entries(facts);
  if (e.length === 0) return null;
  return <dl className="grid gap-x-3 sm:grid-cols-[12rem_1fr]">{e.map(([k, v]) => <div key={k} className="contents"><dt className="text-slate-500">{k.replace(/([A-Z])/g, " $1").toLowerCase()}</dt><dd className="break-words text-slate-800">{v === null ? "Unknown" : String(v)}</dd></div>)}</dl>;
}

function FindingsTable({ findings, rules }: { findings: DeliveryFinding[]; rules: RuleRow[] }) {
  const [open, setOpen] = useState<string | null>(null);
  const byRule = new Map(rules.map((r) => [r.id as string, r]));
  const sorted = [...findings].sort((a, b) => FINDING_ORDER[a.status] - FINDING_ORDER[b.status] || a.scope.name.localeCompare(b.scope.name) || a.ruleId.localeCompare(b.ruleId));
  if (sorted.length === 0) return <p className="text-sm text-slate-600">The evaluation produced no findings.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[40rem] text-left text-sm">
        <caption className="sr-only">Findings of the latest evaluation, every status</caption>
        <thead className="text-xs uppercase tracking-wide text-slate-500"><tr><th scope="col" className="py-2 pr-3">Result</th><th scope="col" className="pr-3">Rule</th><th scope="col" className="pr-3">Repository</th><th scope="col">Value / limit</th></tr></thead>
        <tbody>
          {sorted.map((f) => {
            const isOpen = open === f.dedupeKey;
            const rule = byRule.get(f.ruleId);
            return (
              <tr key={f.dedupeKey} className="border-t border-slate-100 align-top">
                <td className="py-2 pr-3"><span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${FINDING_STYLE[f.status]}`}>{FINDING_LABEL[f.status]}</span></td>
                <th scope="row" className="pr-3 font-medium text-slate-900">
                  <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : f.dedupeKey)} className="text-left underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">{f.title}</button>
                  {isOpen && (
                    <div className="mt-2 space-y-2 text-xs font-normal text-slate-600">
                      <p>{f.explanation}</p><p>Period: {f.evaluationPeriod}</p>
                      <Facts facts={f.evidence.facts} />
                      {rule && <p><strong>Formula:</strong> {rule.formula}</p>}
                      {(f.status === "breached" || f.status === "approaching") && <p><strong>Suggested next step (advisory):</strong> {f.recommendation}</p>}
                    </div>
                  )}
                </th>
                <td className="pr-3">{f.scope.name}</td>
                <td className="whitespace-nowrap">{f.status === "unknown" ? "Not evaluated" : `${fmtValue(f.value, f.unit)} / ${fmtValue(f.threshold, f.unit)}`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RiskItem({ risk, rule, canManage, onChanged }: { risk: RiskView; rule?: RuleRow; canManage: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<null | "dismiss">(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  async function send(action: string, extra: Record<string, string> = {}) {
    setBusy(true); setMsg(null);
    const r = await api<{ risk: RiskView }>("/api/performance/delivery/reliability", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id: risk.id, version: risk.version, ...extra }) });
    setBusy(false);
    if (r.ok) { setForm(null); setReason(""); onChanged(); } else setMsg(failureMessage(r.status, r.message));
  }
  const acts = availableActions(risk.status);
  return (
    <li className="border-b border-slate-100 p-3 last:border-0">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="font-medium text-slate-900 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">{rule?.title ?? risk.ruleId}</button>
        <span className="rounded-full border border-slate-300 px-2 py-0.5 text-xs">{risk.status}</span>
        <span className="text-xs text-slate-500">{risk.scope.name} · severity {risk.severity} · value {fmtValue(risk.value, risk.unit)} against limit {fmtValue(risk.threshold, risk.unit)} · seen {risk.occurrences}x · last {fmtDateTime(risk.lastSeenAt)}</span>
      </div>
      {open && (
        <div className="mt-2 space-y-2 text-xs text-slate-600">
          <p>{risk.explanation}</p><p>Period: {risk.evaluationPeriod}</p>
          <Facts facts={risk.evidence.facts} />
          <p><strong>Suggested next step (advisory):</strong> {risk.recommendation}</p>
          {risk.dismissedReason && <p>Dismissed because: {risk.dismissedReason}</p>}
          {canManage && (
            <div className="space-y-2">
              <div className="flex flex-wrap gap-2">
                {acts.includes("acknowledge") && <button type="button" disabled={busy} onClick={() => void send("acknowledge")} className={BTN}>Acknowledge</button>}
                {acts.includes("dismiss") && <button type="button" disabled={busy} onClick={() => setForm("dismiss")} className={BTN}>Dismiss…</button>}
                {acts.includes("resolve") && <button type="button" disabled={busy} onClick={() => void send("resolve")} className={BTN}>Resolve</button>}
                {acts.includes("reopen") && <button type="button" disabled={busy} onClick={() => void send("reopen")} className={BTN}>Reopen</button>}
              </div>
              {form === "dismiss" && (
                <form onSubmit={(e) => { e.preventDefault(); void send("dismiss", { reason: reason.trim() }); }} className="space-y-2 rounded-lg border border-slate-200 bg-white p-3">
                  <label className="block text-xs text-slate-600">Reason for dismissing (required, 10 to 500 characters)
                    <textarea required minLength={10} maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500" />
                  </label>
                  <div className="flex gap-2"><button type="submit" disabled={busy || !reasonValid(reason)} className={BTN_PRIMARY}>Dismiss risk</button><button type="button" onClick={() => setForm(null)} className={BTN}>Cancel</button></div>
                </form>
              )}
              <p role="alert" className="text-red-700">{msg}</p>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

export default function RiskPanel({ data, reload }: { data: Payload; reload: () => void }) {
  const [ev, setEv] = useState<{ s: "idle" | "running" | "error" | "ok"; data?: EvalPayload; saved?: boolean; message?: string }>({ s: "idle" });
  const enabled = data.rules.filter((r) => r.config.enabled).length;
  const canManage = data.capabilities.manage;
  const byRule = new Map(data.rules.map((r) => [r.id as string, r]));
  async function evaluate(persist: boolean) {
    setEv({ s: "running" });
    const r = await api<EvalPayload>("/api/performance/delivery/reliability/evaluate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ persist }) });
    if (r.ok) { setEv({ s: "ok", data: r.data, saved: persist }); if (persist) reload(); } else setEv({ s: "error", message: r.message });
  }
  const bottlenecks = data.restricted ? ev.data?.bottlenecks ?? [] : data.bottlenecks;
  return (
    <section className={`${CARD} space-y-4`} aria-labelledby="risk-h">
      <div>
        <h2 id="risk-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Delivery risks</h2>
        <p className="mt-1 text-sm text-slate-600">Rules compare measured figures with a limit. A risk is a prompt to investigate, not a conclusion about a cause or a person.</p>
        {enabled === 0 && <p role="status" className="mt-2 rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-sm font-medium text-slate-800">No delivery rules are switched on. Nothing is being evaluated.</p>}
      </div>
      {data.restricted && <p role="status" className="text-sm text-slate-700">{data.note ?? "Stored risks are not shown to you. Run a live preview to see risks for the repositories you can see."}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" disabled={ev.s === "running"} onClick={() => void evaluate(canManage)} className={BTN_PRIMARY}>{ev.s === "running" ? "Evaluating…" : canManage ? "Evaluate now" : "Run live preview"}</button>
        {canManage && <button type="button" disabled={ev.s === "running"} onClick={() => void evaluate(false)} className={BTN}>Preview without saving</button>}
      </div>
      <div aria-live="polite">
        {ev.s === "error" && <p role="alert" className="text-sm text-red-700">{ev.message}</p>}
        {ev.s === "ok" && ev.data?.persisted && <p className="text-sm text-slate-700">Saved: {ev.data.persisted.raised} raised, {ev.data.persisted.updated} updated, {ev.data.persisted.resolved} resolved, {ev.data.persisted.unchanged} unchanged.</p>}
      </div>
      {ev.s === "ok" && ev.data && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-slate-900">{ev.saved ? "Latest evaluation (saved)" : "Preview (not saved)"}</h3>
          {!ev.saved && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">This is a preview. Nothing was saved and no stored risk was changed.{ev.data.restricted ? " It covers only the repositories you can see." : ""}</p>}
          <FindingsTable findings={ev.data.findings} rules={data.rules} />
        </div>
      )}
      <div>
        <h3 className="text-sm font-semibold text-slate-900">Bottleneck distribution by rule and repository</h3>
        {bottlenecks.length === 0 ? <p className="text-sm text-slate-600">{data.restricted && ev.s !== "ok" ? "Run a live preview to see the distribution for your repositories." : "No breached or approaching rules. This is not an all-clear for rules that are off or Unknown."}</p> : (
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[28rem] text-left text-sm">
              <caption className="sr-only">Number of breached and approaching findings per rule and repository</caption>
              <thead className="text-xs uppercase tracking-wide text-slate-500"><tr><th scope="col" className="py-1 pr-3">Rule</th><th scope="col" className="pr-3">Repository</th><th scope="col" className="px-2 text-right">Breached</th><th scope="col" className="px-2 text-right">Approaching</th></tr></thead>
              <tbody>{bottlenecks.map((b) => <tr key={`${b.ruleId}|${b.repository}`} className="border-t border-slate-100"><th scope="row" className="py-1 pr-3 font-medium text-slate-900">{byRule.get(b.ruleId)?.title ?? b.ruleId}</th><td className="pr-3">{b.repository}</td><td className="px-2 text-right tabular-nums">{b.breached}</td><td className="px-2 text-right tabular-nums">{b.approaching}</td></tr>)}</tbody>
            </table>
          </div>
        )}
      </div>
      {!data.restricted && (
        data.risks.length === 0 ? <p role="status" className="text-sm text-slate-600">{enabled === 0 ? "Nothing has been evaluated: no delivery rules are switched on." : "No stored delivery risks. If nothing has been evaluated yet, run an evaluation; this is not an all-clear."}</p> : (
          <ul aria-label="Stored delivery risks" className="rounded-xl border border-slate-200 bg-white">{data.risks.map((r) => <RiskItem key={r.id} risk={r} rule={byRule.get(r.ruleId)} canManage={canManage} onChanged={reload} />)}</ul>
        )
      )}
    </section>
  );
}
