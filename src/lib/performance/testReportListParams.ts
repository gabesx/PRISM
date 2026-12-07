// The Test Report Completion list lives in the URL: search, filters, sort and page are query parameters, so a view can be
// shared and survives a reload. Pure and free of server imports, so the page, the list component and the export route all use it.

/** A filter value meaning "has none" (no squad, no year, no project, test status not set). */
export const NONE = "__none__";

export const PAGE_SIZES = [25, 50, 100] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_SIZE: PageSize = 50;

export const SORT_COLUMNS = ["title", "project", "squad", "release", "year", "status", "released", "updated"] as const;
export type SortColumn = (typeof SORT_COLUMNS)[number];
export type SortDir = "asc" | "desc";

/**
 * A report's review status, worked out from its Section 12 sign-off rows (there is no separate lifecycle to maintain):
 * no approvers yet is Draft; any approver Rejected is Rejected; otherwise any approver still Pending is In Review; once
 * every approver has approved (with or without conditions) it is Approved.
 */
export const REVIEW_STATUSES = ["Draft", "In Review", "Approved", "Rejected"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export function reviewStatusOf(decisions: readonly string[]): ReviewStatus {
  if (decisions.length === 0) return "Draft";
  if (decisions.includes("Rejected")) return "Rejected";
  if (decisions.includes("Pending")) return "In Review";
  return "Approved";
}

/**
 * Whether the release a report covers has shipped, from the release date on the report: a date today or earlier is released, a later
 * date is scheduled, and no date is not released. The checklist ticks do not change it.
 */
export const RELEASE_STATES = ["released", "scheduled", "not_released"] as const;
export type ReleaseStateName = (typeof RELEASE_STATES)[number];
export const RELEASE_STATE_LABELS: Record<ReleaseStateName, string> = { released: "Released", scheduled: "Scheduled", not_released: "Not released" };

/** The columns the table can show besides the title and the actions, which are always there. */
export const OPTIONAL_COLUMNS = ["project", "squad", "release", "year", "status", "released", "updated"] as const;
export type OptionalColumn = (typeof OPTIONAL_COLUMNS)[number];
export const COLUMN_LABELS: Record<OptionalColumn, string> = {
  project: "Project",
  squad: "Squad",
  release: "Release",
  year: "Year",
  status: "Status",
  released: "Released",
  updated: "Last updated",
};

export type ListView = "list" | "grid";

/** The version in a report's name, for the Release column: the last number in it, like "1.0" in "Checkout Release 1.0". */
export function releaseVersion(title: string): string {
  const numbers = title.match(/\d+(?:\.\d+)*/g);
  return numbers ? numbers[numbers.length - 1] : "";
}

export type ListParams = {
  q: string;
  projects: string[];
  squad: string;
  year: string;
  statuses: string[];
  released: ReleaseStateName[];
  sort: SortColumn;
  dir: SortDir;
  page: number;
  size: PageSize;
  view: ListView;
  /** Optional columns the viewer switched off. */
  hide: OptionalColumn[];
};

export const DEFAULT_PARAMS: ListParams = {
  q: "",
  projects: [],
  squad: "",
  year: "",
  statuses: [],
  released: [],
  sort: "updated",
  dir: "desc",
  page: 1,
  size: DEFAULT_SIZE,
  view: "list",
  hide: [],
};

export const LIST_LIMITS = { q: 80, project: 20, projects: 20, squad: 80, page: 100_000 } as const;

type Raw = Record<string, string | string[] | undefined>;

const many = (value: string | string[] | undefined): string[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);
const one = (value: string | string[] | undefined): string => many(value)[0] ?? "";

/** Anything in the URL is untrusted: unknown or malformed values fall back to the defaults instead of failing. */
export function parseListParams(raw: Raw): ListParams {
  const q = one(raw.q).trim().slice(0, LIST_LIMITS.q);
  const projects = [...new Set(many(raw.project).map((p) => (p === NONE ? p : p.trim().toUpperCase())))]
    .filter((p) => p === NONE || /^[A-Z][A-Z0-9_]{1,19}$/.test(p))
    .slice(0, LIST_LIMITS.projects);
  const squad = one(raw.squad).trim().slice(0, LIST_LIMITS.squad);
  const yearRaw = one(raw.year).trim();
  const year = yearRaw === NONE || /^\d{4}$/.test(yearRaw) ? yearRaw : "";
  const statuses = [...new Set(many(raw.status))].filter((s) => (REVIEW_STATUSES as readonly string[]).includes(s));
  const released = [...new Set(many(raw.released))].filter((r): r is ReleaseStateName => (RELEASE_STATES as readonly string[]).includes(r));
  const sort = (SORT_COLUMNS as readonly string[]).includes(one(raw.sort)) ? (one(raw.sort) as SortColumn) : DEFAULT_PARAMS.sort;
  const dir: SortDir = one(raw.dir) === "asc" ? "asc" : one(raw.dir) === "desc" ? "desc" : sort === "updated" ? "desc" : "asc";
  const pageNumber = Number(one(raw.page));
  const page = Number.isInteger(pageNumber) && pageNumber >= 1 ? Math.min(pageNumber, LIST_LIMITS.page) : 1;
  const sizeNumber = Number(one(raw.size));
  const size = (PAGE_SIZES as readonly number[]).includes(sizeNumber) ? (sizeNumber as PageSize) : DEFAULT_SIZE;
  const view: ListView = one(raw.view) === "grid" ? "grid" : "list";
  const hide = [...new Set(many(raw.hide).flatMap((v) => v.split(",")))].filter((c): c is OptionalColumn => (OPTIONAL_COLUMNS as readonly string[]).includes(c));
  return { q, projects, squad, year, statuses, released, sort, dir, page, size, view, hide };
}

export function fromSearchParams(sp: URLSearchParams): ListParams {
  return parseListParams({
    q: sp.get("q") ?? undefined,
    project: sp.getAll("project"),
    squad: sp.get("squad") ?? undefined,
    year: sp.get("year") ?? undefined,
    status: sp.getAll("status"),
    released: sp.getAll("released"),
    sort: sp.get("sort") ?? undefined,
    dir: sp.get("dir") ?? undefined,
    page: sp.get("page") ?? undefined,
    size: sp.get("size") ?? undefined,
    view: sp.get("view") ?? undefined,
    hide: sp.getAll("hide"),
  });
}

/** The URL form of the params: defaults are left out so the address stays short and equal views have equal addresses. */
export function toSearchParams(p: ListParams): URLSearchParams {
  const sp = new URLSearchParams();
  if (p.q) sp.set("q", p.q);
  for (const project of p.projects) sp.append("project", project);
  if (p.squad) sp.set("squad", p.squad);
  if (p.year) sp.set("year", p.year);
  for (const status of p.statuses) sp.append("status", status);
  for (const state of p.released) sp.append("released", state);
  const defaultDir = p.sort === "updated" ? "desc" : "asc";
  if (p.sort !== DEFAULT_PARAMS.sort || p.dir !== DEFAULT_PARAMS.dir) {
    sp.set("sort", p.sort);
    sp.set("dir", p.dir);
  } else if (p.dir !== defaultDir) sp.set("dir", p.dir);
  if (p.size !== DEFAULT_SIZE) sp.set("size", String(p.size));
  if (p.view !== "list") sp.set("view", p.view);
  if (p.hide.length > 0) sp.set("hide", p.hide.join(","));
  if (p.page > 1) sp.set("page", String(p.page));
  return sp;
}

export function listFiltersActive(p: ListParams): boolean {
  return p.q !== "" || p.projects.length > 0 || p.squad !== "" || p.year !== "" || p.statuses.length > 0 || p.released.length > 0;
}

/** Change filters or search: always back to page 1, as the old page number may not exist any more. */
export function withFilters(p: ListParams, change: Partial<Pick<ListParams, "q" | "projects" | "squad" | "year" | "statuses" | "released">>): ListParams {
  return { ...p, ...change, page: 1 };
}

export function withSort(p: ListParams, column: SortColumn): ListParams {
  const dir: SortDir = p.sort === column ? (p.dir === "asc" ? "desc" : "asc") : column === "updated" ? "desc" : "asc";
  return { ...p, sort: column, dir, page: 1 };
}

export function withSize(p: ListParams, size: PageSize): ListParams {
  return { ...p, size, page: 1 };
}

/**
 * Page numbers to show, like the reference: near the start `1 2 3 4 5 … 25`, near the end `1 … 21 22 23 24 25`, and in the
 * middle the first, a window around the current page, and the last, with `null` for each gap.
 */
export function pageWindow(page: number, pages: number): (number | null)[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  if (page <= 4) return [1, 2, 3, 4, 5, null, pages];
  if (page >= pages - 3) return [1, null, pages - 4, pages - 3, pages - 2, pages - 1, pages];
  return [1, null, page - 1, page, page + 1, null, pages];
}
