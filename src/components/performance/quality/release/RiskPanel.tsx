"use client";

import { useState } from "react";
import {
  api, availableActions, BTN, BTN_PRIMARY, CARD, failureMessage, fmtDateTime, fmtValue, FINDING_LABEL, FINDING_ORDER, FINDING_STYLE, reasonValid,
  type EvalPayload, type QualityFinding, type RiskView, type RuleRow, type Selected,
} from "./shared";

// Quality risks of the selected release: stored records (unrestricted viewers), a live evaluation (preview for restricted viewers, never saved) and
// advisory recommendations. A risk is a prompt to investigate, not a conclusion about a cause or a person.

type HistoryEvent = { at: string; kind: string; by: string | null; fromStatus: string | null; toStatus: string | null; note: string | null };

function Facts({ facts }: { facts: Record<string, string | number | null> }) {
  const e = Object.entries(facts).filter(([k]) => k !== "releaseId");
  if (e.length === 0) return null;
  return <dl className="grid gap-x-3 sm:grid-cols-[12rem_1fr]">{e.map(([k, v]) => <div key={k} className="contents"><dt className="text-slate-500">{k.replace(/([A-Z])/g, " $1").toLowerCase()}</dt><dd className="break-words text-slate-800">{v === null ? "Unknown" : String(v)}</dd></div>)}</dl>;
}

function HistoryDrawer({ id, onClose }: { id: number; onClose: () => void }) {
  const [state, setState] = useState<{ s: "idle" | "loading" | "ok" | "error"; events: HistoryEvent[]; message?: string }>({ s: "idle", events: [] });
  const load = async () => {
    setState({ s: "loading", events: [] });
    const r = await api<{ history: HistoryEvent[] }>(`/api/performance/quality/release/history?id=${id}`);
    setState(r.ok ? { s: "ok", events: r.data.history } : { s: "error", events: [], message: r.message });
  };
  return (
    <aside aria-label="Risk history" className="mt-2 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
      <div className="flex items-center justify-between"><h4 className="font-semibold text-slate-900">History</h4><button type="button" onClick={onClose} className={BTN}>Close</button></div>
      {state.s === "idle" && <button type="button" onClick={() => void load()} className={BTN}>Load history</button>}
      {state.s === "loading" && <p role="status">Loading history…</p>}
      {state.s === "error" && <p role="alert" className="text-red-700">{state.message}</p>}
      {state.s === "ok" && (state.events.length === 0 ? <p>No events.</p> : <ol className="space-y-1">{state.events.map((e, i) => <li key={i}>{fmtDateTime(e.at)}: {e.kind}{e.fromStatus || e.toStatus ? ` (${e.fromStatus ?? "none"} to ${e.toStatus ?? "none"})` : ""} by {e.by ?? "Evaluation"}{e.note ? ` - ${e.note}` : ""}</li>)}</ol>)}
    </aside>
  );
}

function RiskItem({ risk, rule, canManage, canHistory, onChanged }: { risk: RiskView; rule?: RuleRow; canManage: boolean; canHistory: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<null | "dismiss">(null);
  const [history, setHistory] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  async function send(action: string, extra: Record<string, string> = {}) {
    setBusy(true); setMsg(null);
    const r = await api<{ risk: RiskView }>("/api/performance/quality/release", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id: risk.id, version: risk.version, ...extra }) });
    setBusy(false);
    if (r.ok) { setForm(null); setReason(""); onChanged(); } else setMsg(failureMessage(r.status, r.message));
  }
  const acts = availableActions(risk.status);
  return (
    <li className="border-b border-slate-100 p-3 last:border-0">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="font-medium text-slate-900 underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">{rule?.title ?? risk.ruleId}</button>
        <span className="rounded-full border border-slate-300 px-2 py-0.5 text-xs">{risk.status}</span>
        <span className="text-xs text-slate-500">severity {risk.severity} · value {fmtValue(risk.value, risk.unit)} against limit {fmtValue(risk.threshold, risk.unit)} · seen {risk.occurrences}x · last {fmtDateTime(risk.lastSeenAt)}</span>
      </div>
      {open && (
        <div className="mt-2 space-y-2 text-xs text-slate-600">
          <p>{risk.explanation}</p><p>Period: {risk.evaluationPeriod}</p>
          <Facts facts={risk.evidence.facts} />
          {risk.evidence.issueKeys.length > 0 && <p>Issues: {risk.evidence.issueKeys.join(", ")}</p>}
          <p><strong>Suggested next step (advisory):</strong> {risk.recommendation}</p>
          {risk.dismissedReason && <p>Dismissed because: {risk.dismissedReason}</p>}
          <div className="flex flex-wrap gap-2">
            {canManage && acts.includes("acknowledge") && <button type="button" disabled={busy} onClick={() => void send("acknowledge")} className={BTN}>Acknowledge</button>}
            {canManage && acts.includes("dismiss") && <button type="button" disabled={busy} onClick={() => setForm("dismiss")} className={BTN}>Dismiss…</button>}
            {canManage && acts.includes("resolve") && <button type="button" disabled={busy} onClick={() => void send("resolve")} className={BTN}>Resolve</button>}
            {canManage && acts.includes("reopen") && <button type="button" disabled={busy} onClick={() => void send("reopen")} className={BTN}>Reopen</button>}
            {canHistory && <button type="button" aria-expanded={history} onClick={() => setHistory(!history)} className={BTN}>History</button>}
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
          {history && <HistoryDrawer id={risk.id} onClose={() => setHistory(false)} />}
        </div>
      )}
    </li>
  );
}

