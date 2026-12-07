import type { DistributionFilters } from "./distributionLoad";
import { isYmd, validatePeriod, type Ymd } from "@/lib/capacity/calc";

export const FILTER_KEYS = ["squad", "project", "sprint", "priority", "status", "type", "engineer"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export const MAX_FILTER_VALUES = 20, MAX_ENGINEERS = 50, MAX_VALUE_LENGTH = 100;
export const DEFAULT_PAGE_SIZE = 50, MAX_PAGE_SIZE = 100, MAX_PAGE = 100_000;

// Filters are REPEATED query params (?project=A&project=B), never delimiter-joined, so a value may contain any character (commas included).
const list = (raw: string[], max = MAX_FILTER_VALUES): string[] | undefined => {
  const v = [...new Set(raw.map((s) => s.trim()).filter((s) => s && s !== "all" && s.length <= MAX_VALUE_LENGTH && !/[\u0000-\u001f]/.test(s)))].slice(0, max);
  return v.length ? v : undefined;
};

/** Filters are repeated params, OR within a filter, AND across filters. They can only narrow what the viewer may see. */
export function parseFilters(q: URLSearchParams): DistributionFilters {
  const engineer = [...new Set(q.getAll("engineer").map((s) => s.trim()).filter((s) => /^\d{1,9}$/.test(s)).map(Number))].slice(0, MAX_ENGINEERS);
  return { project: list(q.getAll("project")), squad: list(q.getAll("squad")), priority: list(q.getAll("priority")), status: list(q.getAll("status")), type: list(q.getAll("type")), sprint: list(q.getAll("sprint")), engineer: engineer.length ? engineer : undefined };
}

/** Reads the selected values per filter from a query string (used for the page URL state as well as the API). */
export function readFilterValues(q: URLSearchParams): Record<FilterKey, string[]> {
  const v = {} as Record<FilterKey, string[]>;
  for (const k of FILTER_KEYS) v[k] = q.getAll(k).filter(Boolean);
  return v;
}

/** Appends each selected value as its own repeated param. Round-trips through parseFilters for any value. */
export function appendFilterValues(q: URLSearchParams, values: Partial<Record<FilterKey, string[]>>): URLSearchParams {
  for (const k of FILTER_KEYS) for (const x of values[k] ?? []) q.append(k, x);
  return q;
}
export const buildFilterQuery = (values: Partial<Record<FilterKey, string[]>>): string => appendFilterValues(new URLSearchParams(), values).toString();

/** page / pageSize: integers only; page >= 1, 1 <= pageSize <= 100. Absent means defaults. */
export function parsePaging(q: URLSearchParams): { page: number; pageSize: number } | { error: string } {
  const read = (name: string, dflt: number, min: number, max: number): number | string => {
    const raw = q.get(name);
    if (raw === null || raw === "") return dflt;
    if (!/^\d{1,9}$/.test(raw)) return `${name} must be a whole number.`;
    const n = Number(raw);
    return n < min || n > max ? `${name} must be between ${min} and ${max}.` : n;
  };
  const page = read("page", 1, 1, MAX_PAGE), pageSize = read("pageSize", DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  if (typeof page === "string") return { error: page };
  if (typeof pageSize === "string") return { error: pageSize };
  return { page, pageSize };
}

/** "1–50 of 120", or "0 of 0" when empty. */
export function pageRangeLabel(page: number, pageSize: number, total: number): string {
  if (total <= 0) return "0 of 0";
  const from = (page - 1) * pageSize + 1;
  if (from > total) return `0 of ${total}`;
  return `${from}\u2013${Math.min(total, page * pageSize)} of ${total}`;
}

export function parsePeriod(q: URLSearchParams): { period: { start: Ymd; end: Ymd } | null } | { error: string } {
  const s = q.get("start"), e = q.get("end");
  if (!s && !e) return { period: null };
  if (!isYmd(s) || !isYmd(e)) return { error: "start and end must both be dates (YYYY-MM-DD)." };
  const bad = validatePeriod(s, e);
  return bad ? { error: bad } : { period: { start: s, end: e } };
}
export const asOfParam = (q: URLSearchParams): Ymd | undefined => (isYmd(q.get("asOf")) ? (q.get("asOf") as Ymd) : undefined);
