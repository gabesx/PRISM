"use client";

import Link from "next/link";
import { useState } from "react";
import { JiraKey } from "@/components/performance/report/JiraKey";
import { api, availableActions, BTN, BTN_PRIMARY, fmtDateTime, fmtFresh, failureMessage, fmtNum, reasonValid, SEV_LABEL, SEV_STYLE, STATUS_LABEL, STATUS_STYLE, unitLabel, type HistoryEvent, type RiskView, type RuleRow } from "./shared";

const Row = ({ k, v }: { k: string; v: string }) => (
  <div className="flex justify-between gap-3 border-b border-slate-100 py-1">
    <dt className="text-slate-500">{k}</dt>
    <dd className="break-words text-right font-medium text-slate-900">{v}</dd>
  </div>
);

type Action = "acknowledge" | "dismiss" | "resolve" | "reopen";
const HISTORY_KIND: Record<string, string> = { raised: "Raised", severity_changed: "Severity changed", acknowledged: "Acknowledged", dismissed: "Dismissed", resolved: "Resolved", reopened: "Reopened" };

function Actions({ risk, onChanged }: { risk: RiskView; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState<null | "dismiss" | "acknowledge">(null);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");

  async function send(action: Action, extra: Record<string, string> = {}) {
    setBusy(true);
    setMsg(null);
    const r = await api<{ risk: RiskView }>("/api/performance/risks", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, id: risk.id, version: risk.version, ...extra }) });
    setBusy(false);
    if (r.ok) {
      setForm(null);
      setReason("");
      setNote("");
      onChanged();
    } else setMsg(failureMessage(r.status, r.message));
  }
  const close = () => {
    const f = form;
    setForm(null);
    if (f) document.getElementById(`risk-${risk.id}-${f}-btn`)?.focus();
  };
  const open = (f: "dismiss" | "acknowledge") => () => setForm(f);
  const reasonOk = reasonValid(reason);
  const acts = availableActions(risk.status);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {acts.includes("acknowledge") && <button id={`risk-${risk.id}-acknowledge-btn`} type="button" disabled={busy} onClick={open("acknowledge")} className={BTN}>Acknowledge</button>}
        {acts.includes("dismiss") && <button id={`risk-${risk.id}-dismiss-btn`} type="button" disabled={busy} onClick={open("dismiss")} className={BTN}>Dismiss…</button>}
        {acts.includes("resolve") && <button type="button" disabled={busy} onClick={() => void send("resolve")} className={BTN}>Resolve</button>}
        {acts.includes("reopen") && <button type="button" disabled={busy} onClick={() => void send("reopen")} className={BTN}>Reopen</button>}
      </div>
      {form && (
        <form
          role="group"
          aria-label={form === "dismiss" ? "Dismiss this risk" : "Acknowledge this risk"}
          onKeyDown={(e) => e.key === "Escape" && close()}
          onSubmit={(e) => {
            e.preventDefault();
            if (form === "dismiss") void send("dismiss", { reason: reason.trim() });
            else void send("acknowledge", note.trim() ? { note: note.trim() } : {});
          }}
          className="space-y-2 rounded-lg border border-slate-200 bg-white p-3"
        >
          {form === "dismiss" ? (
            <label className="block text-xs text-slate-600">
              Reason for dismissing (required, 10 to 500 characters)
              <textarea autoFocus required minLength={10} maxLength={500} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500" />
              <span className="block text-right tabular-nums">{reason.trim().length} / 500</span>
            </label>
          ) : (
            <label className="block text-xs text-slate-600">
              Note (optional)
              <textarea autoFocus maxLength={500} rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 p-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500" />
            </label>
          )}
          <div className="flex gap-2">
            <button type="submit" disabled={busy || (form === "dismiss" && !reasonOk)} className={BTN_PRIMARY}>{form === "dismiss" ? "Dismiss risk" : "Acknowledge"}</button>
            <button type="button" onClick={close} className={BTN}>Cancel</button>
          </div>
        </form>
      )}
      <p role="alert" aria-live="assertive" className="text-xs text-red-700">{msg}</p>
    </div>
  );
}

