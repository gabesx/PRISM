/**
 * SCM activity reads are capped so one wide window cannot pull the whole table
 * into Node. The cap itself is fine; taking it silently is not.
 *
 * Rows are ordered `occurredAt desc`, so the cap eats the *oldest* rows first —
 * and the oldest rows in these queries are the previous period, the half every
 * delta and "vs prior" figure is measured against. A truncated read therefore
 * shows current KPIs that look complete beside comparisons that have quietly
 * lost their baseline, with nothing in the payload to say so.
 *
 * Fetching `cap + 1` rows costs one extra row and tells us whether more existed.
 */

export const SCM_ROW_CAP = 12000;
export const SCM_OPEN_PR_CAP = 5000;

/** `take` value that lets `applyRowCap` detect a cap that actually bit. */
export const takeWithProbe = (cap: number) => cap + 1;

export type ScmTruncation = {
  truncated: boolean;
  cap: number;
  /**
   * Oldest row still in the payload. When `truncated`, anything before this
   * timestamp was dropped — so comparisons reaching further back are unsound.
   */
  oldest_retained: string | null;
};

export function applyRowCap<T extends { occurredAt: Date }>(
  rows: T[],
  cap: number = SCM_ROW_CAP
): { rows: T[]; truncation: ScmTruncation } {
  const truncated = rows.length > cap;
  const kept = truncated ? rows.slice(0, cap) : rows;
  const last = kept[kept.length - 1];
  return {
    rows: kept,
    truncation: {
      truncated,
      cap,
      oldest_retained: last ? last.occurredAt.toISOString() : null,
    },
  };
}
