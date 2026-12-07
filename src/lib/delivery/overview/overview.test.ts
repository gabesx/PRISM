import { describe, expect, it } from "vitest";
import { buildSetup, coverageStrip, prHeadline } from "./headline";
import type { Coverage, Dataset } from "@/lib/delivery/types";
import { summarizePrFlow } from "@/lib/delivery/prflow/engine";

const cov = (dataset: Dataset, status: Coverage["status"], last: string | null = "2026-03-10T00:00:00Z"): Coverage => ({ dataset, status, coveredFrom: null, coveredTo: null, lastSuccessAt: last ? new Date(last) : null, itemCount: 1 });
const map = (rows: [number, Coverage][]) => { const m = new Map<number, Map<Dataset, Coverage>>(); for (const [id, c] of rows) m.set(id, new Map([...(m.get(id) ?? []), [c.dataset, c]])); return m; };

describe("buildSetup", () => {
  it("lists every missing step for an empty setup", () => {
    const s = buildSetup({ repositories: [], productionEnvironments: [], coverage: new Map(), ingestionEnabled: false });
    expect(s.items.map((i) => i.key)).toEqual(["repositories_mapped", "production_environment", "deployments_data", "incident_source", "ingestion_enabled"]);
    expect(s.items.every((i) => !i.done)).toBe(true);
    expect(s.missing).toBe(5);
    expect(s.complete).toBe(false);
  });
  it("is complete when everything is in place; failed or unfetched data does not count", () => {
    const repos = [{ id: 1, squad: "A" }];
    const ok = buildSetup({ repositories: repos, productionEnvironments: ["production"], coverage: map([[1, cov("deployments", "complete")], [1, cov("incidents", "partial")]]), ingestionEnabled: true });
    expect(ok.complete).toBe(true);
    const bad = buildSetup({ repositories: repos, productionEnvironments: ["production"], coverage: map([[1, cov("deployments", "failed")], [1, cov("incidents", "none", null)]]), ingestionEnabled: true });
    expect(bad.items.filter((i) => !i.done).map((i) => i.key)).toEqual(["deployments_data", "incident_source"]);
  });
  it("an unmapped-only repository set is not mapped", () => {
    expect(buildSetup({ repositories: [{ id: 1, squad: null }], productionEnvironments: [], coverage: new Map(), ingestionEnabled: true }).items[0]).toMatchObject({ done: false });
  });
});

describe("coverageStrip", () => {
  it("counts statuses and finds the oldest successful fetch; missing rows are none", () => {
    const s = coverageStrip([1, 2, 3], map([[1, cov("pipelines", "complete", "2026-03-10T00:00:00Z")], [2, cov("pipelines", "failed", "2026-03-05T00:00:00Z")]]));
    const p = s.datasets.find((d) => d.dataset === "pipelines")!;
    expect(p.counts).toEqual({ complete: 1, partial: 0, failed: 1, unavailable: 0, none: 1 });
    expect(p.oldestSuccessAt).toBe("2026-03-05T00:00:00.000Z");
    expect(s.datasets.find((d) => d.dataset === "incidents")!.oldestSuccessAt).toBeNull();
    expect(s.datasets).toHaveLength(5);
  });
});

describe("prHeadline", () => {
  it("reports Unknown with a reason when no repository is in view, never zero", () => {
    const s = summarizePrFlow({ prs: [], events: [], commits: [], repositories: [], coverage: new Map(), range: { from: new Date("2026-03-01T00:00:00Z"), to: new Date("2026-03-15T00:00:00Z") }, asOf: new Date("2026-03-20T00:00:00Z"), params: {} });
    const h = prHeadline(s);
    for (const m of [h.opened, h.merged, h.stillOpen, h.awaitingNow, h.firstReview.value]) expect(m).toMatchObject({ status: "unknown", reason: expect.any(String) });
    expect(h.evidence).toBe("unavailable");
  });
});
