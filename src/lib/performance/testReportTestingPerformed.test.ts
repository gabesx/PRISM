import { describe, expect, it } from "vitest";
import { effortTotals, normalizeEffort, normalizeTestTypes, ROW_CAP } from "./testReportTestingPerformed";

const type = (over: Record<string, unknown> = {}) => ({ name: "Smoke", description: "", environment: "", status: "Completed", ...over });
const effort = (over: Record<string, unknown> = {}) => ({ activity: "Testing", planned: 1, actual: 2, ...over });

describe("effortTotals", () => {
  it("is zero for an empty table", () => {
    expect(effortTotals([])).toEqual({ planned: 0, actual: 0 });
  });

  it("sums decimals without float noise", () => {
    const rows = [effort({ planned: 0.1, actual: 1.1 }), effort({ planned: 0.2, actual: 2.2 })] as never;
    expect(effortTotals(rows)).toEqual({ planned: 0.3, actual: 3.3 });
  });
});

describe("normalizeTestTypes", () => {
  it("accepts an empty table and trims text", () => {
    expect(normalizeTestTypes([])).toEqual([]);
    expect(normalizeTestTypes([type({ name: "  Smoke  " })])).toEqual([type()]);
  });

  it("rejects an unknown status, a blank name, and non-arrays", () => {
    expect(normalizeTestTypes([type({ status: "Done" })])).toBeNull();
    expect(normalizeTestTypes([type({ name: "  " })])).toBeNull();
    expect(normalizeTestTypes("x")).toBeNull();
  });

  it("caps rows and text length", () => {
    expect(normalizeTestTypes(Array.from({ length: ROW_CAP }, () => type()))).toHaveLength(ROW_CAP);
    expect(normalizeTestTypes(Array.from({ length: ROW_CAP + 1 }, () => type()))).toBeNull();
    expect(normalizeTestTypes([type({ description: "x".repeat(301) })])).toBeNull();
  });
});

describe("normalizeEffort", () => {
  it("accepts an empty table and one-decimal values", () => {
    expect(normalizeEffort([])).toEqual([]);
    expect(normalizeEffort([effort({ planned: 0.5, actual: 0 })])).toEqual([effort({ planned: 0.5, actual: 0 })]);
  });

  it("rejects negative, NaN, infinite, two-decimal and non-number values", () => {
    for (const bad of [-1, NaN, Infinity, 1.25, "1", null, 10000]) {
      expect(normalizeEffort([effort({ planned: bad })]), String(bad)).toBeNull();
      expect(normalizeEffort([effort({ actual: bad })]), String(bad)).toBeNull();
    }
  });

  it("rejects a blank activity and too many rows", () => {
    expect(normalizeEffort([effort({ activity: "" })])).toBeNull();
    expect(normalizeEffort(Array.from({ length: ROW_CAP + 1 }, () => effort()))).toBeNull();
  });
});
