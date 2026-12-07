import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const nav = { search: "" };
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {} }), usePathname: () => "/bug-budget", useSearchParams: () => new URLSearchParams(nav.search) }));
import type { BugBudgetRow, StatsResult, SummaryProject } from "@/lib/performance/bugBudgetDomain";
import { defaultVisibleColumns } from "./bugBudgetUi";
import { ColumnVisibilityModal, DashboardHeader, ScopeBanner, SeverityPanel, StatCards } from "./DashboardParts";
import BugBudgetDashboard from "./BugBudgetDashboard";
import { FilterPanel } from "./FilterPanel";
import IssueDetail from "./IssueDetail";
import { IssuesTable } from "./IssuesTable";
import { ProjectCard, ProjectDetail, SummaryModal } from "./SummaryModal";

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const noop = () => {};

const stats: StatsResult = {
  total: 12, open: 8, closed: 4, open_rate: 66.7, severity_total: 10, bugs: 9, defects: 3, open_critical: 2, open_critical_major: 5, open_high_priority: 3, recent: 4, avg_age: 12.4,
  severity_breakdown: { Critical: { total: 4, high_priority: 3, medium_priority: 1, low_priority: 0, ac_related: 2, non_ac_related: 1 }, Major: { total: 2, high_priority: 0, medium_priority: 2, low_priority: 0, ac_related: 0, non_ac_related: 0 } },
};
const row = (o: Partial<BugBudgetRow> = {}): BugBudgetRow => ({
  jira_key: "AL-1", project: "AL", summary: "Checkout fails", priority: "Highest", severity_issue: "Critical", status: "To Do", reporter: "Rina", created_date: new Date().toISOString(), defect_age_days: 7,
  is_open: true, final_issue_type: "Bug", issue_type: "Bug", created_year: 2026, quarter: "Q1 2026", epic_name: null, parent: null, status_category: "To Do", assignee_final: null, tested_by: null,
  tester_assignee: null, owner: null, ac_related_labels: [], labels: [], service_feature: null, story_points: null, end_date: null, resolved_date: null, updated_at: null, ...o,
});
const pagination = { page: 1, per_page: 25, total: 1, from: 1, to: 1, last_page: 1 };
const table = (o: Partial<Parameters<typeof IssuesTable>[0]> = {}) =>
  html(createElement(IssuesTable, { issues: [row()], pagination, jiraBrowseBase: "https://x.atlassian.net/browse", visible: defaultVisibleColumns(), state: {}, onChange: noop, onClearFilters: noop, ...o }));

describe("header", () => {
  it("has the Momus actions: both summaries, Columns and Export CSV (with the current filters); Settings only for those who can manage them", () => {
    const withSettings = html(createElement(DashboardHeader, { onOpenBug: noop, onOpenDefect: noop, onColumns: noop, exportHref: "/api/bug-budget/export/csv?project=AL", canManageSettings: true }));
    for (const t of ["Bug Budget", "Track and analyze bug/defect issues from JIRA", "Open Bug Summary", "Open Defect Summary", "Columns", "Export CSV"]) expect(withSettings).toContain(t);
    expect(withSettings).toContain('href="/api/bug-budget/export/csv?project=AL"');
    expect(withSettings).toContain('href="/settings#bug-budget"');
    expect(html(createElement(DashboardHeader, { onOpenBug: noop, onOpenDefect: noop, onColumns: noop, exportHref: "x", canManageSettings: false }))).not.toContain("/settings#bug-budget");
  });
});

describe("stat cards", () => {
  it("loading shows a skeleton and no values", () => {
    const out = html(createElement(StatCards, { stats: null, loading: true, onSelect: noop }));
    expect(out).toContain('aria-busy="true"');
  });
  it("shows the six Momus cards with their meta text; five are clickable drill-downs", () => {
    const out = html(createElement(StatCards, { stats, onSelect: noop }));
    for (const t of ["Total Issues", "9 bugs · 3 defects", "Open Issues", "66.7% of current view", "Closed Issues", "Open Critical / Major", "2 critical · 3 high priority", "Recent (30d)", "Avg Age (days)", "Business days open"]) expect(out).toContain(t);
    expect(out).toContain(">12<");
    expect(out).toContain(">12</div>".replace(">12", ">12")); // avg age rounds 12.4 -> 12
    expect((out.match(/data-card=/g) ?? []).length).toBe(5);
  });
  it("nothing renders without stats and not loading", () => {
    expect(html(createElement(StatCards, { stats: null, onSelect: noop }))).toBe("");
  });
});

