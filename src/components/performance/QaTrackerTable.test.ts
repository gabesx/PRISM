import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TrackerTableRow } from "./QaTrackerTable";
import QaTrackerTable, { DeletionAction, DescriptionCell } from "./QaTrackerTable";
import { TrackerTabs } from "./QaTrackerFilters";

const row = (over: Partial<TrackerTableRow>): TrackerTableRow =>
  ({ key: "CHK-1", description: null, descriptionState: "not_synced", descriptionLength: 0, missing: [], missing_description: [], ...over }) as TrackerTableRow;
const html = (r: TrackerTableRow) => renderToStaticMarkup(createElement(DescriptionCell, { row: r }));

describe("DescriptionCell", () => {
  it("says 'Not synced' when the description has not been retrieved", () => {
    expect(html(row({}))).toContain("Not synced");
  });

  it("says 'No description' when Jira genuinely has none", () => {
    const out = html(row({ descriptionState: "empty" }));
    expect(out).toContain("No description");
    expect(out).not.toContain("Not synced");
  });

  it("shows a short description in full with no expand control", () => {
    const out = html(row({ descriptionState: "synced", description: "Expected: ok\nActual: 500", descriptionLength: 23 }));
    expect(out).toContain("Expected: ok\nActual: 500");
    expect(out).not.toContain("Show more");
    expect(out).toContain("whitespace-pre-wrap"); // line breaks preserved
  });

  it("shows a clamped preview with 'Show more' when the full text is longer", () => {
    const out = html(row({ descriptionState: "synced", description: "preview text", descriptionLength: 5000 }));
    expect(out).toContain("preview text…");
    expect(out).toContain("Show more");
    expect(out).toContain('aria-expanded="false"');
    expect(out).toContain("line-clamp-4");
  });

  it("renders the description even though Missing Description Fields validation is off", () => {
    // the cell takes no 'descriptionSynced' flag: visibility is decided by the row's own state
    expect(html(row({ descriptionState: "synced", description: "x", descriptionLength: 1 }))).toContain(">x<");
  });
});

describe("QaTrackerTable: Deleted Issues view", () => {
  const deleted = (over: Partial<TrackerTableRow> = {}): TrackerTableRow =>
    ({
      key: "CHK-9", project: "CHK", summary: "Gone issue", issueType: "Bug", kind: "bug", status: "In Progress", reporter: "Rina", assignee: "Ana", owner: null,
      parentKey: null, parentSummary: null, severity: null, service: null, labels: [], description: "Steps: open cart", descriptionState: "synced", descriptionLength: 15,
      linkedIssues: [], hasTestExecution: false, createdDate: "2026-02-01T00:00:00.000Z", endDate: null, createdYear: 2026,
      jiraDeletedAt: "2026-11-02T03:30:00.000Z", jiraVerifiedAt: "2026-11-02T03:30:00.000Z", jiraMissingSince: null, deletedBy: "Dewi Admin", missing: [], missing_description: [], ...over,
    }) as TrackerTableRow;
  const render = (rows: TrackerTableRow[], view: "deleted" | "all" | "potentially_deleted" = "deleted", canManageDeletions = false) =>
    renderToStaticMarkup(
      createElement(QaTrackerTable, {
        rows, total: rows.length, page: 1, pageSize: 25, loading: false, jiraBrowseBase: "https://x.atlassian.net/browse", view, descriptionSynced: false,
        sort: null, direction: null, onSortChange: () => {}, onPageChange: () => {}, onPageSizeChange: () => {}, canManageDeletions,
      })
    );

  it("shows key, summary, original status, assignee, detection time and the description for historical review", () => {
    const out = render([deleted()]);
    for (const text of ["Original Status", "Assignee", "Deleted In Jira (Detected)", "Last Verified", "CHK-9", "Gone issue", "In Progress", "Ana", "02 Nov 2026", "Steps: open cart"]) {
      expect(out).toContain(text);
    }
  });

  it("does not link a deleted key to Jira (it no longer exists there)", () => {
    const out = render([deleted()]);
    expect(out).not.toContain("https://x.atlassian.net/browse/CHK-9");
    expect(render([deleted()], "all")).toContain("https://x.atlassian.net/browse/CHK-9");
  });

  it("explains an empty Deleted Issues tab", () => {
    expect(render([])).toContain("No deleted issues");
  });
});

