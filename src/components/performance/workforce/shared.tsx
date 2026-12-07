"use client";

import type { ReactNode } from "react";
import type { Confidence, Gap } from "@/lib/workforce/analysis";
import { gapText } from "@/lib/workforce/format";

export const card = "min-w-0 max-w-full rounded-xl border border-slate-200 bg-white shadow-sm";
export const field = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:bg-slate-50 disabled:text-slate-400";
export const btn = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:cursor-not-allowed disabled:opacity-50";
export const th = "px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";
export const td = "px-3 py-2 text-left text-sm text-slate-700 align-top";

const CONF: Record<Confidence, { label: string; cls: string }> = {
  high: { label: "High confidence", cls: "border-emerald-300 bg-emerald-50 text-emerald-900" },
  medium: { label: "Medium confidence", cls: "border-amber-300 bg-amber-50 text-amber-900" },
  low: { label: "Low confidence", cls: "border-rose-300 bg-rose-50 text-rose-900" },
  none: { label: "No confidence rating", cls: "border-slate-200 bg-slate-50 text-slate-600" },
};
export function ConfidenceBadge({ level, reasons }: { level: Confidence; reasons?: string[] }) {
  const c = CONF[level];
  return <span title={reasons?.join(" ") ?? c.label} className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${c.cls}`}>{c.label}</span>;
}

/** The gap as symbol + word + value: the sign never depends on colour alone. */
export function GapCell({ gap }: { gap: Gap }) {
  const t = gapText(gap);
  const cls = gap.kind === "not_comparable" ? "text-slate-500" : gap.sign === "shortfall" ? "text-rose-800" : gap.sign === "headroom" ? "text-emerald-800" : "text-slate-700";
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap ${cls}`} title={gap.kind === "not_comparable" ? gap.message : `${t.word}: net available minus committed demand`}>
      <span aria-hidden>{t.symbol}</span>
      <span className="font-medium">{t.value}</span>
      {gap.kind === "value" && <span className="text-xs">({t.word})</span>}
    </span>
  );
}

/** A definition that is always one click away: what it is, where it comes from, over what window, and what it cannot tell you. */
export function Definition({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="mt-2 text-xs text-slate-600">
      <summary className="cursor-pointer select-none text-slate-500 underline decoration-dotted underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">{title}</summary>
      <div className="mt-1 space-y-1 rounded-lg bg-slate-50 p-2">{children}</div>
    </details>
  );
}

export function Unavailable({ what, reason }: { what: string; reason: string }) {
  return (
    <div role="note" className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-3 text-sm text-slate-600">
      <strong className="font-semibold text-slate-700">{what}: unavailable.</strong> {reason}
    </div>
  );
}