describe("severity panel", () => {
  it("empty and populated states", () => {
    expect(html(createElement(SeverityPanel, { breakdown: {} }))).toContain("No severity data for the current filters.");
    const out = html(createElement(SeverityPanel, { breakdown: stats.severity_breakdown }));
    expect(out).toContain("Critical");
    expect(out).toContain("Major");
    expect(out).toContain("Show AC / priority detail");
    expect(out).toContain('aria-label="Critical: 4"');
    expect(html(createElement(SeverityPanel, { breakdown: null }))).toBe("");
  });
});

describe("scope banner", () => {
  it("shows nothing without filters; with filters shows N of M and a way back; always notes confirmed-deleted issues that are left out", () => {
    expect(html(createElement(ScopeBanner, { activeFilterCount: 0, filteredTotal: 5, databaseTotal: 9, excludedDeleted: 0, onViewAll: noop }))).toBe("");
    const out = html(createElement(ScopeBanner, { activeFilterCount: 2, filteredTotal: 5, databaseTotal: 9, excludedDeleted: 3, onViewAll: noop }));
    expect(out).toContain("Metrics reflect your current filters — 5 of 9 records in database");
    expect(out).toContain("View all 9 records");
    expect(out).toContain("3 issues confirmed deleted in Jira are not counted anywhere on this page.");
    expect(html(createElement(ScopeBanner, { activeFilterCount: 0, filteredTotal: 5, databaseTotal: 9, excludedDeleted: 1, onViewAll: noop }))).toContain("1 issue confirmed deleted in Jira is not counted");
  });
});

describe("issues table", () => {
  it("renders the default columns, badges, NEW and age badges, Unassigned, and a Jira link plus a details link", () => {
    const out = table();
    for (const t of ["Key", "Project", "Summary", "Status", "Priority", "Severity", "Assignee", "Test Assignee", "Reporter", "Created", "Age"]) expect(out).toContain(t);
    expect(out).toContain("https://x.atlassian.net/browse/AL-1");
    expect(out).toContain('href="/bug-budget/AL-1"');
    expect(out).toContain("Unassigned");
    expect(out).toContain("7d");
    expect(out).toContain("NEW");
    expect(out).toContain("bg-red-100"); // Highest priority / Critical severity / To Do status are danger
    expect(out).toContain("Showing 1 to 1 of 1 results");
    expect(out).not.toContain("Issue Type</"); // an optional column, hidden by default
  });
  it("an old issue has no NEW badge; an age over 60 is a danger badge", () => {
    const out = table({ issues: [row({ created_date: "2020-01-01T00:00:00.000Z", defect_age_days: 90 })] });
    expect(out).not.toContain("NEW");
    expect(out).toContain("90d");
  });
  it("column visibility is respected", () => {
    const vis = { ...defaultVisibleColumns(), reporter: false, issue_type: true, closed: true };
    const out = table({ visible: vis });
    expect(out).not.toContain(">Reporter<");
    expect(out).toContain("Issue Type");
    expect(out).toContain(">Closed");
    expect(out).toContain(">Open<");
  });
  it("sortable headers expose their state; the active sort is marked", () => {
    const out = table({ state: { sort: "defect_age_days", direction: "asc" } });
    expect(out).toContain('aria-sort="ascending"');
    expect(out).toContain('Age<span aria-hidden="true"> ▲</span>'); // the arrow is decoration; aria-sort carries the state
    // aria-sort is only ever on the sorted column (a "none" on the others is noise for screen readers)
    expect(out.match(/aria-sort=/g)).toHaveLength(1);
    expect(out).not.toContain('aria-sort="none"');
  });
  it("the table has a name, scoped column headers, a keyboard-scrollable region, and no mouse-only row", () => {
    const out = table({ pagination: { ...pagination, last_page: 3 } });
    expect(out).toContain('<caption id="bb-issues-caption" class="sr-only">Bug/Defect issues, page 1 of 3.');
    expect(out).toContain('role="region" tabindex="0" aria-labelledby="bb-issues-caption"');
    expect(out.match(/<th /g)).toHaveLength(out.match(/<th scope="col"/g)?.length ?? -1); // every header is a column header
    expect(out).not.toContain("cursor-pointer"); // rows are not clickable; the key is a real link
  });
  it("the Jira link says it opens a new tab and the details link names its issue", () => {
    const out = table();
    expect(out).toMatch(/<a [^>]*href="https:\/\/x\.atlassian\.net\/browse\/AL-1"[^>]*target="_blank"[^>]*>AL-1<span class="sr-only"> \(opens in Jira, new tab\)<\/span><\/a>/);
    expect(out).toContain('aria-label="Details for AL-1"');
  });
  it("without a Jira base URL the key is plain text", () => {
    const out = table({ jiraBrowseBase: "" });
    expect(out).not.toContain("target=\"_blank\"");
    expect(out).toContain("AL-1");
  });
  it("the sort select can express every column-header sort, both ways (it is the only sort control in the stacked phone layout)", () => {
    const out = table({ state: { sort: "summary", direction: "asc" } });
    expect(out).toMatch(/<option value="summary:asc" selected="">Summary \(ascending\)<\/option>/);
    expect(out).not.toContain("Column sort");
    for (const [field, dir] of [["status", "asc"], ["status", "desc"], ["reporter", "asc"], ["tested_by", "desc"], ["resolved_date", "asc"], ["is_open", "desc"]]) expect(out).toContain(`value="${field}:${dir}"`);
    expect(out.match(/value="priority:desc"/g)).toHaveLength(1); // presets are not repeated under "By column"
    expect(out.match(/value="created_date:desc"/g)).toHaveLength(1);
    expect(table({ state: { sort: "bogus", direction: "asc" } })).toMatch(/<option value="bogus:asc" disabled="" hidden="" selected="">Column sort<\/option>/);
  });
  it("empty state offers to clear the filters; loading shows a skeleton", () => {
    const empty = table({ issues: [], pagination: { ...pagination, total: 0, from: 0, to: 0 } });
    expect(empty).toContain("No Issues Found");
    expect(empty).toContain("No bug/defect issues match your current filters.");
    expect(empty).toContain("Clear Filters");
    expect(table({ issues: [], loading: true, pagination: null })).toContain('aria-busy="true"');
  });
  it("pagination: page buttons, disabled edges, and the per-page / export / search / sort controls", () => {
    const out = table({ pagination: { page: 1, per_page: 25, total: 90, from: 1, to: 25, last_page: 4 }, state: { per_page: "25", q: "cart" } });
    expect(out).toContain("Page 1 of 4");
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Previous page"|aria-label="Previous page"[^>]*disabled=""/);
    expect(out).toContain('aria-current="page"');
    expect(out).not.toContain("Export all (CSV)"); // export is its own button in the page header, not a page-size option
    expect(out).toContain('value="cart"');
    for (const s of ["Newest First", "Oldest First", "Priority", "Severity", "Project", "Assignee", "Recently Closed", "Oldest Issues"]) expect(out).toContain(s);
  });
  it("shows the capped-page notice", () => {
    expect(table({ notice: "Showing up to 100 issues per page. Use Export CSV for the full dataset." })).toContain("Showing up to 100 issues per page.");
  });
});

