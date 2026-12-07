// QA · Defect Tracker — pure logic (ported from Momus `packages/domain/src/tracker`).
//
// Lists every bug/defect, flags the ones with incomplete Jira fields, and the
// ones with no linked Test Execution. Read-only in v1: Momus's inline field
// overrides need a write path through the Jira sync and are not migrated yet.

import { classifyAc } from "./personBugDefects";

/**
 * `deleted` and `potentially_deleted` are different ROW SETS, not filters over the active one: `deleted` lists issues an administrator
 * marked deleted (kept for history); `potentially_deleted` (administrators only) lists issues Jira reported missing that await that
 * decision (they are still ACTIVE everywhere else). Every other tab lists active issues. Callers pass the matching set
 * (see loadTrackerRows' `scope`).
 */
export type TrackerTab = "missing_fields" | "all" | "potentially_deleted" | "deleted" | "no_linked_test";
export const TRACKER_TABS: TrackerTab[] = ["missing_fields", "all", "potentially_deleted", "deleted", "no_linked_test"];
export const DEFAULT_TRACKER_TAB: TrackerTab = "missing_fields";

export const TRACKER_EXCLUDED_FIELDS_SETTING_KEY = "performance.tracker_excluded_fields";

/**
 * Gates ONLY the "Missing Description Fields" validation (Expected / Actual / Steps). It stays false on purpose: the
 * description itself is now synced and shown in the Description column (see `descriptionState`), but flagging rows for
 * missing sections is a separate decision and must not switch on as a side effect of showing the text.
 * Do not read this flag to decide whether to show a description.
 */
export const TRACKER_DESCRIPTION_SYNCED = false;

export const TRACKER_MISSING_FIELD_KEYS = [
  "summary",
  "parent",
  "ac_related_labels",
  "service",
  "severity",
  "owner",
] as const;
export type TrackerMissingFieldKey = (typeof TRACKER_MISSING_FIELD_KEYS)[number];

export const TRACKER_MISSING_FIELD_LABELS: Record<TrackerMissingFieldKey, string> = {
  summary: "Summary",
  parent: "Parent/Epic",
  ac_related_labels: "AC-Related Labels",
  service: "Service/Feature",
  severity: "Severity",
  owner: "Ownership/Owner",
};

export type TrackerDescriptionState = "synced" | "empty" | "not_synced";

export type TrackerLinkedIssue = { key: string; type: string; testExecution: boolean };

export type TrackerRow = {
  key: string;
  /** Jira project key (e.g. "CHK"). */
  project: string;
  summary: string;
  issueType: string;
  kind: "bug" | "defect";
  status: string | null;
  reporter: string | null;
  assignee: string | null;
  /** When a reconciliation confirmed the issue deleted in Jira; null = active. Only set on the Deleted Issues set. */
  jiraDeletedAt: string | null;
  /** The key Jira now knows this issue by when it was moved to another project (it is then also in the Deleted Issues set); null otherwise. */
  jiraMovedToKey: string | null;
  /** Last time Jira answered authoritatively about this issue. */
  jiraVerifiedAt: string | null;
  /** First time a reconciliation found the issue missing in Jira (a "potentially deleted" candidate); null otherwise. */
  jiraMissingSince: string | null;
  /** Deleted Issues only: who marked it deleted (an administrator's name), "System" for an automatic confirmation; null otherwise. */
  deletedBy: string | null;
  /** Owner, else tester — the "Owner/Ownership" cell. */
  owner: string | null;
  parentKey: string | null;
  parentSummary: string | null;
  severity: string | null;
  service: string | null;
  labels: string[];
  /**
   * Description PREVIEW (first DESCRIPTION_PREVIEW_CHARS chars, line breaks kept), not the full text: the list never carries
   * full descriptions. The full text comes from /api/qa/tracker/[key]/description on expand.
   * `descriptionState` tells "not synced" (NULL in jira_issues) apart from "no description" (Jira has none).
   */
  description: string | null;
  descriptionState: TrackerDescriptionState;
  /** Length of the full description in characters (0 unless synced), so the UI knows whether there is more to expand. */
  descriptionLength: number;
  linkedIssues: TrackerLinkedIssue[];
  hasTestExecution: boolean;
  createdDate: string | null;
  endDate: string | null;
  createdYear: number | null;
};

export type TrackerLabels = { acLabels: string[]; nonAcLabels: string[] };

export const TRACKER_SORT_COLUMNS = [
  "issue_type",
  "jira_key",
  "summary",
  "missing_fields",
  "reporter",
  "creator",
  "owner",
  "created_date",
  "end_date",
  "parent",
  "description",
  "labels",
  "severity_issue",
  "service_feature",
  "missing_description_fields",
  "project",
  "status",
  "linked_issues",
  "assignee",
  "deleted_at",
  "verified_at",
  "missing_since",
  "deleted_by",
] as const;
export type TrackerSortColumn = (typeof TRACKER_SORT_COLUMNS)[number];
export type TrackerDirection = "asc" | "desc";

