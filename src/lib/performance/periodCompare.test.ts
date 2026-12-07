import { describe, expect, it } from "vitest";
import { deltaOf, previousRange } from "./periodCompare";

describe("previousRange", () => {
  it("ends the day before and has the same length", () => {
    expect(previousRange("2026-10-01", "2026-10-31")).toEqual({ start: "2026-08-31", end: "2026-09-30" });
  });
  it("handles a single day and year boundaries", () => {
    expect(previousRange("2026-01-01", "2026-01-01")).toEqual({ start: "2025-12-31", end: "2025-12-31" });
  });
  it("rejects an inverted range", () => {
    expect(previousRange("2026-10-31", "2026-10-01")).toBeNull();
  });
});

describe("deltaOf", () => {
  it("reports change and percent", () => {
    expect(deltaOf(120, 100)).toEqual({ previous: 100, change: 20, percent: 0.2 });
    expect(deltaOf(50, 100)?.percent).toBe(-0.5);
  });
  it("has no percent when the base is zero", () => {
    expect(deltaOf(5, 0)).toEqual({ previous: 0, change: 5, percent: null });
  });
  it("returns null for missing or non-finite values", () => {
    expect(deltaOf(undefined, 1)).toBeNull();
    expect(deltaOf(1, NaN)).toBeNull();
  });
});
