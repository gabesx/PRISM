import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { defaultFilters, fmtHours, fmtMinutes, fmtPct, measuredText, queryOf, validPeriod } from "./shared";
import { Explanations, Histogram, MeasuredValue, Pager, TrendBars, TrendLines } from "./ui";
import { FunnelList, PrEvidenceTable, RepositoryTable, waitCell } from "./PrTables";
import { Body } from "./PrFlowView";
import { DEFINITIONS, summarizePrFlow } from "@/lib/delivery/prflow/engine";
import type { PrRow } from "@/lib/delivery/prflow/drilldown";

const d = (day: number, h = 0) => new Date(Date.UTC(2026, 2, day, h));
const cov = { dataset: "pull_requests" as const, status: "complete" as const, coveredFrom: d(1), coveredTo: d(20), lastSuccessAt: d(19), itemCount: 3 };
const summary = (status: "complete" | "none" = "complete") => summarizePrFlow({
  prs: [{ id: 1, repositoryId: 1, repository: "org/a", number: 1, title: "x", authorHandle: "alice", state: "merged", isDraft: false, createdAt: d(2), mergedAt: d(4), closedAt: d(4), additions: 3, deletions: 2 }],
  events: [{ pullRequestId: 1, kind: "commented", actorHandle: "bob", actorIsBot: false, reviewState: null, occurredAt: d(2, 3) }],
  commits: [], repositories: [{ id: 1, fullName: "org/a" }], coverage: new Map([[1, { pullRequests: { ...cov, status }, commits: undefined }]]),
  range: { from: d(1), to: d(15) }, asOf: d(20), params: { minSample: 5 },
});
const data = (s = summary(), evidence = false) => ({ summary: s, truncated: false, options: { repositories: [], squads: [] }, restricted: false, capabilities: { evidence } });
const filters = defaultFilters(new Date("2026-03-20T00:00:00Z"));

describe("helpers", () => {
  it("formats durations and renders Unknown as text", () => {
    expect(fmtHours(0.5)).toBe("30 min");
    expect(fmtHours(30)).toBe("30 h");
    expect(fmtHours(72)).toBe("3.0 d");
    expect(fmtMinutes(0.5)).toBe("30 s");
    expect(fmtPct(0.25)).toBe("25%");
    expect(measuredText({ status: "unknown", reason: "r" }, fmtHours)).toBe("Unknown");
  });
  it("builds queries and validates the period", () => {
    expect(defaultFilters(new Date("2026-03-30T10:00:00Z"))).toMatchObject({ from: "2026-03-01", to: "2026-03-30" });
    expect(queryOf({ from: "2026-03-01", to: "2026-03-02", repository: "4", squad: "A B" }, { page: 2 })).toBe("from=2026-03-01&to=2026-03-02&repository=4&squad=A+B&page=2");
    expect(validPeriod({ from: "2026-03-02", to: "2026-03-01" })).toMatch(/end date/);
    expect(validPeriod({ from: "2025-01-01", to: "2026-03-01" })).toMatch(/366/);
    expect(validPeriod({ from: "2026-03-01", to: "2026-03-30" })).toBeNull();
  });
});

describe("accessible pieces", () => {
  it("Unknown is spelled out with its reason and is not zero", () => {
    const h = renderToStaticMarkup(<MeasuredValue m={{ status: "unknown", reason: "Insufficient data: 1" }} fmt={fmtHours} />);
    expect(h).toContain(">Unknown<");
    expect(h).toContain("Insufficient data: 1");
    expect(h).not.toContain(">0");
  });
  it("histogram prints counts and a text alternative", () => {
    const h = renderToStaticMarkup(<Histogram title="Waits" buckets={[{ label: "under 1 h", count: 2 }, { label: "1-4 h", count: 0 }]} />);
    expect(h).toContain('aria-label="Waits: under 1 h 2, 1-4 h 0"');
    expect(h).toContain(">2<");
    expect(renderToStaticMarkup(<Histogram title="Waits" buckets={[{ label: "a", count: 0 }]} empty="Nothing here" />)).toContain("Nothing here");
  });
  it("charts have role=img, a summary and a data table; gaps are Unknown", () => {
    const l = renderToStaticMarkup(<TrendLines title="Rate" labels={["2026-03-01", "2026-03-02"]} series={[{ name: "Rate", values: [0.5, null] }]} format={fmtPct} />);
    expect(l).toContain('role="img"');
    expect(l).toContain("Show the data as a table");
    expect(l).toContain("Unknown");
    expect(renderToStaticMarkup(<TrendLines title="Rate" labels={["2026-03-01"]} series={[{ name: "Rate", values: [null] }]} format={fmtPct} />)).toContain("not enough measured data");
    const b = renderToStaticMarkup(<TrendBars title="Merged" labels={["2026-03-02", "2026-03-09"]} values={[3, 1]} partial={[true, false]} />);
    expect(b).toContain('role="img"');
    expect(b).toContain("Dashed outline");
    expect(b).toContain("2026-03-02 (partial)");
  });
  it("pager reports the range and total and disables the edges", () => {
    const h = renderToStaticMarkup(<Pager page={1} pages={3} total={120} pageSize={50} onPage={() => {}} />);
    expect(h).toContain("Rows 1-50 of 120");
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*>Previous/);
  });
});

