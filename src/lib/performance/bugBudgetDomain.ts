import { DEFAULT_BUDGET, calculateCost, resolveBudget, resolveDisplayName, type CostMultipliers } from "./bugBudget";
import { workingDays, type HolidayConfig } from "./dates";

// Bug Budget DASHBOARD logic, ported from Momus (packages/domain: budget/{summary,status}, filters/{parse,stats,filter-options,
// stat-card-patches}, age/business-days, badges, export/csv-export). Pure: no database, safe in the browser. The cost formula and the
// budget lookups live in bugBudget.ts (ported with the settings). Where this file deliberately differs from Momus, the comment says
// "DIFFERENCE" and docs/bug-budget-dashboard.md lists it.

// ---------------------------------------------------------------------------------------------------------------- constants

export const SEVERITY_ORDER = ["Critical", "Major", "Moderate", "Minor", "Low", "Unknown"] as const;

/** Momus's status-name groups behind the "Status Category" filter (verbatim). */
export const STATUS_CATEGORY_GROUPS = {
  todo: ["To Do", "Backlog"],
  in_progress: ["TESTING", "WAITING FOR ACCEPTANCE / UAT", "Waiting for acceptance", "Waiting for deployment", "Waiting for test"],
  done: ["Done", "Closed", "Canceled", "Cancelled/Dropped", "Dropped", "REJECTED"],
} as const;

export const CLOSED_STATUS_CATEGORIES = ["done", "resolved", "closed"] as const;

/**
 * Which issue types are "bugs" and which are "defects". Momus hardcodes Bug / Defect, Defect Sub-task, Defect Task; Performance already
 * has these as settings (Settings > Jira issue types), so they are passed in. DIFFERENCE: configurable instead of hardcoded.
 */
export type TypeGroups = { bug: readonly string[]; defect: readonly string[] };
export const allIssueTypes = (g: TypeGroups): string[] => [...g.bug, ...g.defect];

// ---------------------------------------------------------------------------------------------------------------- row

/** One bug/defect, with the fields the Momus dashboard reads (Momus `bug_budget` row), derived from Performance's jira_issues. */
export type BugBudgetRow = {
  jira_key: string;
  /** Jira project key (the issue key's prefix), e.g. "AL". */
  project: string;
  summary: string | null;
  priority: string | null;
  severity_issue: string | null;
  status: string | null;
  reporter: string | null;
  created_date: string | null;
  defect_age_days: number | null;
  is_open: boolean;
  /** the issue type name; Momus's final_issue_type. */
  final_issue_type: string | null;
  issue_type: string | null;
  created_year: number | null;
  quarter: string | null;
  epic_name: string | null;
  parent: string | null;
  status_category: string | null;
  assignee_final: string | null;
  tested_by: string | null;
  tester_assignee: string | null;
  owner: string | null;
  ac_related_labels: string[];
  labels: string[];
  service_feature: string | null;
  story_points: number | null;
  end_date: string | null;
  resolved_date: string | null;
  updated_at: string | null;
};

/** Momus's BB-CALC-05: open unless the status category is done / resolved / closed (unknown or missing -> open). */
export function isOpenStatusCategory(statusCategory: string | null | undefined): boolean {
  return !(CLOSED_STATUS_CATEGORIES as readonly string[]).includes((statusCategory ?? "").toLowerCase());
}

/** Jira's status category key (new | indeterminate | done) as the display name Momus stores. */
export function statusCategoryName(key: string | null | undefined): string | null {
  const k = (key ?? "").toLowerCase();
  if (k === "new") return "To Do";
  if (k === "indeterminate") return "In Progress";
  if (k === "done") return "Done";
  return key ?? null;
}

// ---------------------------------------------------------------------------------------------------------------- age (BB-CALC-07)

const jakartaFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jakarta", year: "numeric", month: "2-digit", day: "2-digit" });
/** YYYY-MM-DD in Asia/Jakarta (Momus's toJakartaDateString). */
export const toJakartaDate = (iso: string | Date): string => jakartaFmt.format(typeof iso === "string" ? new Date(iso) : iso);

export function calendarFieldsFromCreated(createdIso: string): { created_year: number; quarter: string } {
  const [y, m] = toJakartaDate(createdIso).split("-").map(Number);
  return { created_year: y, quarter: `Q${Math.floor((m - 1) / 3) + 1} ${y}` };
}

