// Presentation helpers for pull request rows: wording for states. Pure, so they are tested directly.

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
