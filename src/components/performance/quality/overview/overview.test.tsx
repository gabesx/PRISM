import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyMappings } from "@/lib/quality/mappings";
import { summarizeDefects } from "@/lib/quality/defects/engine";
import { analyse } from "@/lib/quality/testcoverage/engine";
import { automationPart, defectsPart, regressionPart, reportsPart, requirementsPart } from "@/lib/quality/overview/compose";
import { freshnessRows } from "@/lib/quality/overview/freshness";
import { buildSetup } from "@/lib/quality/overview/setup";
import { headlineCards } from "@/lib/quality/overview/cards";
import type { Overview } from "@/lib/quality/overview/types";
import { Body, FilterBar, FreshnessStrip, HeadlineCard, NavCards, SetupChecklist } from "./OverviewView";
import { defaultFilters, queryOf, validPeriod } from "./shared";

const NOW = new Date("2026-11-06T12:00:00Z");
const s = analyse({ asOf: NOW, requirementGap: "No issue type is mapped as a requirement.", defectLinkGap: null, release: null, requirements: [], refs: [], links: { status: "none", lastSuccessAt: null }, executions: { status: "none", lastSuccessAt: null }, snapshots: { restricted: false, reportLinked: false, rows: [] }, defectLinks: [], confirmedEscapes: null, truncated: false, canSeeIndividuals: false, trend: { restricted: false, points: [] } }).summary;
const d = summarizeDefects({ defects: [], releases: [], categories: {}, mappings: emptyMappings(), range: { from: new Date("2026-10-01T00:00:00Z"), to: new Date("2026-11-01T00:00:00Z") }, asOf: NOW });
const overview = (o: Partial<Overview> = {}): Overview => ({
  range: { from: "2026-10-01", to: "2026-10-31" }, asOf: NOW.toISOString(), restricted: false, hiddenEvidence: false,
  requirements: { status: "ok", ...requirementsPart(s) }, reports: { status: "ok", ...reportsPart(s) }, regression: { status: "ok", ...regressionPart(s) }, automation: { status: "ok", ...automationPart(s) }, defects: { status: "ok", ...defectsPart(d) },
  freshness: { status: "ok", rows: freshnessRows(undefined, undefined, false, NOW) },
  setup: { status: "ok", items: buildSetup({ mappings: emptyMappings(), refsExist: false, history: { complete: 0, partial: 0, unavailable: 0 }, reports: { visible: true, withProgress: 0 }, defects: { total: 0, classified: 0 }, ingestionEnabled: false }) },
  options: { projects: ["P"], squads: ["Alpha"], releases: [{ versionId: 7, projectKey: "P", name: "R7", released: false }] }, release: null, capabilities: { evidence: false, configure: false }, ...o,
});
const html = (o: Overview) => renderToStaticMarkup(<Body d={o} />);

describe("helpers", () => {
  it("builds the query and validates the period", () => {
    expect(queryOf({ ...defaultFilters(NOW), project: "P", release: "7" })).toBe("from=2026-10-08&to=2026-11-06&project=P&release=7");
    expect(validPeriod(defaultFilters(NOW))).toBeNull();
    expect(validPeriod({ from: "2026-02-01", to: "2026-01-01" })).toMatch(/end date/);
    expect(validPeriod({ from: "2025-01-01", to: "2026-03-01" })).toMatch(/366/);
    expect(validPeriod({ from: "", to: "" })).toMatch(/Choose/);
  });
});

describe("headline cards", () => {
  it("an empty setup renders every card as text Unknown/Unavailable with a reason: no zero, no percentage", () => {
    const h = html(overview());
    expect((h.match(/data-card=/g) ?? []).length).toBe(11);
    expect(h).not.toMatch(/data-state="value"/);
    expect(h).toContain("Unknown");
    expect(h).toContain("Unavailable");
    expect(h).toContain("border-dashed");
    expect(h).not.toMatch(/>\s*0%?\s*</);
    expect(h.replace(/<details[\s\S]*<\/details>/, "")).not.toMatch(/100%/);
    expect(h).toContain("Nothing can be measured yet");
  });
  it("never uses benchmark or maturity wording", () => {
    expect(html(overview())).not.toMatch(/benchmark|maturity|industry|elite|world.class|healthy|good|excellent/i);
  });
  it("a known value shows the number, its evidence badge and numerator detail", () => {
    const card = headlineCards(overview()).find((c) => c.id === "volume")!;
    const h = renderToStaticMarkup(<HeadlineCard c={{ ...card, state: "value", value: 3, evidence: "reported", reason: null, detail: "3 of 4 things" }} />);
    expect(h).toContain(">3<");
    expect(h).toContain("Reported");
    expect(h).toContain("3 of 4 things");
  });
  it("restricted viewers see Restricted report cards and a hidden-evidence notice with no counts", () => {
    const r = analyse({ asOf: NOW, requirementGap: null, defectLinkGap: null, release: null, requirements: [], refs: [], links: { status: "none", lastSuccessAt: null }, executions: { status: "none", lastSuccessAt: null }, snapshots: { restricted: true, reportLinked: false, rows: [] }, defectLinks: [], confirmedEscapes: null, truncated: false, canSeeIndividuals: false, trend: { restricted: true, points: [] } }).summary;
    const h = html(overview({ restricted: true, hiddenEvidence: true, reports: { status: "ok", ...reportsPart(r) }, regression: { status: "ok", ...regressionPart(r) } }));
    expect(h).toContain("Restricted");
    expect(h).toContain("Part of this evidence is outside your visibility.");
  });
  it("a failed part shows an alert and error cards while the rest still renders", () => {
    const h = html(overview({ defects: { status: "error", message: "Could not load defect figures." }, setup: { status: "error", message: "Could not load the setup checklist." } }));
    expect(h).toContain('role="alert"');
    expect(h).toContain("Could not load defect figures.");
    expect(h).toContain("Could not load");
    expect(h).toContain('data-card="design"');
    expect(h).toContain("Test coverage");
  });
});