/**
 * Defect age in business days. Created from 2024: inclusive Mon-Fri days from created to the resolution (or now) in the Jakarta calendar,
 * excluding the configured public holidays (Performance's own working-day rule, the same as Momus's). Created before 2024 Momus uses the
 * last sprint's complete date, else 10. DIFFERENCE: sprint complete dates are not stored in Performance, so a pre-2024 issue uses its
 * resolution date, else 10.
 */
export function computeDefectAgeDays(input: { createdIso: string; endIso: string | null; nowIso: string; holidays: HolidayConfig }): number {
  const created = toJakartaDate(input.createdIso);
  const year = Number(created.slice(0, 4));
  if (year < 2024) return input.endIso ? workingDays(created, toJakartaDate(input.endIso), input.holidays) : 10;
  return workingDays(created, toJakartaDate(input.endIso ?? input.nowIso), input.holidays);
}

// ---------------------------------------------------------------------------------------------------------------- filters (BB-API-03)

export type BugBudgetFilterParams = {
  project?: string; status?: string; reporter?: string; year?: number | string; quarter?: string; issue_type?: string;
  status_category?: "todo" | "in_progress" | "done"; not_done?: string | boolean; issue_type_group?: "bug" | "defect"; assignee?: string;
  ac_related?: "ac_related" | "non_ac_related"; date_from?: string; date_to?: string; age_min?: number | string; age_max?: number | string;
  open_critical_major?: string | boolean; show_all?: string | boolean; include_all_projects?: string | boolean; sort?: string;
  direction?: "asc" | "desc"; per_page?: number | string; page?: number | string; q?: string;
};

export type FilterPredicate = { field: string; op: "eq" | "neq" | "in" | "like" | "gte" | "lte" | "json_contains_any" | "and_group" | "search"; value: unknown };
export type ParsedFilters = {
  predicates: FilterPredicate[]; sort: string; direction: "asc" | "desc"; page: number; perPage: number; perPageCapped: boolean;
  /** true when the implicit bug/defect-type scope was added (it is a default, not something the user chose). */
  defaultScope: boolean;
};

/**
 * "Filters (N)" and the scope banner count what the USER chose. DIFFERENCE: Momus counts every predicate, including its implicit default scope,
 * so its dashboard reports one active filter (and "N of N records") before anything is filtered.
 */
export const activeFilterCountOf = (p: ParsedFilters) => p.predicates.length - (p.defaultScope ? 1 : 0);

const present = (v: unknown) => v !== undefined && v !== null && v !== false && v !== "";

export const ALLOWED_SORTS = new Set([
  "created_date", "updated_at", "project", "status", "priority", "issue_type", "assignee_final", "severity_issue", "tested_by", "end_date",
  "defect_age_days", "summary", "reporter", "is_open", "resolved_date",
]);

