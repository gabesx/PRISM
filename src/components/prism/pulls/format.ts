// Presentation helpers for pull request rows: wording for states, and relative times. Pure, so they are tested directly.

/** The current time. A function so that pages read it once, on the server, and pass it down (components stay pure). */
export const currentTime = (): number => Date.now();

export function timeAgo(iso: string | null, now: number = Date.now()): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? "" : "s"} ago`;
  const mo = Math.round(d / 30);
  if (mo < 12) return `${mo} month${mo === 1 ? "" : "s"} ago`;
  const y = Math.round(mo / 12);
  return `${y} year${y === 1 ? "" : "s"} ago`;
}

export type PrState = "open" | "closed" | "merged";
export function stateLabel(state: PrState, isDraft: boolean): string {
  if (state === "merged") return "Merged";
  if (state === "closed") return "Closed";
  return isDraft ? "Draft" : "Open";
}

export const REVIEW_LABEL: Record<string, string> = { approved: "Approved", changes_requested: "Changes requested", commented: "Commented", none: "No review" };

/** CI wording from GitHub's rollup of the head commit. `none` is "No checks", never a green tick; pending and unknown are never shown as passed. */
export function checkLabel(state: string | null, total: number | null, partial: boolean): { label: string; tone: "good" | "bad" | "wait" | "none" } {
  const n = total !== null ? ` (${total}${partial ? "+" : ""})` : "";
  switch (state) {
    case "success": return { label: `Checks passed${n}`, tone: "good" };
    case "failure": case "error": return { label: `Checks failed${n}`, tone: "bad" };
    case "pending": case "expected": return { label: `Checks running${n}`, tone: "wait" };
    default: return { label: "No checks reported", tone: "none" };
  }
}