export function isTrackerSortColumn(v: string | null | undefined): v is TrackerSortColumn {
  return v != null && (TRACKER_SORT_COLUMNS as readonly string[]).includes(v);
}

/** Everything that narrows the row set (all but tab and paging). */
export type TrackerFilters = {
  /** "all" or a calendar year. */
  year: number | "all";
  project: string | null;
  excludeProjects: string[];
  issueType: "bugs" | "defects" | null;
  q: string | null;
  missingField: TrackerMissingFieldKey | null;
  reporter: string | null;
  /** Jira "creator" is the reporter in this workspace; kept as its own filter to match Momus's layout. */
  creator: string | null;
  owner: string | null;
};

export type TrackerParams = TrackerFilters & {
  tab: TrackerTab;
  sort: TrackerSortColumn | null;
  direction: TrackerDirection | null;
  page: number;
  pageSize: number;
};

export const TRACKER_DEFAULT_PAGE_SIZE = 50;
export const TRACKER_MAX_PAGE_SIZE = 100;
export const UNASSIGNED = "Unassigned";

const blank = (v: string | null | undefined): boolean => v == null || v.trim() === "";

/** Any of the link's names mentions a Test Execution (Xray naming varies by instance). */
export function isTestExecutionLink(link: {
  linkType: string;
  outwardLabel: string;
  inwardLabel: string;
}): boolean {
  const re = /test execution/i;
  return re.test(link.linkType) || re.test(link.outwardLabel) || re.test(link.inwardLabel);
}

function isFieldMissing(key: TrackerMissingFieldKey, row: TrackerRow, labels: TrackerLabels): boolean {
  switch (key) {
    case "summary":
      return blank(row.summary);
    case "parent":
      return blank(row.parentKey);
    case "service":
      return blank(row.service);
    case "severity":
      return blank(row.severity);
    case "owner":
      return blank(row.owner);
    case "ac_related_labels":
      return classifyAc(row.labels, labels.acLabels, labels.nonAcLabels) === "unlabelled";
  }
}

export function getMissingFields(
  row: TrackerRow,
  labels: TrackerLabels,
  excluded: readonly string[] = []
): TrackerMissingFieldKey[] {
  return TRACKER_MISSING_FIELD_KEYS.filter(
    (key) => !excluded.includes(key) && isFieldMissing(key, row, labels)
  );
}

const DESCRIPTION_FIELD_LABELS = ["Expected Result", "Actual Result", "Steps to Reproduce"] as const;

const hasWord = (lower: string, word: string): boolean =>
  new RegExp(`(^|[\\s\\p{P}])${word}([\\s\\p{P}]|$)`, "u").test(lower);

/** Which of Expected / Actual / Steps are absent from the issue description. */
export function getMissingDescriptionFields(description: string | null | undefined): string[] {
  if (description == null || description.trim() === "") return [...DESCRIPTION_FIELD_LABELS];
  const lower = description.toLowerCase();
  const missing: string[] = [];
  if (!lower.includes("expected result") && !hasWord(lower, "expected")) missing.push("Expected Result");
  if (!lower.includes("actual result") && !hasWord(lower, "actual")) missing.push("Actual Result");
  if (
    !/(steps? to reproduce|test steps?|how to repro|repro|steps)/.test(lower)
  ) {
    missing.push("Steps to Reproduce");
  }
  return missing;
}

/** Empty list while the validation is off, so nothing is falsely flagged. (If it is ever enabled it must read the full text, not the list preview.) */
export function missingDescriptionFieldsFor(row: TrackerRow): string[] {
  return TRACKER_DESCRIPTION_SYNCED ? getMissingDescriptionFields(row.description) : [];
}

/** Same match rule as Momus: exact option → equality; "Unassigned" → empty; else substring. */
function matchPeople(resolved: string | null, param: string, options: Set<string>): boolean {
  const needle = param.trim();
  if (!needle) return true;
  const value = resolved?.trim() ? resolved.trim() : UNASSIGNED;
  if (needle === UNASSIGNED) return value === UNASSIGNED;
  if (options.has(needle)) return value === needle;
  return value.toLowerCase().includes(needle.toLowerCase());
}

const uniqSorted = (values: Array<string | null>): string[] =>
  [...new Set(values.filter((v): v is string => Boolean(v && v.trim())))].sort((a, b) => a.localeCompare(b));

export function extractTrackerPeopleOptions(rows: TrackerRow[]): {
  reporters: string[];
  creators: string[];
  owners: string[];
} {
  const reporters = uniqSorted(rows.map((r) => r.reporter));
  return { reporters, creators: reporters, owners: uniqSorted(rows.map((r) => r.owner)) };
}

