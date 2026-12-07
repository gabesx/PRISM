import { describe, expect, it } from "vitest";
import { readRegressionRows } from "./regressionRows";

const line = (squad: string, extra: Record<string, unknown> = {}) => ({ release: "7.4.0", squad, platformLabel: "iOS & Android", dates: ["2026-03-02"], totalDays: 1, year: "2026", ...extra });
const release = (name: string, lines: ReturnType<typeof line>[], extra: Record<string, unknown> = {}) => ({ ...line("All", { release: name }), id: 1, release: name, lines: lines.map((l) => ({ ...l, release: name })), ...extra });

describe("readRegressionRows", () => {
  it("coerces fields and drops what is not a release", () => {
    const rows = readRegressionRows([release("7.4.0", [line("Pay", { iosHours: 3.5, passRate: "x" })]), null, "x", { squad: "no release" }, { release: "  " }]);
    expect(rows).toHaveLength(1);
    expect(rows[0].lines[0]).toMatchObject({ squad: "Pay", iosHours: 3.5, passRate: null });
  });
  it("is empty for anything but an array", () => {
    for (const v of [null, undefined, {}, "x", 3]) expect(readRegressionRows(v)).toEqual([]);
  });
  it("gives every row a distinct key even for repeated ids", () => {
    const keys = readRegressionRows([release("a", []), release("a", [])]).map((r) => r.key);
    expect(new Set(keys).size).toBe(2);
  });
});
