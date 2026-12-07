// Pure client-side helpers for the Test Coverage screen. Nothing server-side is imported at runtime (types only).
import type { QualityEvidence } from "@/lib/quality/types";
export { api, fmtDay, fmtPct, fmtDateTime, measuredReason, measuredText } from "@/components/performance/delivery/prs/shared";

export type CoverageFilters = { project: string; squad: string; release: string; from: string; to: string; basis: "created" | "resolved" };
export const emptyFilters = (): CoverageFilters => ({ project: "", squad: "", release: "", from: "", to: "", basis: "created" });

export function queryOf(f: CoverageFilters, extra: Record<string, string | number> = {}): string {
  const q = new URLSearchParams();
  for (const k of ["project", "squad", "release"] as const) if (f[k]) q.set(k, f[k]);
  if (f.from && f.to) { q.set("from", f.from); q.set("to", f.to); q.set("basis", f.basis); }
  for (const [k, v] of Object.entries(extra)) q.set(k, String(v));
  return q.toString();
}

/** The period is optional, but both ends or neither; at most 366 days (mirrors the server). */
export function validPeriod(f: Pick<CoverageFilters, "from" | "to">): string | null {
  if (!f.from && !f.to) return null;
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(f.from) || !re.test(f.to)) return "Choose both a start and an end date, or clear them.";
  const a = Date.parse(`${f.from}T00:00:00Z`), b = Date.parse(`${f.to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return "The end date must not be before the start date.";
  return (b - a) / 86_400_000 + 1 > 366 ? "The period can be at most 366 days." : null;
}

export const EVIDENCE_TEXT: Record<QualityEvidence, string> = { observed: "Observed", reconstructed: "Reconstructed", inferred: "Inferred", incomplete: "Incomplete", reported: "Reported", unavailable: "Unavailable" };
export const EVIDENCE_TITLE: Record<QualityEvidence, string> = {
  observed: "Read directly from Jira.", reconstructed: "Rebuilt from other recorded facts.", inferred: "Derived by a stated rule; a candidate, not a fact.",
  incomplete: "Computed from partial data; the real value may differ.", reported: "Typed into a Test Completion Report by a person; no test tool supplied it.", unavailable: "No source supplies this.",
};
export const EVIDENCE_CLASS: Record<QualityEvidence, string> = {
  observed: "border-emerald-300 bg-emerald-50 text-emerald-900", reconstructed: "border-sky-300 bg-sky-50 text-sky-900", inferred: "border-violet-300 bg-violet-50 text-violet-900",
  incomplete: "border-amber-300 bg-amber-50 text-amber-900", reported: "border-indigo-300 bg-indigo-50 text-indigo-900", unavailable: "border-dashed border-slate-400 bg-white text-slate-700",
};

export const METRIC_LABEL: Record<string, string> = { requirement_design_coverage: "Design coverage", requirement_execution_coverage: "Execution coverage", test_execution_coverage: "Test execution coverage (report)" };
export const fmtCount = (n: number | null | undefined): string => (n === null || n === undefined ? "Unknown" : String(n));

type Query = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");
const YMD = /^\d{4}-\d{2}-\d{2}$/;
/** Initial filters from a page URL (the Overview links carry them). Anything malformed is ignored; the API still validates and answers 404 for what the viewer cannot see. */
export function coverageFiltersFromQuery(q: Query): CoverageFilters {
  const f = emptyFilters();
  const project = one(q.project).toUpperCase(), squad = one(q.squad).slice(0, 100), release = one(q.release);
  if (/^[A-Z][A-Z0-9_]{0,19}$/.test(project)) f.project = project;
  if (squad && !/[\u0000-\u001f<>]/.test(squad)) f.squad = squad;
  if (/^\d{1,9}$/.test(release)) f.release = release;
  if (YMD.test(one(q.from)) && YMD.test(one(q.to))) { f.from = one(q.from); f.to = one(q.to); }
  return f;
}