export function parseBugBudgetFilters(params: BugBudgetFilterParams, groups: TypeGroups): ParsedFilters {
  const predicates: FilterPredicate[] = [];
  if (params.project) predicates.push({ field: "project", op: "eq", value: params.project });
  if (params.status) predicates.push({ field: "status", op: "eq", value: params.status });
  if (params.reporter) predicates.push({ field: "reporter", op: "eq", value: params.reporter });
  if (params.year !== undefined && params.year !== "" && params.year !== "all") predicates.push({ field: "created_year", op: "eq", value: Number(params.year) });
  if (params.quarter) predicates.push({ field: "quarter", op: "eq", value: params.quarter });
  if (params.issue_type) predicates.push({ field: "issue_type", op: "eq", value: params.issue_type });
  if (params.status_category && params.status_category in STATUS_CATEGORY_GROUPS) predicates.push({ field: "status", op: "in", value: [...STATUS_CATEGORY_GROUPS[params.status_category]] });
  if (present(params.not_done)) predicates.push({ field: "status_category", op: "neq", value: "Done" });
  if (params.issue_type_group === "bug") predicates.push({ field: "issue_type", op: "in", value: [...groups.bug] });
  else if (params.issue_type_group === "defect") predicates.push({ field: "issue_type", op: "in", value: [...groups.defect] });
  if (params.assignee) predicates.push({ field: "assignee_final", op: "like", value: params.assignee });
  if (params.ac_related === "ac_related") predicates.push({ field: "ac_related_labels", op: "json_contains_any", value: ["ac-related", "ac-related-inferred"] });
  else if (params.ac_related === "non_ac_related") predicates.push({ field: "ac_related_labels", op: "json_contains_any", value: ["non-ac-related", "non-ac-related-inferred"] });
  if (params.q) predicates.push({ field: "_search", op: "search", value: params.q });
  if (params.date_from) predicates.push({ field: "created_date", op: "gte", value: params.date_from });
  if (params.date_to) predicates.push({ field: "created_date", op: "lte", value: params.date_to });
  if (params.age_min !== undefined && params.age_min !== "") predicates.push({ field: "defect_age_days", op: "gte", value: Number(params.age_min) });
  if (params.age_max !== undefined && params.age_max !== "") predicates.push({ field: "defect_age_days", op: "lte", value: Number(params.age_max) });
  if (present(params.open_critical_major)) predicates.push({ field: "_open_critical_major", op: "and_group", value: { is_open: true, severity_issue: ["Critical", "Major"] } });
  // Default scope (unless escaped): only the bug/defect issue types. (Momus also has an excluded-projects default, which is an empty list.)
  const defaultScope = !present(params.show_all) && !params.issue_type && !params.issue_type_group;
  if (defaultScope) predicates.push({ field: "issue_type", op: "in", value: allIssueTypes(groups) });

  const sort = ALLOWED_SORTS.has(params.sort ?? "") ? (params.sort as string) : "created_date";
  const direction = params.direction === "asc" ? "asc" : "desc";
  let perPage = 25;
  let perPageCapped = false;
  if (params.per_page === "all") {
    perPage = 100;
    perPageCapped = true;
  } else if (params.per_page) {
    const n = Number(params.per_page);
    perPage = [25, 50, 100].includes(n) ? n : 25;
  }
  const page = Math.max(1, Number(params.page ?? 1) || 1);
  return { predicates, sort, direction, page, perPage, perPageCapped, defaultScope };
}

const ymd = (iso: string | null | undefined) => (iso ? toJakartaDate(iso) : "");

export function applyFilters<T extends BugBudgetRow>(rows: T[], parsed: ParsedFilters): T[] {
  return rows.filter((row) =>
    parsed.predicates.every((p) => {
      const rec = row as unknown as Record<string, unknown>;
      switch (p.op) {
        case "eq":
          // DIFFERENCE: the Quarter filter offers "Q1".."Q4" but Momus rows hold "Q1 2026", so Momus's equality never matches; here "Q1" matches every Q1.
          if (p.field === "quarter") return row.quarter === p.value || (typeof p.value === "string" && !!row.quarter && row.quarter.startsWith(`${p.value} `));
          return rec[p.field] === p.value;
        case "neq":
          return rec[p.field] !== p.value;
        case "in":
          return (p.value as unknown[]).includes(rec[p.field]);
        case "like":
          return String(rec[p.field] ?? "").toLowerCase().includes(String(p.value).toLowerCase());
        case "gte":
        case "lte": {
          // DIFFERENCE: Momus compared Number(<ISO date string>) (NaN), so its Date From/To filters match nothing. Here dates compare as
          // inclusive Jakarta calendar days (the intent in Momus's comments); numeric fields (age) compare as numbers, missing = 0.
          if (p.field === "created_date") return p.op === "gte" ? ymd(row.created_date) >= String(p.value).slice(0, 10) && ymd(row.created_date) !== "" : ymd(row.created_date) <= String(p.value).slice(0, 10) && ymd(row.created_date) !== "";
          const n = Number(rec[p.field] ?? 0);
          return p.op === "gte" ? n >= Number(p.value) : n <= Number(p.value);
        }
        case "search": {
          const term = String(p.value).trim().toLowerCase();
          if (!term) return true;
          return ["jira_key", "summary", "project", "assignee_final", "reporter"].some((f) => String(rec[f] ?? "").toLowerCase().includes(term));
        }
        case "json_contains_any": {
          const labels = row.ac_related_labels.map((l) => l.toLowerCase());
          return (p.value as string[]).some((v) => labels.includes(v.toLowerCase()));
        }
        case "and_group": {
          const g = p.value as { is_open: boolean; severity_issue: string[] };
          return row.is_open === g.is_open && g.severity_issue.includes(row.severity_issue ?? "");
        }
        default:
          return true;
      }
    })
  );
}

