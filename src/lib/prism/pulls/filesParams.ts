import type { FileStatus } from "./diff";

// The query string of the Files changed tab. Every value is validated; anything else becomes the default. Nothing here is ever used to build a path,
// a URL to another site or a query: `q` filters the file names already loaded, `show` must equal the anchor of a loaded file.

export type DiffView = "unified" | "split";
export type StatusFilter = "all" | FileStatus;
export type FilesParams = { view: DiffView; q: string; status: StatusFilter; show: string[] };

export const MAX_FILE_QUERY = 200;
const STATUSES = new Set<string>(["all", "added", "removed", "modified", "renamed", "copied", "changed"]);
const ANCHOR = /^diff-[0-9a-f]{1,14}$/;

export function parseFilesParams(sp: Record<string, string | string[] | undefined> | URLSearchParams): FilesParams {
  const all = (k: string): string[] => {
    if (sp instanceof URLSearchParams) return sp.getAll(k);
    const v = sp[k];
    return Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
  };
  const one = (k: string) => all(k)[0];
  const status = one("status") ?? "all";
  return {
    view: one("view") === "split" ? "split" : "unified",
    q: (one("q") ?? "").slice(0, MAX_FILE_QUERY),
    status: (STATUSES.has(status) ? status : "all") as StatusFilter,
    show: all("show").filter((a) => ANCHOR.test(a)).slice(0, 20),
  };
}

/** The query string for a link on this tab, carrying the (validated) parameters, with overrides. */
export function filesQuery(from: string, p: FilesParams, over: Partial<FilesParams> = {}): string {
  const m = { ...p, ...over };
  const u = new URLSearchParams({ from });
  if (m.view === "split") u.set("view", "split");
  if (m.q) u.set("q", m.q);
  if (m.status !== "all") u.set("status", m.status);
  for (const a of m.show) u.append("show", a);
  return u.toString();
}

export const matchesFile = (path: string, previous: string | null, q: string): boolean => {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return path.toLowerCase().includes(needle) || (previous?.toLowerCase().includes(needle) ?? false);
};
