// Defect & escape intelligence (Phase 6C). PURE: no database, clock or randomness; the as-of instant and the period are inputs.
// What a Jira issue type, severity, link type or label MEANS comes only from the mappings passed in (never from a name). Missing data is
// Unknown with a reason, never zero. A defect is counted once per metric scope (by issue key). Nothing here ranks people.
import { CANCEL_RESOLUTIONS } from "@/lib/performance/sprintHistory";
import { median, ok, percentile, ratio, unknown, type DefectStage, type Measured, type ProductionImpact, type QualityEvidence } from "../types";
import type { QualityMappings } from "../mappings";

const DAY = 86_400_000;
export const UNSPECIFIED = "Unspecified";
export const AGE_BUCKETS = ["0-7", "8-14", "15-30", "31-60", "61-90", "90+"] as const;
export type AgeBucket = (typeof AGE_BUCKETS)[number];
export const STAGES = ["pre_release", "known_accepted", "post_release", "production_escape", "unclassified"] as const satisfies readonly DefectStage[];
export const DEFAULT_PATTERN_MIN = 3;
const SMALL_SAMPLE = 5;

export type Category = "new" | "indeterminate" | "done";
export type StatusEvent = { at: Date; from: string | null; to: string | null };
export type ResolutionEvent = { at: Date; to: string | null };
export type HistoryCoverage = "complete" | "partial" | "unavailable" | "none";
export type ClassificationInput = { id: number; stage: Exclude<DefectStage, "unclassified">; productionImpact: ProductionImpact; releaseVersionId: number | null; basis: string; decidedAt: Date };

export type DefectInput = {
  key: string; summary: string | null; projectKey: string | null; squad: string | null; assigneeName: string | null;
  createdAt: Date | null; resolutionDate: Date | null;
  statusName: string | null; severity: string | null; parentKey: string | null; service: string | null; labels: string[];
  history: HistoryCoverage; statusEvents: StatusEvent[]; resolutionEvents: ResolutionEvent[];
  /** Keys of the test / test-execution issues linked with a "defect found" link type. Duplicate rows are collapsed. */
  foundByKeys: string[];
  /** True when a link of the mapped incident type touches the defect. */
  incidentLink: boolean;
  classification: ClassificationInput | null;
  releaseIds: number[];
};
export type ReleaseInput = { id: number; name: string; projectKey: string | null; released: boolean; releaseDate: Date | null; deliveredRequirements: number | null; requirementReason: string | null };

export type EngineParams = { patternMin: number; bucket: "day" | "week" };
export type EngineInput = {
  defects: DefectInput[]; releases: ReleaseInput[];
  /** Lower-cased status name -> Jira status category. A status absent here has an unknown category. */
  categories: Record<string, string>;
  mappings: QualityMappings;
  range: { from: Date; to: Date }; asOf: Date;
  params?: Partial<EngineParams>;
  truncated?: boolean;
  /** Some evidence (a linked test issue) is outside the viewer's visibility. A boolean, never a count. */
  hiddenEvidence?: boolean;
};

