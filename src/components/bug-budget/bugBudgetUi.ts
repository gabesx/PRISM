import { MESSAGES, type BadgeColor, type BugBudgetRow, type DashboardQueryState, type FilterOptions, type StatsResult, type SummaryProject } from "@/lib/performance/bugBudgetDomain";

// Client-side state for the Bug Budget dashboard: URL query <-> filter state, column visibility, and the API response types.

export const KNOWN_KEYS = [
  "project", "status", "status_category", "issue_type", "issue_type_group", "reporter", "year", "quarter", "ac_related", "assignee", "date_from", "date_to", "age_min",
  "age_max", "show_all", "include_all_projects", "not_done", "open_critical_major", "page", "per_page", "sort", "direction", "q",
] as const;

/** How a filter change reaches the URL: a new history entry (default: Back returns to the previous view) or a replacement (text being typed). */
export type NavOptions = { replace?: boolean };

export function parseDashboardQuery(sp: URLSearchParams): DashboardQueryState {
  const state: DashboardQueryState = {};
  for (const key of KNOWN_KEYS) {
    const v = sp.get(key);
    if (v !== null && v !== "") state[key] = v;
  }
  return state;
}

export function toQueryString(state: DashboardQueryState): string {
  const sp = new URLSearchParams();
  for (const key of KNOWN_KEYS) {
    const v = state[key];
    if (v !== undefined && v !== "") sp.set(key, v);
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/** "Filters (N)": every set key except paging and sorting. */
export function countActiveFilters(state: DashboardQueryState): number {
  const ignore = new Set(["page", "per_page", "sort", "direction"]);
  return KNOWN_KEYS.filter((k) => !ignore.has(k) && state[k]).length;
}

export const interpolateM01 = (n: number, m: number) => MESSAGES.M01.replace("{N}", String(n)).replace("{M}", String(m));

// ---- columns (same set, labels and defaults as Momus) ------------------------------------------------------------------------------

export type ColumnId = "key" | "project" | "summary" | "status" | "priority" | "severity" | "assignee" | "tested_by" | "reporter" | "created" | "age" | "issue_type" | "closed" | "complete_date" | "resolution_date";

export const COLUMN_DEFS: { id: ColumnId; label: string; required?: boolean; optional?: boolean }[] = [
  { id: "key", label: "Key", required: true }, { id: "project", label: "Project" }, { id: "summary", label: "Summary" }, { id: "status", label: "Status" },
  { id: "priority", label: "Priority" }, { id: "severity", label: "Severity" }, { id: "assignee", label: "Assignee" }, { id: "tested_by", label: "Test Assignee" },
  { id: "reporter", label: "Reporter" }, { id: "created", label: "Created" }, { id: "age", label: "Age" }, { id: "issue_type", label: "Issue Type", optional: true },
  { id: "closed", label: "Closed", optional: true }, { id: "complete_date", label: "Complete Date", optional: true }, { id: "resolution_date", label: "Resolution Date", optional: true },
];

/** Columns whose header sorts: must match the domain's ALLOWED_SORTS. */
export const SORTABLE_COLUMN_FIELDS: Partial<Record<ColumnId, string>> = {
  project: "project", summary: "summary", status: "status", priority: "priority", severity: "severity_issue", assignee: "assignee_final", tested_by: "tested_by",
  reporter: "reporter", created: "created_date", age: "defect_age_days", issue_type: "issue_type", closed: "is_open", complete_date: "end_date", resolution_date: "resolved_date",
};

const STORAGE_KEY = "performance.bugBudget.columns";

export function defaultVisibleColumns(): Record<ColumnId, boolean> {
  const vis = {} as Record<ColumnId, boolean>;
  for (const c of COLUMN_DEFS) vis[c.id] = c.required ? true : !c.optional;
  return vis;
}
export function loadVisibleColumns(): Record<ColumnId, boolean> {
  const defaults = defaultVisibleColumns();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    return { ...defaults, ...(JSON.parse(raw) as Partial<Record<ColumnId, boolean>>), key: true };
  } catch {
    return defaults;
  }
}
export function saveVisibleColumns(vis: Record<ColumnId, boolean>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...vis, key: true }));
  } catch {
    /* storage blocked: the choice just lasts for this visit */
  }
}

// ---- API types -----------------------------------------------------------------------------------------------------------------------

export type Pagination = { page: number; per_page: number; total: number; from: number; to: number; last_page: number };
export type BugBudgetListResponse = {
  success: boolean; message?: string; stats: StatsResult; issues: BugBudgetRow[]; pagination: Pagination; per_page_capped: boolean; notice: string | null;
  jira_browse_base: string; active_filter_count: number; database_total: number; excluded_deleted: number; filter_options: FilterOptions;
};
export type SummaryResponse = { success: boolean; message?: string; projects: SummaryProject[]; year: number | "all"; excluded_deleted?: number };
export type DetailResponse = { success: boolean; message?: string; issue?: BugBudgetRow & { synced_at: string }; jira_browse_base?: string };

// ---- presentation -----------------------------------------------------------------------------------------------------------------------

export const BADGE: Record<BadgeColor, string> = {
  success: "bg-green-100 text-green-800",
  warning: "bg-amber-100 text-amber-800",
  info: "bg-sky-100 text-sky-800",
  danger: "bg-red-100 text-red-800",
  secondary: "bg-slate-100 text-slate-700",
};
export const BADGE_BASE = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap";

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "Asia/Jakarta" });
}

/** Costs are sums of products like 0.75 x 5; show at most 2 decimals (presentation only: the API returns the exact value). */
export const fmtNum = (n: number) => String(Number(n.toFixed(2)));

export async function apiJson<T>(url: string, init?: RequestInit): Promise<T & { success: boolean; message?: string }> {
  try {
    const res = await fetch(url, init);
    const body = (await res.json().catch(() => ({}))) as T & { success?: boolean; message?: string };
    return { ...body, success: res.ok && body.success === true, message: body.message ?? (res.ok ? undefined : `Request failed (${res.status})`) } as T & { success: boolean; message?: string };
  } catch {
    return { success: false, message: "Could not reach the server." } as T & { success: boolean; message?: string };
  }
}