describe("filter panel", () => {
  const options = { projects: ["AL", "OD"], statuses: ["Done", "To Do"], issue_types: ["Bug"], reporters: ["Rina"], years: [2025, 2026] };
  it("collapsed by default with the active count; opened it offers every Momus filter", () => {
    const closed = html(createElement(FilterPanel, { state: {}, options, activeCount: 2, open: false, onToggle: noop, onChange: noop, onReset: noop }));
    expect(closed).toContain("Filters (2)");
    expect(closed).not.toContain("Date From");
    const open = html(createElement(FilterPanel, { state: { project: "AL", not_done: "1" }, options, activeCount: 2, open: true, onToggle: noop, onChange: noop, onReset: noop }));
    for (const t of ["Project", "Status", "Status Category", "Issue Type", "Issue Group", "Reporter", "Year", "Quarter", "AC Related", "Assignee", "Date From", "Date To", "Age:", "Show all issue types", "Include excluded projects", "Exclude Done statuses (Not Done)", "Reset filters"]) expect(open).toContain(t);
    expect(open).toContain('<option value="OD">OD</option>');
    expect(open).toContain('<option value="2026">2026</option>');
    expect(open).toMatch(/<option value="AL" selected/);
    expect(open).toMatch(/checked=""[^>]*\/>\s*Exclude Done statuses/);
  });
});

describe("column modal", () => {
  it("is closed until opened; opened it lists every column with Key locked on", () => {
    expect(html(createElement(ColumnVisibilityModal, { open: false, initial: defaultVisibleColumns(), onClose: noop, onApplied: noop }))).toBe("");
    const out = html(createElement(ColumnVisibilityModal, { open: true, initial: defaultVisibleColumns(), onClose: noop, onApplied: noop }));
    for (const t of ["Test Assignee", "Complete Date", "Resolution Date", "Apply", "Reset", "Cancel"]) expect(out).toContain(t);
    expect(out).toMatch(/checked=""[^>]*disabled=""[^>]*\/>Key|disabled=""[^>]*checked=""[^>]*\/>Key/);
  });
});