export type Definition = { label: string; formula: string; denominator: string; exclusions: string; evidence: string; limitation: string };
export const DEFINITIONS: Record<string, Definition> = {
  defect_set: { label: "Which issues are defects", formula: "Issues whose issue type is mapped as a defect type, not deleted, and visible to you (assignee scope).", denominator: "Not a rate.", exclusions: "Unmapped issue types are never guessed from a name. With no defect type mapped every figure is Unavailable.", evidence: "Observed (Jira issue rows).", limitation: "A defect is counted once by issue key in every figure. Counts cover only the defects you may see." },
  volume: { label: "Defect volume trend", formula: "Defects created per UTC day (periods up to 31 days) or per UTC week (Monday start) inside the period, split by severity, project and squad.", denominator: "Not a rate.", exclusions: "Defects with no created date are listed as excluded, not dropped silently. A missing severity is shown as Unspecified, never guessed.", evidence: "Observed.", limitation: "Squad is the assignee's squad; unassigned defects show as No squad. The first and last week may be partial." },
  severity: { label: "Severity distribution", formula: "Defects created in the period grouped by the Jira severity name.", denominator: "Defects created in the period.", exclusions: "None. Unspecified is its own group.", evidence: "Observed.", limitation: "Which severities are critical comes only from the severity mapping; with none mapped, critical figures are Unknown." },
  aging: { label: "Open defect aging", formula: "Open defects by age in whole days since creation as of the as-of instant: 0-7, 8-14, 15-30, 31-60, 61-90, 90+.", denominator: "Open defects as of the as-of instant (all periods).", exclusions: "Open = status category is not Done and the status is not in the cancel family. Defects whose status category is unknown, or with no created date, are counted separately.", evidence: "Observed from current status; not rebuilt from history.", limitation: "Status category comes from the synced Jira status list; a status without a category cannot be classified." },
  resolution_time: { label: "Resolution time", formula: "Median and 90th percentile (nearest rank) of resolution date minus created date, for resolved, non-cancelled defects resolved in the period.", denominator: "Defects resolved in the period that are eligible (n is shown).", exclusions: "No resolution date, cancelled (cancel-family status or, with complete history, resolution), and resolution before creation are excluded and counted.", evidence: "Observed.", limitation: "Never an average. A small n is flagged: percentiles of a few defects are not stable." },
  reopen_rate: { label: "Reopen rate", formula: "Defects with at least one reopen / defects resolved at least once in the period. A reopen is a status change from a Done-category status to a non-Done status recorded in the Jira changelog after a resolution inside the period.", denominator: "Defects resolved at least once in the period with a complete changelog.", exclusions: "Defects whose changelog is not complete are not evaluated: they are counted as history unavailable and make the figure incomplete. A reopen is never inferred from the current status.", evidence: "Observed when every candidate has a complete history; otherwise incomplete. Unknown when no history was backfilled.", limitation: "Needs the Phase 3 changelog backfill. Status names the status list cannot classify are ignored and reported." },
  discovery: { label: "Discovery stage and detection", formula: "Stage comes from the current person classification (pre-release, known accepted, post-release, production escape); a defect with no classification is Unclassified. Found by a test: a link of a mapped defect-found type to a test or test-execution issue.", denominator: "Defects created in the period; the five stage buckets sum to it.", exclusions: "A test link and a classification are independent facts; with neither a defect has an unknown discovery.", evidence: "Link: observed. Classification: recorded by a person.", limitation: "Unclassified is not pre-release: no stage is assumed." },
  escapes: { label: "Production escapes", formula: "Defects whose current classification is production escape (confirmed production impact, a release, a person and a written basis). Counted per release, squad and project.", denominator: "Not a rate here; see the escape rate.", exclusions: "Known accepted and post-release defects are never escapes. Suggestions (incident link or production-impact label) are shown for a person to classify and are never counted.", evidence: "Recorded by a person; suggestions are inferred.", limitation: "A post-release discovery is not assumed to be an escape. Without classification there are no confirmed escapes." },
  escape_rate: { label: "Escape rate per release", formula: "Confirmed escapes of the release / defects associated with the release (a release link of fix version, link or explicit evidence). The share of those defects that are classified is shown beside it.", denominator: "Defects associated with the release.", exclusions: "A release with no associated defect is Unknown. Escapes classified to a release that the defect is not associated with are shown separately.", evidence: "Incomplete whenever some associated defects are unclassified.", limitation: "The rate can only rise as more defects are classified; read it with the classified share." },
  density: { label: "Defect density", formula: "Defects associated with a release / delivered requirement-type issues in the same fix version.", denominator: "Delivered requirement-type issues (status category Done, not cancelled) in the release's fix version.", exclusions: "Unknown when no requirement type is mapped or none was delivered. Labelled per release, never per person.", evidence: "Observed.", limitation: "Counts only issues you may see. Issues without a story-point estimate still count one each." },
  patterns: { label: "Recurring patterns", formula: "Parent epic, service or label shared by at least N defects created in the period (N is a parameter, default 3).", denominator: "Not a rate.", exclusions: "Defects without a parent, service or label do not form a pattern.", evidence: "Inferred: a repeated-pattern candidate, never a cause.", limitation: "Repetition can be coincidence or tagging habit; investigate before concluding." },
  funnel: { label: "Defect lifecycle funnel", formula: "Created in the period -> currently in progress -> currently resolved (Done, not cancelled) -> reopened (from the changelog).", denominator: "Defects created in the period.", exclusions: "Cancelled defects and defects with an unknown status category are counted apart.", evidence: "First stages: observed now (current status). Reopened: from history, incomplete when history is partial.", limitation: "Stages are current states, not a cumulative flow: a resolved defect is not also counted as in progress." },
  release_comparison: { label: "Release defect comparison", formula: "Per release with associated defects: counts by severity, escapes, density and classification completeness.", denominator: "Defects associated with each release.", exclusions: "A release is flagged not comparable when its scope is more than 2x larger or smaller than the median release, or its evidence is incomplete.", evidence: "Per row.", limitation: "Different release sizes and classification completeness make raw counts misleading; the limitation is shown with each row." },
};

