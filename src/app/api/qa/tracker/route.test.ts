import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testUser } from "@/lib/performance/test-fixtures";
import type { TrackerRow } from "@/lib/performance/qaTracker";

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/auth")>()), getCurrentUser: () => currentUser() }));
vi.mock("@/lib/performance/config", () => ({ getPerfConfig: async () => testCfg({ bugIssueTypeNames: ["Bug"], defectIssueTypeNames: ["Defect"], cacheMinutesTeam: 0 }) }));
vi.mock("@/lib/settings", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/settings")>()), getSetting: async () => null }));

const loadTrackerRows = vi.fn();
vi.mock("@/lib/performance/qaTrackerData", () => ({
  loadTrackerRows: (...a: unknown[]) => loadTrackerRows(...a),
  earliestTrackerYear: async () => 2025,
}));

const { GET } = await import("./route");

const row = (key: string, over: Partial<TrackerRow> = {}): TrackerRow => ({
  key, project: key.split("-")[0], summary: `S ${key}`, issueType: "Bug", kind: "bug", status: "Open", reporter: "Rina", assignee: null, jiraDeletedAt: null, jiraMovedToKey: null, jiraVerifiedAt: null, jiraMissingSince: null, deletedBy: null,
  owner: "Ana", parentKey: "P-1", parentSummary: "E", severity: "Major", service: "Pay", labels: ["ac-related"], description: null, descriptionState: "not_synced", descriptionLength: 0,
  linkedIssues: [], hasTestExecution: true, createdDate: "2026-03-01T00:00:00.000Z", endDate: null, createdYear: 2026, ...over,
});
const ACTIVE = [row("A-1"), row("A-2"), row("A-3")];
const CANDIDATES = ["C-1", "C-2"].map((k, i) => row(k, { jiraMissingSince: `2026-11-0${i + 1}T03:00:00.000Z`, assignee: "Ana" }));
const DELETED = ["D-1", "D-2", "D-3"].map((k, i) => row(k, { assignee: "Zed", jiraDeletedAt: `2026-11-0${i + 1}T03:00:00.000Z`, status: "In Progress" }));

const call = async (qs: string) => (await GET(new NextRequest(`http://localhost/api/qa/tracker?${qs}`))).json();

beforeEach(() => {
  currentUser.mockReset().mockResolvedValue(testUser({ role: "admin" }));
  loadTrackerRows.mockReset().mockImplementation(async (_y: unknown, _b: unknown, _d: unknown, scope: string) => (scope === "deleted" ? DELETED : scope === "candidates" ? CANDIDATES : ACTIVE));
});

describe("GET /api/qa/tracker", () => {
  it("the default and All Issues views list active issues only; deleted ones never appear", async () => {
    for (const qs of ["year=2026", "year=2026&tab=all"]) {
      const body = await call(qs);
      const keys = body.rows.map((r: TrackerRow) => r.key);
      expect(keys.every((k: string) => k.startsWith("A-"))).toBe(true);
      expect(body.tab_counts.deleted).toBe(3); // shown on the tab…
      expect(body.tab_counts.all).toBe(3); // …but not in All Issues
      expect(body.filter_options.projects).toEqual(["A"]);
    }
  });

  it("the Deleted Issues tab lists the deleted set, newest detection first, with the real count", async () => {
    const body = await call("year=2026&tab=deleted");
    expect(body.rows.map((r: TrackerRow) => r.key)).toEqual(["D-3", "D-2", "D-1"]);
    expect(body.total).toBe(3);
    expect(body.rows[0]).toMatchObject({ assignee: "Zed", status: "In Progress", jiraDeletedAt: "2026-11-03T03:00:00.000Z" });
    expect(body.tab_counts).toMatchObject({ deleted: 3, all: 3 });
    expect(body.filter_options.projects).toEqual(["D"]);
    expect(body.project_counts).toEqual([{ project: "D", count: 3 }]);
  });

  it("an explicit sort overrides the default order; pagination counts are exact", async () => {
    const asc = await call("year=2026&tab=deleted&sort=deleted_at&direction=asc");
    expect(asc.rows.map((r: TrackerRow) => r.key)).toEqual(["D-1", "D-2", "D-3"]);
    const page2 = await call("year=2026&tab=deleted&page=2&page_size=2");
    expect(page2.rows).toHaveLength(1);
    expect(page2.total).toBe(3);
  });

  it("asks the data layer for each set, in the requested year, and filters apply to the deleted tab too", async () => {
    const body = await call("year=2025&tab=deleted&q=d-2");
    expect(loadTrackerRows.mock.calls.map((c) => [c[0], c[3]])).toEqual([[2025, "active"], [2025, "deleted"], [2025, "candidates"]]); // admin: all three sets
    expect(body.rows.map((r: TrackerRow) => r.key)).toEqual(["D-2"]);
    expect(body.tab_counts.deleted).toBe(1); // counts follow the same filters
  });

  it("keeps every pre-existing response field (additive change only)", async () => {
    const body = await call("year=2026");
    for (const k of ["success", "rows", "total", "page", "page_size", "tab_counts", "project_counts", "filter_options", "excluded_fields", "description_synced", "jira_browse_base", "meta"]) {
      expect(body).toHaveProperty(k);
    }
    expect(Object.keys(body.tab_counts).sort()).toEqual(["all", "deleted", "missing_fields", "no_linked_test", "potentially_deleted"]);
  });
});

describe("Potentially Deleted tab (administrators only, enforced server-side)", () => {
  it("an administrator sees the candidates, longest-missing first, with the count and the capability flag", async () => {
    const body = await call("year=2026&tab=potentially_deleted");
    expect(body.rows.map((r: TrackerRow) => r.key)).toEqual(["C-1", "C-2"]);
    expect(body.tab_counts).toMatchObject({ potentially_deleted: 2, deleted: 3, all: 3 });
    expect(body.can_manage_deletions).toBe(true);
    expect(body.filter_options.projects).toEqual(["C"]);
  });

  it("candidates stay in the ACTIVE views (they are not deleted until an administrator decides)", async () => {
    const body = await call("year=2026&tab=all");
    expect(body.rows.every((r: TrackerRow) => r.key.startsWith("A-"))).toBe(true);
    expect(body.tab_counts.all).toBe(3);
  });

  for (const role of ["manager", "supervisor", "user", "intern-custom-role"]) {
    it(`${role}: 403 on the tab, no candidate set loaded, count 0, no capability`, async () => {
      currentUser.mockResolvedValue(testUser({ role, extraPermissions: JSON.stringify(["access_performance"]) }));
      const res = await GET(new NextRequest("http://localhost/api/qa/tracker?year=2026&tab=potentially_deleted"));
      expect(res.status).toBe(403);
      expect(loadTrackerRows.mock.calls.some((c) => c[3] === "candidates")).toBe(false);

      const ok = await call("year=2026&tab=all");
      expect(ok.tab_counts.potentially_deleted).toBe(0);
      expect(ok.can_manage_deletions).toBe(false);
      expect(loadTrackerRows.mock.calls.some((c) => c[3] === "candidates")).toBe(false); // never even queried
    });
  }

  it("only administrators are told they can edit rows", async () => {
    expect((await call("year=2026&tab=all")).can_edit_rows).toBe(true);
    currentUser.mockResolvedValue(testUser({ role: "manager", extraPermissions: JSON.stringify(["access_performance"]) }));
    expect((await call("year=2026&tab=all")).can_edit_rows).toBe(false);
  });

  it("the Deleted Issues tab shows who marked each issue", async () => {
    loadTrackerRows.mockImplementation(async (_y: unknown, _b: unknown, _d: unknown, scope: string) => (scope === "deleted" ? DELETED.map((r) => ({ ...r, deletedBy: "Dewi Admin" })) : ACTIVE));
    const body = await call("year=2026&tab=deleted");
    expect(body.rows[0].deletedBy).toBe("Dewi Admin");
  });
});