describe("strip, checklist, navigation, filters", () => {
  it("freshness strip is a labelled scrollable table with text status and staleness", () => {
    const h = renderToStaticMarkup(<FreshnessStrip rows={freshnessRows(undefined, undefined, false, NOW)} />);
    expect(h).toContain("relative overflow-x-auto");
    expect(h).toContain("<caption");
    expect(h).toContain("Not materialised yet");
    expect(h).toContain("No source supplies this.");
    expect((h.match(/data-dataset=/g) ?? []).length).toBe(6);
  });
  it("setup links go to sources for configurers and are plain text for others", () => {
    const items = overview().setup.status === "ok" ? (overview().setup as { items: import("@/lib/quality/overview/types").SetupItem[] }).items : [];
    const admin = renderToStaticMarkup(<SetupChecklist items={items} canConfigure />);
    const other = renderToStaticMarkup(<SetupChecklist items={items} canConfigure={false} />);
    expect(admin).toContain('href="/performance/quality/sources"');
    expect(other).not.toContain('href="/performance/quality/sources"');
    expect(other).toContain("An administrator can complete this step.");
    expect(admin).toContain("Not available");
  });
  it("navigation cards link to every destination", () => {
    const h = renderToStaticMarkup(<NavCards />);
    for (const p of ["/performance/quality/coverage", "/performance/quality/defects", "/performance/quality/release", "/performance/releases", "/qa/test-report-completion"]) expect(h).toContain(`href="${p}"`);
  });
  it("filters offer only the visible options and every control is labelled", () => {
    const h = renderToStaticMarkup(<FilterBar value={defaultFilters(NOW)} onChange={() => {}} options={overview().options} error={null} />);
    expect(h).toContain(">P</option>");
    expect(h).toContain(">Alpha</option>");
    expect(h).toContain(">R7</option>");
    for (const l of ["From", "To", "Project", "Squad", "Release"]) expect(h).toContain(l);
    expect(renderToStaticMarkup(<FilterBar value={defaultFilters(NOW)} onChange={() => {}} options={null} error="The period can be at most 366 days." />)).toContain('role="alert"');
  });
});

import { carryHref } from "./shared";
import { coverageFiltersFromQuery } from "../coverage/shared";
import { defectFiltersFromQuery } from "../defects/shared";

describe("filters carried from the Overview", () => {
  const f = { from: "2026-03-01", to: "2026-03-31", project: "ALP", squad: "Alpha", release: "7" };
  it("go to the pages that take them and are read back there", () => {
    const cov = carryHref("/performance/quality/coverage", f);
    expect(cov).toBe("/performance/quality/coverage?from=2026-03-01&to=2026-03-31&project=ALP&squad=Alpha&release=7");
    const q = Object.fromEntries(new URL(cov, "http://x").searchParams);
    expect(coverageFiltersFromQuery(q)).toMatchObject({ project: "ALP", squad: "Alpha", release: "7", from: "2026-03-01", to: "2026-03-31" });
    expect(defectFiltersFromQuery(q)).toMatchObject({ project: "ALP", squad: "Alpha", release: "7", from: "2026-03-01", to: "2026-03-31" });
  });
  it("send only the release to Release Quality and leave other links alone", () => {
    expect(carryHref("/performance/quality/release", f)).toBe("/performance/quality/release?release=7");
    expect(carryHref("/performance/quality/release", { ...f, release: "" })).toBe("/performance/quality/release");
    expect(carryHref("/performance/quality/sources", f)).toBe("/performance/quality/sources");
    expect(carryHref("/performance/releases", f)).toBe("/performance/releases");
    expect(carryHref("/performance/quality/coverage", undefined)).toBe("/performance/quality/coverage");
  });
  it("ignore malformed values", () => {
    expect(coverageFiltersFromQuery({ project: "a b!", squad: "x\u0001", release: "abc", from: "yesterday", to: "2026-01-01" })).toMatchObject({ project: "", squad: "", release: "", from: "", to: "" });
    expect(defectFiltersFromQuery({ release: "12" }).release).toBe("12");
  });
});
