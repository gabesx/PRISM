import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { buildHeadlineCards, splitUnit, type OverviewPayload } from "./cards";
import { Body, CoverageTable, NavCards, SetupChecklist, type OverviewData } from "./OverviewView";
import { buildSetup, coverageStrip } from "@/lib/delivery/overview/headline";

const unk = (reason: string) => ({ status: "unknown" as const, reason });
const emptyCov = { full: 0, partial: 0, none: 1, windows: [] };
const mr = <V,>(value: unknown) => ({ value, evidence: "unavailable" as const, coverage: emptyCov, counts: {}, notes: [] }) as never as V;
const payload = (known: boolean): OverviewPayload => ({
  dora: { status: "ok", hasProduction: known, truncated: false,
    frequency: known ? mr({ status: "ok", value: { count: 12, rollbacks: 1 } }) : mr(unk("No environment is configured as production")),
    leadTime: known ? mr({ status: "ok", value: { n: 5, medianHours: 30, p90Hours: 80 } }) : mr(unk("No deployments")),
    changeFailureRate: known ? mr({ status: "ok", value: { rate: 0.25, failures: 3, eligible: 12 } }) : mr(unk("No incident source")),
    recovery: mr(unk("No incident source")) },
  prs: { status: "ok", evidence: "observed", repositoriesInView: 1, excludedRepositories: 0, opened: { status: "ok", value: 0 }, merged: { status: "ok", value: 4 }, stillOpen: { status: "ok", value: 2 }, awaitingNow: { status: "ok", value: 1 }, firstReview: { value: { status: "ok", value: 6 }, n: 3, evidence: "observed" } },
  ci: { status: "error", message: "Could not load CI health." },
});

describe("buildHeadlineCards", () => {
  it("maps values, units and reasons; Unknown has no value and a real zero stays a zero", () => {
    const cards = buildHeadlineCards(payload(false));
    const by = Object.fromEntries(cards.map((c) => [c.key, c]));
    expect(by.frequency).toMatchObject({ state: "unknown", value: null, reason: "No environment is configured as production" });
    expect(by.prOpened).toMatchObject({ state: "value", value: "0", unit: "pull requests" });
    expect(by.firstReview).toMatchObject({ value: "6.0", unit: "h" });
    expect(by.ciSuccess).toMatchObject({ state: "error", value: null });
    expect(cards).toHaveLength(11);
  });
  it("formats known DORA values", () => {
    const by = Object.fromEntries(buildHeadlineCards(payload(true)).map((c) => [c.key, c]));
    expect(by.frequency).toMatchObject({ value: "12", unit: "production deployments", secondary: "1 flagged as rollbacks" });
    expect(by.cfr).toMatchObject({ value: "25", unit: "%" });
    expect(by.leadTime.secondary).toContain("p90");
  });
  it("splits value and unit", () => { expect(splitUnit("3.0 d")).toEqual({ value: "3.0", unit: "d" }); expect(splitUnit("Unknown")).toEqual({ value: "Unknown", unit: "" }); });
});

const data = (): OverviewData => ({
  ...payload(false), options: { repositories: [], squads: [] }, restricted: false, repositoryCount: 0, capabilities: { configure: false },
  coverage: coverageStrip([], new Map()), setup: buildSetup({ repositories: [], productionEnvironments: [], coverage: new Map(), ingestionEnabled: false }),
});

describe("components", () => {
  it("renders Unknown distinctly with the reason, no benchmark labels", () => {
    const html = renderToStaticMarkup(<Body d={data()} />);
    expect(html).toContain('data-kind="unknown"');
    expect(html).toContain("No environment is configured as production");
    expect(html).toContain('data-kind="error"');
    expect(html).not.toMatch(/\b(Elite|High performer|Medium|Low performer)\b|benchmark/);
    expect(html).toContain("No repositories to show");
  });
  it("shows the setup checklist with a link for configure holders and plain text otherwise", () => {
    const s = data().setup;
    expect(renderToStaticMarkup(<SetupChecklist setup={s} canConfigure />)).toContain('href="/performance/delivery/sources"');
    const plain = renderToStaticMarkup(<SetupChecklist setup={s} canConfigure={false} />);
    expect(plain).not.toContain("/performance/delivery/sources");
    expect(plain).toContain("Missing");
  });
  it("renders the coverage table in a scroll wrapper and the four navigation cards", () => {
    expect(renderToStaticMarkup(<CoverageTable data={coverageStrip([], new Map())} />)).toContain("relative overflow-x-auto");
    const nav = renderToStaticMarkup(<NavCards />);
    for (const h of ["/performance/delivery/dora", "/performance/delivery/prs", "/performance/delivery/ci", "/performance/delivery/reliability"]) expect(nav).toContain(`href="${h}"`);
  });
});
