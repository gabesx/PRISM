import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

vi.mock("@/lib/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings")>()),
  getCacheVersion: async () => 1,
  getAllSettings: async () => ({}),
}));

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));

const loadIssuesCached = vi.fn();
const loadEpicDateFieldsByKeys = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...args: unknown[]) => loadIssuesCached(...args),
  loadEpicDateFieldsByKeys: (...args: unknown[]) => loadEpicDateFieldsByKeys(...args),
}));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");

const ALICE = testJiraUser({ id: 1, name: "Alice", squad: "Checkout" });

function actor(): ActorContext {
  return {
    cfg: testCfg({ cacheMinutesTeam: 0, jiraUrl: "https://jira.example.com" }),
    jiraUsers: [ALICE],
    roster: testRoster({ 1: "QA" }),
    visibleIds: null,
  };
}

const call = (qs = "start_date=2026-07-01&end_date=2026-07-31") =>
  GET(new NextRequest(`http://localhost/api/qa/rituals?${qs}`));

beforeEach(() => {
  loadIssuesCached.mockReset();
  loadEpicDateFieldsByKeys.mockReset();
  loadEpicDateFieldsByKeys.mockResolvedValue(new Map());
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = actor();
  loadIssuesCached.mockResolvedValue({
    value: {
      issues: [
        testIssue({
          issueKey: "AF-1",
          summary: "Test data preparation",
          createdDate: "2026-07-02",
          resolutionDate: "2026-07-03",
          parentKey: "E-1",
          parentSummary: "Cart",
          parentType: "Epic",
        }),
      ],
      mode: "jira_table_history",
      latestCreatedDate: "2026-07-07",
    },
    refreshed: false,
    version: 1,
  });
});

describe("GET /api/qa/rituals", () => {
  it("returns 403 when the user lacks access_performance", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    const res = await call();
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ success: false, message: "Forbidden." });
  });

  it("allows a user role with access_performance", async () => {
    currentUser.mockResolvedValue(
      testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) })
    );
    const res = await call();
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ success: true });
  });

  it("returns epics for an admin", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.period).toEqual({ start_date: "2026-07-01", end_date: "2026-07-31" });
    expect(body.jira_browse_base).toBe("https://jira.example.com");
    expect(Array.isArray(body.epics)).toBe(true);
    expect(body.epics[0].key).toBe("E-1");
    expect(body.epics[0].projectKey).toBe("AF");
    expect(body.projects).toEqual(["AF"]);
    expect(body.epics[0].ritual[0].issueKey).toBe("AF-1");
    expect(body.epics[0].mix).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "ritual", ticket_count: 1 }),
        expect.objectContaining({ id: "development", ticket_count: 0 }),
      ])
    );
    expect(body.epics[0].other).toEqual([]);
    expect(loadIssuesCached).toHaveBeenCalledWith(expect.anything(), "2026-07-01", "2026-07-31", false);
  });

  it("omits the server-only ticket fields from the response but keeps `done` (the done-only filter needs it)", async () => {
    const body = await (await call()).json();
    const all = body.epics.flatMap((e: { ritual: object[]; quality: object[]; other: object[] }) => [...e.ritual, ...e.quality, ...e.other]);
    expect(all.length).toBeGreaterThan(0);
    for (const t of all) {
      for (const f of ["calendar_seconds", "calendar_label", "in_progress_label"]) expect(t).not.toHaveProperty(f);
      expect(typeof t.done).toBe("boolean");
      expect(t).toHaveProperty("in_progress_seconds"); // the page displays this one
    }
  });

  it("includes development leftover tickets on the epic", async () => {
    actorContext = {
      ...actor(),
      jiraUsers: [testJiraUser({ id: 2, name: "Bimo", role: null })],
      roster: testRoster({ 2: "BE" }),
    };
    loadIssuesCached.mockResolvedValue({
      value: {
        issues: [
          testIssue({
            issueKey: "FIN-910",
            summary: "[BE] wiring",
            typeName: "Task",
            assigneeId: 2,
            assigneeName: "Bimo",
            createdDate: "2026-07-02",
            resolutionDate: "2026-07-03",
            parentKey: "E-1",
            parentSummary: "Cart",
            parentType: "Epic",
          }),
        ],
        mode: "jira_table_history",
        latestCreatedDate: "2026-07-07",
      },
      refreshed: false,
      version: 1,
    });
    const res = await call();
    const body = await res.json();
    expect(body.epics[0].other[0]).toMatchObject({ issueKey: "FIN-910", mix: "development" });
  });

  it("loads issues with a null end when end_date is blank", async () => {
    const res = await call("start_date=2026-07-01");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.period.start_date).toBe("2026-07-01");
    expect(body.period.end_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(loadIssuesCached).toHaveBeenCalledWith(expect.anything(), "2026-07-01", null, false);
  });

  it("returns squad filter options and echoes the applied lock", async () => {
    actorContext = {
      ...actor(),
      jiraUsers: [
        testJiraUser({ id: 1, name: "Alice", squad: "Checkout" }),
        testJiraUser({ id: 2, name: "Bimo", squad: "Payments" }),
        testJiraUser({ id: 3, name: "Cika", squad: null }),
      ],
    };
    const res = await call("start_date=2026-07-01&end_date=2026-07-31&squad=Checkout");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.lock).toEqual({ squad: "Checkout", project: null });
    expect(body.filter_options.squads).toEqual(["Checkout", "Payments", "Unassigned"]);
  });

  it("locks epics to the requested squad", async () => {
    actorContext = {
      ...actor(),
      jiraUsers: [
        testJiraUser({ id: 1, name: "Alice", squad: "Checkout" }),
        testJiraUser({ id: 2, name: "Bimo", squad: "Payments" }),
      ],
    };
    loadIssuesCached.mockResolvedValue({
      value: {
        issues: [
          testIssue({
            issueKey: "AF-1",
            summary: "Test data preparation",
            assigneeId: 1,
            createdDate: "2026-07-02",
            resolutionDate: "2026-07-03",
            parentKey: "E-1",
            parentSummary: "Cart",
            parentType: "Epic",
          }),
          testIssue({
            issueKey: "AF-2",
            summary: "Test data preparation",
            assigneeId: 2,
            createdDate: "2026-07-02",
            resolutionDate: "2026-07-03",
            parentKey: "E-2",
            parentSummary: "Pay",
            parentType: "Epic",
          }),
        ],
        mode: "jira_table_history",
        latestCreatedDate: "2026-07-07",
      },
      refreshed: false,
      version: 1,
    });
    const res = await call("start_date=2026-07-01&end_date=2026-07-31&squad=Payments");
    const body = await res.json();
    expect(body.epics.map((e: { key: string }) => e.key)).toEqual(["E-2"]);
  });
});
