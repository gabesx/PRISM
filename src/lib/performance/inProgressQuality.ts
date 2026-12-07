/**
 * How far an In Progress figure can be trusted (client-safe: no database imports).
 *  - `calculated`: complete stored status history, at least one finished In Progress period.
 *  - `active`: complete stored history, and the issue is in an In Progress status now (the figure is still growing).
 *  - `verified_zero`: complete stored history that shows no In Progress period. A real zero.
 *  - `incomplete`: the stored history is missing, partial or unavailable. The figure says nothing; it is NOT a zero.
 */
export type InProgressQuality = "calculated" | "active" | "verified_zero" | "incomplete";

/** True when the page should show "no data" instead of 0: the history is incomplete AND there is no figure to show. */
export function isInProgressUnknown(quality: InProgressQuality | undefined, hours: number | undefined | null): boolean {
  return quality === "incomplete" && !(hours && hours > 0);
}

export const IN_PROGRESS_QUALITY_TITLE: Record<InProgressQuality, string> = {
  calculated: "Calculated from the issue's stored status history",
  active: "Still In Progress: this figure is still growing",
  verified_zero: "The stored status history shows no time In Progress",
  incomplete: "No complete status history is stored for this issue yet, so its In Progress time is unknown (not zero)",
};