function History({ id }: { id: number }) {
  const [state, setState] = useState<{ s: "idle" | "loading" | "error" | "ok"; events: HistoryEvent[]; msg?: string }>({ s: "idle", events: [] });
  async function load() {
    setState({ s: "loading", events: [] });
    const r = await api<{ events: HistoryEvent[] }>(`/api/performance/risks/history?id=${id}`);
    setState(r.ok ? { s: "ok", events: r.data.events } : { s: "error", events: [], msg: r.message });
  }
  return (
    <div>
      <button type="button" onClick={() => void load()} disabled={state.s === "loading"} className={BTN}>{state.s === "idle" ? "Show history" : "Reload history"}</button>
      <div aria-live="polite" className="mt-2">
        {state.s === "loading" && <p className="text-xs text-slate-500">Loading history…</p>}
        {state.s === "error" && <p role="alert" className="text-xs text-red-700">{state.msg}</p>}
        {state.s === "ok" && (state.events.length === 0 ? <p className="text-xs text-slate-500">No history recorded.</p> : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-xs">
              <caption className="sr-only">History of this risk</caption>
              <thead className="text-slate-500"><tr><th scope="col" className="py-1 pr-3">When</th><th scope="col" className="pr-3">Who</th><th scope="col" className="pr-3">Action</th><th scope="col">Note</th></tr></thead>
              <tbody>
                {state.events.map((e, i) => (
                  <tr key={i} className="border-t border-slate-100 align-top">
                    <td className="py-1 pr-3 whitespace-nowrap">{fmtDateTime(e.at)}</td>
                    <td className="pr-3">{e.by ?? "Evaluation"}</td>
                    <td className="pr-3">{HISTORY_KIND[e.kind] ?? e.kind}{e.fromStatus && e.toStatus ? ` (${e.fromStatus} to ${e.toStatus})` : ""}</td>
                    <td className="break-words">{e.note ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </div>
  );
}

export function EvidenceBlock({ evidence, jiraBaseUrl }: { evidence: { issueKeys: string[]; facts: Record<string, string | number | null> }; jiraBaseUrl: string | null }) {
  const facts = Object.entries(evidence.facts);
  return (
    <div className="space-y-1">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Supporting evidence</h4>
      {facts.length === 0 && evidence.issueKeys.length === 0 && <p className="text-xs text-slate-500">None recorded.</p>}
      {facts.length > 0 && <dl>{facts.map(([k, v]) => <Row key={k} k={k.replace(/_/g, " ")} v={v === null ? "—" : String(v)} />)}</dl>}
      {evidence.issueKeys.length > 0 && (
        <p className="text-xs text-slate-600">
          Issues (up to 10 shown):{" "}
          {evidence.issueKeys.map((k, i) => (
            <span key={k}>{i > 0 && ", "}<JiraKey base={jiraBaseUrl} issueKey={k} /></span>
          ))}
        </p>
      )}
    </div>
  );
}

export function RuleFacts({ rule }: { rule: RuleRow | undefined }) {
  if (!rule) return null;
  return (
    <dl className="space-y-1 text-xs text-slate-600">
      <div><dt className="inline font-medium text-slate-500">Formula: </dt><dd className="inline">{rule.formula}</dd></div>
      <div><dt className="inline font-medium text-slate-500">Interpretation: </dt><dd className="inline">{rule.interpretation}</dd></div>
      <div><dt className="inline font-medium text-slate-500">Limitation: </dt><dd className="inline">{rule.limitation}</dd></div>
    </dl>
  );
}

export default function RiskRow({ risk, rule, canManage, jiraBaseUrl, onChanged }: { risk: RiskView; rule: RuleRow | undefined; canManage: boolean; jiraBaseUrl: string | null; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  const title = rule?.title ?? risk.ruleId;
  return (
    <li className="border-b border-slate-100 last:border-b-0">
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">
        <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${SEV_STYLE[risk.severity] ?? SEV_STYLE.unknown}`}>{SEV_LABEL[risk.severity] ?? risk.severity}</span>
        <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_STYLE[risk.status]}`}>{STATUS_LABEL[risk.status]}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-slate-900">{title} <span className="font-normal text-slate-500">· {risk.scope.name}</span></span>
          <span className="block text-xs text-slate-500">
            Value {fmtNum(risk.value, risk.unit)} against limit {fmtNum(risk.threshold, risk.unit)} · {risk.evaluationPeriod} · {fmtFresh(risk.dataFreshness)} · seen {risk.occurrences} time{risk.occurrences === 1 ? "" : "s"}, last {fmtDateTime(risk.lastSeenAt)}
          </span>
        </span>
        <span aria-hidden className="text-slate-400">{open ? "▴" : "▾"}</span>
      </button>
      {open && (
        <div className="space-y-3 border-t border-slate-100 bg-slate-50/60 px-4 py-3 text-sm">
          <p className="text-slate-700">{risk.explanation}</p>
          <dl className="grid gap-x-6 sm:grid-cols-2">
            <Row k="Measured" v={`${fmtNum(risk.value, risk.unit)} (${unitLabel(risk.unit)})`} />
            <Row k="Limit" v={fmtNum(risk.threshold, risk.unit)} />
            <Row k="Period" v={risk.evaluationPeriod} />
            <Row k="First seen" v={fmtDateTime(risk.firstSeenAt)} />
            {risk.resolvedAt && <Row k="Resolved" v={fmtDateTime(risk.resolvedAt)} />}
          </dl>
          {risk.dismissedReason && <p className="rounded-md bg-white p-2 text-xs text-slate-700"><strong>Dismissal reason:</strong> {risk.dismissedReason}</p>}
          <EvidenceBlock evidence={risk.evidence} jiraBaseUrl={jiraBaseUrl} />
          <RuleFacts rule={rule} />
          <p className="rounded-md border border-slate-200 bg-white p-2 text-xs text-slate-700"><strong>Suggested next step (advisory):</strong> {risk.recommendation}</p>
          <Link href={`/performance/workload?tab=distribution&squad=${encodeURIComponent(risk.scope.name)}`} className="inline-block text-sm font-medium text-blue-700 hover:underline">Open the squad&apos;s issues →</Link>
          {canManage && <Actions risk={risk} onChanged={onChanged} />}
          <History id={risk.id} />
          <p className="text-xs text-slate-500">A risk is a prompt to investigate, not a conclusion about a cause or a person.</p>
        </div>
      )}
    </li>
  );
}
