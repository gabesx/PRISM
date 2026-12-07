import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import RegressionReportView from "./RegressionReportView";
import { readRegressionRows } from "@/lib/integrations/tcms/regressionRows";

const rows = readRegressionRows([
  { id: 1, release: "2026.10.4", squad: "All", platformLabel: "iOS & Android", dates: [], lines: [{ release: "2026.10.4", squad: "Payments", platformLabel: "iOS", dates: ["2026-11-12", "2026-11-14"], totalDays: 3, iosHours: 11.5, iosExecutor: "Sarah Chen", averageHours: 11.5, reduction: 39.47, baselineHours: 19, passed: 24, total: 25, passRate: 0.96, year: "2026" }] },
  { id: 2, release: "2026.11.1", squad: "Checkout", dates: ["2026-11-20"], totalDays: 1, passed: 2, total: 3, passRate: 0.667, year: "2026" },
]);

describe("RegressionReportView", () => {
  it("renders the dashboard: KPIs, trend chart, filters, table and pagination", () => {
    const html = renderToStaticMarkup(<RegressionReportView state={{ kind: "ready", rows }} />);
    for (const t of ["Regression Execution Efficiency", "Baseline: 19.0h", "Avg Execution Time", "11.5h", "-39.5%", "Avg Pass Rate", "Releases Tracked", "Execution Efficiency Trend", "Export CSV", "All squads", "2026.10.4", "Payments", "12–14 Nov 2026", "Sarah Chen", "96%", "24 / 25 passed", "In progress", "Rows per page", "Showing", 'aria-label="Pagination"', 'aria-current="page"']) {
      expect(html, t).toContain(t);
    }
  });
  it("pages many lines: first page of 10, numbered buttons, next enabled", () => {
    const many = readRegressionRows(Array.from({ length: 30 }, (_, i) => ({ id: i, release: `2026.01.${i + 1}`, squad: "Pay", dates: ["2026-01-05"], totalDays: 1, year: "2026" })));
    const html = renderToStaticMarkup(<RegressionReportView state={{ kind: "ready", rows: many }} />);
    expect(html.match(/<tbody[\s\S]*<\/tbody>/)?.[0].match(/<tr/g)).toHaveLength(10);
    for (const t of ['aria-label="Page 3"', "30</span> lines", ">25</option>", ">50</option>"]) expect(html, t).toContain(t);
    expect(html).not.toContain('aria-label="Page 4"');
    expect(html).toMatch(/aria-label="Previous page" disabled=""/);
    expect(html).not.toMatch(/aria-label="Next page" disabled=""/);
  });
  it("shows an empty state when TCMS has nothing", () => {
    expect(renderToStaticMarkup(<RegressionReportView state={{ kind: "ready", rows: [] }} />)).toContain("TCMS has no regression sign-offs yet");
  });
  it("says why there is no data, and points admins only to Settings", () => {
    const admin = renderToStaticMarkup(<RegressionReportView state={{ kind: "unavailable", reason: "disabled", canConfigure: true }} />);
    expect(admin).toContain("TCMS is not connected yet.");
    expect(admin).toContain('href="/settings/tcms"');
    const other = renderToStaticMarkup(<RegressionReportView state={{ kind: "unavailable", reason: "forbidden", canConfigure: false }} />);
    expect(other).toContain("Regression Report read scope");
    expect(other).not.toContain("/settings/tcms");
  });
});