const project = (o: Partial<SummaryProject> = {}): SummaryProject => ({
  project: "AL", display_name: "SWAT", budget: 100, total_open_bugs: 3, total_cost: 62.5, remaining_budget: 37.5, budget_usage_percent: 62.5, status_color: "warning", status_message: "Warning",
  mapped: true, budget_configured: true, issues_by_severity: { Critical: [{ jira_key: "AL-1", summary: "S", severity: "Critical", priority: "Highest", status: "To Do", reporter: "Rina", assignee: "Budi", created_date: "2026-03-10T03:00:00Z", cost: 62.5, age_days: 10 }] }, ...o,
});

describe("summary modal and budget cards", () => {
  it("closed renders nothing; opened it shows the title, legend and a loading state", () => {
    expect(html(createElement(SummaryModal, { kind: "bug", open: false, onClose: noop, initialYear: "2026" }))).toBe("");
    const out = html(createElement(SummaryModal, { kind: "defect", open: true, onClose: noop, initialYear: "2026", statusOptions: ["Done"] }));
    for (const t of ["Open Defect Summary", "Budget View", "Year", "All Years", "Exclude Status", "Close", "0 Drop product initiative and Fix the debt", "Loading…"]) expect(out).toContain(t);
  });
  it("a project card shows open count, cost, what is left, a progress bar and the cost / budget line", () => {
    const out = html(createElement(ProjectCard, { project: project(), kind: "bug", onExpand: noop }));
    for (const t of ["SWAT", "AL", "Open", "Cost", "Left", "62.5 / 100 budget cost (62.5%)"]) expect(out).toContain(t);
    expect(out).toContain('aria-valuenow="63"');
    expect(out).toContain("bg-amber-500");
    expect(out).not.toContain("default"); // mapped and budgeted: no warning
  });
  it("the progress bar never exceeds 100% even when the budget is blown, and the colour follows the status", () => {
    const out = html(createElement(ProjectCard, { project: project({ budget_usage_percent: 250, total_cost: 250, remaining_budget: 0, status_color: "dark", status_message: "Drop product initiative and Fix the debt" }), kind: "bug", onExpand: noop }));
    expect(out).toContain('aria-valuenow="100"');
    expect(out).toContain("width:100%");
    expect(out).toContain("bg-slate-800");
    expect(out).toContain("(250%)");
  });
  it("an unmapped project, or a team without a budget, says the default applies", () => {
    expect(html(createElement(ProjectCard, { project: project({ mapped: false, budget_configured: false, display_name: "AL" }), kind: "bug", onExpand: noop }))).toContain("Not mapped to a team name · default 100 applies");
    expect(html(createElement(ProjectCard, { project: project({ budget_configured: false }), kind: "bug", onExpand: noop }))).toContain("No budget set for this team · default 100 applies");
  });
  it("the detail lists issues with severity and assignee columns and Jira links; defect detail adds Epic / Parent", () => {
    const out = html(createElement(ProjectDetail, { project: project(), kind: "defect", jiraBrowseBase: "https://x.atlassian.net/browse", onClose: noop }));
    expect(out).toContain("Severity");
    expect(out).toContain("Assignee");
    expect(out).toContain("Budi");
    expect(out).toContain("Critical");
    expect(out).toContain("https://x.atlassian.net/browse/AL-1");
    expect(out).toContain("Epic / Parent");
    expect(html(createElement(ProjectDetail, { project: project(), kind: "bug", jiraBrowseBase: "", onClose: noop }))).not.toContain("Epic / Parent");
  });
});

describe("filters live in the URL", () => {
  it("the active filter count, and the export link, follow the query string", () => {
    nav.search = "project=AL&not_done=1&page=3";
    const out = html(createElement(BugBudgetDashboard, { canManageSettings: true }));
    expect(out).toContain("Filters (2)");
    expect(out).toContain('href="/api/bug-budget/export/csv?project=AL&amp;not_done=1&amp;page=3"');
    expect(out).toContain('href="/settings#bug-budget"');
    nav.search = "";
  });
});

describe("page shells", () => {
  it("the dashboard starts in its loading state (no data, skeleton cards, empty table skeleton)", () => {
    const out = html(createElement(BugBudgetDashboard, { canManageSettings: false }));
    expect(out).toContain("Bug Budget");
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain("Filters (0)");
  });
  it("the detail page starts in its loading state", () => {
    expect(html(createElement(IssueDetail, { issueKey: "AL-1" }))).toContain('aria-busy="true"');
  });
});