export function applyTrackerFilters(
  rows: TrackerRow[],
  params: TrackerFilters & { tab?: TrackerTab },
  labels: TrackerLabels,
  excluded: readonly string[] = []
): TrackerRow[] {
  const q = params.q?.trim().toLowerCase();
  const excludedProjects = new Set(params.excludeProjects);
  const people = extractTrackerPeopleOptions(rows);
  const reporterOpts = new Set(people.reporters);
  const ownerOpts = new Set(people.owners);
  if (params.missingField && excluded.includes(params.missingField)) return [];

  return rows.filter((row) => {
    if (params.tab === "no_linked_test" && row.hasTestExecution) return false;
    if (params.tab === "missing_fields" && getMissingFields(row, labels, excluded).length === 0) return false;
    if (params.project && row.project !== params.project) return false;
    if (excludedProjects.has(row.project)) return false;
    if (params.issueType === "bugs" && row.kind !== "bug") return false;
    if (params.issueType === "defects" && row.kind !== "defect") return false;
    if (q && !row.key.toLowerCase().includes(q) && !row.summary.toLowerCase().includes(q)) return false;
    if (params.missingField && !getMissingFields(row, labels, excluded).includes(params.missingField)) return false;
    if (params.reporter && !matchPeople(row.reporter, params.reporter, reporterOpts)) return false;
    if (params.creator && !matchPeople(row.reporter, params.creator, reporterOpts)) return false;
    if (params.owner && !matchPeople(row.owner, params.owner, ownerOpts)) return false;
    return true;
  });
}

type SortKey = { empty: boolean; value: string | number };

const str = (raw: string | null | undefined): SortKey => {
  const t = raw?.trim() ?? "";
  return t ? { empty: false, value: t.toLowerCase() } : { empty: true, value: "" };
};
const date = (raw: string | null): SortKey => {
  const t = raw ? Date.parse(raw) : NaN;
  return Number.isNaN(t) ? { empty: true, value: 0 } : { empty: false, value: t };
};

function sortKey(row: TrackerRow, column: TrackerSortColumn, labels: TrackerLabels, excluded: readonly string[]): SortKey {
  switch (column) {
    case "jira_key":
      return str(row.key);
    case "summary":
      return str(row.summary);
    case "issue_type":
      return str(row.issueType);
    case "reporter":
    case "creator":
      return str(row.reporter);
    case "owner":
      return str(row.owner);
    case "project":
      return str(row.project);
    case "status":
      return str(row.status);
    case "parent":
      return str(row.parentKey);
    case "description":
      return str(row.description);
    case "severity_issue":
      return str(row.severity);
    case "service_feature":
      return str(row.service);
    case "created_date":
      return date(row.createdDate);
    case "end_date":
      return date(row.endDate);
    case "labels":
      return str(row.labels.join(", "));
    case "assignee":
      return str(row.assignee);
    case "deleted_at":
      return date(row.jiraDeletedAt);
    case "verified_at":
      return date(row.jiraVerifiedAt);
    case "missing_since":
      return date(row.jiraMissingSince);
    case "deleted_by":
      return str(row.deletedBy);
    case "linked_issues":
      return str(row.linkedIssues.map((l) => `${l.key} (${l.type})`).join(", "));
    case "missing_fields":
      return str(getMissingFields(row, labels, excluded).join(","));
    case "missing_description_fields":
      return str(missingDescriptionFieldsFor(row).join(","));
  }
}

/** Newest first by default; with a column, empty values always sink to the bottom. */
export function sortTrackerRows(
  rows: TrackerRow[],
  sort: TrackerSortColumn | null,
  direction: TrackerDirection | null,
  labels: TrackerLabels = { acLabels: [], nonAcLabels: [] },
  excluded: readonly string[] = []
): TrackerRow[] {
  if (!sort) {
    return [...rows].sort((a, b) => {
      if (a.createdDate === b.createdDate) return a.key.localeCompare(b.key);
      if (!a.createdDate) return 1;
      if (!b.createdDate) return -1;
      return a.createdDate < b.createdDate ? 1 : -1;
    });
  }
  const dir = direction === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    const ka = sortKey(a, sort, labels, excluded);
    const kb = sortKey(b, sort, labels, excluded);
    if (ka.empty && kb.empty) return a.key.localeCompare(b.key);
    if (ka.empty) return 1;
    if (kb.empty) return -1;
    if (ka.value < kb.value) return -1 * dir;
    if (ka.value > kb.value) return 1 * dir;
    return a.key.localeCompare(b.key);
  });
}

/**
 * `rows` are the ACTIVE issues; the Deleted Issues count comes from `deletedRows` and the Potentially Deleted count from
 * `candidateRows` (each its own set), under the same filters.
 */
