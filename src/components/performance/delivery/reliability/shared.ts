import type { Change, DurationName, FlowAggregate, StageName, StageStatus } from "@/lib/delivery/flow/link";
import type { IncidentRow, TimelineRow, TimelineSummary, TrendBucket, FreshnessRow } from "@/lib/delivery/flow/reliability";
import type { DeliveryFinding, DeliveryRuleConfig, DeliveryRuleDef } from "@/lib/delivery/rules/engine";
import type { RiskView } from "@/lib/risks/store";

// Types and pure helpers for the Reliability page (kept out of the components so they can be tested without a DOM). Shared look-and-feel constants
// and the fetch helper come from the Phase 4 risks components.
export { api, BTN, BTN_PRIMARY, CARD, SELECT, availableActions, reasonValid, failureMessage, fmtDateTime } from "@/components/performance/risks/shared";
export type { DeliveryFinding, RiskView, DeliveryRuleConfig };

export type RuleRow = DeliveryRuleDef & { config: DeliveryRuleConfig };
export type Caps = { evidence: boolean; manage: boolean; configure: boolean };
export type Paged<T> = { rows: T[]; total: number; page: number; pageSize: number };
export type Payload = {
  range: { from: string; to: string };
  repositories: { id: number; fullName: string }[];
  environments: { productionConfigured: boolean; production: string[] };
  flow: { cohort: string; truncated: boolean; productionConfigured: boolean; overall: FlowAggregate; byRepository: { repositoryId: number; repository: string; aggregate: FlowAggregate }[]; unavailable: { incidents: string | null; deployments: string | null; pipelines: string | null } };
  leadTime: FlowAggregate["leadTime"];
  deployments: { summary: TimelineSummary } & Paged<TimelineRow>;
  trends: TrendBucket[];
  incidents: Omit<Paged<IncidentRow>, "rows"> & { rows: IncidentRow[]; truncated: boolean; coverageMissing: string | null };
  recovery: { resolved: number; censored: number; medianHours: number | null; p90Hours: number | null; unknownReason: string | null; history: { ref: string; openedAt: string; resolvedAt: string | null; hours: number | null; censored: boolean }[] };
  freshness: FreshnessRow[];
  evidenceHidden: boolean;
  risks: RiskView[]; risksTotal: number; risksPage: number;
  bottlenecks: { ruleId: string; repository: string; breached: number; approaching: number }[];
  rules: RuleRow[];
  restricted: boolean;
  capabilities: Caps;
  note?: string;
};
export type EvalPayload = { findings: DeliveryFinding[]; bottlenecks: Payload["bottlenecks"]; persisted: { raised: number; updated: number; resolved: number; unchanged: number } | null; preview?: boolean; enabledRules: number; restricted?: boolean };
export type DrillPayload = { rows: (Omit<Change, "authorHandle"> & { author: string | null })[]; total: number; page: number; pageSize: number; truncated: boolean };

export const STAGE_LABEL: Record<StageName, string> = { issue: "Issue", pr: "Pull request", review: "First review", merge: "Merge", ci: "CI", deployment: "Production deployment", incident: "Incident" };
export const STATUS_WORD: Record<StageStatus, string> = { present: "Present", missing: "Missing", disconnected: "Disconnected", unavailable: "Unavailable" };
export const STATUS_TONE: Record<StageStatus, string> = {
  present: "border-slate-200 bg-white text-slate-800",
  missing: "border-amber-200 bg-amber-50 text-amber-900",
  disconnected: "border-orange-200 bg-orange-50 text-orange-900",
  unavailable: "border-dashed border-slate-400 bg-slate-100 text-slate-600",
};
export const DURATION_LABEL: Record<DurationName, string> = { openToReview: "Opened to first review", reviewToMerge: "First review to merge", mergeToCi: "Merge to CI complete", mergeToProduction: "Merge to production deployment" };
export const EVIDENCE_LABEL: Record<string, string> = { observed: "Observed", reconstructed: "Reconstructed", inferred: "Inferred", incomplete: "Incomplete", unavailable: "Unavailable" };
export const EXCLUDED_LABEL: Record<string, string> = {
  no_qualifying_review: "no qualifying review", not_merged: "not merged", no_post_merge_ci: "no CI on the merge commit", ci_unavailable: "CI data unavailable", ci_before_merge: "CI finished before merge",
  no_production_deployment: "no production deployment", deployment_unavailable: "deployment data unavailable", deployment_time_unknown: "deployment time unknown", deployment_before_merge: "deployment before merge",
  review_before_open: "review before open", merge_before_review: "merge before review",
};

export const fmtHours = (h: number | null | undefined): string => (h === null || h === undefined ? "Unknown" : h >= 48 ? `${Math.round((h / 24) * 10) / 10} days` : `${Math.round(h * 10) / 10} h`);
export const fmtPct = (p: number | null | undefined): string => (p === null || p === undefined ? "Unknown" : `${Math.round(p * 10) / 10}%`);
export const fmtYmd = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "—");

/** The excluded counts of a lead-time summary as readable text, e.g. "2 not merged, 1 no qualifying review". */
export function excludedText(excluded: Record<string, number>): string {
  const parts = Object.entries(excluded).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${n} ${EXCLUDED_LABEL[k] ?? k.replace(/_/g, " ")}`);
  return parts.length ? parts.join(", ") : "none";
}

/** Text alternative for the weekly trend chart: every bucket, Unknown ones included, with the reason. */
export function trendSummary(trends: TrendBucket[], metric: "cfr" | "recovery"): string {
  const cells = trends.map((t) => {
    const m = t[metric];
    if (m.status === "unknown") return `week of ${t.weekStart}: Unknown (${m.reason})`;
    return metric === "cfr" ? `week of ${t.weekStart}: ${fmtPct((m as { value: { ratePct: number } }).value.ratePct)} of ${(m as { value: { total: number } }).value.total} deployments` : `week of ${t.weekStart}: median ${fmtHours((m as { value: { medianHours: number } }).value.medianHours)}`;
  });
  return cells.length ? cells.join("; ") : "No weeks in this period.";
}

/** Messages for datasets that are missing across every visible repository (explicit unavailable states). */
export function unavailableMessages(p: Pick<Payload, "flow" | "incidents">): string[] {
  const u = p.flow.unavailable;
  return [u.incidents ?? p.incidents.coverageMissing, u.deployments, u.pipelines].filter((x, i, a): x is string => !!x && a.indexOf(x) === i);
}

/** Default period: the last 30 days up to today (inclusive), as YYYY-MM-DD. */
export function defaultPeriod(now: Date): { from: string; to: string } {
  const to = now.toISOString().slice(0, 10);
  return { to, from: new Date(now.getTime() - 29 * 86_400_000).toISOString().slice(0, 10) };
}
export const periodValid = (from: string, to: string) => /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to && (Date.parse(to) - Date.parse(from)) / 86_400_000 < 366;

export const FINDING_ORDER = { breached: 0, approaching: 1, unknown: 2, ok: 3 } as const;
export const unitText = (unit: string) => (unit === "hours" ? " h" : unit === "percent" ? "%" : "");
export const fmtValue = (v: number | null, unit: string) => (v === null ? "—" : `${Number.isInteger(v) ? v : v.toFixed(2)}${unitText(unit)}`);
