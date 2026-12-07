import type { ReactNode } from "react";
import { FILTER_KEYS, type FilterKey } from "@/lib/workload/params";
import type { DistributionView, DrillPage, DrillRow } from "@/lib/workload/distributionLoad";

export type { DistributionView, DrillPage, DrillRow };
export type Dimension = "priority" | "project" | "type" | "status" | "squad" | "sprint" | "aging" | "wip" | "unassigned" | "blocked";
export type DrillTarget = { dimension: Dimension; value: string; label: string };
export type OnDrill = (t: DrillTarget) => void;
export type Load<T> = { status: "loading" } | { status: "error"; message: string; notFound: boolean } | { status: "ok"; data: T };

export { FILTER_KEYS, type FilterKey };

export const num = (v: number | null | undefined) => (v === null || v === undefined ? "-" : Number.isInteger(v) ? String(v) : v.toFixed(1));
export const pct = (v: number | null | undefined) => (v === null || v === undefined ? "-" : `${Math.round(v)}%`);
export const hours = (v: number | null | undefined) => (v === null || v === undefined ? "Unknown" : `${Number.isInteger(v) ? v : v.toFixed(1)} h`);
export const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "unknown");
export const blockedText = (v: boolean | null) => (v === null ? "Unknown" : v ? "Yes" : "No");

export const card = "rounded-xl border border-slate-200 bg-white p-4 shadow-sm";
export const focusRing = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500";
export const th = "px-2 py-2 font-medium";
export const td = "px-2 py-1.5";

export function Section({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className={`${card} min-w-0`} aria-label={title}>
      <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
      {note && <p className="mt-0.5 text-xs text-slate-500">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function Table({ caption, head, children }: { caption: string; head: { label: string; right?: boolean }[]; children: ReactNode }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="text-xs uppercase text-slate-500">
          <tr>
            {head.map((h) => (
              <th key={h.label} scope="col" className={`${th} ${h.right ? "text-right" : ""}`}>{h.label}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </div>
  );
}

export function DrillButton({ target, onDrill, children, className = "" }: { target: DrillTarget; onDrill: OnDrill; children: ReactNode; className?: string }) {
  return (
    <button type="button" onClick={() => onDrill(target)} className={`text-left underline-offset-2 hover:underline ${focusRing} ${className}`} title={`Show the issues behind ${target.label}`}>
      {children}
    </button>
  );
}

export const UNKNOWN_BLOCKED = "Unknown: this data has no blocked signal (no blocked status or link), so a count of 0 would be false.";
