import type { GithubIdentity } from "../identity";
import { MAX_QUERY_LENGTH } from "./search";
import type { ListParams, ListResult, ListView } from "./list";

/** Search parameters of a list page or request -> list parameters. Every value is validated; anything else becomes the default. */
export function parseListParams(view: ListView, sp: Record<string, string | string[] | undefined> | URLSearchParams): ListParams {
  const get = (k: string): string | undefined => {
    const v = sp instanceof URLSearchParams ? sp.get(k) : Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined);
    return typeof v === "string" ? v : undefined;
  };
  const q = (get("q") ?? "").slice(0, MAX_QUERY_LENGTH);
  const page = Number.parseInt(get("page") ?? "1", 10);
  const tab = get("tab") === "closed" ? "closed" : "open";
  return { view, q, tab, page: Number.isSafeInteger(page) && page > 0 && page <= 10_000 ? page : 1 };
}

export type PublicIdentity = { status: "linked"; login: string } | { status: "unlinked"; reason: string };
export const publicIdentity = (i: GithubIdentity | null): PublicIdentity | null => (i === null ? null : i.status === "linked" ? { status: "linked", login: i.login } : { status: "unlinked", reason: i.reason });

/** The JSON form of a list result (no BigInt, nothing internal). */
export function serializeResult(r: ListResult) {
  return { ...r, identity: publicIdentity(r.identity) };
}

export const VIEW_PATHS: Record<ListView, string> = { all: "/prism", authored: "/prism/authored", assigned: "/prism/assigned", "review-requests": "/prism/review-requests" };
export const VIEW_TITLES: Record<ListView, string> = { all: "Pull Request List", authored: "Authored by me", assigned: "Assigned to me", "review-requests": "Review Request" };
/** The `from` value a detail link carries, and what it maps back to. Only these four are ever accepted (no free-form return address). */
export const FROM_VALUES = { list: "all", authored: "authored", assigned: "assigned", review: "review-requests" } as const;
export type FromValue = keyof typeof FROM_VALUES;
export const fromForView = (v: ListView): FromValue => (v === "all" ? "list" : v === "authored" ? "authored" : v === "assigned" ? "assigned" : "review");
export const viewForFrom = (f: string | null | undefined): ListView => (f && Object.prototype.hasOwnProperty.call(FROM_VALUES, f) ? FROM_VALUES[f as FromValue] : "all");
export const isListView = (v: unknown): v is ListView => typeof v === "string" && Object.prototype.hasOwnProperty.call(VIEW_PATHS, v);

/** The address of a list with a search, on its Open or Closed tab. */
export function listHref(view: ListView, query: string, tab: "open" | "closed" = "open"): string {
  const s = new URLSearchParams();
  if (query) s.set("q", query);
  if (tab === "closed") s.set("tab", "closed");
  return s.size ? `${VIEW_PATHS[view]}?${s}` : VIEW_PATHS[view];
}
/** The most pull requests one CSV export holds. */
export const MAX_EXPORT_ROWS = 5000;
