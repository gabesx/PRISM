"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import RiskRow, { EvidenceBlock, RuleFacts } from "./risks/RiskRow";
import RulesPanel from "./risks/RulesPanel";
import {
  api, BTN, BTN_PRIMARY, CARD, FINDING_LABEL, FINDING_STYLE, fmtDateTime, fmtFresh, fmtNum, SELECT, SEV_LABEL, SEV_STYLE, STATUS_LABEL,
  type EvalPayload, type ListPayload, type RiskFinding, type RuleRow,
} from "./risks/shared";

type Load = { status: "loading" } | { status: "off" } | { status: "error"; message: string } | { status: "ok"; data: ListPayload };
const SEVERITIES = ["critical", "warning", "informational"] as const;
const STATUSES = ["open", "acknowledged", "dismissed", "resolved"] as const;

function FindingsTable({ findings, rules, jiraBaseUrl }: { findings: RiskFinding[]; rules: RuleRow[]; jiraBaseUrl: string | null }) {
  const byRule = new Map(rules.map((r) => [r.id, r]));
  const [openKey, setOpenKey] = useState<string | null>(null);
  const order = { breached: 0, approaching: 1, unknown: 2, ok: 3 } as const;
  const sorted = [...findings].sort((a, b) => order[a.status] - order[b.status] || a.scope.name.localeCompare(b.scope.name));
  if (sorted.length === 0) return <p className="text-sm text-slate-600">The evaluation produced no findings.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[40rem] text-left text-sm">
        <caption className="sr-only">Findings of the latest evaluation, every status</caption>
        <thead className="text-xs uppercase tracking-wide text-slate-500">
          <tr><th scope="col" className="py-2 pr-3">Result</th><th scope="col" className="pr-3">Rule</th><th scope="col" className="pr-3">Squad</th><th scope="col" className="pr-3">Value / limit</th><th scope="col">Data</th></tr>
        </thead>
        <tbody>
          {sorted.map((f) => {
            const open = openKey === f.dedupeKey;
            return (
              <tr key={f.dedupeKey} className="border-t border-slate-100 align-top">
                <td className="py-2 pr-3"><span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${FINDING_STYLE[f.status]}`}>{FINDING_LABEL[f.status]}</span>{f.status === "breached" && <span className="ml-1 text-xs text-slate-500">{SEV_LABEL[f.severity]}</span>}</td>
                <th scope="row" className="pr-3 font-medium text-slate-900">
                  <button type="button" aria-expanded={open} onClick={() => setOpenKey(open ? null : f.dedupeKey)} className="text-left underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500">{f.title}</button>
                  {open && (
                    <div className="mt-2 space-y-2 text-xs font-normal text-slate-600">
                      <p>{f.explanation}</p>
                      <p>{f.evaluationPeriod}</p>
                      <EvidenceBlock evidence={f.evidence} jiraBaseUrl={jiraBaseUrl} />
                      <RuleFacts rule={byRule.get(f.ruleId)} />
                      {f.status !== "unknown" && f.status !== "ok" && <p><strong>Suggested next step (advisory):</strong> {f.recommendation}</p>}
                    </div>
                  )}
                </th>
                <td className="pr-3">{f.scope.name}</td>
                <td className="pr-3 whitespace-nowrap">{f.status === "unknown" ? "Not evaluated" : `${fmtNum(f.value, f.unit)} / ${fmtNum(f.threshold, f.unit)}`}</td>
                <td className="text-xs text-slate-500">{fmtFresh(f.dataFreshness)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function RisksView({ jiraBaseUrl = null }: { jiraBaseUrl?: string | null }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const severity = params.get("severity") ?? "";
  const status = params.get("status") ?? "";
  const squad = params.get("squad") ?? "";
  const resolved = params.get("resolved") === "1";
  const qs = params.toString();

  const [load, setLoad] = useState<Load>({ status: "loading" });
  const [evalState, setEvalState] = useState<{ s: "idle" | "running" | "error" | "ok"; data?: EvalPayload; at?: string; saved?: boolean; message?: string }>({ s: "idle" });
  const seq = useRef(0);

  const setFilter = (key: string, value: string) => {
    const p = new URLSearchParams(params.toString());
    if (value) p.set(key, value);
    else p.delete(key);
    router.replace(p.toString() ? `${pathname}?${p.toString()}` : pathname, { scroll: false });
  };

  const run = useCallback(async () => {
    const mine = ++seq.current;
    setLoad({ status: "loading" });
    const sp = new URLSearchParams(qs);
    if (sp.get("status") === "resolved") sp.set("resolved", "1");
    const r = await api<ListPayload>(`/api/performance/risks${sp.toString() ? `?${sp.toString()}` : ""}`);
    if (mine !== seq.current) return;
    if (r.ok) setLoad({ status: "ok", data: r.data });
    else if (r.status === 404 && /switched off/i.test(r.message)) setLoad({ status: "off" });
    else setLoad({ status: "error", message: r.message });
  }, [qs]);
  useEffect(() => {
    const t = setTimeout(() => void run(), 0);
    return () => clearTimeout(t);
  }, [run]);

  const data = load.status === "ok" ? load.data : null;
  const canManage = !!data?.capabilities.manage && !data.restricted;
  const rules = useMemo(() => data?.rules ?? [], [data]);
  const ruleById = useMemo(() => new Map(rules.map((r) => [r.id as string, r])), [rules]);
  const enabledRules = evalState.data?.enabledRules ?? rules.filter((r) => r.config.enabled).length;
  const evaluated = evalState.s === "ok" && !!evalState.data;

  async function evaluate(persist: boolean) {
    setEvalState({ s: "running" });
    const r = await api<EvalPayload>("/api/performance/risks/evaluate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ persist }) });
    if (r.ok) {
      setEvalState({ s: "ok", data: r.data, at: new Date().toISOString(), saved: persist });
      if (persist) void run();
    } else setEvalState({ s: "error", message: r.message });
  }

  const squads = useMemo(() => [...new Set((data?.distribution ?? []).map((d) => d.squad).concat(data?.risks.map((r) => r.scope.name) ?? []))].sort(), [data]);
  const distRows = useMemo(() => {
    const m = new Map<string, Record<string, number>>();
    for (const d of data?.distribution ?? []) {
      const row = m.get(d.squad) ?? {};
      row[d.severity] = (row[d.severity] ?? 0) + d.count;
      m.set(d.squad, row);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [data]);

  const risks = data?.risks ?? [];
  const sevCount = (s: string) => risks.filter((r) => r.severity === s).length;
  const statCount = (s: string) => risks.filter((r) => r.status === s).length;
  const unknownCount = evalState.data ? evalState.data.findings.filter((f) => f.status === "unknown").length : null;
  const previewOnly = !canManage;
  const hasFilters = !!(severity || status || squad || resolved);

  const tile = (label: string, n: number | string, tone = "border-slate-200 bg-white text-slate-900") => (
    <div key={label} className={`rounded-xl border p-3 ${tone}`}>
      <div className="text-xs font-medium uppercase tracking-wide opacity-80">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums">{n}</div>
    </div>
  );

  return (
    <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 sm:px-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Risks</h1>
        <p className="mt-1 text-sm text-slate-500">Rules compare measured figures with a limit. A risk is a prompt to investigate, not a conclusion about a cause or a person.</p>
        {data && enabledRules === 0 && (
          <p role="status" className="mt-2 rounded-lg border border-slate-300 bg-slate-100 px-3 py-2 text-sm font-medium text-slate-800">No risk rules are switched on. Nothing is being evaluated.</p>
        )}
      </header>

      {load.status === "loading" && (
        <div aria-busy="true" aria-live="polite" className="space-y-3">
          <span className="sr-only">Loading risks…</span>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-slate-100" />)}</div>
          <div className="h-40 animate-pulse rounded-xl bg-slate-100" />
        </div>
      )}
      {load.status === "off" && <div role="status" className={`${CARD} text-sm text-slate-600`}>Risk intelligence is switched off. An administrator can turn it on in Settings.</div>}
      {load.status === "error" && (
        <div role="alert" className={`${CARD} space-y-3`}>
          <p className="text-sm text-red-700">{load.message} This does not mean there are no risks.</p>
          <button type="button" onClick={() => void run()} className={BTN}>Try again</button>
        </div>
      )}

      {data && (
        <>
          {data.restricted && (
            <div role="status" className={`${CARD} text-sm text-slate-700`}>
              <p className="font-medium text-slate-900">Stored risks are not shown to you.</p>
              <p className="mt-1">{data.note ?? "Stored risks describe whole squads. Run a live preview to see risks computed from the people you can see."}</p>
            </div>
          )}

          <section aria-label="Risk overview" className="space-y-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              {tile("Critical", sevCount("critical"), sevCount("critical") ? "border-red-200 bg-red-50 text-red-700" : undefined)}
              {tile("Warning", sevCount("warning"), sevCount("warning") ? "border-amber-200 bg-amber-50 text-amber-800" : undefined)}
              {tile("Informational", sevCount("informational"), sevCount("informational") ? "border-sky-200 bg-sky-50 text-sky-800" : undefined)}
              {tile("Unknown (not evaluated: insufficient data)", unknownCount === null ? "—" : unknownCount, "border-dashed border-slate-400 bg-slate-100 text-slate-600")}
            </div>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{STATUSES.map((s) => tile(STATUS_LABEL[s], data.restricted ? "—" : statCount(s)))}</div>
            <p className="text-xs text-slate-500">
              {unknownCount === null ? "Unknown counts come from an evaluation; none has been run in this session. " : "Unknown means the rule could not be judged from the data; it is not an all-clear. "}
              Counts reflect the list below (current filters).
            </p>
          </section>

          <section className={`${CARD} space-y-3`} aria-labelledby="eval-h">
            <h2 id="eval-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Evaluation</h2>
            <p className="text-sm text-slate-600">Evaluation runs only when you ask for it. It never sends a notification.{previewOnly ? " Your result is a preview and is not saved." : ""}</p>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={evalState.s === "running"} onClick={() => void evaluate(canManage)} className={BTN_PRIMARY}>
                {evalState.s === "running" ? "Evaluating…" : canManage ? "Evaluate now" : "Run live preview"}
              </button>
              {canManage && <button type="button" disabled={evalState.s === "running"} onClick={() => void evaluate(false)} className={BTN}>Preview without saving</button>}
            </div>
            <div aria-live="polite">
              {evalState.s === "error" && <p role="alert" className="text-sm text-red-700">{evalState.message}</p>}
              {evalState.s === "ok" && evalState.data?.persisted && (
                <p className="text-sm text-slate-700">Saved at {evalState.at && fmtDateTime(evalState.at)}: {evalState.data.persisted.raised} raised, {evalState.data.persisted.updated} updated, {evalState.data.persisted.resolved} resolved, {evalState.data.persisted.unchanged} unchanged.</p>
              )}
            </div>
          </section>

          {evaluated && evalState.data && (
            <section className={`${CARD} space-y-3`} aria-labelledby="prev-h">
              <h2 id="prev-h" className="text-sm font-semibold text-slate-900">{evalState.saved ? "Latest evaluation (saved)" : "Preview (not saved)"}</h2>
              {!evalState.saved && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">This is a preview. Nothing was saved and no stored risk was changed.{evalState.data.restricted ? " It covers only the people you can see." : ""}</p>}
              {evalState.data.enabledRules === 0 && <p className="text-sm font-medium text-slate-800">No risk rules are switched on. Nothing is being evaluated.</p>}
              <FindingsTable findings={evalState.data.findings} rules={rules} jiraBaseUrl={jiraBaseUrl} />
            </section>
          )}

          {!data.restricted && (
            <>
              <section className={`${CARD} space-y-2`} aria-labelledby="dist-h">
                <h2 id="dist-h" className="text-sm font-semibold uppercase tracking-wide text-slate-500">Squad risk distribution</h2>
                {distRows.length === 0 ? (
                  <p className="text-sm text-slate-600">No live risks to distribute.</p>
                ) : (
                  <div className="relative overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <caption className="sr-only">Number of live risks per squad and severity</caption>
                      <thead className="text-xs uppercase tracking-wide text-slate-500">
                        <tr><th scope="col" className="py-1 pr-3">Squad</th>{SEVERITIES.map((s) => <th key={s} scope="col" className="px-2 text-right">{SEV_LABEL[s]}</th>)}</tr>
                      </thead>
                      <tbody>
                        {distRows.map(([name, row]) => (
                          <tr key={name} className="border-t border-slate-100">
                            <th scope="row" className="py-1 pr-3 font-medium text-slate-900">{name}</th>
                            {SEVERITIES.map((s) => <td key={s} className={`px-2 text-right tabular-nums ${row[s] ? `rounded ${SEV_STYLE[s]} font-semibold` : "text-slate-400"}`}>{row[s] ?? 0}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section aria-label="Filters" className="flex flex-wrap items-center gap-2">
                <label className="text-xs text-slate-500">Severity{" "}
                  <select className={SELECT} value={severity} onChange={(e) => setFilter("severity", e.target.value)}>
                    <option value="">All</option>{SEVERITIES.map((s) => <option key={s} value={s}>{SEV_LABEL[s]}</option>)}
                  </select>
                </label>
                <label className="text-xs text-slate-500">Status{" "}
                  <select className={SELECT} value={status} onChange={(e) => setFilter("status", e.target.value)}>
                    <option value="">Live (not resolved)</option>{STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                  </select>
                </label>
                <label className="text-xs text-slate-500">Squad{" "}
                  <select className={SELECT} value={squad} onChange={(e) => setFilter("squad", e.target.value)}>
                    <option value="">All</option>{squads.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </label>
                <label className="flex items-center gap-1.5 text-xs text-slate-500">
                  <input type="checkbox" checked={resolved} onChange={(e) => setFilter("resolved", e.target.checked ? "1" : "")} className="h-4 w-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500" />
                  Include resolved
                </label>
                <button type="button" onClick={() => void run()} className={`${BTN} ml-auto`}>Reload</button>
              </section>

              {risks.length === 0 ? (
                <div role="status" className={`${CARD} text-sm text-slate-600`}>
                  {hasFilters ? "Nothing matches these filters." : enabledRules > 0 && evaluated ? "No open risks." : enabledRules === 0 ? "Nothing has been evaluated: no risk rules are switched on." : "Nothing has been evaluated yet in this session. Run an evaluation to check the switched-on rules; this is not an all-clear."}
                </div>
              ) : (
                <ul aria-label="Risks" className="rounded-xl border border-slate-200 bg-white shadow-sm">
                  {risks.map((r) => <RiskRow key={r.id} risk={r} rule={ruleById.get(r.ruleId)} canManage={canManage} jiraBaseUrl={jiraBaseUrl} onChanged={() => void run()} />)}
                </ul>
              )}
            </>
          )}

          <RulesPanel rules={rules} unsupported={data.unsupported} canConfigure={data.capabilities.configure} onSaved={() => void run()} />
        </>
      )}
    </div>
  );
}