/** Momus's sort: generic comparison on the field, null as "" (so Priority sorts by name, as in Momus). */
export function sortRows<T extends BugBudgetRow>(rows: T[], parsed: ParsedFilters): T[] {
  return [...rows].sort((a, b) => {
    const field = parsed.sort as keyof BugBudgetRow;
    const av = a[field] ?? "";
    const bv = b[field] ?? "";
    if (av === bv) return 0;
    const cmp = av! > bv! ? 1 : -1;
    return parsed.direction === "asc" ? cmp : -cmp;
  });
}

export type FilterOptions = { projects: string[]; statuses: string[]; issue_types: string[]; reporters: string[]; years: number[] };
const uniqSorted = (vs: Array<string | null | undefined>) => [...new Set(vs.filter((v): v is string => Boolean(v && v.trim())))].sort((a, b) => a.localeCompare(b));
export function extractFilterOptions(rows: BugBudgetRow[]): FilterOptions {
  return {
    projects: uniqSorted(rows.map((r) => r.project)),
    statuses: uniqSorted(rows.map((r) => r.status)),
    issue_types: uniqSorted(rows.map((r) => r.issue_type)),
    reporters: uniqSorted(rows.map((r) => r.reporter)),
    years: [...new Set(rows.map((r) => r.created_year).filter((y): y is number => typeof y === "number" && Number.isFinite(y)))].sort((a, b) => a - b),
  };
}

// ---------------------------------------------------------------------------------------------------------------- stats (BB-API-04)

export const round1 = (v: number) => Math.round(v * 10) / 10;

export type StatsResult = {
  total: number; open: number; closed: number; open_rate: number; severity_total: number; bugs: number; defects: number; open_critical: number;
  open_critical_major: number; open_high_priority: number; recent: number; avg_age: number;
  severity_breakdown: Record<string, { total: number; high_priority: number; medium_priority: number; low_priority: number; ac_related: number; non_ac_related: number }>;
};

const isAcRelated = (labels: string[]) => labels.some((l) => l.toLowerCase().includes("ac-related") && !l.toLowerCase().includes("non-ac"));
const isNonAcRelated = (labels: string[]) => labels.some((l) => l.toLowerCase().includes("non-ac-related"));

export function computeStats(rows: BugBudgetRow[], nowIso: string, groups: TypeGroups): StatsResult {
  const total = rows.length;
  const open = rows.filter((r) => r.is_open).length;
  const now = new Date(nowIso).getTime();
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  const ages = rows.map((r) => r.defect_age_days ?? 0).filter((a) => a > 0);
  const severity_breakdown: StatsResult["severity_breakdown"] = {};
  for (const row of rows) {
    const sev = row.severity_issue ?? "Unknown";
    const bucket = (severity_breakdown[sev] ??= { total: 0, high_priority: 0, medium_priority: 0, low_priority: 0, ac_related: 0, non_ac_related: 0 });
    bucket.total += 1;
    const p = (row.priority ?? "").toLowerCase();
    if (p === "highest" || p === "high") bucket.high_priority += 1;
    else if (p === "medium") bucket.medium_priority += 1;
    else if (p === "low" || p === "lowest") bucket.low_priority += 1;
    if (isAcRelated(row.ac_related_labels)) bucket.ac_related += 1;
    if (isNonAcRelated(row.ac_related_labels)) bucket.non_ac_related += 1;
  }
  return {
    total, open, closed: total - open, open_rate: total > 0 ? round1((open / total) * 100) : 0,
    severity_total: rows.filter((r) => r.severity_issue).length,
    bugs: rows.filter((r) => groups.bug.includes(r.issue_type ?? "")).length,
    defects: rows.filter((r) => groups.defect.includes(r.issue_type ?? "")).length,
    open_critical: rows.filter((r) => r.is_open && r.severity_issue === "Critical").length,
    open_critical_major: rows.filter((r) => r.is_open && (r.severity_issue === "Critical" || r.severity_issue === "Major")).length,
    open_high_priority: rows.filter((r) => r.is_open && (r.priority === "Highest" || r.priority === "High")).length,
    recent: rows.filter((r) => !!r.created_date && now - new Date(r.created_date).getTime() <= thirtyDaysMs).length,
    avg_age: ages.length ? ages.reduce((a, b) => a + b, 0) / ages.length : 0,
    severity_breakdown,
  };
}