export function trackerTabCounts(
  rows: TrackerRow[],
  base: TrackerFilters,
  labels: TrackerLabels,
  excluded: readonly string[] = [],
  deletedRows: TrackerRow[] = [],
  candidateRows: TrackerRow[] = []
): Record<TrackerTab, number> {
  const setFor = (tab: TrackerTab) => (tab === "deleted" ? deletedRows : tab === "potentially_deleted" ? candidateRows : rows);
  return Object.fromEntries(
    TRACKER_TABS.map((tab) => [tab, applyTrackerFilters(setFor(tab), { ...base, tab }, labels, excluded).length])
  ) as Record<TrackerTab, number>;
}

/** Incomplete-field counts per project (chips always reflect the Incomplete tab). */
export function trackerProjectCounts(
  rows: TrackerRow[],
  base: TrackerFilters,
  labels: TrackerLabels,
  excluded: readonly string[] = [],
  tab: TrackerTab = "missing_fields"
): { project: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const row of applyTrackerFilters(rows, { ...base, project: null, tab }, labels, excluded)) {
    counts.set(row.project, (counts.get(row.project) ?? 0) + 1);
  }
  return [...counts]
    .map(([project, count]) => ({ project, count }))
    .sort((a, b) => b.count - a.count || a.project.localeCompare(b.project));
}

export function trackerYears(minYear: number | null, currentYear: number): number[] {
  const first = Math.min(minYear ?? currentYear, currentYear);
  return Array.from({ length: currentYear - first + 1 }, (_, i) => currentYear - i);
}

function parsePositiveInt(raw: string | null, fallback: number): number {
  const n = raw == null ? NaN : Number(raw);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}

export function parseTrackerParams(sp: URLSearchParams, currentYear: number): TrackerParams {
  const tabRaw = sp.get("tab");
  const yearRaw = sp.get("year");
  const typeRaw = sp.get("issue_type");
  const missingRaw = sp.get("missing_field");
  const sortRaw = sp.get("sort");
  const year = Number(yearRaw);
  const sort = isTrackerSortColumn(sortRaw) ? sortRaw : null;
  const dirRaw = sp.get("direction");
  const excludeRaw = sp.get("exclude_projects") ?? "";
  return {
    tab: TRACKER_TABS.find((t) => t === tabRaw) ?? DEFAULT_TRACKER_TAB,
    year: yearRaw === "all" ? "all" : Number.isInteger(year) && year > 2000 ? year : currentYear,
    project: sp.get("project")?.trim() || null,
    excludeProjects: [...new Set(excludeRaw.split(",").map((p) => p.trim()).filter(Boolean))],
    issueType: typeRaw === "bugs" || typeRaw === "defects" ? typeRaw : null,
    q: sp.get("q")?.trim() || null,
    missingField: TRACKER_MISSING_FIELD_KEYS.find((k) => k === missingRaw) ?? null,
    reporter: sp.get("reporter")?.trim() || null,
    creator: sp.get("creator")?.trim() || null,
    owner: sp.get("owner")?.trim() || null,
    sort,
    direction: sort ? (dirRaw === "asc" || dirRaw === "desc" ? dirRaw : null) : null,
    page: parsePositiveInt(sp.get("page"), 1),
    pageSize: Math.min(parsePositiveInt(sp.get("page_size"), TRACKER_DEFAULT_PAGE_SIZE), TRACKER_MAX_PAGE_SIZE),
  };
}

export function trackerParamsToQuery(p: TrackerParams): string {
  const sp = new URLSearchParams();
  if (p.tab !== DEFAULT_TRACKER_TAB) sp.set("tab", p.tab);
  // Always emit year so "all" stays distinct from the default (this year).
  sp.set("year", String(p.year));
  if (p.project) sp.set("project", p.project);
  if (p.excludeProjects.length) sp.set("exclude_projects", p.excludeProjects.join(","));
  if (p.issueType) sp.set("issue_type", p.issueType);
  if (p.q) sp.set("q", p.q);
  if (p.missingField) sp.set("missing_field", p.missingField);
  if (p.reporter) sp.set("reporter", p.reporter);
  if (p.creator) sp.set("creator", p.creator);
  if (p.owner) sp.set("owner", p.owner);
  if (p.sort) {
    sp.set("sort", p.sort);
    if (p.direction) sp.set("direction", p.direction);
  }
  if (p.page !== 1) sp.set("page", String(p.page));
  if (p.pageSize !== TRACKER_DEFAULT_PAGE_SIZE) sp.set("page_size", String(p.pageSize));
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export function parseExcludedFields(raw: unknown): TrackerMissingFieldKey[] {
  if (!Array.isArray(raw)) return [];
  return TRACKER_MISSING_FIELD_KEYS.filter((k) => raw.includes(k));
}
