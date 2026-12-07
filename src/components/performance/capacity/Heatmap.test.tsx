import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CapacityHeatmapTable, heatmapRange, HeatmapLegend } from "./Heatmap";
import type { CapacityHeatmap } from "@/lib/capacity/load";

const week = (i: number) => ({ weekStart: `2026-03-${String(2 + i * 7).padStart(2, "0")}`, weekEnd: `2026-03-${String(8 + i * 7).padStart(2, "0")}` });
const z = { holidayDays: 0, leaveDays: 0, unknownDays: 0 };
const base: CapacityHeatmap = {
  squad: "Alpha", restricted: false, generatedAt: "2026-03-01T00:00:00.000Z", suppressedWeeks: 0,
  weeks: [week(0), week(1)],
  squadWeeks: [{ members: 3, availableDays: 12, deliveryHours: 90, complete: false }, { members: 3, availableDays: 13, deliveryHours: 100, complete: false }],
  people: [
    { jiraUserId: 1, name: "Ann", cells: [{ status: "known", availableDays: 4, deliveryHours: 32, ...z, holidayDays: 1 }, { status: "partial", availableDays: 2, deliveryHours: 16, ...z, unknownDays: 3, leaveDays: 1 }] },
    { jiraUserId: 2, name: "Zed", cells: [{ status: "unknown", availableDays: 0, deliveryHours: 0, ...z, unknownDays: 5 }, { status: "known", availableDays: 0, deliveryHours: 0, ...z, holidayDays: 5 }] },
  ],
};
const html = renderToStaticMarkup(<CapacityHeatmapTable heatmap={base} />);

describe("CapacityHeatmapTable", () => {
  it("has table semantics: caption, column and row headers, scroll wrapper", () => {
    expect(html).toMatch(/<caption[^>]*>Capacity by week, Alpha/);
    expect(html).toContain('<th scope="col"');
    expect((html.match(/<th scope="row"/g) ?? []).length).toBe(3);
    expect(html).toContain("relative overflow-x-auto");
  });
  it("renders Unknown textually and visually distinct from 0", () => {
    const unknown = html.match(/<td[^>]*data-kind="unknown"[^>]*>.*?<\/td>/)?.[0] ?? "";
    const zero = html.match(/<td[^>]*data-kind="zero"[^>]*>.*?<\/td>/)?.[0] ?? "";
    expect(unknown).toContain(">Unknown<");
    expect(unknown).toContain("repeating-linear-gradient");
    expect(unknown).not.toMatch(/>0 d</);
    expect(zero).toMatch(/>0 d</);
    expect(zero).not.toContain("Unknown</span>");
    expect(zero).not.toContain("repeating-linear-gradient");
    expect(unknown).toContain("not zero");
  });
  it("shows the number alongside the colour and marks holidays and leave with labels", () => {
    const val = html.match(/<td[^>]*data-kind="value"[^>]*>.*?<\/td>/)?.[0] ?? "";
    expect(val).toMatch(/4 d/);
    expect(val).toMatch(/32 h/);
    expect(val).toContain("H1");
    expect(val).toContain("1 holiday day");
    const partial = html.match(/<td title="Ann[^>]*data-kind="partial"[^>]*>.*?<\/td>/)?.[0] ?? "";
    expect(partial).toContain("L1");
    expect(partial).toContain("1 leave day");
    expect(partial).toContain("≥ 2 d");
    expect(partial).toContain("not counted");
  });
  it("lists people alphabetically, not by capacity", () => {
    expect(html.indexOf(">Ann<")).toBeLessThan(html.indexOf(">Zed<"));
    expect(html).toContain("alphabetically, not ranked");
  });
  it("includes the legend", () => {
    expect(html).toContain('aria-label="Heatmap legend"');
    expect(html).toMatch(/Unknown: no schedule recorded \(not zero\)/);
    expect(html).toMatch(/0 d: scheduled/);
  });
  it("squad-only view for viewers without individual access, with suppression", () => {
    const h = renderToStaticMarkup(<CapacityHeatmapTable heatmap={{ ...base, people: null, restricted: true, squadWeeks: [null, base.squadWeeks[1]], suppressedWeeks: 1 }} />);
    expect(h).toContain("Squad totals only");
    expect(h).toContain("Covers only the people your access allows");
    expect(h).toContain("Hidden (small group)");
    expect(h).toContain("suppressed, too few members");
    expect(h).not.toContain("Ann");
    expect(h).toContain("≥ 13 d");
  });
  it("never lets the table overflow the page: only the wrapper scrolls", () => {
    expect(html).toMatch(/min-w-0 max-w-full/);
    expect(renderToStaticMarkup(<HeatmapLegend />)).toContain("flex-wrap");
  });
});

describe("heatmapRange", () => {
  it("starts on the Monday and covers the period in whole weeks", () => {
    expect(heatmapRange("2026-03-04", "2026-03-20")).toEqual({ start: "2026-03-02", weeks: 3 });
    expect(heatmapRange("2026-03-02", "2026-03-02")).toEqual({ start: "2026-03-02", weeks: 1 });
  });
  it("caps at 26 weeks and falls back on bad input", () => {
    expect(heatmapRange("2026-01-01", "2027-06-01").weeks).toBe(26);
    expect(heatmapRange("2026-03-02", "nope").weeks).toBe(8);
  });
});
