import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import WorkloadTrendSection, { sortSummaries } from "./WorkloadTrendSection";
import type { EngineerSummary } from "@/lib/performance/workloadTrend";
import type { TrendSectionProps } from "./WorkloadTrendSection";

const base: TrendSectionProps = {
  year: 2026, today: "2026-06-15", members: [], rosterIds: [], rows: [], holidays: [], view: { mode: "0817", skipLunch: false },
  rules: { skipHolidays: true, skipCutiBersama: false }, projectKeys: [], scopeLabel: "All tribes", loading: false, onUseOfficeHours: () => {},
};
const member = { id: 1, name: "Ann", months: 12, projectHours: 0, projectSubtotal: 0, manHoursPerMonth: 0, workHoursPerMonth: 0, manPower: 0, issues: 1, resignDate: "", resignStatus: null, tribe: "", squad: "A", firstJoin: "", leaveDates: [] } as TrendSectionProps["members"][number];

describe("WorkloadTrendSection states", () => {
  it("elapsed mode: N/A with the reason and the one-click way out, no chart", () => {
    const out = renderToStaticMarkup(<WorkloadTrendSection {...base} view={{ mode: "elapsed", skipLunch: false }} members={[member]} />);
    expect(out).toContain("Workload Trend Analysis");
    expect(out).toContain("cannot be compared with capacity");
    expect(out).toContain("Count in office hours");
    expect(out).not.toContain('data-testid="trend-chart"');
  });
  it("no engineers: an empty state, not a chart", () => {
    expect(renderToStaticMarkup(<WorkloadTrendSection {...base} />)).toContain("No engineers match the current filters.");
  });
  it("an engineer with no issues is N/A in the table, never 0%, and the section says why", () => {
    const out = renderToStaticMarkup(<WorkloadTrendSection {...base} members={[member]} />);
    expect(out).toContain("N/A: no month has a reliable figure");
    expect(out).toContain("Insufficient data");
    expect(out).not.toContain('data-testid="trend-chart"');
  });
  it("states the project filter keeps capacity unchanged", () => {
    expect(renderToStaticMarkup(<WorkloadTrendSection {...base} members={[member]} projectKeys={["Epic"]} />)).toContain("capacity unchanged");
  });
});

describe("sortSummaries", () => {
  const row = (name: string, avg: number | null, over = 0): EngineerSummary => ({ id: name.charCodeAt(0), name, squad: "", avgPct: avg, peak: null, lowest: null, overMonths: over, availableMonths: 0, trend: { direction: "stable", slopePp: null, r2: null }, coveragePct: null, countedMonths: avg === null ? 0 : 1, eligibleMonths: 1, maxIncrease: null, workloadHours: 0, capacityHours: 0 });
  const rows = [row("B", 50), row("A", null), row("C", 90, 2), row("D", 10)];
  it("sorts by a numeric column either way with N/A always last", () => {
    expect(sortSummaries(rows, "avg", "desc").map((r) => r.name)).toEqual(["C", "B", "D", "A"]);
    expect(sortSummaries(rows, "avg", "asc").map((r) => r.name)).toEqual(["D", "B", "C", "A"]);
    expect(sortSummaries(rows, "over", "desc")[0].name).toBe("C");
  });
  it("sorts by name", () => {
    expect(sortSummaries(rows, "name", "asc").map((r) => r.name)).toEqual(["A", "B", "C", "D"]);
  });
});
