import type { Evidence } from "@/lib/delivery/types";
import type { summaryOf } from "@/lib/delivery/dora/engine";
import type { DoraOptions } from "@/lib/delivery/dora/load";

// Types and pure helpers for the DORA page, kept out of the components so they can be tested without a DOM.

/** What a value looks like after JSON: instants become ISO strings. */
export type Json<T> = T extends Date ? string : T extends (infer U)[] ? Json<U>[] : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

export type Summary = {
  period: { from: string; to: string };
  filters: { bucket: Bucket; repository: number | null; squad: string | null; service: string | null };
  options: DoraOptions;
  restricted: boolean;
  repositoryCount: number;
  capabilities: { evidence: boolean };
  analysis: Json<ReturnType<typeof summaryOf>>;
};
export type Bucket = "day" | "week" | "month";
export type DrillKind = "deployments" | "changes" | "failures" | "candidates";
export type DrillPage = { kind: DrillKind; page: number; pageSize: number; total: number; truncated: boolean; rows: Record<string, unknown>[] };

export const CARD = "min-w-0 max-w-full rounded-xl border border-slate-200 bg-white p-5 shadow-sm";
export const SELECT = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500";
export const BTN = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50";

export const EVIDENCE_LABEL: Record<Evidence, string> = { observed: "Observed", reconstructed: "Reconstructed", inferred: "Inferred", incomplete: "Incomplete", unavailable: "Unavailable" };
export const EVIDENCE_MARK: Record<Evidence, string> = { observed: "●", reconstructed: "◐", inferred: "◌", incomplete: "◔", unavailable: "○" };
export const EVIDENCE_STYLE: Record<Evidence, string> = {
  observed: "border-slate-300 bg-white text-slate-800",
  reconstructed: "border-sky-200 bg-sky-50 text-sky-800",
  inferred: "border-violet-200 bg-violet-50 text-violet-800",
  incomplete: "border-amber-200 bg-amber-50 text-amber-900",
  unavailable: "border-dashed border-slate-400 bg-slate-100 text-slate-600",
};
export const EVIDENCE_HELP: Record<Evidence, string> = {
  observed: "Read directly from the source records.",
  reconstructed: "Rebuilt from other records (for example a squash merge or a compare range).",
  inferred: "Derived by a rule, not stated by the source.",
  incomplete: "Computed from partial coverage or capped data; the real value may differ.",
  unavailable: "The evidence needed to compute this is missing.",
};

export function fmtHours(h: number | null | undefined): string {
  if (h === null || h === undefined || !Number.isFinite(h)) return "Unknown";
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${Math.round(h * 10) / 10} h`;
  return `${Math.round((h / 24) * 10) / 10} days`;
}
export const fmtPct = (r: number | null | undefined): string => (r === null || r === undefined ? "Unknown" : `${Math.round(r * 1000) / 10}%`);
export const fmtDateTime = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC" : "—");
export const fmtDay = (ymd: string): string => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });
export const fmtBucket = (ymd: string, b: Bucket): string => (b === "month" ? new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", { month: "short", year: "2-digit", timeZone: "UTC" }) : b === "week" ? `wk ${fmtDay(ymd)}` : fmtDay(ymd));

export const ymdUtc = (d: Date) => d.toISOString().slice(0, 10);
/** The default period: the last 30 UTC days up to and including `now`. */
export function defaultPeriod(now: Date): { from: string; to: string } {
  const to = ymdUtc(now);
  return { from: ymdUtc(new Date(new Date(`${to}T00:00:00Z`).getTime() - 29 * 86_400_000)), to };
}
export function periodDays(from: string, to: string): number | null {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(from) || !re.test(to)) return null;
  const d = (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86_400_000 + 1;
  return Number.isFinite(d) && d >= 1 ? d : null;
}
/** The first problem with a period, or null. The server enforces the same rules. */
export function periodProblem(from: string, to: string): string | null {
  const d = periodDays(from, to);
  if (d === null) return "Choose a start and end date; the end must not be before the start.";
  return d > 366 ? "The period can be at most 366 days." : null;
}
export function buildQuery(p: { from: string; to: string; bucket: Bucket; repository?: string; squad?: string; service?: string }, extra: Record<string, string> = {}): string {
  const sp = new URLSearchParams({ from: p.from, to: p.to, bucket: p.bucket });
  if (p.repository) sp.set("repository", p.repository);
  if (p.squad) sp.set("squad", p.squad);
  if (p.service) sp.set("service", p.service);
  for (const [k, v] of Object.entries(extra)) sp.set(k, v);
  return sp.toString();
}
/** The bucket that keeps a chart readable for a period of this length. */
export const suggestBucket = (days: number): Bucket => (days <= 31 ? "day" : days <= 120 ? "week" : "month");

export type BarDatum = { label: string; value: number | null; partial?: boolean; text?: string };
export type BarGeom = { x: number; y: number; w: number; h: number; datum: BarDatum };
/** Bar geometry for an SVG chart. A null value gets no bar (it is "no data", not zero). The tallest bar fills the plot height. */
export function barLayout(data: BarDatum[], width: number, height: number, gap = 4): { bars: BarGeom[]; max: number } {
  const max = Math.max(0, ...data.map((d) => d.value ?? 0));
  const w = data.length === 0 ? 0 : Math.max(2, (width - gap * (data.length - 1)) / data.length);
  const bars = data.map((d, i) => {
    const h = d.value === null || max === 0 ? 0 : Math.max(d.value > 0 ? 1 : 0, (d.value / max) * height);
    return { x: i * (w + gap), y: height - h, w, h, datum: d };
  });
  return { bars, max };
}

export async function api<T>(url: string): Promise<{ ok: true; data: T } | { ok: false; status: number; message: string }> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
    if (!res.ok || body.success === false) return { ok: false, status: res.status, message: body.message ?? "Something went wrong. Please try again." };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, status: 0, message: "Network error. Please try again." };
  }
}
