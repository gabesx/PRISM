import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AllSquadsSummary, AllSquadsTable, incompleteReason } from "./AllSquads";
import { AllSquadsHeatmapTable } from "./Heatmap";
import { squadOptions } from "./shared";
import type { AllSquadsView } from "@/lib/capacity/allSquads";

const view: AllSquadsView = {
  all: true, period: { start: "2026-03-09", end: "2026-03-20" }, generatedAt: "2026-03-01T00:00:00.000Z", restricted: false, squadCount: 3, truncated: false, hiddenSquads: 1,
  squads: [
    { squad: "Alpha", members: 4, availableDays: 40, availableHours: 320, nonDeliveryHours: 32, deliveryHours: 288, complete: true, status: "complete", suppressed: false },
    { squad: "Beta", members: 3, availableDays: 20, availableHours: 160, nonDeliveryHours: 16, deliveryHours: 144, complete: false, status: "incomplete", suppressed: false },
    { squad: "Gamma", members: 0, availableDays: 0, availableHours: 0, nonDeliveryHours: 0, deliveryHours: 0, complete: false, status: "hidden", suppressed: true },
  ],
  totals: { members: 7, knownMembers: 5, partialMembers: 0, unknownMembers: 2, availableDays: 60, availableHours: 480, nonDeliveryHours: 48, deliveryHours: 432, complete: false, zeroCapacity: false },
};

describe("squadOptions", () => {
  it("puts All squads first, then the squads in the order given", () => {
    expect(squadOptions(["Alpha", "Beta"])).toEqual([{ value: "__all__", label: "All squads" }, { value: "Alpha", label: "Alpha" }, { value: "Beta", label: "Beta" }]);
  });
});

describe("AllSquadsTable", () => {
  const html = renderToStaticMarkup(<AllSquadsTable view={view} />);
  it("has caption, scoped headers, a scroll wrapper and text statuses", () => {
    expect(html).toContain("<caption");
    expect(html).toContain('<th scope="col"');
    expect(html).toContain('<th scope="row"');
    expect(html).toContain("relative max-w-full overflow-x-auto");
    for (const t of ["Complete", "Incomplete", "Hidden (small group)"]) expect(html).toContain(t);
  });
  it("lists squads in the order given with an Open squad button each, and no figures for a hidden squad", () => {
    expect(html.indexOf("Alpha")).toBeLessThan(html.indexOf("Beta"));
    expect((html.match(/>Open squad</g) ?? []).length).toBe(3);
    const gamma = html.match(/<tr data-status="hidden".*?<\/tr>/)?.[0] ?? "";
    expect(gamma).not.toMatch(/>0</);
  });
  it("marks an incomplete squad's hours as a lower bound", () => expect(html).toContain("≥ 144"));
});

describe("AllSquadsSummary", () => {
  const html = renderToStaticMarkup(<AllSquadsSummary view={view} />);
  it("shows the totals and the Incomplete notice with its reasons", () => {
    expect(html).toContain("Incomplete");
    expect(html).toContain("432");
    expect(html).toContain("too small");
    expect(html).not.toContain("Planned hours");
  });
  it("has no notice when complete", () => expect(incompleteReason(view, { ...view.totals, complete: true })).toBeNull());
});

describe("AllSquadsHeatmapTable", () => {
  it("renders one row per squad with caption and row headers", () => {
    const html = renderToStaticMarkup(<AllSquadsHeatmapTable heatmap={{ all: true, restricted: false, truncated: false, generatedAt: "", weeks: [{ weekStart: "2026-03-09", weekEnd: "2026-03-15" }], rows: [{ squad: "Alpha", squadWeeks: [{ members: 3, availableDays: 12, deliveryHours: 90, complete: true }] }, { squad: "Beta", squadWeeks: [null] }] }} />);
    expect(html).toContain("Capacity by week, all squads");
    expect((html.match(/<th scope="row"/g) ?? []).length).toBe(2);
    expect(html).toContain("Hidden (small group)");
    expect(html).toContain("relative overflow-x-auto");
  });
});
