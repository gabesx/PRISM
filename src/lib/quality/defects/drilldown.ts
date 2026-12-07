// Evidence rows behind the defect figures. Pure selection, ordering and paging. These rows name an assignee, so the route behind them needs
// quality.view_evidence; nothing here sorts or counts by person.
import type { DefectAnalysis } from "./engine";

export const DEFECT_DRILL_KINDS = ["list", "aging", "reopened", "escapes", "suggestions", "patterns"] as const;
export type DefectDrillKind = (typeof DEFECT_DRILL_KINDS)[number];
export const PATTERN_KINDS = ["epic", "service", "label"] as const;

export type DrillOptions = { critical?: boolean; patternKind?: (typeof PATTERN_KINDS)[number] | null; patternValue?: string | null; patternMin?: number };

const byKey = (a: DefectAnalysis, b: DefectAnalysis) => a.key.localeCompare(b.key);
const time = (d: Date | null) => (d ? d.getTime() : 0);

/** The defects behind a card or table, in a stable order (the issue key breaks every tie). `a` must already be restricted to the viewer's scope and filters. */
export function selectDefects(all: DefectAnalysis[], kind: DefectDrillKind, o: DrillOptions = {}): DefectAnalysis[] {
  switch (kind) {
    case "list": return all.filter((a) => a.createdInPeriod).sort((a, b) => time(b.createdAt) - time(a.createdAt) || byKey(a, b));
    case "aging": return all.filter((a) => a.open && a.ageDays !== null && (!o.critical || a.critical === true)).sort((a, b) => (b.ageDays ?? 0) - (a.ageDays ?? 0) || byKey(a, b));
    case "reopened": return all.filter((a) => a.reopen.evaluable && a.reopen.resolvedInWindow && a.reopen.reopenCount > 0).sort((a, b) => b.reopen.reopenCount - a.reopen.reopenCount || byKey(a, b));
    case "escapes": return all.filter((a) => a.createdInPeriod && a.stage === "production_escape" && a.classification?.productionImpact === "confirmed").sort((a, b) => time(b.createdAt) - time(a.createdAt) || byKey(a, b));
    case "suggestions": return all.filter((a) => a.createdInPeriod && a.suggestion !== null).sort((a, b) => time(b.createdAt) - time(a.createdAt) || byKey(a, b));
    case "patterns": {
      if (!o.patternKind || !o.patternValue) return [];
      const v = o.patternValue;
      const hit = all.filter((a) => a.createdInPeriod && (o.patternKind === "epic" ? a.parentKey === v : o.patternKind === "service" ? a.service === v : a.labels.includes(v)));
      return hit.length >= (o.patternMin ?? 1) ? hit.sort(byKey) : [];
    }
  }
}

export type DefectRow = {
  key: string; summary: string | null; projectKey: string | null; squad: string | null; assignee: string | null;
  severity: string; status: string | null; statusCategory: string | null; createdAt: string | null; resolvedAt: string | null; ageDays: number | null;
  stage: DefectAnalysis["stage"]; productionImpact: string | null; releaseVersionId: number | null; basis: string | null;
  reopenCount: number | null; reopenNote: string; foundBy: string[]; suggestion: string | null; evidence: "observed" | "inferred" | "reported" | "incomplete";
};

export function toRow(a: DefectAnalysis): DefectRow {
  const c = a.classification;
  return {
    key: a.key, summary: a.summary, projectKey: a.projectKey, squad: a.squad, assignee: a.assigneeName,
    severity: a.severity, status: a.statusName, statusCategory: a.category, createdAt: a.createdAt?.toISOString() ?? null, resolvedAt: a.resolutionDate?.toISOString() ?? null, ageDays: a.ageDays,
    stage: a.stage, productionImpact: c?.productionImpact ?? null, releaseVersionId: c?.releaseVersionId ?? null, basis: c?.basis ?? null,
    reopenCount: a.reopen.evaluable ? a.reopen.reopenCount : null,
    reopenNote: a.reopen.evaluable ? "Complete history" : "History unavailable: reopens cannot be determined for this defect.",
    foundBy: a.foundByKeys.slice(0, 5),
    suggestion: a.suggestion ? `Suggested production impact (inferred): ${[a.suggestion.incident ? "linked to an incident" : "", a.suggestion.label ? "production-impact label" : ""].filter(Boolean).join(" and ")}` : null,
    evidence: a.suggestion ? "inferred" : c ? "reported" : "observed",
  };
}

/** Slices an ordered list; the total is the size of the list AFTER scope and filters. */
export function paginate<T>(rows: T[], page: number, pageSize: number): { rows: T[]; total: number; page: number; pageSize: number; pages: number } {
  const start = (page - 1) * pageSize;
  return { rows: rows.slice(start, start + pageSize), total: rows.length, page, pageSize, pages: Math.max(1, Math.ceil(rows.length / pageSize)) };
}
