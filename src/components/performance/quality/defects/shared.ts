// Pure client-side helpers for the Defect Intelligence screen. Nothing server-side (database, Prisma) is imported.
import type { DefectSummary } from "@/lib/quality/defects/engine";
import type { DefectRow } from "@/lib/quality/defects/drilldown";
import type { DefectOptions } from "@/lib/quality/defects/load";

export { api, defaultFilters as defaultPeriod, validPeriod, fmtNum, fmtPct, fmtDay, fmtDateTime } from "@/components/performance/delivery/prs/shared";
export type { ApiResult } from "@/components/performance/delivery/prs/shared";

export type Summary = { summary: DefectSummary; options: DefectOptions; restricted: boolean; capabilities: { evidence: boolean; classify: boolean } };
export type Drill = { rows: DefectRow[]; total: number; page: number; pageSize: number; pages: number; truncated: boolean; hiddenEvidence: boolean };
export type DefectFilters = { from: string; to: string; project: string; squad: string; release: string };

const ymd = (d: Date) => d.toISOString().slice(0, 10);
export const defaultDefectFilters = (now = new Date()): DefectFilters => ({ from: ymd(new Date(now.getTime() - 29 * 86_400_000)), to: ymd(now), project: "", squad: "", release: "" });
export function queryOf(f: DefectFilters, extra: Record<string, string | number> = {}): string {
  const q = new URLSearchParams({ from: f.from, to: f.to });
  if (f.project) q.set("project", f.project);
  if (f.squad) q.set("squad", f.squad);
  if (f.release) q.set("release", f.release);
  for (const [k, v] of Object.entries(extra)) q.set(k, String(v));
  return q.toString();
}

/** Hours rendered as days for defects (resolution time is days to weeks, not minutes). */
export const fmtDays = (hours: number | null | undefined): string => (hours === null || hours === undefined || Number.isNaN(hours) ? "-" : hours < 48 ? `${hours < 10 ? hours.toFixed(1) : Math.round(hours)} h` : `${(hours / 24).toFixed(1)} d`);

export const STAGE_LABEL: Record<string, string> = {
  pre_release: "Pre-release", known_accepted: "Known accepted", post_release: "Post-release discovery", production_escape: "Confirmed production escape", unclassified: "Unclassified",
};
export const STAGE_HELP: Record<string, string> = {
  pre_release: "Found before release, as classified by a person.",
  known_accepted: "Knowingly shipped with the defect. Never counted as an escape.",
  post_release: "Discovered after release. Not assumed to be an escape: needs a person to confirm production impact.",
  production_escape: "Confirmed production impact, a release, a person and a written basis. The only way an escape is counted.",
  unclassified: "No person has classified it yet. Not assumed to be pre-release.",
};
export const IMPACT_LABEL: Record<string, string> = { confirmed: "Confirmed impact", none: "No production impact", unknown: "Impact unknown" };

type Query = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] ?? "" : v ?? "");
const YMD = /^\d{4}-\d{2}-\d{2}$/;
/** Initial filters from a page URL (the Overview links carry them). Anything malformed is ignored; the API still validates and answers 404 for what the viewer cannot see. */
export function defectFiltersFromQuery(q: Query, now = new Date()): DefectFilters {
  const f = defaultDefectFilters(now);
  const project = one(q.project).toUpperCase(), squad = one(q.squad).slice(0, 100), release = one(q.release);
  if (/^[A-Z][A-Z0-9_]{0,19}$/.test(project)) f.project = project;
  if (squad && !/[\u0000-\u001f<>]/.test(squad)) f.squad = squad;
  if (/^\d{1,9}$/.test(release)) f.release = release;
  if (YMD.test(one(q.from)) && YMD.test(one(q.to))) { f.from = one(q.from); f.to = one(q.to); }
  return f;
}