const norm = (s: string) => s.replace(/[’‘`]/g, "'").trim().toLowerCase();
const inRange = (d: Date | null, r: { from: Date; to: Date }): boolean => !!d && d >= r.from && d < r.to;
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const uniqueSorted = (xs: string[]) => [...new Set(xs)].sort((a, b) => a.localeCompare(b));

export function ageBucket(days: number): AgeBucket {
  return days <= 7 ? "0-7" : days <= 14 ? "8-14" : days <= 30 ? "15-30" : days <= 60 ? "31-60" : days <= 90 ? "61-90" : "90+";
}

export type DefectAnalysis = {
  key: string; summary: string | null; projectKey: string | null; squad: string | null; assigneeName: string | null;
  severity: string; severityRaw: string | null; createdAt: Date | null; resolutionDate: Date | null;
  statusName: string | null; category: Category | null; cancelled: boolean;
  open: boolean; ageDays: number | null; ageBucket: AgeBucket | null; critical: boolean | null;
  createdInPeriod: boolean; resolvedInPeriod: boolean;
  stage: DefectStage; classification: ClassificationInput | null; foundByKeys: string[]; found: "test_link" | "classification" | "both" | "unknown";
  history: HistoryCoverage; reopen: { evaluable: boolean; resolvedInWindow: boolean; reopenCount: number };
  suggestion: { incident: boolean; label: boolean } | null;
  parentKey: string | null; service: string | null; labels: string[]; releaseIds: number[];
};

const categoryOf = (cats: Record<string, string>, name: string | null): Category | null => {
  if (!name) return null;
  const c = cats[name.trim().toLowerCase()]?.toLowerCase();
  return c === "new" || c === "indeterminate" || c === "done" ? c : null;
};

/** A valid confirmed escape: the DB CHECK guarantees this; the engine re-checks so a corrupt row can never inflate a count. */
const isConfirmedEscape = (c: ClassificationInput | null): boolean => !!c && c.stage === "production_escape" && c.productionImpact === "confirmed" && c.releaseVersionId !== null && c.basis.trim().length >= 10;

export function analyseDefects(input: EngineInput): { analyses: DefectAnalysis[]; unmappedStatuses: string[]; duplicates: number } {
  const { mappings, range, asOf } = input;
  const criticalMapped = mappings.severity_critical.length > 0;
  const criticalSet = new Set(mappings.severity_critical.map(norm));
  const incidentMapped = mappings.link_incident.length > 0;
  const labelMapped = mappings.label_production_impact.length > 0;
  const labelSet = new Set(mappings.label_production_impact.map(norm));
  const unmapped = new Set<string>();
  const seen = new Set<string>();
  const analyses: DefectAnalysis[] = [];
  let duplicates = 0;
  for (const d of [...input.defects].sort((a, b) => a.key.localeCompare(b.key))) {
    if (seen.has(d.key)) { duplicates++; continue; } // counted once by issue key
    seen.add(d.key);
    const category = categoryOf(input.categories, d.statusName);
    const complete = d.history === "complete";
    const latestResolution = complete && d.resolutionEvents.length > 0 ? [...d.resolutionEvents].sort((a, b) => a.at.getTime() - b.at.getTime()).at(-1)?.to ?? null : null;
    const cancelled = (d.statusName !== null && CANCEL_RESOLUTIONS.includes(norm(d.statusName))) || (latestResolution !== null && CANCEL_RESOLUTIONS.includes(norm(latestResolution)));
    const open = category !== null && category !== "done" && !cancelled;
    const age = open && d.createdAt && d.createdAt <= asOf ? Math.floor((asOf.getTime() - d.createdAt.getTime()) / DAY) : null;
    const sev = d.severity && d.severity.trim() ? d.severity.trim() : null;

    // Reopen: only from a complete changelog; never from the current status.
    let resolvedInWindow = false, reopenCount = 0;
    if (complete) {
      const evs = [...d.statusEvents].sort((a, b) => a.at.getTime() - b.at.getTime());
      let firstResolve: Date | null = null;
      const cat = (n: string | null) => { const c = categoryOf(input.categories, n); if (c === null && n) unmapped.add(n); return c; };
      for (const e of evs) {
        const from = e.from === null ? null : cat(e.from), to = cat(e.to);
        if (to === null || (e.from !== null && from === null)) continue; // an unclassifiable status: the transition cannot be judged (reported in warnings)
        if (to === "done" && from !== "done" && inRange(e.at, range) && firstResolve === null) firstResolve = e.at;
      }
      resolvedInWindow = firstResolve !== null;
      if (firstResolve) {
        for (const e of evs) {
          if (e.at < firstResolve || e.at >= range.to) continue;
          const from = categoryOf(input.categories, e.from), to = categoryOf(input.categories, e.to);
          if (from === "done" && to !== null && to !== "done") reopenCount++;
        }
      }
    }

    const c = d.classification;
    const stage: DefectStage = c ? c.stage : "unclassified";
    const foundByKeys = uniqueSorted(d.foundByKeys);
    const found = foundByKeys.length > 0 && c ? "both" : foundByKeys.length > 0 ? "test_link" : c ? "classification" : "unknown";
    const lblHit = labelMapped && d.labels.some((l) => labelSet.has(norm(l)));
    const suggestion = !c && ((incidentMapped && d.incidentLink) || lblHit) ? { incident: incidentMapped && d.incidentLink, label: lblHit } : null;

    analyses.push({
      key: d.key, summary: d.summary, projectKey: d.projectKey, squad: d.squad, assigneeName: d.assigneeName,
      severity: sev ?? UNSPECIFIED, severityRaw: sev, createdAt: d.createdAt, resolutionDate: d.resolutionDate,
      statusName: d.statusName, category, cancelled, open, ageDays: age, ageBucket: age === null ? null : ageBucket(age),
      critical: !criticalMapped ? null : sev !== null && criticalSet.has(norm(sev)),
      createdInPeriod: inRange(d.createdAt, range), resolvedInPeriod: inRange(d.resolutionDate, range),
      stage, classification: c, foundByKeys, found, history: d.history, reopen: { evaluable: complete, resolvedInWindow, reopenCount },
      suggestion, parentKey: d.parentKey, service: d.service, labels: uniqueSorted(d.labels), releaseIds: [...new Set(d.releaseIds)].sort((a, b) => a - b),
    });
  }
  return { analyses, unmappedStatuses: [...unmapped].sort((a, b) => a.localeCompare(b)), duplicates };
}

// ---- summary types ----------------------------------------------------------------------------------------------------------

export type Counted = { name: string; count: number };
export type PatternCandidate = { kind: "epic" | "service" | "label"; value: string; count: number; exampleKeys: string[] };
export type ReleaseRow = {
  releaseId: number; name: string; projectKey: string | null; released: boolean; releaseDate: string | null;
  defects: number; bySeverity: Counted[]; escapes: number; escapesOutsideAssociation: number; postRelease: number;
  classified: number; classifiedShare: number | null;
  escapeRate: Measured<number>; density: Measured<number>; evidence: QualityEvidence;
  comparable: boolean; limitations: string[];
};
export type DefectSummary = {
  available: boolean; unavailableReason: string | null;
  range: { from: string; to: string }; asOf: string; evidence: QualityEvidence;
  totals: { defects: number; createdInPeriod: number; noCreatedDate: number; duplicatesCollapsed: number };
  volume: { bucket: "day" | "week"; labels: string[]; partial: boolean[]; total: number[]; bySeverity: { name: string; values: number[] }[]; byProject: Counted[]; bySquad: Counted[] };
  severity: { buckets: Counted[]; criticalMapped: boolean };
  aging: {
    buckets: { label: AgeBucket; count: number }[]; open: number; unknownCategory: number; noCreatedDate: number;
    critical: Measured<{ buckets: { label: AgeBucket; count: number }[]; open: number; keys: string[] }>;
  };
  resolution: { result: Measured<{ medianHours: number; p90Hours: number; n: number }>; smallSample: boolean; excluded: { noResolutionDate: number; cancelled: number; resolvedBeforeCreated: number; noCreatedDate: number } };
  reopen: { rate: Measured<number>; reopened: number; resolvedWithHistory: number; historyUnavailable: number; evidence: QualityEvidence; note: string };
  stages: { buckets: { stage: DefectStage; count: number }[]; foundByTest: number; unknownDiscovery: number; total: number };
  escapes: { confirmed: number; postRelease: number; knownAccepted: number; bySquad: Counted[]; byProject: Counted[]; byRelease: { releaseId: number; name: string; count: number }[]; classifiedShare: Measured<number> };
  suggestions: Measured<{ count: number; incidentLink: number; productionLabel: number; evidence: "inferred" }>;
  patterns: { min: number; candidates: PatternCandidate[]; note: string };
  funnel: { created: number; inProgress: number; resolved: number; cancelled: number; unknownCategory: number; reopened: Measured<number>; reopenedEvidence: QualityEvidence };
  releases: { rows: ReleaseRow[]; comparable: boolean; limitation: string | null };
  warnings: string[];
};

const countMap = (xs: string[]): Counted[] => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name));
};
/** Severity groups: Unspecified last, otherwise by name (a stable order that does not rank). */
const sevOrder = (a: string, b: string) => (a === UNSPECIFIED ? 1 : b === UNSPECIFIED ? -1 : a.localeCompare(b));

function weekStart(d: Date): Date {
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day));
}

function volumeOf(inPeriod: DefectAnalysis[], range: { from: Date; to: Date }, bucket: "day" | "week") {
  const starts: Date[] = [];
  if (bucket === "day") for (let t = range.from.getTime(); t < range.to.getTime(); t += DAY) starts.push(new Date(t));
  else for (let t = weekStart(range.from).getTime(); t < range.to.getTime(); t += 7 * DAY) starts.push(new Date(t));
  const index = new Map(starts.map((s, i) => [ymd(s), i]));
  const slot = (d: Date) => index.get(ymd(bucket === "day" ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())) : weekStart(d))) ?? -1;
  const sevNames = [...new Set(inPeriod.map((a) => a.severity))].sort(sevOrder);
  const total = starts.map(() => 0);
  const by = new Map(sevNames.map((n) => [n, starts.map(() => 0)]));
  for (const a of inPeriod) {
    const i = slot(a.createdAt as Date);
    if (i < 0) continue;
    total[i]++;
    (by.get(a.severity) as number[])[i]++;
  }
  const partial = starts.map((s, i) => bucket === "week" && (s < range.from || (i === starts.length - 1 && s.getTime() + 7 * DAY > range.to.getTime())));
  return {
    bucket, labels: starts.map(ymd), partial, total, bySeverity: sevNames.map((name) => ({ name, values: by.get(name) as number[] })),
    byProject: countMap(inPeriod.map((a) => a.projectKey ?? "No project")), bySquad: countMap(inPeriod.map((a) => a.squad ?? "No squad")),
  };
}

export function summarizeDefects(input: EngineInput): DefectSummary {
  const { range, asOf, mappings } = input;
  const params: EngineParams = { patternMin: input.params?.patternMin ?? DEFAULT_PATTERN_MIN, bucket: input.params?.bucket ?? ((range.to.getTime() - range.from.getTime()) / DAY <= 31 ? "day" : "week") };
  const base = { range: { from: ymd(range.from), to: ymd(new Date(range.to.getTime() - DAY)) }, asOf: asOf.toISOString() };
  const empty = <T,>(reason: string): Measured<T> => unknown(reason);
  const none = "Not available: no defect type is mapped.";

  if (mappings.defect_type.length === 0) {
    const reason = "No issue type is mapped as a defect, so defect metrics are Unavailable. An administrator can map defect types on the Sources page.";
    return {
      available: false, unavailableReason: reason, ...base, evidence: "unavailable",
      totals: { defects: 0, createdInPeriod: 0, noCreatedDate: 0, duplicatesCollapsed: 0 },
      volume: { bucket: params.bucket, labels: [], partial: [], total: [], bySeverity: [], byProject: [], bySquad: [] },
      severity: { buckets: [], criticalMapped: mappings.severity_critical.length > 0 },
      aging: { buckets: AGE_BUCKETS.map((label) => ({ label, count: 0 })), open: 0, unknownCategory: 0, noCreatedDate: 0, critical: empty(none) },
      resolution: { result: empty(none), smallSample: false, excluded: { noResolutionDate: 0, cancelled: 0, resolvedBeforeCreated: 0, noCreatedDate: 0 } },
      reopen: { rate: empty(none), reopened: 0, resolvedWithHistory: 0, historyUnavailable: 0, evidence: "unavailable", note: none },
      stages: { buckets: STAGES.map((stage) => ({ stage, count: 0 })), foundByTest: 0, unknownDiscovery: 0, total: 0 },
      escapes: { confirmed: 0, postRelease: 0, knownAccepted: 0, bySquad: [], byProject: [], byRelease: [], classifiedShare: empty(none) },
      suggestions: empty(none), patterns: { min: params.patternMin, candidates: [], note: none },
      funnel: { created: 0, inProgress: 0, resolved: 0, cancelled: 0, unknownCategory: 0, reopened: empty(none), reopenedEvidence: "unavailable" },
      releases: { rows: [], comparable: false, limitation: reason }, warnings: [reason],
    };
  }

  const { analyses, unmappedStatuses, duplicates } = analyseDefects(input);
  const warnings: string[] = [];
  const truncated = input.truncated === true;
  const base_ev: QualityEvidence = truncated ? "incomplete" : "observed";
  if (truncated) warnings.push("There are more defects than can be analysed at once; every figure is computed from a truncated set and is incomplete.");
  if (input.hiddenEvidence) warnings.push("Part of this evidence is outside your visibility.");
  if (unmappedStatuses.length > 0) warnings.push(`Status names without a Jira status category were ignored when reading history: ${unmappedStatuses.slice(0, 5).join(", ")}${unmappedStatuses.length > 5 ? " and more" : ""}.`);
  if (duplicates > 0) warnings.push(`${duplicates} duplicate defect row${duplicates === 1 ? "" : "s"} collapsed by issue key.`);

  const inPeriod = analyses.filter((a) => a.createdInPeriod);
  const noCreated = analyses.filter((a) => a.createdAt === null).length;
  if (noCreated > 0) warnings.push(`${noCreated} defect${noCreated === 1 ? " has" : "s have"} no created date and ${noCreated === 1 ? "is" : "are"} left out of period figures and aging.`);

  // aging
  const openList = analyses.filter((a) => a.open);
  const openAged = openList.filter((a) => a.ageBucket !== null);
  const bucketCounts = (xs: DefectAnalysis[]) => AGE_BUCKETS.map((label) => ({ label, count: xs.filter((a) => a.ageBucket === label).length }));
  const crit = openAged.filter((a) => a.critical === true);
  const unknownCategory = analyses.filter((a) => a.category === null && !a.cancelled).length;
  if (unknownCategory > 0) warnings.push(`${unknownCategory} defect${unknownCategory === 1 ? " has" : "s have"} a status whose category is unknown and ${unknownCategory === 1 ? "is" : "are"} not counted as open or resolved.`);
  const aging: DefectSummary["aging"] = {
    buckets: bucketCounts(openAged), open: openList.length, unknownCategory, noCreatedDate: openList.length - openAged.length,
    critical: mappings.severity_critical.length === 0 ? unknown("No severity is mapped as critical, so critical defects cannot be identified.") : ok({ buckets: bucketCounts(crit), open: crit.length, keys: crit.map((a) => a.key).slice(0, 25) }),
  };

  // resolution time
  const resolvedIn = analyses.filter((a) => a.resolvedInPeriod);
  const excluded = { noResolutionDate: analyses.filter((a) => a.category === "done" && !a.cancelled && a.resolutionDate === null).length, cancelled: 0, resolvedBeforeCreated: 0, noCreatedDate: 0 };
  const hours: number[] = [];
  for (const a of resolvedIn) {
    if (a.cancelled) excluded.cancelled++;
    else if (a.createdAt === null) excluded.noCreatedDate++;
    else if ((a.resolutionDate as Date) < a.createdAt) excluded.resolvedBeforeCreated++;
    else hours.push(((a.resolutionDate as Date).getTime() - a.createdAt.getTime()) / 3_600_000);
  }
  const resolution: DefectSummary["resolution"] = {
    result: hours.length === 0 ? unknown("No eligible defect was resolved in this period.") : ok({ medianHours: median(hours) as number, p90Hours: percentile(hours, 90) as number, n: hours.length }),
    smallSample: hours.length > 0 && hours.length < SMALL_SAMPLE, excluded,
  };

  // reopen
  const evaluable = analyses.filter((a) => a.reopen.evaluable && a.reopen.resolvedInWindow);
  const historyUnavailable = analyses.filter((a) => !a.reopen.evaluable && a.resolvedInPeriod).length;
  const anyHistory = analyses.some((a) => a.history !== "none");
  const reopened = evaluable.filter((a) => a.reopen.reopenCount > 0).length;
  let reopen: DefectSummary["reopen"];
  if (!anyHistory) {
    const reason = "Changelog history has not been backfilled (Phase 3 history backfill has not been run), so reopens cannot be determined.";
    reopen = { rate: unknown(reason), reopened: 0, resolvedWithHistory: 0, historyUnavailable, evidence: "unavailable", note: reason };
  } else if (evaluable.length === 0) {
    const reason = "No defect resolved in this period has a complete changelog, so a reopen rate cannot be stated.";
    reopen = { rate: unknown(reason), reopened: 0, resolvedWithHistory: 0, historyUnavailable, evidence: historyUnavailable > 0 ? "incomplete" : "unavailable", note: reason };
  } else {
    const incomplete = historyUnavailable > 0 || truncated;
    reopen = {
      rate: ratio(reopened, evaluable.length, "Reopen rate"), reopened, resolvedWithHistory: evaluable.length, historyUnavailable, evidence: incomplete ? "incomplete" : "observed",
      note: incomplete ? `${historyUnavailable} defect${historyUnavailable === 1 ? "" : "s"} resolved in the period ${historyUnavailable === 1 ? "has" : "have"} no complete history (history unavailable) and ${historyUnavailable === 1 ? "is" : "are"} not in this rate.` : "Every defect resolved in the period has a complete changelog.",
    };
  }
  if (reopen.evidence === "incomplete") warnings.push(reopen.note);

  // stages, discovery
  const stageBuckets = STAGES.map((stage) => ({ stage, count: inPeriod.filter((a) => a.stage === stage).length }));
  const stages: DefectSummary["stages"] = { buckets: stageBuckets, foundByTest: inPeriod.filter((a) => a.foundByKeys.length > 0).length, unknownDiscovery: inPeriod.filter((a) => a.found === "unknown").length, total: inPeriod.length };

  // escapes
  const escapesList = inPeriod.filter((a) => isConfirmedEscape(a.classification));
  const relNames = new Map(input.releases.map((r) => [r.id, r.name]));
  const byRel = new Map<number, number>();
  for (const a of escapesList) { const id = (a.classification as ClassificationInput).releaseVersionId as number; byRel.set(id, (byRel.get(id) ?? 0) + 1); }
  const classifiedCount = inPeriod.filter((a) => a.classification).length;
  const escapes: DefectSummary["escapes"] = {
    confirmed: escapesList.length, postRelease: inPeriod.filter((a) => a.stage === "post_release").length, knownAccepted: inPeriod.filter((a) => a.stage === "known_accepted").length,
    bySquad: countMap(escapesList.map((a) => a.squad ?? "No squad")), byProject: countMap(escapesList.map((a) => a.projectKey ?? "No project")),
    byRelease: [...byRel.entries()].map(([releaseId, count]) => ({ releaseId, name: relNames.get(releaseId) ?? `Release #${releaseId}`, count })).sort((a, b) => a.name.localeCompare(b.name) || a.releaseId - b.releaseId),
    classifiedShare: ratio(classifiedCount, inPeriod.length, "Classified share"),
  };

  // suggestions
  const sugg = inPeriod.filter((a) => a.suggestion);
  const suggestions: DefectSummary["suggestions"] = mappings.link_incident.length === 0 && mappings.label_production_impact.length === 0
    ? unknown("Neither an incident link type nor a production-impact label is mapped, so no suggestion can be made.")
    : ok({ count: sugg.length, incidentLink: sugg.filter((a) => a.suggestion?.incident).length, productionLabel: sugg.filter((a) => a.suggestion?.label).length, evidence: "inferred" as const });

  // patterns
  const groups = new Map<string, { kind: PatternCandidate["kind"]; value: string; keys: Set<string> }>();
  const add = (kind: PatternCandidate["kind"], value: string | null, key: string) => {
    if (!value || !value.trim()) return;
    const id = `${kind}\u0000${value}`;
    const g = groups.get(id) ?? { kind, value, keys: new Set<string>() };
    g.keys.add(key);
    groups.set(id, g);
  };
  for (const a of inPeriod) { add("epic", a.parentKey, a.key); add("service", a.service, a.key); for (const l of a.labels) add("label", l, a.key); }
  const candidates = [...groups.values()].filter((g) => g.keys.size >= params.patternMin)
    .map((g) => ({ kind: g.kind, value: g.value, count: g.keys.size, exampleKeys: [...g.keys].sort().slice(0, 5) }))
    .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind) || a.value.localeCompare(b.value)).slice(0, 50);
  const patterns = { min: params.patternMin, candidates, note: "Repeated-pattern candidates only: repetition is a prompt to investigate, never a cause." };

  // funnel
  const funnelReopened: Measured<number> = reopen.rate.status === "ok" ? ok(reopened) : unknown(reopen.note);
  const funnel: DefectSummary["funnel"] = {
    created: inPeriod.length, inProgress: inPeriod.filter((a) => a.category === "indeterminate" && !a.cancelled).length,
    resolved: inPeriod.filter((a) => a.category === "done" && !a.cancelled).length, cancelled: inPeriod.filter((a) => a.cancelled).length,
    unknownCategory: inPeriod.filter((a) => a.category === null && !a.cancelled).length, reopened: funnelReopened, reopenedEvidence: reopen.evidence,
  };

  // release comparison
  const rows: ReleaseRow[] = [];
  for (const r of input.releases) {
    const assoc = analyses.filter((a) => a.releaseIds.includes(r.id));
    if (assoc.length === 0) continue;
    const classified = assoc.filter((a) => a.classification).length;
    const escapesN = assoc.filter((a) => isConfirmedEscape(a.classification) && a.classification?.releaseVersionId === r.id).length;
    const outside = analyses.filter((a) => isConfirmedEscape(a.classification) && a.classification?.releaseVersionId === r.id && !a.releaseIds.includes(r.id)).length;
    const share = classified / assoc.length;
    const limitations: string[] = [];
    if (classified < assoc.length) limitations.push(`Only ${classified} of ${assoc.length} associated defects are classified: the escape rate may be understated.`);
    if (outside > 0) limitations.push(`${outside} escape${outside === 1 ? " is" : "s are"} classified to this release but not associated with it, and ${outside === 1 ? "is" : "are"} not in the rate.`);
    const density: Measured<number> = r.deliveredRequirements === null ? unknown(r.requirementReason ?? "No delivered requirement count is available for this release.") : ratio(assoc.length, r.deliveredRequirements, "Defect density");
    rows.push({
      releaseId: r.id, name: r.name, projectKey: r.projectKey, released: r.released, releaseDate: r.releaseDate ? ymd(r.releaseDate) : null,
      defects: assoc.length, bySeverity: countMap(assoc.map((a) => a.severity)).sort((a, b) => sevOrder(a.name, b.name)), escapes: escapesN, escapesOutsideAssociation: outside,
      postRelease: assoc.filter((a) => a.stage === "post_release").length, classified, classifiedShare: share,
      escapeRate: ratio(escapesN, assoc.length, "Escape rate"), density, evidence: classified < assoc.length || truncated ? "incomplete" : "reported", comparable: true, limitations,
    });
  }
  rows.sort((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "") || a.name.localeCompare(b.name) || a.releaseId - b.releaseId);
  const med = median(rows.map((r) => r.defects));
  for (const r of rows) {
    if (med !== null && rows.length > 1 && (r.defects > 2 * med || r.defects * 2 < med)) r.limitations.push("Its scope differs by more than 2x from the median release, so raw counts are not comparable.");
    r.comparable = r.evidence !== "incomplete" && !(med !== null && rows.length > 1 && (r.defects > 2 * med || r.defects * 2 < med));
  }
  const sizes = rows.map((r) => r.defects);
  const spread = sizes.length > 1 && Math.max(...sizes) > 2 * Math.min(...sizes);
  const anyIncomplete = rows.some((r) => r.evidence === "incomplete");
  const releaseLimitation = rows.length < 2 ? (rows.length === 0 ? "No release has an associated defect." : "Only one release has associated defects, so there is nothing to compare.")
    : spread || anyIncomplete ? [spread ? "Release scopes differ by more than 2x in size." : "", anyIncomplete ? "Some releases have unclassified defects." : "", "Do not rank releases from these counts."].filter(Boolean).join(" ") : null;
  const releases = { rows, comparable: rows.length >= 2 && !spread && !anyIncomplete, limitation: releaseLimitation };

  return {
    available: true, unavailableReason: null, ...base, evidence: base_ev,
    totals: { defects: analyses.length, createdInPeriod: inPeriod.length, noCreatedDate: noCreated, duplicatesCollapsed: duplicates },
    volume: volumeOf(inPeriod, range, params.bucket),
    severity: { buckets: countMap(inPeriod.map((a) => a.severity)).sort((a, b) => sevOrder(a.name, b.name)), criticalMapped: mappings.severity_critical.length > 0 },
    aging, resolution, reopen, stages, escapes, suggestions, patterns, funnel, releases, warnings,
  };
}
