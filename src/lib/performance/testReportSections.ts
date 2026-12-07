import { isValidDateStr } from "./dates";

// Sections 3 to 12 of a Test Completion Report, stored as one JSON document on test_reports.report.
// Everything that arrives from a request goes through parseReport (strict: null means "reject");
// everything read back from the database goes through readReport (lenient: bad or missing parts fall back to defaults).

export const OVERALL_STATUSES = ["", "Pass", "Conditional Pass", "Fail"] as const;
export type OverallStatus = (typeof OVERALL_STATUSES)[number];

export const DECISIONS = ["Pending", "Approved", "Approved with conditions", "Rejected"] as const;
export type Decision = (typeof DECISIONS)[number];

export const DEFECT_TYPES = ["both", "bug", "defect"] as const;
export type DefectTypes = (typeof DEFECT_TYPES)[number];

/** An epic (or other parent) chosen as part of the report's scope. The summary is kept so the report still reads without Jira. */
export type EpicRef = { key: string; summary: string };

export type ProgressPoint = { date: string; planned: number; run: number };
export type RiskPoint = { date: string; high: number; medium: number; low: number };
export type RiskRow = { id: string; risk: string };
export const CRITERION_RESULTS = ["", "Met", "Partially met", "Not met"] as const;
export type CriterionResult = (typeof CRITERION_RESULTS)[number];
/** One exit criterion from the test plan, the target it set, what was actually reached, and whether it counts as met. */
export type ExitCriterion = { criterion: string; target: string; actual: string; result: CriterionResult };
export type Signoff = { name: string; role: string; decision: Decision; date: string };

export type ReportSections = {
  testLead: string;
  reportDate: string;
  overallStatus: OverallStatus;
  deviations: string[];
  evaluation: string[];
  exitCriteria: ExitCriterion[];
  blockers: string;
  progress: { note: string; points: ProgressPoint[] };
  defects: { start: string; end: string; note: string; types: DefectTypes; epics: EpicRef[] };
  risks: { note: string; points: RiskPoint[]; residual: RiskRow[]; added: RiskRow[]; clientNote: string };
  deliverables: string;
  assets: string[];
  lessons: string[];
  signoffs: Signoff[];
};

export const LIMITS = {
  itemCount: 50,
  itemLength: 500,
  textLength: 3000,
  nameLength: 120,
  pointCount: 200,
  rowCount: 50,
  signoffCount: 20,
  epicCount: 30,
  count: 1_000_000,
} as const;

export const EMPTY_REPORT: ReportSections = {
  testLead: "",
  reportDate: "",
  overallStatus: "",
  deviations: [],
  evaluation: [],
  exitCriteria: [],
  blockers: "",
  progress: { note: "", points: [] },
  defects: { start: "", end: "", note: "", types: "both", epics: [] },
  risks: { note: "", points: [], residual: [], added: [], clientNote: "" },
  deliverables: "",
  assets: [],
  lessons: [],
  signoffs: [],
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

/** A string up to `max` characters, trimmed. Missing is "" (so an older document still validates); a non-string is rejected. */
function text(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > max ? null : trimmed;
}

function date(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return "";
  return typeof value === "string" && isValidDateStr(value) ? value : null;
}

/** A whole number from 0 to a million. Missing is 0. */
function count(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > LIMITS.count) return null;
  return value;
}

function items(value: unknown): string[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > LIMITS.itemCount) return null;
  const out: string[] = [];
  for (const entry of value) {
    const t = text(entry, LIMITS.itemLength);
    if (t === null) return null;
    if (t) out.push(t);
  }
  return out;
}

function list<T>(value: unknown, max: number, one: (entry: Record<string, unknown>) => T | null): T[] | null {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > max) return null;
  const out: T[] = [];
  for (const entry of value) {
    const row = record(entry);
    if (!row) return null;
    const parsed = one(row);
    if (parsed === null) return null;
    out.push(parsed);
  }
  return out;
}

export const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,19}-\d{1,9}$/;

const byDate = <T extends { date: string }>(rows: T[]): T[] => [...rows].sort((a, b) => a.date.localeCompare(b.date));

