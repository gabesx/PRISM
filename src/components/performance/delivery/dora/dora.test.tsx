import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { analyzeDora, summaryOf, type DoraInput } from "@/lib/delivery/dora/engine";
import { BarChart } from "./Charts";
import { buildCards } from "./cards";
import { CandidateTable, ChangeTable, DeploymentTable, FailureTable } from "./Drilldown";
import { DefinitionBody, MetricCard } from "./MetricCard";
import { barLayout, buildQuery, defaultPeriod, fmtHours, fmtPct, periodDays, periodProblem, suggestBucket, type Summary } from "./shared";
import { DEFINITIONS } from "@/lib/delivery/dora/definitions";

const T = (s: string) => new Date(`${s}Z`);
const base = (o: Partial<DoraInput> = {}): DoraInput => ({
  period: { from: T("2026-03-01T00:00:00"), to: T("2026-04-01T00:00:00") }, asOf: T("2026-04-02T00:00:00"), bucket: "week",
  env: { production: ["production"], nonProduction: [] },
  repos: [{ id: 1, name: "org/api", squad: null, deployments: "full", incidents: "full", commits: "full", pullRequests: "full", deploymentsWindow: { from: null, to: null } }],
  deployments: [], commits: [], pullRequests: [], incidents: [], links: [], truncated: false, ...o,
});
const summary = (i: DoraInput): Summary["analysis"] => JSON.parse(JSON.stringify(summaryOf(analyzeDora(i))));

describe("pure helpers", () => {
  it("formats durations and rates without inventing values", () => {
    expect(fmtHours(0.5)).toBe("30 min");
    expect(fmtHours(5.55)).toBe("5.6 h");
    expect(fmtHours(72)).toBe("3 days");
    expect(fmtHours(null)).toBe("Unknown");
    expect(fmtPct(0)).toBe("0%");
    expect(fmtPct(null)).toBe("Unknown");
    expect(fmtPct(0.1234)).toBe("12.3%");
  });
  it("validates periods like the server and picks a readable bucket", () => {
    expect(periodDays("2026-03-01", "2026-03-31")).toBe(31);
    expect(periodProblem("2026-03-31", "2026-03-01")).toMatch(/end must not be before/);
    expect(periodProblem("2025-01-01", "2026-03-01")).toMatch(/366/);
    expect(periodProblem("2026-01-01", "2026-12-31")).toBeNull();
    expect(suggestBucket(30)).toBe("day");
    expect(suggestBucket(90)).toBe("week");
    expect(suggestBucket(300)).toBe("month");
    expect(defaultPeriod(T("2026-03-31T10:00:00"))).toEqual({ from: "2026-03-02", to: "2026-03-31" });
  });
  it("builds a query string with only the filters that are set", () => {
    expect(buildQuery({ from: "a", to: "b", bucket: "day" })).toBe("from=a&to=b&bucket=day");
    expect(buildQuery({ from: "a", to: "b", bucket: "day", repository: "3", squad: "x y" }, { kind: "changes" })).toBe("from=a&to=b&bucket=day&repository=3&squad=x+y&kind=changes");
  });
  it("lays out bars: null is no bar, zero is flat, the tallest fills the height", () => {
    const { bars, max } = barLayout([{ label: "a", value: 4 }, { label: "b", value: null }, { label: "c", value: 0 }, { label: "d", value: 2 }], 100, 50);
    expect(max).toBe(4);
    expect(bars[0].h).toBe(50);
    expect(bars[1].h).toBe(0);
    expect(bars[2].h).toBe(0);
    expect(bars[3].h).toBe(25);
    expect(barLayout([], 100, 50).bars).toEqual([]);
  });
});

describe("chart", () => {
  it("has a text alternative, a labelled value on every bar and a table of values", () => {
    const html = renderToStaticMarkup(<BarChart id="t" title="Deployments per week" description="desc" data={[{ label: "wk 02 Mar", value: 3 }, { label: "wk 09 Mar", value: null }, { label: "wk 16 Mar", value: 1, partial: true }]} unit="Deployments" />);
    expect(html).toContain('role="img"');
    expect(html).toContain("<title");
    expect(html).toContain("Deployments per week");
    expect(html).toContain(">3<");
    expect(html).toContain("no data");
    expect(html).toContain("(partial bucket)");
    expect(html).toContain("overflow-x-auto");
  });
});

