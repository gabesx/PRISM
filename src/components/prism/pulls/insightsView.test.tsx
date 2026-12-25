import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { duration, firstReviewAt, spread, type Insights } from "@/lib/prism/pulls/insights";
import InsightsView, { axisTop } from "./InsightsView";

const f = (label: string, count: number) => ({ label, count, href: `/prism?q=${encodeURIComponent(label)}` });
const data = (over: Partial<Insights> = {}): Insights => ({
  weeks: 4, repo: null, repositories: ["a/x", "a/y"], since: "2026-10-12", coverage: [{ fullName: "a/x", state: "complete", from: "2026-05-01T00:00:00.000Z", lastSuccessAt: null }],
  now: { open: f("Open", 3), waiting: f("Waiting for a first review", 1), changes: f("Changes requested", 0), approved: f("Approved, not merged", 1), failing: f("Checks failed", 0) },
  ages: [f("Up to 7 days", 2), f("Over 90 days", 1)], merged: f("Merged", 5), unreviewed: f("Merged without a review", 2), capped: false,
  toFirstReview: null, toMerge: { median: 3 * 86_400_000, slowTenth: 9 * 86_400_000, count: 5 },
  perWeek: ["2026-10-12", "2026-10-19", "2026-10-26", "2026-11-02"].map((d, i) => f(d, i)), perRepository: [f("a/x", 5)], perPerson: Array.from({ length: 12 }, (_, i) => f(`p${i}`, 12 - i)), ...over,
});
const html = (over: Partial<Insights> = {}) => renderToStaticMarkup(<InsightsView data={data(over)} now={0} />).replace(/<!-- -->/g, "");

describe("InsightsView", () => {
  it("links every figure and shows each value as text, also those of the chart", () => {
    const h = html();
    for (const label of ["Open", "Merged", "Over 90 days", "a/x", "p11", "2026-11-02"]) expect(h, label).toContain(`href="/prism?q=${encodeURIComponent(label)}"`);
    expect(h).toContain('aria-label="Week from 2 Nov: 3 merged"');
    expect(h).toContain("Show as a table");
    expect(h).toContain("Show the other 2");
  });
  it("states incomplete data plainly, and no data as no data", () => {
    expect(html()).not.toMatch(/Incomplete|Partly complete/);
    expect(html({ coverage: [{ fullName: "a/x", state: "unfinished", from: null, lastSuccessAt: null }] })).toMatch(/Incomplete: the first synchronisation of a\/x/);
    expect(html({ coverage: [{ fullName: "a/x", state: "partial", from: "2026-11-01T00:00:00.000Z", lastSuccessAt: null }] })).toContain("2026-11-01 for a/x");
    expect(html({ capped: true })).toContain("only the newest ones");
    expect(html()).toContain("No data");
  });
});
describe("the arithmetic", () => {
  it("median, slowest tenth, durations and axis", () => {
    expect(spread([])).toBeNull();
    expect(spread([4, 1, 3, 2])).toEqual({ median: 2.5, slowTenth: 4, count: 4 });
    expect(spread([1, 2, 3, 4, 5, 6, 7, 8, 9, 100])).toMatchObject({ slowTenth: 9 });
    expect([duration(60_000), duration(5 * 3_600_000), duration(3.24 * 86_400_000), duration(20 * 86_400_000)]).toEqual(["1 minute", "5 hours", "3.2 days", "20 days"]);
    for (const n of [0, 1, 3, 7, 11, 49, 99, 101, 730]) { expect(axisTop(n)).toBeGreaterThanOrEqual(n); expect(axisTop(n) % 2).toBe(0); }
  });
  it("the first review leaves out the author, by id or login, and bots", () => {
    const r = (authorLogin: string, id: number | null, authorType: string, d: number) => ({ authorLogin, authorGithubId: id === null ? null : BigInt(id), authorType, submittedAt: new Date(d) });
    expect(firstReviewAt({ authorKey: "alice", authorGithubId: BigInt(1) }, [r("renamed", 1, "User", 1), r("Alice", null, "User", 2), r("ci", 9, "Bot", 3), r("eve", 5, "User", 5), r("bob", 6, "User", 4)])).toEqual(new Date(4));
    expect(firstReviewAt({ authorKey: null, authorGithubId: null }, [])).toBeNull();
  });
});
