// How many issues are In Progress, as a count apart from the In Progress hours (client-safe: no database imports).
//
// Two different questions, never mixed:
//   NOW       the issue's status is an In Progress status today: the same rule as the In Progress hours (`isInProgressStatus`, the configured
//             name patterns), so count and hours agree. Wider workflow stages (Code review, Waiting for deployment...) are not counted.
//             A snapshot of the current status; it says nothing about effort and ignores the selected period.
//   HAD TIME  the issue ENTERED an In Progress status inside the reporting period (any entry counts, so an issue that went in and out
//             three times is still one issue). History, not current status.
// Both count DISTINCT issue keys: the same key seen twice (merged accounts, repeated rows) is one issue. Neither depends on the
// working-hours selector, which only changes hours.
// An issue whose status history is not completely stored has no known entry, so it can never be counted as HAD TIME; it is reported
// as `unknownHistory` instead of being dropped silently or counted as zero. Its NOW still counts: that comes from the current status.
// Scope note: the issues handed in are the form's own (created in the year), so HAD TIME is "of this year's issues, how many entered
// In Progress in the period", not every issue that moved in the period.

import type { InProgressQuality } from "./inProgressQuality";

export type CountableIssue = {
  key: string;
  inProgressNow?: boolean;
  inProgressQuality?: InProgressQuality;
  /** Every stretch In Progress as [start, end] epoch ms; the start is an entry into In Progress. */
  inProgressSpans?: ReadonlyArray<readonly [number, number]>;
};

export type InProgressCount = {
  /** Distinct issues in an In Progress status today. */
  now: number;
  /** Distinct issues that entered In Progress inside the period. */
  hadTime: number;
  /** Distinct issues with no known history (incomplete) and no entry seen: their HAD TIME is unknown, not zero. */
  unknownHistory: number;
  /** Distinct issues looked at. */
  issues: number;
};

export const EMPTY_COUNT: InProgressCount = { now: 0, hadTime: 0, unknownHistory: 0, issues: 0 };

/**
 * `period` is [start, end) in epoch milliseconds, or null for no period limit (any entry counts).
 */
export function countInProgress(issues: ReadonlyArray<CountableIssue>, period: readonly [number, number] | null): InProgressCount {
  const byKey = new Map<string, { now: boolean; had: boolean; incomplete: boolean }>();
  for (const i of issues) {
    const e = byKey.get(i.key) ?? { now: false, had: false, incomplete: true };
    if (i.inProgressNow) e.now = true;
    if ((i.inProgressSpans ?? []).some(([start]) => !period || (start >= period[0] && start < period[1]))) e.had = true;
    // incomplete only while EVERY record of this key has incomplete history
    if (i.inProgressQuality !== "incomplete") e.incomplete = false;
    byKey.set(i.key, e);
  }
  let now = 0;
  let hadTime = 0;
  let unknownHistory = 0;
  for (const e of byKey.values()) {
    if (e.now) now += 1;
    if (e.had) hadTime += 1;
    else if (e.incomplete) unknownHistory += 1;
  }
  return { now, hadTime, unknownHistory, issues: byKey.size };
}
