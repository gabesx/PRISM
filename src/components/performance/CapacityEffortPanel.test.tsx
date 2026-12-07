import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import CapacityEffortPanel from "./CapacityEffortPanel";
import type { CapacityEffort } from "@/lib/performance/capacityEffort";

const m = {
  capacityHours: 1005, plannedEffortHours: 1344.5, dedupedHours: 1113.04, summedHours: 1235.34, storyPoints: 1344.5, estimatedHoursPerSp: 1, observedHoursPerSp: 1,
  plannedDemandPct: 133.8, completedPlannedPct: 122.7, observedCoveragePct: 110.8, estimateVariancePct: 0.1, basis: "working", warnings: [],
  plannedBreakdown: { completedInPeriod: { hours: 1233.5, issues: 365 }, notCompleted: { hours: 111, issues: 40 }, override: { hours: 0, epics: 0 } },
  counts: { issues: 407, knownHistory: 403, missingHistory: 4, missingPoints: 2, comparable: 365, notCompleted: 36, truncated: 0, overrideExcluded: 0 },
} as unknown as CapacityEffort;
const html = () => renderToStaticMarkup(<CapacityEffortPanel m={m} workingDays={201} periodText="2026-01-01 to 2026-11-19" modeText="08:00–23:00" year={2026} manHours={null} workHours={null} />);

describe("CapacityEffortPanel expand / collapse", () => {
  it("starts collapsed: a button reports aria-expanded=false, the detail is hidden and a one-line summary shows the headline figures", () => {
    const out = html();
    expect(out).toContain('aria-expanded="false"');
    expect(out).toMatch(/id="[^"]+" hidden=""/);
    expect(out).toContain("Capacity <b");
    expect(out).toContain("1,005 h");
    expect(out).toContain("1,344.5 h");
  });
  it("keeps the whole panel in the page so expanding needs no new data, and the toggle controls it", () => {
    const out = html();
    expect(out).toContain('data-testid="effort-demand"');
    const controls = /aria-controls="([^"]+)"/.exec(out)?.[1];
    expect(out).toContain(`id="${controls}"`);
  });
});
