import type { Location } from "./conversation";
import { fileAnchor } from "./diff";
import { fromForView, viewForFrom } from "./http";

/** The query string that carries where a person came from. Only the four known values ever come out, whatever went in (no free-form return address). */
export const fromQuery = (from: string | null | undefined): string => `from=${fromForView(viewForFrom(from))}`;

export const tabHref = (id: number, tab: "conversation" | "summary" | "commits" | "checks" | "files", from: string | null | undefined): string =>
  `/prism/pull-requests/${id}${tab === "conversation" ? "" : `/${tab}`}?${fromQuery(from)}`;

/**
 * Where a code location lives on the Files changed tab: the file's anchor (a hash of the stored path, never the path itself) and, for a line that is
 * not outdated, the line anchor. `show` asks the page to render that file even if it is a large one. `null` when the comment has no path.
 */
export function filesHref(id: number, loc: Location, from: string | null | undefined): string | null {
  if (!loc.path) return null;
  const a = fileAnchor(loc.path);
  const line = !loc.outdated && loc.line && loc.side ? `${loc.side === "LEFT" ? "L" : "R"}${loc.line}` : "";
  return `/prism/pull-requests/${id}/files?${fromQuery(from)}&show=${a}#${a}${line}`;
}