describe("Potentially Deleted and Deleted Issues: administrator actions", () => {
  const row = (over: Partial<TrackerTableRow> = {}): TrackerTableRow =>
    ({
      key: "CHK-9", project: "CHK", summary: "Gone issue", issueType: "Bug", kind: "bug", status: "To Do", reporter: "Rina", assignee: "Ana", owner: null, parentKey: null, parentSummary: null,
      severity: null, service: null, labels: [], description: null, descriptionState: "empty", descriptionLength: 0, linkedIssues: [], hasTestExecution: false,
      createdDate: "2026-02-01T00:00:00.000Z", endDate: null, createdYear: 2026, jiraDeletedAt: null, jiraVerifiedAt: "2026-11-09T16:42:14.000Z",
      jiraMissingSince: "2026-11-09T16:42:14.000Z", deletedBy: null, missing: [], missing_description: [], ...over,
    }) as TrackerTableRow;
  const out = (rows: TrackerTableRow[], view: "deleted" | "potentially_deleted", admin: boolean) =>
    renderToStaticMarkup(
      createElement(QaTrackerTable, {
        rows, total: rows.length, page: 1, pageSize: 25, loading: false, jiraBrowseBase: "https://x.atlassian.net/browse", view, descriptionSynced: false,
        sort: null, direction: null, onSortChange: () => {}, onPageChange: () => {}, onPageSizeChange: () => {}, canManageDeletions: admin,
      })
    );

  it("candidates: an administrator gets a Mark as Deleted button per row; a key is plain text; first-missing time is shown", () => {
    const html = out([row(), row({ key: "CHK-10" })], "potentially_deleted", true);
    expect(html.match(/Mark as Deleted/g)).toHaveLength(2);
    expect(html).toContain("First Missing In Jira");
    expect(html).toContain("09 Nov 2026");
    expect(html).not.toContain("https://x.atlassian.net/browse/CHK-9");
    expect(html).not.toContain("Yes, mark as deleted"); // the confirmation is not shown until asked: no one-click delete
  });

  it("candidates: without the capability there is no button at all", () => {
    const html = out([row()], "potentially_deleted", false);
    expect(html).not.toContain("Mark as Deleted");
    expect(html).toContain("Administrators only");
  });

  it("deleted: shows who marked it, and a Restore button for administrators only", () => {
    const deleted = row({ jiraDeletedAt: "2026-11-10T03:00:00.000Z", jiraMissingSince: null, deletedBy: "Dewi Admin" });
    const admin = out([deleted], "deleted", true);
    expect(admin).toContain("Marked By");
    expect(admin).toContain("Dewi Admin");
    expect(admin).toContain("Restore");
    const other = out([deleted], "deleted", false);
    expect(other).toContain("Dewi Admin"); // everyone can see who and when…
    expect(other).not.toContain(">Restore<"); // …only administrators can act
    expect(other).not.toContain("Action");
  });

  it("deleted by the job's optional automatic confirmation reads 'System'", () => {
    expect(out([row({ jiraDeletedAt: "2026-11-10T03:00:00.000Z", deletedBy: "System" })], "deleted", false)).toContain("System");
  });

  it("DeletionAction starts idle with just the button", () => {
    const html = renderToStaticMarkup(createElement(DeletionAction, { issueKey: "CHK-9", action: "mark_deleted" }));
    expect(html).toContain("Mark as Deleted");
    expect(html).not.toContain("alertdialog");
  });
});

describe("TrackerTabs", () => {
  const counts = { missing_fields: 1, all: 2, potentially_deleted: 5, deleted: 3, no_linked_test: 4 };
  const tabs = (admin: boolean) => renderToStaticMarkup(createElement(TrackerTabs, { active: "all", counts, onChange: () => {}, canManageDeletions: admin }));

  it("Potentially Deleted exists only for administrators; Deleted Issues is for everyone", () => {
    expect(tabs(true)).toContain("Potentially Deleted");
    expect(tabs(false)).not.toContain("Potentially Deleted");
    expect(tabs(false)).toContain("Deleted Issues");
  });

  it("orders the tabs Incomplete Fields | All Issues | Potentially Deleted | Deleted Issues | No Test Execution Link", () => {
    const html = tabs(true);
    const order = ["Incomplete Fields", "All Issues", "Potentially Deleted", "Deleted Issues", "No Test Execution Link"].map((t) => html.indexOf(t));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(order.every((i) => i >= 0)).toBe(true);
  });
});

describe("Edit and Delete: administrators only, on every tab", () => {
  const base = (over: Partial<TrackerTableRow> = {}): TrackerTableRow =>
    ({
      key: "CHK-1", project: "CHK", summary: "S", issueType: "Bug", kind: "bug", status: "Open", reporter: "Rina", assignee: "Ana", owner: "Ana", parentKey: "CHK-100", parentSummary: "E",
      severity: "Major", service: "Pay", labels: [], description: null, descriptionState: "empty", descriptionLength: 0, linkedIssues: [], hasTestExecution: false,
      createdDate: "2026-03-01T00:00:00.000Z", endDate: null, createdYear: 2026, jiraDeletedAt: null, jiraVerifiedAt: null, jiraMissingSince: null, deletedBy: null, missing: [], missing_description: [], ...over,
    }) as TrackerTableRow;
  const html = (view: "missing_fields" | "all" | "no_linked_test" | "potentially_deleted" | "deleted", canEditRows: boolean, canManageDeletions = canEditRows) =>
    renderToStaticMarkup(
      createElement(QaTrackerTable, {
        rows: [base(), base({ key: "CHK-2" })], total: 2, page: 1, pageSize: 25, loading: false, jiraBrowseBase: "https://x.atlassian.net/browse", view, descriptionSynced: false,
        sort: null, direction: null, onSortChange: () => {}, onPageChange: () => {}, onPageSizeChange: () => {}, canEditRows, canManageDeletions,
      })
    );

  for (const view of ["missing_fields", "all", "no_linked_test"] as const) {
    it(`${view}: an administrator gets Edit and Delete on every row; nobody else gets either`, () => {
      const admin = html(view, true);
      expect(admin.match(/>Edit</g)).toHaveLength(2);
      expect(admin.match(/>Delete</g)).toHaveLength(2);
      expect(admin).toContain("Actions");
      const other = html(view, false);
      expect(other).not.toContain(">Edit<");
      expect(other).not.toContain(">Delete<");
      expect(other).not.toContain("Actions");
    });
  }

  it("potentially deleted: Edit sits next to Mark as Deleted; deleted: Edit next to Restore", () => {
    const cand = html("potentially_deleted", true);
    expect(cand.match(/>Edit</g)).toHaveLength(2);
    expect(cand.match(/Mark as Deleted/g)).toHaveLength(2);
    const del = html("deleted", true);
    expect(del.match(/>Edit</g)).toHaveLength(2);
    expect(del.match(/>Restore</g)).toHaveLength(2);
    expect(html("deleted", false)).not.toContain(">Edit<");
  });

  it("the editor and the delete confirmation are closed until asked", () => {
    const admin = html("all", true);
    expect(admin).not.toContain('role="dialog"');
    expect(admin).not.toContain("Yes, delete");
  });
});
