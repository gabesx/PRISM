"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { DEFINITIONS, type MetricKey } from "@/lib/delivery/dora/definitions";
import type { Evidence } from "@/lib/delivery/types";
import { BTN, EVIDENCE_HELP, EVIDENCE_LABEL, EVIDENCE_MARK, EVIDENCE_STYLE } from "./shared";

export function EvidenceBadge({ evidence }: { evidence: Evidence }) {
  return (
    <span title={EVIDENCE_HELP[evidence]} className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${EVIDENCE_STYLE[evidence]}`}>
      <span aria-hidden="true">{EVIDENCE_MARK[evidence]}</span>
      <span>Evidence: {EVIDENCE_LABEL[evidence]}</span>
    </span>
  );
}

export type Completeness = { label: string; value: string }[];

/** One headline figure. An unknown value shows the word Unknown and its reason, never a zero. */
export function MetricCard({ metric, value, secondary, reason, evidence, completeness, notes, onExplain }: {
  metric: MetricKey; value: string | null; secondary?: string; reason?: string; evidence: Evidence; completeness: Completeness; notes: string[]; onExplain: (m: MetricKey) => void;
}) {
  const unknown = value === null;
  return (
    <article aria-labelledby={`m-${metric}`} className={`rounded-xl border p-4 shadow-sm ${unknown ? "border-dashed border-slate-400 bg-slate-50" : "border-slate-200 bg-white"}`}>
      <h3 id={`m-${metric}`} className="text-xs font-semibold uppercase tracking-wide text-slate-500">{DEFINITIONS[metric].title}</h3>
      <p className={`mt-1 text-2xl font-bold tabular-nums ${unknown ? "text-slate-500" : "text-slate-900"}`}>{unknown ? "Unknown" : value}</p>
      {secondary && !unknown && <p className="text-xs text-slate-600">{secondary}</p>}
      {unknown && reason && <p role="note" className="mt-1 text-sm text-slate-700">{reason}</p>}
      <div className="mt-2"><EvidenceBadge evidence={evidence} /></div>
      <dl className="mt-3 space-y-0.5 text-xs text-slate-600">
        {completeness.map((c) => <div key={c.label} className="flex justify-between gap-3"><dt>{c.label}</dt><dd className="tabular-nums font-medium text-slate-800">{c.value}</dd></div>)}
      </dl>
      {notes.length > 0 && <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-slate-600">{notes.slice(0, 6).map((n, i) => <li key={i}>{n}</li>)}</ul>}
      <button type="button" onClick={() => onExplain(metric)} className={`${BTN} mt-3 text-xs`}>How is this calculated?</button>
    </article>
  );
}

function Row({ h, children }: { h: string; children: ReactNode }) {
  return <section><h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{h}</h3><p className="mt-1 text-sm text-slate-700">{children}</p></section>;
}

export function DefinitionBody({ metric }: { metric: MetricKey }) {
  const d = DEFINITIONS[metric];
  return (
    <div className="space-y-4">
      <Row h="Formula">{d.formula}</Row>
      <Row h="Evidence needed">{d.evidence}</Row>
      <Row h="Limitations">{d.limitation}</Row>
      <p className="text-xs text-slate-500">These figures describe delivery of changes in the repositories you can see. They are not scores for people and are not compared with any external benchmark.</p>
    </div>
  );
}

/** Side drawer with the calculation explanation. Escape or the close button dismisses it and focus returns to the opener. */
export function DefinitionDrawer({ metric, onClose }: { metric: MetricKey | null; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!metric) return;
    const opener = document.activeElement as HTMLElement | null;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); opener?.focus?.(); };
  }, [metric, onClose]);
  if (!metric) return null;
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/30" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-labelledby="def-h" onClick={(e) => e.stopPropagation()} className="h-full w-full max-w-md overflow-y-auto bg-white p-5 shadow-xl">
        <div className="flex items-start justify-between gap-3">
          <h2 id="def-h" className="text-base font-semibold text-slate-900">{DEFINITIONS[metric].title}: how it is calculated</h2>
          <button ref={close} type="button" onClick={onClose} className={BTN}>Close</button>
        </div>
        <div className="mt-4"><DefinitionBody metric={metric} /></div>
      </aside>
    </div>
  );
}
