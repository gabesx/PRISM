// Pure client-side helpers for the PR & Review Flow and CI/CD Health screens. Nothing server-side is imported.
import type { Evidence, Measured } from "@/lib/delivery/types";

export type ApiResult<T> = { ok: true; data: T } | { ok: false; message: string; status: number };

/** One fetch wrapper: the server's `message` is surfaced verbatim on failure. */
export async function api<T>(url: string): Promise<ApiResult<T>> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
    if (!res.ok || body.success === false) return { ok: false, status: res.status, message: body.message ?? "Something went wrong. Please try again." };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, status: 0, message: "Network error. Please try again." };
  }
}

export type Filters = { from: string; to: string; repository: string; squad: string };
const ymd = (d: Date) => d.toISOString().slice(0, 10);
/** Default period: the last 30 UTC days up to and including today. */
export function defaultFilters(now = new Date()): Filters {
  return { from: ymd(new Date(now.getTime() - 29 * 86_400_000)), to: ymd(now), repository: "", squad: "" };
}
export function queryOf(f: Filters, extra: Record<string, string | number> = {}): string {
  const q = new URLSearchParams({ from: f.from, to: f.to });
  if (f.repository) q.set("repository", f.repository);
  if (f.squad) q.set("squad", f.squad);
  for (const [k, v] of Object.entries(extra)) q.set(k, String(v));
  return q.toString();
}
/** True when the period is a valid UTC range of at most 366 days (mirrors the server). */
export function validPeriod(f: Pick<Filters, "from" | "to">): string | null {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(f.from) || !re.test(f.to)) return "Choose a start and an end date.";
  const a = Date.parse(`${f.from}T00:00:00Z`), b = Date.parse(`${f.to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return "The end date must not be before the start date.";
  return (b - a) / 86_400_000 + 1 > 366 ? "The period can be at most 366 days." : null;
}

export const fmtHours = (h: number | null | undefined): string => {
  if (h === null || h === undefined || Number.isNaN(h)) return "-";
  if (h < 1) return `${Math.round(h * 60)} min`;
  if (h < 48) return `${h < 10 ? h.toFixed(1) : Math.round(h)} h`;
  return `${(h / 24).toFixed(1)} d`;
};
export const fmtMinutes = (m: number | null | undefined): string => {
  if (m === null || m === undefined || Number.isNaN(m)) return "-";
  if (m < 1) return `${Math.round(m * 60)} s`;
  if (m < 120) return `${m < 10 ? m.toFixed(1) : Math.round(m)} min`;
  return fmtHours(m / 60);
};
export const fmtPct = (r: number | null | undefined): string => (r === null || r === undefined ? "-" : `${(r * 100).toFixed(r > 0 && r < 0.1 ? 1 : 0)}%`);
export const fmtNum = (n: number | null | undefined): string => (n === null || n === undefined ? "-" : Number.isInteger(n) ? String(n) : n.toFixed(1));
export const fmtDateTime = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC" : "-");
export const fmtDay = (ymdStr: string): string => new Date(`${ymdStr}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "UTC" });

/** The text shown for a measured value: the formatted value, or "Unknown" (never zero, never a dash). */
export const measuredText = <T,>(m: Measured<T>, fmt: (v: T) => string): string => (m.status === "ok" ? fmt(m.value) : "Unknown");
export const measuredReason = (m: Measured<unknown>): string | null => (m.status === "unknown" ? m.reason : null);

export const EVIDENCE_LABEL: Record<Evidence, string> = { observed: "Observed", reconstructed: "Reconstructed", inferred: "Inferred", incomplete: "Incomplete", unavailable: "Unavailable" };
export const EVIDENCE_HELP: Record<Evidence, string> = {
  observed: "Read directly from the source system.",
  reconstructed: "Rebuilt from other recorded events.",
  inferred: "Derived by a stated rule; treat as a candidate, not a fact.",
  incomplete: "Computed from partial data; the real value may differ.",
  unavailable: "The source data was not fetched, so nothing can be said.",
};
export const COVERAGE_LABEL: Record<string, string> = { complete: "Complete", partial: "Partial", failed: "Fetch failed", unavailable: "Unavailable", none: "Not fetched" };
