import { describe, expect, it } from "vitest";
import { applyRowCap, takeWithProbe, SCM_ROW_CAP } from "./scmRowCap";

const rowsFrom = (isoDays: string[]) =>
  isoDays.map((d) => ({ occurredAt: new Date(`${d}T00:00:00.000Z`) }));

describe("applyRowCap", () => {
  it("reports no truncation when the read came back under the cap", () => {
    const { rows, truncation } = applyRowCap(rowsFrom(["2026-08-03", "2026-08-02"]), 5);
    expect(rows).toHaveLength(2);
    expect(truncation.truncated).toBe(false);
    expect(truncation.oldest_retained).toBe("2026-08-02T00:00:00.000Z");
  });

  // Exactly-at-cap is the case an off-by-one gets wrong in either direction:
  // the probe row is what distinguishes "exactly cap" from "cap and more".
  it("does not cry truncation when the row count lands exactly on the cap", () => {
    const { rows, truncation } = applyRowCap(rowsFrom(["2026-08-03", "2026-08-02"]), 2);
    expect(rows).toHaveLength(2);
    expect(truncation.truncated).toBe(false);
  });

  it("detects truncation from the probe row and drops it", () => {
    const { rows, truncation } = applyRowCap(
      rowsFrom(["2026-08-03", "2026-08-02", "2026-08-01"]),
      2
    );
    expect(rows).toHaveLength(2);
    expect(truncation).toEqual({
      truncated: true,
      cap: 2,
      // Rows arrive newest-first, so the cap eats the *oldest* — this is the
      // boundary past which "vs previous period" has lost its baseline.
      oldest_retained: "2026-08-02T00:00:00.000Z",
    });
  });

  it("handles an empty read without inventing a boundary", () => {
    const { rows, truncation } = applyRowCap(rowsFrom([]), 10);
    expect(rows).toEqual([]);
    expect(truncation).toEqual({ truncated: false, cap: 10, oldest_retained: null });
  });

  it("asks the database for exactly one row more than the cap", () => {
    expect(takeWithProbe(SCM_ROW_CAP)).toBe(SCM_ROW_CAP + 1);
  });
});
