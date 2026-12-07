"use client";

import { useMemo, useState, type ReactNode } from "react";
import type { DefectSummary, PatternCandidate, ReleaseRow } from "@/lib/quality/defects/engine";
import type { DefectRow } from "@/lib/quality/defects/drilldown";
import { BASIS_MAX, BASIS_MIN, parseClassification } from "@/lib/quality/defects/rules";
import { fmtDateTime, fmtNum, fmtPct, IMPACT_LABEL, STAGE_HELP, STAGE_LABEL, type Drill, type DefectFilters, queryOf } from "./shared";
import { btn, card, ErrorBox, EvidenceBadge, field, MeasuredValue, Pager, Section, td, th, useRemote } from "@/components/performance/delivery/prs/ui";
import type { Evidence } from "@/lib/delivery/types";

// Presentational pieces for the Defect Intelligence screen. Tables sit in `relative overflow-x-auto` so a 390px screen never scrolls the page sideways.
// Nothing here ranks people; the assignee appears only in evidence rows for viewers with quality.view_evidence.

/** Evidence badge that also knows `reported` (a person's classification), which the delivery badge does not. */
export function QEvidence({ evidence }: { evidence: string }) {
  if (evidence === "reported") return <span data-evidence="reported" title="Recorded by a person (a defect classification), not read from a tool." className="inline-flex items-center rounded-full border border-teal-300 bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-900">Reported</span>;
  return <EvidenceBadge evidence={evidence as Evidence} />;
}

export function Notice({ children, tone = "amber" }: { children: ReactNode; tone?: "amber" | "slate" }) {
  return <p role="status" className={`rounded-lg border p-3 text-sm ${tone === "amber" ? "border-amber-300 bg-amber-50 text-amber-900" : "border-slate-300 bg-slate-50 text-slate-800"}`}>{children}</p>;
}

