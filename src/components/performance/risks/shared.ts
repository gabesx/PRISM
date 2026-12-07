import type { RiskFinding, RiskRuleDef, RuleConfig } from "@/lib/risks/engine";
import type { RiskView } from "@/lib/risks/store";

export type { RiskFinding, RiskView, RuleConfig };
export type RuleRow = RiskRuleDef & { config: RuleConfig };
export type Distribution = { squad: string; severity: string; status: string; count: number }[];
export type HistoryEvent = { at: string; kind: string; by: string | null; fromStatus: string | null; toStatus: string | null; note: string | null };
export type Caps = { manage: boolean; configure: boolean };
export type Unsupported = { id: string; title: string; reason: string };
export type ListPayload = { risks: RiskView[]; distribution: Distribution; rules: RuleRow[]; unsupported: Unsupported[]; restricted: boolean; capabilities: Caps; note?: string };
export type EvalPayload = { findings: RiskFinding[]; persisted: { raised: number; updated: number; resolved: number; unchanged: number } | null; preview?: boolean; enabledRules: number; restricted?: boolean };

export const CARD = "rounded-xl border border-slate-200 bg-white p-5 shadow-sm";
export const SELECT = "rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500";
export const BTN = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50";
export const BTN_PRIMARY = "rounded-lg border border-blue-700 bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50";

export const SEV_LABEL: Record<string, string> = { critical: "Critical", warning: "Warning", informational: "Informational", unknown: "Unknown (not evaluated)" };
export const SEV_STYLE: Record<string, string> = {
  critical: "border-red-300 bg-red-100 text-red-800",
  warning: "border-amber-200 bg-amber-50 text-amber-800",
  informational: "border-sky-200 bg-sky-50 text-sky-800",
  unknown: "border-dashed border-slate-400 bg-slate-100 text-slate-600",
};
export const STATUS_LABEL: Record<string, string> = { open: "Open", acknowledged: "Acknowledged", dismissed: "Dismissed", resolved: "Resolved" };
export const STATUS_STYLE: Record<string, string> = {
  open: "border-slate-300 bg-white text-slate-800",
  acknowledged: "border-blue-200 bg-blue-50 text-blue-800",
  dismissed: "border-slate-200 bg-slate-100 text-slate-500",
  resolved: "border-slate-200 bg-slate-50 text-slate-500",
};
export const FINDING_LABEL: Record<RiskFinding["status"], string> = { breached: "Breached", approaching: "Approaching the limit", ok: "Within the limit", unknown: "Unknown (not evaluated)" };
export const FINDING_STYLE: Record<RiskFinding["status"], string> = {
  breached: "border-red-200 bg-red-50 text-red-800",
  approaching: "border-sky-200 bg-sky-50 text-sky-800",
  ok: "border-slate-200 bg-slate-50 text-slate-700",
  unknown: "border-dashed border-slate-400 bg-slate-100 text-slate-600",
};

const UNIT: Record<string, string> = { count: "", percent: "%", ratio: "×", hours: " h", sprints: " sprints" };
export const unitLabel = (u: string) => (u === "count" ? "issues" : u === "percent" ? "%" : u === "ratio" ? "issues per person" : u === "hours" ? "hours" : u === "sprints" ? "sprints" : u);
export const fmtNum = (v: number | null, unit: string) => (v === null ? "—" : `${Number.isInteger(v) ? v : v.toFixed(2)}${UNIT[unit] ?? ""}`);
export const fmtDateTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
export const fmtDate = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
export const fmtFresh = (f: { asOf: string; dataAgeHours: number | null }) => `as of ${fmtDate(f.asOf)}, ${f.dataAgeHours === null ? "data age unknown" : `data ${Math.round(f.dataAgeHours)} h old`}`;

export async function api<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; status: number; message: string }> {
  try {
    const res = await fetch(url, { cache: "no-store", ...init });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string };
    if (!res.ok || body.success === false) return { ok: false, status: res.status, message: body.message ?? "Something went wrong. Please try again." };
    return { ok: true, data: body as T };
  } catch {
    return { ok: false, status: 0, message: "Network error. Please try again." };
  }
}

// Pure interaction rules for a risk row, kept out of the component so they can be tested without a DOM.
export type RiskAction = "acknowledge" | "dismiss" | "resolve" | "reopen";
/** Which buttons a risk in this status offers. Resolved risks offer none: a recurrence opens a new record instead. */
export const availableActions = (status: string): RiskAction[] => {
  const out: RiskAction[] = [];
  if (status === "open") out.push("acknowledge");
  if (status === "open" || status === "acknowledged") out.push("dismiss");
  if (status !== "resolved") out.push("resolve");
  if (status === "dismissed" || status === "acknowledged") out.push("reopen");
  return out;
};
/** A dismissal needs a written reason of 10 to 500 characters (after trimming), mirroring the server rule. */
export const reasonValid = (reason: string) => reason.trim().length >= 10 && reason.trim().length <= 500;
/** The text shown when a transition fails; a 409 means someone else changed the risk first. */
export const failureMessage = (status: number, message: string) => (status === 409 ? `${message} Someone else changed this risk; reload the list to see the latest state.` : message);