describe("cards", () => {
  it("shows Unknown with its reason, never a zero, when there is no production environment", () => {
    const cards = buildCards(summary(base({ env: { production: [], nonProduction: [] } })));
    expect(cards).toHaveLength(5);
    for (const c of cards) { expect(c.value).toBeNull(); expect(c.evidence).toBe("unavailable"); }
    expect(cards[0].reason).toBe("No environment is configured as production");
    const html = renderToStaticMarkup(<MetricCard {...cards[0]} onExplain={() => {}} />);
    expect(html).toContain("Unknown");
    expect(html).toContain("No environment is configured as production");
    expect(html).toContain("Evidence: Unavailable");
    expect(html).toContain("How is this calculated?");
  });
  it("shows values, the evidence class in words and completeness counts", () => {
    const i = base({
      deployments: [
        { id: 1, repositoryId: 1, externalId: "d1", service: null, environmentRaw: "production", sha: "abcdef0", createdAt: T("2026-03-05T00:00:00"), rollbackOfExternalId: null, statuses: [{ state: "success", at: T("2026-03-05T01:00:00") }], commits: [{ sha: "c1", evidence: "compare_range" }] },
        { id: 2, repositoryId: 1, externalId: "d2", service: null, environmentRaw: "production", sha: "abcdef1", createdAt: T("2026-03-06T00:00:00"), rollbackOfExternalId: null, statuses: [{ state: "failure", at: T("2026-03-06T01:00:00") }], commits: [] },
      ],
      commits: [{ repositoryId: 1, sha: "c1", committedAt: T("2026-03-04T01:00:00"), subject: "x", authorHandle: "dev" }],
    });
    const cards = buildCards(summary(i));
    expect(cards[0].value).toBe("1");
    expect(cards[1]).toMatchObject({ value: "24 h", evidence: "reconstructed" });
    expect(cards[2].value).toBe("50%");
    expect(cards[3].value).toBeNull();
    expect(cards[3].reason).toBe("No completed recoveries in the period");
    expect(cards[4]).toMatchObject({ value: null, evidence: "unavailable" });
    expect(cards[2].completeness.find((c) => c.label === "Failed deployments")?.value).toBe("1");
    expect(renderToStaticMarkup(<MetricCard {...cards[1]} onExplain={() => {}} />)).toContain("Evidence: Reconstructed");
  });
  it("keeps the failed-deployment count visible when incident evidence is missing", () => {
    const i = base({ repos: [{ id: 1, name: "org/api", squad: null, deployments: "full", incidents: "none", commits: "full", pullRequests: "full", deploymentsWindow: { from: null, to: null } }], deployments: [{ id: 2, repositoryId: 1, externalId: "d2", service: null, environmentRaw: "production", sha: "s", createdAt: T("2026-03-06T00:00:00"), rollbackOfExternalId: null, statuses: [{ state: "failure", at: T("2026-03-06T01:00:00") }], commits: [] }] });
    const c = buildCards(summary(i))[2];
    expect(c.value).toBeNull();
    expect(c.reason).toBe("Incident attribution evidence is not available");
    expect(c.completeness.find((x) => x.label === "Failed deployments")?.value).toBe("1");
  });
});

describe("definitions and evidence tables", () => {
  it("explains formula, evidence and limitations for every metric, without benchmark labels", () => {
    for (const k of Object.keys(DEFINITIONS) as (keyof typeof DEFINITIONS)[]) {
      const html = renderToStaticMarkup(<DefinitionBody metric={k} />);
      expect(html).toContain("Formula");
      expect(html).toContain("Evidence needed");
      expect(html).toContain("Limitations");
      expect(html).not.toMatch(/elite|high performer/i);
    }
  });
  it("renders the four evidence tables inside scrolling wrappers", () => {
    const a = analyzeDora(base({
      deployments: [{ id: 1, repositoryId: 1, externalId: "d1", service: "web", environmentRaw: "production", sha: "abcdef0", createdAt: T("2026-03-05T00:00:00"), rollbackOfExternalId: "d0", statuses: [{ state: "success", at: T("2026-03-05T01:00:00") }], commits: [{ sha: "c1", evidence: "direct_sha" }] }],
      commits: [{ repositoryId: 1, sha: "c1", committedAt: T("2026-03-04T01:00:00"), subject: "x", authorHandle: "dev" }],
    }));
    const j = JSON.parse(JSON.stringify(a.rows));
    const html = [renderToStaticMarkup(<DeploymentTable rows={j.deployments} />), renderToStaticMarkup(<ChangeTable rows={j.changes} />), renderToStaticMarkup(<FailureTable rows={[]} />), renderToStaticMarkup(<CandidateTable rows={[]} />)];
    for (const h of html) expect(h).toContain("relative overflow-x-auto");
    expect(html[0]).toContain("rollback of d0");
    expect(html[0]).toContain("Counted in frequency");
    expect(html[1]).toContain("In lead time");
  });
});
