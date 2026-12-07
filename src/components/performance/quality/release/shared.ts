import type { ReleasePayload } from "@/lib/quality/release/view";
import type { QualityFactor } from "@/lib/quality/release/readiness";
import type { Trend } from "@/lib/quality/release/comparison";
import type { QualityFinding, QualityRulesConfig } from "@/lib/quality/rules/engine";
import type { RiskView } from "@/lib/risks/store";

// Types and pure helpers for the Release Quality page (kept out of the components so they can be tested without a DOM). Look-and-feel constants and the
// fetch helper come from the Phase 4 risks components.
export { api, BTN, BTN_PRIMARY, CARD, SELECT, availableActions, reasonValid, failureMessage, fmtDateTime } from "@/components/performance/risks/shared";
export type { QualityFactor, QualityFinding, RiskView, Trend };

export type Payload = ReleasePayload;
export type Selected = NonNullable<ReleasePayload["selected"]>;
export type RuleRow = Selected["rules"][number] & { config: QualityRulesConfig["rules"][keyof QualityRulesConfig["rules"]] };
export type EvalPayload = { findings: QualityFinding[]; summary: { enabledRules: number; breached: number; approaching: number; ok: number; unknown: number }; truncated: boolean; releasesEvaluated: number; persisted: { raised: number; updated: number; resolved: number; unchanged: number } | null; preview?: boolean; restricted?: boolean };
export type SnapshotRow = { id: number; takenAt: string; evidence: string; takenBy: string | null; snapshot: { verdict: string; baseVerdict: string; factors: QualityFactor[]; reasons: string[]; notAssessed: string[] } | null };

export const VERDICT_LABEL: Record<string, string> = { ready: "Ready", at_risk: "At risk", blocked: "Blocked", unknown: "Unknown" };
export const VERDICT_STYLE: Record<string, string> = {
  ready: "border-emerald-300 bg-emerald-50 text-emerald-900", at_risk: "border-amber-300 bg-amber-50 text-amber-900",
  blocked: "border-red-300 bg-red-50 text-red-900", unknown: "border-dashed border-slate-400 bg-slate-100 text-slate-700",
};
export const STATUS_WORD: Record<string, string> = { pass: "Pass", warn: "Warning", fail: "Fail", unknown: "Unknown" };
export const STATUS_TONE: Record<string, string> = {
  pass: "border-emerald-200 bg-emerald-50 text-emerald-800", warn: "border-amber-200 bg-amber-50 text-amber-800",
  fail: "border-red-200 bg-red-50 text-red-800", unknown: "border-dashed border-slate-400 bg-slate-100 text-slate-700",
};
export const EVIDENCE_LABEL: Record<string, string> = { observed: "Observed", reconstructed: "Reconstructed", inferred: "Inferred", incomplete: "Incomplete", reported: "Reported", unavailable: "Unavailable" };
export const FINDING_LABEL = { breached: "Breached", approaching: "Approaching the limit", ok: "Within the limit", unknown: "Unknown (not evaluated)" } as const;
export const FINDING_STYLE = {
  breached: "border-red-200 bg-red-50 text-red-800", approaching: "border-sky-200 bg-sky-50 text-sky-800",
  ok: "border-slate-200 bg-slate-50 text-slate-700", unknown: "border-dashed border-slate-400 bg-slate-100 text-slate-600",
} as const;
export const FINDING_ORDER = { breached: 0, approaching: 1, unknown: 2, ok: 3 } as const;

/** A factor that is not required and Unknown is "not assessed": shown, but it does not hold the verdict. */
export const isNotAssessed = (f: Pick<QualityFactor, "required" | "status">): boolean => !f.required && f.status === "unknown";
export const statusWord = (f: Pick<QualityFactor, "required" | "status">): string => (isNotAssessed(f) ? "Not assessed" : STATUS_WORD[f.status]);

export const fmtPct = (v: number | null | undefined): string => (v === null || v === undefined ? "Unknown" : `${Math.round(v * 1000) / 10}%`);
export const fmtCount = (v: number | null | undefined): string => (v === null || v === undefined ? "Unknown" : String(v));
export const unitText = (unit: string) => (unit === "days" ? " days" : unit === "percent" ? "%" : "");
export const fmtValue = (v: number | null, unit: string) => (v === null ? "—" : `${Number.isInteger(v) ? v : v.toFixed(2)}${unitText(unit)}`);
export const fmtYmd = (iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—");

/** Text alternative for a trend: every release, Unknown ones included, and the limitation. */
export function trendText(t: Trend, asPct: boolean): string {
  const cells = t.points.map((p) => `${p.name}: ${p.value === null ? "Unknown" : asPct ? fmtPct(p.value) : String(p.value)}${p.comparableToPrevious === false ? " (not comparable with the release before)" : ""}`);
  return `${cells.length ? cells.join("; ") : "No releases."}${t.limitation ? ` Limitation: ${t.limitation}` : ""}`;
}

export const TREND_LABEL: Record<string, { label: string; pct: boolean }> = {
  design: { label: "Design coverage", pct: true }, execution: { label: "Execution coverage", pct: true }, regression: { label: "Regression completion", pct: true },
  defects: { label: "Defects associated", pct: false }, escapes: { label: "Confirmed production escapes", pct: false }, classification: { label: "Classification completeness", pct: true },
};

export const releaseLabel = (o: { projectKey: string; name: string; released: boolean }) => `${o.projectKey} · ${o.name}${o.released ? "" : " (unreleased)"}`;
