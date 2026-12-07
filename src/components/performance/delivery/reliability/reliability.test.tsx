import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { aggregateFlow } from "@/lib/delivery/flow/link";
import { DELIVERY_RULES, defaultDeliveryConfig, DELIVERY_RULE_IDS } from "@/lib/delivery/rules/engine";
import RiskPanel from "./RiskPanel";
import RulesPanel, { draftToConfig } from "./RulesPanel";
import { FlowSection, FreshnessSection, IncidentSection, TimelineSection, TrendChart, UnavailableBanners } from "./Sections";
import { defaultPeriod, excludedText, fmtHours, fmtPct, periodValid, trendSummary, unavailableMessages, type Payload, type RuleRow } from "./shared";

const NO_INCIDENTS = "No incident source is connected: change failure rate and recovery time are Unknown.";
const rules = (): RuleRow[] => DELIVERY_RULE_IDS.map((id) => ({ ...DELIVERY_RULES[id], config: defaultDeliveryConfig().rules[id] }));
const payload = (over: Partial<Payload> = {}): Payload => ({
  range: { from: "2026-10-01", to: "2026-10-31" }, repositories: [{ id: 1, fullName: "acme/web" }], environments: { productionConfigured: true, production: ["production"] },
  flow: { cohort: "Pull requests opened in the period", truncated: false, productionConfigured: true, overall: aggregateFlow([]), byRepository: [], unavailable: { incidents: NO_INCIDENTS, deployments: null, pipelines: null } },
  leadTime: aggregateFlow([]).leadTime,
  deployments: { summary: { production: 0, success: 0, failed: 0, noTerminalStatus: 0, excluded: { nonProduction: 2, unclassified: 1 }, truncated: false }, rows: [], total: 0, page: 1, pageSize: 50 },
  trends: [
    { weekStart: "2026-09-28", cfr: { status: "unknown", reason: "No incident source is connected." }, recovery: { status: "unknown", reason: "No incident source is connected.", censored: 0 } },
    { weekStart: "2026-10-05", cfr: { status: "ok", value: { ratePct: 20, failed: 1, total: 5 } }, recovery: { status: "ok", value: { medianHours: 6, resolved: 2, censored: 1 } } },
  ],
  incidents: { rows: [], total: 0, page: 1, pageSize: 50, truncated: false, coverageMissing: NO_INCIDENTS },
  recovery: { resolved: 0, censored: 0, medianHours: null, p90Hours: null, unknownReason: "No incident records were found for this period. That is not evidence that none happened when no incident source is connected.", history: [] },
  freshness: [{ dataset: "incidents", repositories: 1, complete: 0, partial: 0, failed: 0, unavailable: 0, none: 1, oldestSuccessAt: null, newestSuccessAt: null }],
  evidenceHidden: false, risks: [], risksTotal: 0, risksPage: 1, bottlenecks: [], rules: rules(), restricted: false,
  capabilities: { evidence: true, manage: true, configure: true }, ...over,
});

describe("pure helpers", () => {
  it("formats Unknown, never zero", () => {
    expect(fmtHours(null)).toBe("Unknown");
    expect(fmtPct(undefined)).toBe("Unknown");
    expect(fmtHours(0)).toBe("0 h");
    expect(fmtHours(72)).toBe("3 days");
    expect(fmtPct(12.34)).toBe("12.3%");
  });
  it("describes exclusions by reason", () => {
    expect(excludedText({})).toBe("none");
    expect(excludedText({ not_merged: 2, no_qualifying_review: 1 })).toBe("1 no qualifying review, 2 not merged");
  });
  it("validates the period like the API (at most 366 days, ordered)", () => {
    expect(periodValid("2026-10-01", "2026-10-31")).toBe(true);
    expect(periodValid("2026-10-31", "2026-10-01")).toBe(false);
    expect(periodValid("2025-01-01", "2026-10-31")).toBe(false);
    expect(periodValid("", "")).toBe(false);
    expect(defaultPeriod(new Date("2026-11-06T10:00:00Z"))).toEqual({ from: "2026-10-08", to: "2026-11-06" });
  });
  it("the trend text alternative lists every week including Unknown ones with reasons", () => {
    const t = trendSummary(payload().trends, "cfr");
    expect(t).toContain("week of 2026-09-28: Unknown (No incident source is connected.)");
    expect(t).toContain("week of 2026-10-05: 20% of 5 deployments");
  });
  it("collects each unavailable message once", () => {
    expect(unavailableMessages(payload())).toEqual([NO_INCIDENTS]);
  });
  it("builds a rule request containing only the settings the rule has", () => {
    const r = rules().find((x) => x.id === "delivery_aging_unmerged_prs") as RuleRow;
    const body = draftToConfig(r, { enabled: true, threshold: "4", severity: "critical", minSample: "1", windowDays: "", ageDays: "20", consecutiveFailures: "" });
    expect(body).toEqual({ enabled: true, threshold: 4, severity: "critical", minSample: 1, ageDays: 20 });
  });
});