// ---------------------------------------------------------------------------------------------------------------- stat cards

export type DashboardQueryState = Record<string, string | undefined>;
export type StatCardId = "total" | "open" | "closed" | "critical" | "recent";
const SCOPE_KEYS = ["not_done", "status_category", "open_critical_major", "date_from", "date_to"] as const;

export function jakartaDateMinusDays(isoNow: string, days: number): string {
  const [y, m, d] = toJakartaDate(isoNow).split("-").map(Number);
  const back = new Date(Date.UTC(y, m - 1, d) - days * 86_400_000);
  return `${back.getUTCFullYear()}-${String(back.getUTCMonth() + 1).padStart(2, "0")}-${String(back.getUTCDate()).padStart(2, "0")}`;
}

export function applyStatCardPatch(state: DashboardQueryState, card: StatCardId, isoNow: string): DashboardQueryState {
  const next: DashboardQueryState = { ...state, page: "1" };
  for (const k of SCOPE_KEYS) delete next[k];
  switch (card) {
    case "total": return next;
    case "open": return { ...next, not_done: "1" };
    case "closed": return { ...next, status_category: "done" };
    case "critical": return { ...next, not_done: "1", open_critical_major: "1" };
    case "recent": return { ...next, date_from: jakartaDateMinusDays(isoNow, 30) };
  }
}

// ---------------------------------------------------------------------------------------------------------------- budget summaries (BB-CALC-03/04/06)

export type BudgetStatus = { status_color: "dark" | "danger" | "warning" | "success"; status_message: string };

/** BB-CALC-04 traffic light from the REMAINING budget (verbatim thresholds). */
export function getBudgetStatus(remainingBudget: number): BudgetStatus {
  if (remainingBudget === 0) return { status_color: "dark", status_message: "Drop product initiative and Fix the debt" };
  if (remainingBudget <= 14) return { status_color: "danger", status_message: "Must FIX Major Issue Immediately" };
  if (remainingBudget <= 24) return { status_color: "warning", status_message: "Be careful with budget" };
  if (remainingBudget <= 85) return { status_color: "warning", status_message: "Warning" };
  return { status_color: "success", status_message: "Safe" };
}

export function computeBudgetMetrics(budget: number, totalCost: number) {
  const remaining_budget = Math.max(0, budget - totalCost);
  const budget_usage_percent = budget > 0 ? round1((totalCost / budget) * 100) : 0;
  return { budget, total_cost: totalCost, remaining_budget, budget_usage_percent, ...getBudgetStatus(remaining_budget) };
}

export type SummaryConfig = { multipliers: CostMultipliers; projectMappings: Record<string, string>; projectBudgets: Record<string, number>; defaultBudget?: number };

export type SummaryIssue = {
  jira_key: string; summary: string | null; severity: string; priority: string | null; status: string | null; reporter: string | null; assignee: string | null;
  created_date: string | null; cost: number; age_days: number | null; epic_parent?: string | null;
};

export type SummaryProject = {
  project: string; display_name: string; budget: number; total_open_bugs?: number; total_open_defects?: number; total_cost: number;
  remaining_budget: number; budget_usage_percent: number; status_color: string; status_message: string;
  /** Performance addition: the Jira project has an entry in Project Name Mappings. */
  mapped: boolean;
  /** Performance addition: the team name has a budget; false means the default budget applies. */
  budget_configured: boolean;
  issues_by_severity: Record<string, SummaryIssue[]>;
};

const severityKey = (s: string | null | undefined) => s ?? "Unknown";

