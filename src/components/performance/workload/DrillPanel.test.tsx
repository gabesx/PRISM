import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DrillPager, DrillResults, drillUrl } from "./DrillPanel";
import type { DrillPage, DrillRow } from "./distShared";
import { parseFilters, parsePaging } from "@/lib/workload/params";

const row = (n: number): DrillRow => ({ key: `P-${n}`, summary: `issue ${n}`, status: "In Progress", priority: "High", type: "Bug", project: "P", squad: "Alpha", points: 3, ageDays: 4, blocked: null, sprint: null, assignee: null });
const data = (o: Partial<DrillPage> = {}): DrillPage => ({ rows: [row(1), row(2)], total: 120, page: 2, pageSize: 50, pageCount: 3, ...o });
const html = (d: DrillPage) => renderToStaticMarkup(<DrillResults data={d} label="High" jiraBaseUrl={null} onPage={() => {}} />);
const disabledCount = (h: string) => (h.match(/disabled=""/g) ?? []).length;

describe("DrillResults", () => {
  it("shows the total and the current range", () => {
    const h = html(data());
    expect(h).toContain("51–100 of 120");
    expect(h).toContain("P-1");
    expect(disabledCount(h)).toBe(0);
  });
  it("disables Previous on the first page", () => {
    const h = html(data({ page: 1 }));
    expect(h).toContain("1–50 of 120");
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*>Previous/);
    expect(h).not.toMatch(/<button[^>]*disabled=""[^>]*>Next/);
  });
  it("disables Next on the last page", () => {
    const h = html(data({ page: 3, rows: [row(1)] }));
    expect(h).toContain("101–120 of 120");
    expect(h).toMatch(/<button[^>]*disabled=""[^>]*>Next/);
    expect(h).not.toMatch(/<button[^>]*disabled=""[^>]*>Previous/);
  });
  it("disables both when everything fits on one page", () => {
    expect(disabledCount(html(data({ page: 1, total: 2, pageCount: 1 })))).toBe(2);
  });
  it("says so when there are no issues, and when the page is past the end", () => {
    expect(html(data({ rows: [], total: 0, pageCount: 0, page: 1 }))).toContain("No issues.");
    const past = html(data({ rows: [], page: 9 }));
    expect(past).toContain("past the last issue");
    expect(past).toContain("0 of 120");
  });
});

describe("DrillPager", () => {
  it("renders the range label", () => {
    expect(renderToStaticMarkup(<DrillPager page={1} pageSize={50} total={7} pageCount={1} onPage={() => {}} />)).toContain("1–7 of 7");
  });
});

describe("drillUrl", () => {
  it("carries page, pageSize and filters (comma values intact) to the API parsers", () => {
    const u = new URL(drillUrl({ dimension: "squad", value: "Core, Platform" }, "squad=Core%2C+Platform&squad=Growth", 3), "http://x");
    expect(u.searchParams.get("value")).toBe("Core, Platform");
    expect(parsePaging(u.searchParams)).toEqual({ page: 3, pageSize: 50 });
    expect(parseFilters(u.searchParams).squad).toEqual(["Core, Platform", "Growth"]);
  });
});