export function parseReport(value: unknown): ReportSections | null {
  const root = record(value);
  if (!root) return null;

  const testLead = text(root.testLead, LIMITS.nameLength);
  const reportDate = date(root.reportDate);
  const overallStatus = root.overallStatus === undefined ? "" : root.overallStatus;
  const deviations = items(root.deviations);
  const evaluation = items(root.evaluation);
  const blockers = text(root.blockers, LIMITS.textLength);
  const deliverables = text(root.deliverables, LIMITS.textLength);
  const assets = items(root.assets);
  const lessons = items(root.lessons);
  if (testLead === null || reportDate === null || deviations === null || evaluation === null) return null;
  if (blockers === null || deliverables === null || assets === null || lessons === null) return null;
  if (!(OVERALL_STATUSES as readonly unknown[]).includes(overallStatus)) return null;

  const progressRoot = record(root.progress) ?? {};
  const progressNote = text(progressRoot.note, LIMITS.textLength);
  const progressPoints = list(progressRoot.points, LIMITS.pointCount, (row): ProgressPoint | null => {
    const d = date(row.date);
    const planned = count(row.planned);
    const run = count(row.run);
    return d && planned !== null && run !== null ? { date: d, planned, run } : null;
  });
  if (progressNote === null || progressPoints === null) return null;

  const defectsRoot = record(root.defects) ?? {};
  const defectStart = date(defectsRoot.start);
  const defectEnd = date(defectsRoot.end);
  const defectNote = text(defectsRoot.note, LIMITS.textLength);
  const defectTypes = defectsRoot.types === undefined ? "both" : defectsRoot.types;
  const defectEpics = list(defectsRoot.epics, LIMITS.epicCount, (row): EpicRef | null => {
    const key = typeof row.key === "string" ? row.key.trim().toUpperCase() : "";
    const summary = text(row.summary, 300);
    return ISSUE_KEY.test(key) && summary !== null ? { key, summary } : null;
  });
  if (defectStart === null || defectEnd === null || defectNote === null || defectEpics === null) return null;
  if (!(DEFECT_TYPES as readonly unknown[]).includes(defectTypes)) return null;
  if (new Set(defectEpics.map((e) => e.key)).size !== defectEpics.length) return null;
  if (defectStart && defectEnd && defectEnd < defectStart) return null;

  const risksRoot = record(root.risks) ?? {};
  const riskNote = text(risksRoot.note, LIMITS.textLength);
  const clientNote = text(risksRoot.clientNote, LIMITS.textLength);
  const riskPoints = list(risksRoot.points, LIMITS.pointCount, (row): RiskPoint | null => {
    const d = date(row.date);
    const high = count(row.high);
    const medium = count(row.medium);
    const low = count(row.low);
    return d && high !== null && medium !== null && low !== null ? { date: d, high, medium, low } : null;
  });
  const riskRow = (row: Record<string, unknown>): RiskRow | null => {
    const id = text(row.id, 20);
    const risk = text(row.risk, LIMITS.itemLength);
    return id !== null && risk !== null && (id || risk) ? { id, risk } : null;
  };
  const residual = list(risksRoot.residual, LIMITS.rowCount, riskRow);
  const added = list(risksRoot.added, LIMITS.rowCount, riskRow);
  if (riskNote === null || clientNote === null || riskPoints === null || residual === null || added === null) return null;

  const exitCriteria = list(root.exitCriteria, LIMITS.rowCount, (row): ExitCriterion | null => {
    const criterion = text(row.criterion, LIMITS.itemLength);
    const target = text(row.target, 200);
    const actual = text(row.actual, 200);
    const result = row.result === undefined || row.result === null ? "" : row.result;
    if (criterion === null || target === null || actual === null || !criterion) return null;
    if (!(CRITERION_RESULTS as readonly unknown[]).includes(result)) return null;
    return { criterion, target, actual, result: result as CriterionResult };
  });
  if (exitCriteria === null) return null;

  const signoffs = list(root.signoffs, LIMITS.signoffCount, (row): Signoff | null => {
    const name = text(row.name, LIMITS.nameLength);
    const role = text(row.role, LIMITS.nameLength);
    const decision = row.decision === undefined ? "Pending" : row.decision;
    const d = date(row.date);
    if (name === null || role === null || d === null || !name) return null;
    if (!(DECISIONS as readonly unknown[]).includes(decision)) return null;
    return { name, role, decision: decision as Decision, date: d };
  });
  if (signoffs === null) return null;

  return {
    testLead,
    reportDate,
    overallStatus: overallStatus as OverallStatus,
    deviations,
    evaluation,
    exitCriteria,
    blockers,
    progress: { note: progressNote, points: byDate(progressPoints) },
    defects: { start: defectStart, end: defectEnd, note: defectNote, types: defectTypes as DefectTypes, epics: defectEpics },
    risks: { note: riskNote, points: byDate(riskPoints), residual, added, clientNote },
    deliverables,
    assets,
    lessons,
    signoffs,
  };
}

/** What the database holds, as a full document. A stored value that no longer validates reads as an empty report. */
export function readReport(stored: unknown): ReportSections {
  const root = record(stored);
  if (!root || Object.keys(root).length === 0) return EMPTY_REPORT;
  return parseReport(root) ?? EMPTY_REPORT;
}

const SEPARATOR = /\t|;|,/;

/** Rows pasted from a spreadsheet or typed as "2026-01-05, 10, 8": one row per line, `columns` values per row, a header line is skipped. */
export function parsePastedRows(textValue: string, columns: number): { rows: string[][]; skipped: number } {
  const rows: string[][] = [];
  let skipped = 0;
  for (const line of textValue.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const cells = line.split(SEPARATOR).map((cell) => cell.trim());
    if (cells.length < columns || !isValidDateStr(cells[0])) {
      skipped += 1;
      continue;
    }
    rows.push(cells.slice(0, columns));
  }
  return { rows, skipped };
}

/** Planned vs run totals for the sentence under the chart. */
export function progressSummary(points: ProgressPoint[]): { planned: number; run: number } | null {
  if (points.length === 0) return null;
  const last = points[points.length - 1];
  return { planned: last.planned, run: last.run };
}

export function openRisks(point: RiskPoint): number {
  return point.high + point.medium + point.low;
}

/**
 * The draft as it is sent to the server: rows the user added but never filled in are dropped (a data row without a date,
 * a sign-off without a name, a risk with neither id nor text) instead of failing the whole save.
 */
export function prepareForSave(report: ReportSections): ReportSections {
  const keepRisk = (row: RiskRow) => row.id.trim() !== "" || row.risk.trim() !== "";
  return {
    ...report,
    progress: { ...report.progress, points: report.progress.points.filter((p) => p.date) },
    risks: {
      ...report.risks,
      points: report.risks.points.filter((p) => p.date),
      residual: report.risks.residual.filter(keepRisk),
      added: report.risks.added.filter(keepRisk),
    },
    signoffs: report.signoffs.filter((s) => s.name.trim() !== ""),
    exitCriteria: report.exitCriteria.filter((c) => c.criterion.trim() !== ""),
  };
}