function groupBySeverity(issues: SummaryIssue[]): Record<string, SummaryIssue[]> {
  const grouped: Record<string, SummaryIssue[]> = {};
  for (const order of SEVERITY_ORDER) {
    const bucket = issues.filter((i) => i.severity === order);
    if (bucket.length > 0) grouped[order] = bucket;
  }
  for (const issue of issues) {
    if (!(SEVERITY_ORDER as readonly string[]).includes(issue.severity)) {
      grouped[issue.severity] = grouped[issue.severity] ?? [];
      if (!grouped[issue.severity].includes(issue)) grouped[issue.severity].push(issue);
    }
  }
  return grouped;
}

function toSummaryIssue(row: BugBudgetRow, cost: number, includeEpicParent: boolean): SummaryIssue {
  const issue: SummaryIssue = {
    jira_key: row.jira_key, summary: row.summary, severity: severityKey(row.severity_issue), priority: row.priority, status: row.status,
    reporter: row.reporter, assignee: row.assignee_final, created_date: row.created_date, cost, age_days: row.defect_age_days,
  };
  if (includeEpicParent) issue.epic_parent = row.epic_name ?? row.parent ?? null;
  return issue;
}

function buildProject(projectKey: string, issues: BugBudgetRow[], config: SummaryConfig, kind: "bug" | "defect"): SummaryProject {
  const display_name = resolveDisplayName(projectKey, config.projectMappings);
  const defaultBudget = config.defaultBudget ?? DEFAULT_BUDGET;
  // NOTE (Momus behaviour, kept): the budget belongs to the TEAM NAME, but the cost is that of THIS Jira project alone. Two Jira projects
  // mapped to one team name each show the team's full budget against their own cost; nothing is pooled across projects.
  const budget = resolveBudget(display_name, config.projectBudgets, defaultBudget);
  const summaryIssues = issues.map((row) => toSummaryIssue(row, calculateCost(row.priority, row.severity_issue, config.multipliers), kind === "defect"));
  const total_cost = summaryIssues.reduce((sum, i) => sum + i.cost, 0);
  return {
    project: projectKey, display_name, ...computeBudgetMetrics(budget, total_cost),
    ...(kind === "bug" ? { total_open_bugs: summaryIssues.length } : { total_open_defects: summaryIssues.length }),
    mapped: projectKey in config.projectMappings, budget_configured: display_name in config.projectBudgets,
    issues_by_severity: groupBySeverity(summaryIssues),
  };
}

const bySeverityOfPressure = (a: SummaryProject, b: SummaryProject) => (a.remaining_budget !== b.remaining_budget ? a.remaining_budget - b.remaining_budget : b.total_cost - a.total_cost);

/** BB-CALC-06 Open Bug Summary: every known project (zero open bugs -> Safe), most pressed first. `rows` must already exclude deleted issues. */
export function buildOpenBugSummary(rows: BugBudgetRow[], allProjectKeys: string[], config: SummaryConfig, groups: TypeGroups, year?: number | null, excludeStatuses?: string[] | null): SummaryProject[] {
  const excluded = new Set(excludeStatuses ?? []);
  const openBugs = rows.filter((r) => r.is_open && groups.bug.includes(r.final_issue_type ?? "") && (year == null || r.created_year === year) && !excluded.has(r.status ?? ""));
  const byProject = new Map<string, BugBudgetRow[]>();
  for (const key of allProjectKeys) byProject.set(key, []);
  for (const row of openBugs) byProject.set(row.project, [...(byProject.get(row.project) ?? []), row]);
  return [...byProject].map(([key, issues]) => buildProject(key, issues, config, "bug")).sort(bySeverityOfPressure);
}

/** BB-CALC-06 Open Defect Summary: only projects that have open defects. */
export function buildOpenDefectSummary(rows: BugBudgetRow[], config: SummaryConfig, groups: TypeGroups, year?: number | null, excludeStatuses?: string[] | null): SummaryProject[] {
  const excluded = new Set(excludeStatuses ?? []);
  const open = rows.filter((r) => r.is_open && groups.defect.includes(r.final_issue_type ?? "") && (year == null || r.created_year === year) && !excluded.has(r.status ?? ""));
  const byProject = new Map<string, BugBudgetRow[]>();
  for (const row of open) byProject.set(row.project, [...(byProject.get(row.project) ?? []), row]);
  return [...byProject].map(([key, issues]) => buildProject(key, issues, config, "defect")).sort(bySeverityOfPressure);
}