function FindingsTable({ findings, rules, releaseId }: { findings: QualityFinding[]; rules: RuleRow[]; releaseId: number }) {
  const byRule = new Map(rules.map((r) => [r.id as string, r]));
  const mine = findings.filter((f) => f.dedupeKey.endsWith(`|release|${releaseId}`));
  const sorted = [...mine].sort((a, b) => FINDING_ORDER[a.status] - FINDING_ORDER[b.status] || a.ruleId.localeCompare(b.ruleId));
  if (sorted.length === 0) return <p className="text-sm text-slate-600">The evaluation produced no findings for this release (no rule is switched on, or the release was outside the evaluated set).</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[36rem] text-left text-sm">
        <caption className="sr-only">Findings of the latest evaluation for this release, every status</caption>
        <thead className="text-xs uppercase tracking-wide text-slate-500"><tr><th scope="col" className="py-2 pr-3">Result</th><th scope="col" className="pr-3">Rule</th><th scope="col">Value / limit</th></tr></thead>
        <tbody>
          {sorted.map((f) => (
            <tr key={f.dedupeKey} className="border-t border-slate-100 align-top">
              <td className="py-2 pr-3"><span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${FINDING_STYLE[f.status]}`}>{FINDING_LABEL[f.status]}</span></td>
              <th scope="row" className="pr-3 text-left font-medium text-slate-900">{f.title}<p className="mt-1 text-xs font-normal text-slate-600">{f.explanation}</p>{(f.status === "breached" || f.status === "approaching") && <p className="mt-1 text-xs font-normal text-slate-600"><strong>Suggested next step (advisory):</strong> {byRule.get(f.ruleId)?.recommendation ?? f.recommendation}</p>}</th>
              <td className="whitespace-nowrap">{f.status === "unknown" ? "Not evaluated" : `${fmtValue(f.value, f.unit)} / ${fmtValue(f.threshold, f.unit)}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function RiskPanel({ data, restricted, canManage, canHistory, reload }: { data: Selected; restricted: boolean; canManage: boolean; canHistory: boolean; reload: () => void }) {
  const [ev, setEv] = useState<{ s: "idle" | "running" | "error" | "ok"; data?: EvalPayload; saved?: boolean; message?: string }>({ s: "idle" });
  const rules = data.rules as RuleRow[];
  const enabled = rules.filter((r) => r.config.enabled).length;
  const byRule = new Map(rules.map((r) => [r.id as string, r]));
  async function evaluate(persist: boolean) {
    setEv({ s: "running" });
    const r = await api<EvalPayload>("/api/performance/quality/release/evaluate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ persist }) });
    if (r.ok) { setEv({ s: "ok", data: r.data, saved: persist }); if (persist) reload(); } else setEv({ s: "error", message: r.message });
  }
  return (
    <section className={`${CARD} space-y-4`} aria-labelledby="qrisk-h">
      <div>
        <h2 id="qrisk-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Quality risks</h2>
        <p className="mt-1 text-sm text-slate-600">Rules compare measured figures with a limit. A risk is a prompt to investigate, not a conclusion about a cause or a person. No notification is sent.</p>
        {enabled === 0 && <p role="status" className="mt-2 rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-sm font-medium text-slate-800">No quality rules are switched on. Nothing is being evaluated.</p>}
      </div>
      {restricted && <p role="status" className="text-sm text-slate-700">Stored risks are not shown to you. Run a live preview to see risks computed from what you can see; a preview is never saved.</p>}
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
          {!ev.saved && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">This is a preview. Nothing was saved and no stored risk was changed.{ev.data.restricted ? " It covers only what you can see." : ""}</p>}
          {ev.data.truncated && <p role="note" className="text-sm text-amber-900">More than 50 releases qualified; only the 50 most recent were evaluated.</p>}
          <FindingsTable findings={ev.data.findings} rules={rules} releaseId={data.version.versionId} />
        </div>
      )}
      {!restricted && (
        data.risks.length === 0 ? <p role="status" className="text-sm text-slate-600">{enabled === 0 ? "Nothing has been evaluated: no quality rules are switched on." : "No stored quality risks for this release. If nothing has been evaluated yet, run an evaluation; this is not an all-clear."}</p> : (
          <ul aria-label="Stored quality risks" className="rounded-xl border border-slate-200 bg-white">{data.risks.map((r) => <RiskItem key={r.id} risk={r} rule={byRule.get(r.ruleId)} canManage={canManage} canHistory={canHistory} onChanged={reload} />)}</ul>
        )
      )}
    </section>
  );
}