describe("explicit unavailable states", () => {
  it("states that no incident source is connected and that CFR and recovery are Unknown", () => {
    const html = renderToStaticMarkup(<UnavailableBanners data={payload()} />) + renderToStaticMarkup(<IncidentSection data={payload()} />);
    expect(html).toContain("No incident source is connected: change failure rate and recovery time are Unknown.");
    expect(html).toContain("Recovery time is Unknown");
  });
  it("says so when no production environment is configured", () => {
    const html = renderToStaticMarkup(<TimelineSection data={payload({ environments: { productionConfigured: false, production: [] } })} />);
    expect(html).toContain("No production environment is configured");
  });
  it("shows lead times as Unknown with n and exclusion counts rather than zero", () => {
    const html = renderToStaticMarkup(<FlowSection data={payload()} />);
    expect(html).toContain("Merge to production deployment");
    expect(html).toContain("Unknown");
    expect(html).not.toMatch(/>0 h</);
  });
  it("never-fetched datasets are counted and highlighted", () => {
    const html = renderToStaticMarkup(<FreshnessSection data={payload()} />);
    expect(html).toContain("Never fetched");
    expect(html).toContain("Never");
  });
});

describe("accessibility", () => {
  it("the chart has a text alternative and a table with Unknown buckets labelled", () => {
    const html = renderToStaticMarkup(<TrendChart data={payload()} metric="cfr" />);
    expect(html).toContain('role="img"');
    expect(html).toContain("aria-label=\"Change failure rate by week. week of 2026-09-28: Unknown");
    expect(html).toContain("<caption");
    expect(html).toContain("Unknown");
  });
  it("tables are inside horizontally scrollable containers and have captions and scoped headers", () => {
    const html = renderToStaticMarkup(<FlowSection data={payload()} />);
    expect(html).toContain("relative overflow-x-auto");
    expect(html).toContain('<caption class="sr-only">');
    expect(html).toContain('scope="col"');
    expect(html).toContain('scope="row"');
  });
});

describe("incident association", () => {
  const inc = payload({ incidents: { total: 1, page: 1, pageSize: 50, truncated: false, coverageMissing: null, rows: [{ id: 1, ref: "pd/I4", title: "Checkout down", severity: "sev2", status: "open", openedAt: "2026-10-06T00:00:00.000Z", resolvedAt: null, recoveryHours: null, censored: true, links: [{ deploymentId: 4, repository: "acme/web", evidence: "time_window_candidate", qualifying: false, label: "candidate" }, { deploymentId: 1, repository: "acme/web", evidence: "explicit_link", qualifying: true, label: "qualifying" }] }] } });
  it("labels candidates as not counted and unresolved incidents as censored", () => {
    const html = renderToStaticMarkup(<IncidentSection data={inc} />);
    expect(html).toContain("Candidate (time window, not counted)");
    expect(html).toContain("Qualifying");
    expect(html).toContain("Unresolved (censored)");
  });
  it("withholds individual rows without the evidence permission", () => {
    const html = renderToStaticMarkup(<IncidentSection data={payload({ evidenceHidden: true, capabilities: { evidence: false, manage: false, configure: false } })} />);
    expect(html).toContain("need the evidence permission");
    expect(html).not.toContain("Checkout down");
  });
});

describe("rules and risks", () => {
  it("lists every rule OFF by default with its formula and evidence requirement", () => {
    const html = renderToStaticMarkup(<RulesPanel rules={rules()} canConfigure={false} onSaved={() => undefined} />);
    expect(html).toContain("0 of 9 switched on");
    expect(html).toContain("off by default");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Save rule");
  });
  it("states that nothing is evaluated while every rule is off, and that risks are prompts", () => {
    const html = renderToStaticMarkup(<RiskPanel data={payload()} reload={() => undefined} />);
    expect(html).toContain("No delivery rules are switched on. Nothing is being evaluated.");
    expect(html).toContain("prompt to investigate");
    expect(html).toContain("Evaluate now");
  });
  it("a restricted viewer gets a preview button and no stored list", () => {
    const html = renderToStaticMarkup(<RiskPanel data={payload({ restricted: true, capabilities: { evidence: true, manage: false, configure: false }, note: "Stored risks describe repositories across the organisation." })} reload={() => undefined} />);
    expect(html).toContain("Run live preview");
    expect(html).not.toContain("Evaluate now");
    expect(html).not.toContain("Stored delivery risks");
  });
  it("makes no root-cause claims or rankings anywhere in the rendered page text", () => {
    const html = [renderToStaticMarkup(<FlowSection data={payload()} />), renderToStaticMarkup(<RiskPanel data={payload()} reload={() => undefined} />), renderToStaticMarkup(<RulesPanel rules={rules()} canConfigure onSaved={() => undefined} />)].join(" ");
    expect(html).not.toMatch(/root cause|caused by|\bElite\b|\bHigh performer|\bLow performer|leaderboard|ranking/i);
  });
});