// ---------------------------------------------------------------------------------------------------------------- badges (BB-UI-01)

export type BadgeColor = "success" | "warning" | "info" | "danger" | "secondary";
export function statusColor(s: string | null | undefined): BadgeColor {
  const v = (s ?? "").toLowerCase();
  if (["done", "resolved", "closed"].includes(v)) return "success";
  if (v.includes("in progress") || v.includes("testing")) return "warning";
  if (v.includes("waiting for test")) return "info";
  if (v.includes("to do") || v === "open" || v.includes("backlog")) return "danger";
  return "secondary";
}
export function priorityColor(p: string | null | undefined): BadgeColor {
  const v = (p ?? "").toLowerCase();
  if (v === "highest" || v === "critical") return "danger";
  if (v === "high") return "warning";
  if (v === "medium") return "info";
  if (v === "low" || v === "lowest") return "success";
  return "secondary";
}
export function severityColor(s: string | null | undefined): BadgeColor {
  const v = (s ?? "").toLowerCase();
  if (v === "critical") return "danger";
  if (v === "major") return "warning";
  if (v === "moderate") return "info";
  if (v === "minor") return "success";
  return "secondary";
}
/** List age scale: >60 danger; >20 warning; >5 info; else secondary. */
export function ageBadgeColor(days: number | null | undefined): BadgeColor {
  const n = days ?? 0;
  return n > 60 ? "danger" : n > 20 ? "warning" : n > 5 ? "info" : "secondary";
}
export function isRecent(createdIso: string | null | undefined, nowIso: string): boolean {
  if (!createdIso) return false;
  return new Date(nowIso).getTime() - new Date(createdIso).getTime() <= 30 * 24 * 60 * 60 * 1000;
}

// ---------------------------------------------------------------------------------------------------------------- CSV (PRD §8.2)

export const CSV_EXPORT_HEADERS = [
  "JIRA Key", "Project", "Summary", "Status", "Issue Type", "Priority", "Assignee", "Reporter", "Created Date", "Due Date", "Closed Date",
  "Complete Date", "Resolution Date", "Quarter", "Labels", "Sprint", "Story Points", "Age (Days)", "Bug Cost",
] as const;

const formatCsvDate = (v: string | null | undefined) => (!v ? "" : /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : v);
const csvCell = (v: string | number | null | undefined) => {
  if (v == null) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Headers and column order as Momus. DIFFERENCE: Due Date, Complete Date and Sprint are blank (Performance does not store them). */
export function buildBugBudgetCsv(rows: BugBudgetRow[], multipliers: CostMultipliers): string {
  const lines: string[] = [CSV_EXPORT_HEADERS.join(",")];
  for (const r of rows) {
    lines.push(
      [
        csvCell(r.jira_key), csvCell(r.project), csvCell(r.summary), csvCell(r.status), csvCell(r.issue_type), csvCell(r.priority), csvCell(r.assignee_final),
        csvCell(r.reporter), csvCell(formatCsvDate(r.created_date)), csvCell(""), csvCell(formatCsvDate(r.end_date)), csvCell(""),
        csvCell(formatCsvDate(r.resolved_date)), csvCell(r.quarter), csvCell(r.labels.join(", ")), csvCell(""), csvCell(r.story_points),
        csvCell(r.defect_age_days), csvCell(calculateCost(r.priority, r.severity_issue, multipliers)),
      ].join(",")
    );
  }
  return `${lines.join("\n")}\n`;
}

export function csvExportFilename(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `bug_budget_export_${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}_${p(now.getHours())}-${p(now.getMinutes())}-${p(now.getSeconds())}.csv`;
}

export const MESSAGES = {
  M01: "Metrics reflect your current filters — {N} of {M} records in database",
  M02: "Business days open",
  M03: "Showing up to 100 issues per page. Use Export CSV for the full dataset.",
  M04: "Column visibility updated successfully!",
  M05: "No Issues Found",
  M06: "No bug/defect issues match your current filters.",
  M19: "Track and analyze bug/defect issues from JIRA",
  M20: "0 Drop product initiative and Fix the debt · 1-14 Must FIX Major Issue Immediately · 15-24 Be careful with budget · 25-50 Warning · 51-85 Warning · 85+ Safe",
} as const;