export function StageBuckets({ s }: { s: DefectSummary["stages"] }) {
  return (
    <div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5" aria-label={`Defects by stage: ${s.buckets.map((b) => `${STAGE_LABEL[b.stage]} ${b.count}`).join(", ")}; total ${s.total}`}>
        {s.buckets.map((b) => (
          <li key={b.stage} data-stage={b.stage} className={`${card} p-3`} title={STAGE_HELP[b.stage]}>
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{STAGE_LABEL[b.stage]}</div>
            <div className="mt-1 text-2xl font-semibold text-slate-900">{b.count}</div>
            <p className="mt-1 text-xs text-slate-500">{STAGE_HELP[b.stage]}</p>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-slate-600">The five buckets add up to {s.total} {s.total === 1 ? "defect" : "defects"} created in the period. Found by a linked test (observed): {s.foundByTest}. Unknown discovery (no test link and no classification): {s.unknownDiscovery}.</p>
    </div>
  );
}

export function FunnelList({ f }: { f: DefectSummary["funnel"] }) {
  const rows: { label: string; value: ReactNode; note: string }[] = [
    { label: "Created in the period", value: f.created, note: "observed" },
    { label: "Currently in progress", value: f.inProgress, note: "current status category, observed now" },
    { label: "Currently resolved (Done, not cancelled)", value: f.resolved, note: "current status, observed now" },
    { label: "Reopened after a resolution in the period", value: <MeasuredValue m={f.reopened} fmt={fmtNum} />, note: `from history; evidence ${f.reopenedEvidence}` },
  ];
  return (
    <div>
      <ol className="space-y-1.5 text-sm" aria-label="Defect lifecycle funnel">
        {rows.map((r) => <li key={r.label} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 pb-1.5"><span>{r.label}<span className="ml-2 text-xs text-slate-500">{r.note}</span></span><span className="font-semibold tabular-nums">{r.value}</span></li>)}
      </ol>
      <p className="mt-2 text-xs text-slate-600">Cancelled: {f.cancelled}. Status category unknown: {f.unknownCategory}. Stages are current states, not a cumulative flow.</p>
    </div>
  );
}

export function PatternTable({ patterns, min, canDrill, onDrill }: { patterns: PatternCandidate[]; min: number; canDrill: boolean; onDrill: (p: PatternCandidate) => void }) {
  if (patterns.length === 0) return <p className="text-sm text-slate-500">No parent epic, service or label has {min} or more defects in this period.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-left">
        <caption className="sr-only">Repeated-pattern candidates with at least {min} defects</caption>
        <thead><tr><th scope="col" className={th}>Kind</th><th scope="col" className={th}>Value</th><th scope="col" className={th}>Defects</th><th scope="col" className={th}>Example keys</th>{canDrill ? <th scope="col" className={th}><span className="sr-only">List</span></th> : null}</tr></thead>
        <tbody>
          {patterns.map((p) => (
            <tr key={`${p.kind}:${p.value}`} className="border-t border-slate-100 align-top">
              <td className={td}>{p.kind === "epic" ? "Parent epic" : p.kind === "service" ? "Service" : "Label"}</td>
              <td className={`${td} break-words`}>{p.value}</td>
              <td className={`${td} tabular-nums`}>{p.count}</td>
              <td className={td}>{p.exampleKeys.join(", ")}</td>
              {canDrill ? <td className={td}><button type="button" className={btn} onClick={() => onDrill(p)}>List defects</button></td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ReleaseTable({ rows, comparable, limitation }: { rows: ReleaseRow[]; comparable: boolean; limitation: string | null }) {
  return (
    <div>
      {limitation ? <Notice>{comparable ? "" : "Not comparable: "}{limitation}</Notice> : null}
      {rows.length === 0 ? <p className="mt-2 text-sm text-slate-500">No release has an associated defect in this selection.</p> : (
        <div className="relative mt-2 overflow-x-auto">
          <table className="min-w-full text-left">
            <caption className="sr-only">Defects per release. Release scopes differ in size; read the limitation column before comparing.</caption>
            <thead><tr><th scope="col" className={th}>Release</th><th scope="col" className={th}>Defects</th><th scope="col" className={th}>By severity</th><th scope="col" className={th}>Escapes</th><th scope="col" className={th}>Escape rate</th><th scope="col" className={th}>Classified</th><th scope="col" className={th}>Density</th><th scope="col" className={th}>Limitation</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.releaseId} className="border-t border-slate-100 align-top" data-comparable={r.comparable}>
                  <th scope="row" className={`${td} font-medium`}>{r.name}<span className="block text-xs font-normal text-slate-500">{r.released ? `Released ${r.releaseDate ?? ""}` : "Not released"}</span></th>
                  <td className={`${td} tabular-nums`}>{r.defects}</td>
                  <td className={td}>{r.bySeverity.map((b) => `${b.name} ${b.count}`).join(", ")}</td>
                  <td className={`${td} tabular-nums`}>{r.escapes}{r.postRelease > 0 ? <span className="block text-xs text-slate-500">{r.postRelease} post-release, not counted</span> : null}</td>
                  <td className={td}><MeasuredValue m={r.escapeRate} fmt={fmtPct} evidence={r.evidence as Evidence} />{r.evidence === "incomplete" ? <span className="mt-1 block"><QEvidence evidence="incomplete" /></span> : null}</td>
                  <td className={`${td} tabular-nums`}>{r.classified} of {r.defects}{r.classifiedShare !== null ? <span className="block text-xs text-slate-500">{fmtPct(r.classifiedShare)}</span> : null}</td>
                  <td className={td}><MeasuredValue m={r.density} fmt={(v) => `${v.toFixed(2)} per requirement`} /><span className="block text-xs text-slate-500">per release</span></td>
                  <td className={`${td} text-xs`}>{r.limitations.length === 0 ? (r.comparable ? "None stated" : "") : r.limitations.map((l) => <span key={l} className="mb-1 block">{l}</span>)}{!r.comparable && r.limitations.length === 0 ? "Not comparable." : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const STAGE_TEXT = (r: DefectRow) => (r.stage === "unclassified" ? "Unclassified" : `${STAGE_LABEL[r.stage]}${r.productionImpact ? ` (${IMPACT_LABEL[r.productionImpact]})` : ""}`);

export function DefectTable({ rows, caption, canClassify, onClassify }: { rows: DefectRow[]; caption: string; canClassify: boolean; onClassify: (r: DefectRow) => void }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500">No defects match.</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-left">
        <caption className="sr-only">{caption}</caption>
        <thead><tr><th scope="col" className={th}>Key</th><th scope="col" className={th}>Summary</th><th scope="col" className={th}>Severity</th><th scope="col" className={th}>Status</th><th scope="col" className={th}>Created (UTC)</th><th scope="col" className={th}>Age</th><th scope="col" className={th}>Stage</th><th scope="col" className={th}>Reopens</th><th scope="col" className={th}>Assignee</th>{canClassify ? <th scope="col" className={th}><span className="sr-only">Classify</span></th> : null}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-slate-100 align-top">
              <th scope="row" className={`${td} whitespace-nowrap font-medium`}>{r.key}<span className="block text-xs font-normal text-slate-500">{r.projectKey ?? ""}</span></th>
              <td className={`${td} max-w-xs break-words`}>{r.summary ?? ""}{r.suggestion ? <span className="mt-1 block text-xs text-violet-800">{r.suggestion}</span> : null}{r.foundBy.length > 0 ? <span className="block text-xs text-slate-500">Found by {r.foundBy.join(", ")}</span> : null}</td>
              <td className={td}>{r.severity}</td>
              <td className={td}>{r.status ?? "Unknown"}</td>
              <td className={td}>{fmtDateTime(r.createdAt)}</td>
              <td className={td}>{r.ageDays === null ? "-" : `${r.ageDays} d`}</td>
              <td className={td}>{STAGE_TEXT(r)}{r.basis ? <span className="block max-w-xs break-words text-xs text-slate-500">Basis: {r.basis}</span> : null}</td>
              <td className={td} title={r.reopenNote}>{r.reopenCount === null ? "Unknown" : r.reopenCount}</td>
              <td className={td}>{r.assignee ?? "Unassigned"}</td>
              {canClassify ? <td className={td}><button type="button" className={btn} onClick={() => onClassify(r)}>Classify</button></td> : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const DRILL_LABEL: Record<string, string> = {
  list: "Defects created in the period", aging: "Open defects, oldest first", reopened: "Reopened defects", escapes: "Confirmed production escapes", suggestions: "Suggested production impact (inferred)", patterns: "Defects in the pattern",
};

/** Bounded, paginated evidence drilldown. Only mounted for viewers with quality.view_evidence. */
export function DrillSection({ filters, nonce, kind, extra, canClassify, onClassify, onKind }: {
  filters: DefectFilters; nonce: number; kind: string; extra: Record<string, string | number>; canClassify: boolean; onClassify: (r: DefectRow) => void; onKind: (k: string) => void;
}) {
  const [page, setPage] = useState(1);
  const sig = `${kind}|${JSON.stringify(extra)}`;
  const [seen, setSeen] = useState(sig);
  if (seen !== sig) { setSeen(sig); setPage(1); }
  const r = useRemote<Drill>(`/api/performance/quality/defects/drilldown?${queryOf(filters, { kind, page, pageSize: 25, ...extra })}`, nonce);
  return (
    <Section title="Evidence drilldown" id="drilldown" note="The defects behind the figures, 25 per page. The assignee is shown here only because you may view evidence; people are never ranked or compared.">
      <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label="Which defects">
        {Object.keys(DRILL_LABEL).filter((k) => k !== "patterns").map((k) => <button key={k} type="button" aria-pressed={kind === k} className={`${btn} ${kind === k ? "border-slate-700 bg-slate-100 font-medium" : ""}`} onClick={() => onKind(k)}>{DRILL_LABEL[k]}</button>)}
      </div>
      {kind === "patterns" ? <p className="mb-2 text-xs text-slate-600">Showing the {extra.patternKind as string} pattern &ldquo;{String(extra.patternValue)}&rdquo;.</p> : null}
      {r.status === "loading" ? <div role="status" aria-label="Loading defects" className="h-24 animate-pulse rounded-lg bg-slate-100" /> : r.status === "error" ? <ErrorBox message={r.message} /> : (
        <>
          <DefectTable rows={r.data.rows} caption={DRILL_LABEL[kind] ?? "Defects"} canClassify={canClassify} onClassify={onClassify} />
          <Pager page={r.data.page} pages={r.data.pages} total={r.data.total} pageSize={r.data.pageSize} onPage={setPage} />
          {r.data.truncated ? <p className="mt-2 text-xs text-amber-800">There are more defects than can be analysed at once; this list is incomplete.</p> : null}
          {r.data.hiddenEvidence ? <p className="mt-2 text-xs text-slate-600">Part of this evidence is outside your visibility.</p> : null}
        </>
      )}
    </Section>
  );
}

export type ClassifyTarget = { key: string; summary: string | null; stage: string };

/** Classification dialog. The basis is required (10-500 characters); the same rules as the server and the database are checked before sending. */
export function ClassifyDialog({ target, releases, onClose, onDone }: { target: ClassifyTarget; releases: { id: number; name: string }[]; onClose: () => void; onDone: () => void }) {
  const [stage, setStage] = useState("post_release");
  const [impact, setImpact] = useState("unknown");
  const [release, setRelease] = useState("");
  const [basis, setBasis] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ sig: string; message: string } | null>(null);
  const history = useRemote<{ history: { id: number; stage: string; productionImpact: string; releaseName: string | null; basis: string; decidedBy: string | null; decidedAt: string; current: boolean }[] }>(`/api/performance/quality/defects/history?defectKey=${encodeURIComponent(target.key)}`);
  const body = useMemo(() => ({ defectKey: target.key, stage, productionImpact: impact, releaseVersionId: release ? Number(release) : null, basis }), [target.key, stage, impact, release, basis]);
  const check = parseClassification(body);
  const sig = JSON.stringify(body);
  const error = failure && failure.sig === sig ? failure.message : null; // a server message is shown until the form changes
  const setError = (message: string | null) => setFailure(message === null ? null : { sig, message });
  async function submit() {
    if (!check.ok) { setError(check.message); return; }
    setBusy(true);
    try {
      const res = await fetch("/api/performance/quality/defects/classify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) setError(j.message ?? "Could not save the classification.");
      else onDone();
    } catch { setError("Network error. Please try again."); } finally { setBusy(false); }
  }
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="classify-title" className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-3 sm:p-6">
      <form className={`${card} w-full max-w-lg space-y-3 p-4`} onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <h2 id="classify-title" className="text-base font-semibold text-slate-900">Classify {target.key}</h2>
        {target.summary ? <p className="break-words text-sm text-slate-600">{target.summary}</p> : null}
        <p className="text-xs text-slate-600">A new classification supersedes the current one; the previous one stays in the history. Only a confirmed production escape counts as an escape.</p>
        <label className="block text-xs font-medium text-slate-600">Stage
          <select className={`${field} mt-1 block w-full`} value={stage} onChange={(e) => setStage(e.target.value)}>
            {["pre_release", "known_accepted", "post_release", "production_escape"].map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
          </select>
        </label>
        <p className="text-xs text-slate-500">{STAGE_HELP[stage]}</p>
        <label className="block text-xs font-medium text-slate-600">Production impact
          <select className={`${field} mt-1 block w-full`} value={impact} onChange={(e) => setImpact(e.target.value)}>
            {["confirmed", "none", "unknown"].map((s) => <option key={s} value={s}>{IMPACT_LABEL[s]}</option>)}
          </select>
        </label>
        <label className="block text-xs font-medium text-slate-600">Release {stage === "production_escape" ? "(required for an escape)" : "(optional)"}
          <select className={`${field} mt-1 block w-full`} value={release} onChange={(e) => setRelease(e.target.value)}>
            <option value="">No release</option>
            {releases.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
        <label className="block text-xs font-medium text-slate-600">Basis (required, {BASIS_MIN}-{BASIS_MAX} characters): the evidence for this decision
          <textarea className={`${field} mt-1 block w-full`} rows={4} value={basis} maxLength={BASIS_MAX + 100} onChange={(e) => setBasis(e.target.value)} required aria-describedby="basis-count" />
          <span id="basis-count" className="text-xs text-slate-500">{basis.trim().length} of {BASIS_MAX}</span>
        </label>
        {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : check.ok ? null : <p className="text-xs text-slate-600">{check.message}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className={btn} onClick={onClose}>Cancel</button>
          <button type="submit" className={`${btn} border-slate-700 bg-slate-800 text-white hover:bg-slate-700`} disabled={busy || !check.ok}>{busy ? "Saving..." : "Save classification"}</button>
        </div>
        <div className="border-t border-slate-100 pt-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Classification history</h3>
          {history.status === "loading" ? <p className="text-xs text-slate-500">Loading...</p> : history.status === "error" ? <p className="text-xs text-slate-500">History unavailable: {history.message}</p> : history.data.history.length === 0 ? <p className="text-xs text-slate-500">Not classified before.</p> : (
            <ul className="mt-1 space-y-1 text-xs text-slate-600">
              {history.data.history.map((h) => <li key={h.id}>{h.current ? "Current: " : "Superseded: "}{STAGE_LABEL[h.stage]}, {IMPACT_LABEL[h.productionImpact]}{h.releaseName ? `, ${h.releaseName}` : ""} by {h.decidedBy ?? "unknown"} on {fmtDateTime(h.decidedAt)}. {h.basis}</li>)}
            </ul>
          )}
        </div>
      </form>
    </div>
  );
}

export function QTile({ label, value, sub, evidence }: { label: string; value: ReactNode; sub?: ReactNode; evidence?: string }) {
  return (
    <div className={`${card} p-4`}>
      <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</h3>{evidence ? <QEvidence evidence={evidence} /> : null}</div>
      <div className="mt-2 text-2xl font-semibold text-slate-900">{value}</div>
      {sub ? <div className="mt-1 text-xs text-slate-500">{sub}</div> : null}
    </div>
  );
}