describe("PR flow screen", () => {
  it("renders tables inside scroll wrappers with table semantics", () => {
    const h = renderToStaticMarkup(<RepositoryTable rows={summary().repositories} />);
    expect(h).toContain("relative overflow-x-auto");
    expect(h).toContain("<caption");
    expect(h).toContain('<th scope="col"');
    expect(h).toContain("org/a");
  });
  it("evidence rows show a withheld author as Not shown and Unknown reasons", () => {
    const row: PrRow = { repositoryId: 1, repository: "org/a", number: 7, title: "T", author: null, outcome: "open", draft: false, reopenedCount: 1, createdAt: d(2).toISOString(), endedAt: null, ageHours: 50, ageBasis: "since_open", firstReview: { kind: "unknown", hours: null, reason: "Review history was never fetched for this repository.", evidence: "unavailable" }, iterations: null, iterationsReason: "no history", changeSize: null, changeSizeReason: "no counts", openToEndHours: null, timeInReviewHours: null };
    const h = renderToStaticMarkup(<PrEvidenceTable rows={[row]} caption="c" />);
    expect(h).toContain("Not shown");
    expect(h).toContain("Review history was never fetched");
    expect(h).toContain("reopened 1x");
    expect(waitCell(row)).toBe("Unknown");
    expect(waitCell({ ...row, firstReview: { kind: "awaiting", hours: 49, reason: null, evidence: "observed" } })).toBe("Awaiting review for 2.0 d");
  });
  it("funnel prints every stage as text", () => {
    const h = renderToStaticMarkup(<FunnelList funnel={summary().funnel} />);
    for (const t of ["Opened in the period", "Review history unavailable (Unknown)", "Closed without merge", "Still open"]) expect(h).toContain(t);
  });
  it("shows an explicit unavailable state, never zeros, when coverage is missing", () => {
    const h = renderToStaticMarkup(<Body d={data(summary("none"))} filters={filters} nonce={0} />);
    expect(h).toContain("Pull request data is unavailable");
    expect(h).toContain("Nothing here means zero");
    expect(h).not.toContain("Funnel");
  });
  it("shows the dashboard sections, hides evidence tables without access, and has no ranking of people", () => {
    const h = renderToStaticMarkup(<Body d={data()} filters={filters} nonce={0} />);
    for (const t of ["Funnel", "Time to first review", "Where the waiting happens", "Review bottleneck indicators", "Repository comparison", "Throughput", "Change size", "Closed without merge"]) expect(h).toContain(t);
    expect(h).toContain("only to viewers with evidence access");
    expect(h).toContain("data-testid=\"coverage-strip\"");
    expect(h).toContain("Unknown");
    expect(h).not.toMatch(/leaderboard|top reviewer|Elite|maturity/i);
    expect(h).not.toContain("alice");
    expect(h).not.toContain("bob");
  });
  it("renders the evidence table loading state for viewers with evidence access", () => {
    expect(renderToStaticMarkup(<Body d={data(summary(), true)} filters={filters} nonce={0} />)).toContain("Loading pull requests");
  });
  it("shows an empty state when no repository is in view", () => {
    const s = summarizePrFlow({ prs: [], events: [], commits: [], repositories: [], coverage: new Map(), range: { from: d(1), to: d(15) }, asOf: d(20) });
    expect(renderToStaticMarkup(<Body d={{ ...data(s), restricted: true }} filters={filters} nonce={0} />)).toContain("within your access");
  });
  it("explanations list formula, evidence and limitation for every definition", () => {
    const h = renderToStaticMarkup(<Explanations items={Object.entries(DEFINITIONS).map(([key, v]) => ({ key, ...v }))} />);
    expect((h.match(/Formula: /g) ?? []).length).toBe(Object.keys(DEFINITIONS).length);
    expect(h).toContain("Limitation: ");
  });
});
