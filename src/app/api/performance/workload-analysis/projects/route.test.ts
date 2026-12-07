import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";
import { createPrismaMock } from "@/test/harness";
import { NO_TRIBE } from "@/lib/performance/workloadTribes";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2027, 0, 15));

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => undefined, setSetting: async () => undefined }));
let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
vi.mock("@/lib/performance/inProgressHistory", () => ({ withHistoryInProgress: async (issues: unknown[]) => issues }));
const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...a: unknown[]) => loadIssuesCached(...a),
}));
const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");
const call = (qs = "year=2026") => GET(new NextRequest(`http://localhost/api/performance/workload-analysis/projects?${qs}`));

const ALICE = testJiraUser({ id: 1, name: "Alice", tribe: "Commerce", squad: "Checkout" });
const BOB = testJiraUser({ id: 2, name: "Bob", tribe: "Commerce", squad: "Search" });
const CARA = testJiraUser({ id: 3, name: "Cara", tribe: "Logistics", squad: "Fleet" });
const DANI = testJiraUser({ id: 4, name: "Dani" }); // no tribe
const ELI = testJiraUser({ id: 5, name: "Eli" }); // no tribe

beforeEach(() => {
  db.reset();
  db.on("$transaction", (ops: Promise<unknown>[]) => Promise.all(ops));
  db.on("workloadPersonMerge.findMany", []);
  db.on("workloadAnalysisProfile.findMany", [
    { jiraUserId: 1, departemen: "", jabatan: "", level: "", remark: "", creator: "", verifier: "", approver: "", useCalendar: false, firstJoin: null, resignDate: null, acks: {} },
  ]);
  db.on("workloadAnalysisRow.findMany", []);
  db.on("workloadAnalysisProjectHour.findMany", []);
  db.on("personLeaveDay.findMany", []);
  loadIssuesCached.mockReset();
  loadIssuesCached.mockResolvedValue({
    value: {
      issues: [
        testIssue({ assigneeId: 1, issueKey: "AF-1", parentKey: "E-1", parentSummary: "Epic", storyPoint: 10, statusName: "In Progress" }),
        testIssue({ assigneeId: 2, issueKey: "AF-2", parentKey: "E-1", parentSummary: "Epic", storyPoint: 20, statusName: "Done" }),
        testIssue({ assigneeId: 3, issueKey: "AF-3", parentKey: "E-2", parentSummary: "Other", storyPoint: 30, statusName: "In Progress" }),
        testIssue({ assigneeId: 4, issueKey: "AF-4", parentKey: "E-3", parentSummary: "Untribed", storyPoint: 40, statusName: "In Progress" }),
        testIssue({ assigneeId: 5, issueKey: "AF-5", parentKey: "E-3", parentSummary: "Untribed", storyPoint: 50, statusName: "To Do" }),
      ],
      mode: "jira_table_history",
      latestCreatedDate: "2026-07-01",
    },
    refreshed: false,
    version: 1,
  });
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "manager" }));
  actorContext = { cfg: testCfg(), jiraUsers: [ALICE, BOB, CARA, DANI, ELI], roster: {} as ActorContext["roster"], visibleIds: null };
});

describe("GET /api/performance/workload-analysis/projects", () => {
  it("lists every tribe with its member count, and how many people have no tribe", async () => {
    const body = await (await call()).json();
    expect(body.tribes).toEqual([
      { name: "Commerce", squads: ["Checkout", "Search"], members: 2 },
      { name: "Logistics", squads: ["Fleet"], members: 1 },
    ]);
    expect(body.coverage).toMatchObject({ visiblePeople: 5, withTribe: 3, withoutTribe: 2, restricted: false, selectedPeople: 5 });
    expect(body.coverage.selectedWithoutProfile).toBe(4); // only Alice has a stored profile
    expect(body.coverage.selectedWithoutIssues).toBe(0); // everyone here has an issue
  });

  it("No tribe returns exactly the people without one, and a named tribe never includes them", async () => {
    const none = await (await call(`year=2026&tribe=${NO_TRIBE}`)).json();
    expect(none.members.map((m: { name: string }) => m.name)).toEqual(["Dani", "Eli"]);
    expect(none.projectRows.map((r: { summary: string }) => r.summary)).toEqual(["Untribed"]);
    expect(none.coverage.selectedPeople).toBe(2);
    const commerce = await (await call("year=2026&tribe=Commerce")).json();
    expect(commerce.members.map((m: { name: string }) => m.name)).toEqual(["Alice", "Bob"]);
  });

  it("All tribes = the tribes + No tribe: hours and In Progress counts add up", async () => {
    const all = await (await call()).json();
    const parts = await Promise.all([call("year=2026&tribe=Commerce"), call("year=2026&tribe=Logistics"), call(`year=2026&tribe=${NO_TRIBE}`)].map(async (p) => (await p).json()));
    expect(parts.reduce((n, p) => n + p.projectHours, 0)).toBeCloseTo(all.projectHours, 2);
    expect(parts.reduce((n, p) => n + p.inProgressCount.now, 0)).toBe(all.inProgressCount.now);
    expect(parts.reduce((n, p) => n + p.inProgressCount.issues, 0)).toBe(all.inProgressCount.issues);
    expect(all.inProgressCount).toMatchObject({ now: 3, issues: 5 }); // AF-1, AF-3, AF-4 are in an In Progress status
  });

  it("a restricted viewer is told so, and nothing beyond their scope is counted or named", async () => {
    actorContext = { ...actorContext, visibleIds: [1, 4] };
    const body = await (await call()).json();
    expect(body.coverage).toMatchObject({ visiblePeople: 2, withTribe: 1, withoutTribe: 1, restricted: true });
    expect(body.tribes).toEqual([{ name: "Commerce", squads: ["Checkout"], members: 1 }]); // Bob and Cara are not exposed
    expect(JSON.stringify(body)).not.toMatch(/Bob|Cara|Eli|Logistics/);
  });

  it("In progress now follows the In Progress hours rule: later workflow stages are not counted", async () => {
    loadIssuesCached.mockResolvedValue({
      value: {
        issues: [
          testIssue({ assigneeId: 1, issueKey: "AF-1", parentSummary: "Epic", storyPoint: 1, statusName: "In Progress" }),
          testIssue({ assigneeId: 1, issueKey: "AF-6", parentSummary: "Epic", storyPoint: 1, statusName: "Code review" }),
          testIssue({ assigneeId: 1, issueKey: "AF-7", parentSummary: "Epic", storyPoint: 1, statusName: "Waiting for deployment" }),
        ],
        mode: "jira_table_history",
        latestCreatedDate: "2026-07-01",
      },
      refreshed: false,
      version: 1,
    });
    const body = await (await call("year=2026&tribe=Commerce")).json();
    expect(body.inProgressCount).toMatchObject({ now: 1, issues: 3 });
  });

  describe("engineer filter (`engineer`) and the trend inputs", () => {
    const names = (b: { members: { name: string }[] }) => b.members.map((m) => m.name);
    it("narrows the whole form to the chosen engineers, and still offers the whole selection as the roster", async () => {
      const body = await (await call("year=2026&tribe=Commerce&engineer=2")).json();
      expect(names(body)).toEqual(["Bob"]);
      expect(body.projectRows.map((r: { summary: string }) => r.summary)).toEqual(["Epic"]);
      expect(body.projectRows[0].issues.map((i: { key: string }) => i.key)).toEqual(["AF-2"]);
      expect(body.coverage.selectedPeople).toBe(1);
      expect(body.roster.map((p: { name: string }) => p.name)).toEqual(["Alice", "Bob"]); // the choices stay, whoever is picked
      expect(body.summary.manPower.expected).toBe(1); // the summary is Bob's alone
    });
    it("several engineers: the form is theirs added up, equal to the form of exactly those people", async () => {
      const both = await (await call("year=2026&engineer=1,3")).json();
      expect(names(both)).toEqual(["Alice", "Cara"]);
      expect(both.inProgressCount.issues).toBe(2);
      expect(both.projectHours).toBeCloseTo((await (await call("year=2026&engineer=1")).json()).projectHours + (await (await call("year=2026&engineer=3")).json()).projectHours, 2);
    });
    it("combines with tribe and squad: a person outside the selection is ignored, not added", async () => {
      const body = await (await call("year=2026&tribe=Commerce&squad=Checkout&engineer=1,2,3")).json();
      expect(names(body)).toEqual(["Alice"]);
    });
    it("ignores garbage ids and an empty value (everyone, as before)", async () => {
      expect(names(await (await call("year=2026&tribe=Commerce&engineer=abc,-1,0,1.5")).json())).toEqual(["Alice", "Bob"]);
      expect(names(await (await call("year=2026&tribe=Commerce&engineer=")).json())).toEqual(["Alice", "Bob"]);
    });
    it("cannot reach people outside the viewer's scope", async () => {
      actorContext = { ...actorContext, visibleIds: [1, 4] };
      const body = await (await call("year=2026&engineer=2,3,5")).json();
      expect(body.members).toEqual([]);
      expect(JSON.stringify(body)).not.toMatch(/Bob|Cara|Eli|Logistics/);
      const ok = await (await call("year=2026&engineer=1,2")).json();
      expect(names(ok)).toEqual(["Alice"]);
      expect(JSON.stringify(ok.roster)).not.toMatch(/Bob|Cara|Eli/);
    });
    it.each([["admin", true], ["manager", true], ["supervisor", false]])("trend inputs are for admins and managers only: role %s gets canViewTrend=%s", async (role, allowed) => {
      currentUser.mockResolvedValue(testUser({ role }));
      db.on("workloadAnalysisProfile.findMany", [
        { jiraUserId: 1, departemen: "", jabatan: "", level: "", remark: "", creator: "", verifier: "", approver: "", useCalendar: false, firstJoin: new Date("2026-02-02T00:00:00Z"), resignDate: null, acks: {} },
      ]);
      db.on("personLeaveDay.findMany", [{ jiraUserId: 1, onDate: new Date("2026-03-04T00:00:00Z"), reason: "annual" }]); // a Wednesday
      const alice = (await (await call("year=2026&tribe=Commerce")).json()).members.find((m: { id: number }) => m.id === 1);
      expect(alice.firstJoin).toBe(allowed ? "2026-02-02" : "");
      expect(alice.leaveDates).toEqual(allowed ? ["2026-03-04"] : []);
      expect((await (await call("year=2026&tribe=Commerce")).json()).canViewTrend).toBe(allowed);
    });
    it("gives each member and each issue what the monthly trend needs", async () => {
      const body = await (await call("year=2026&tribe=Commerce")).json();
      expect(body.members[0]).toMatchObject({ id: 1, name: "Alice", tribe: "Commerce", squad: "Checkout", firstJoin: "", leaveDates: [] });
      expect(body.members[0].resignDate).toBe("");
      expect(body.projectRows[0].issues.map((i: { assigneeId: number }) => i.assigneeId).sort()).toEqual([1, 2]);
    });
  });

  it("hands the page the holidays the working-hours choice can skip", async () => {
    const body = await (await call()).json();
    expect(Array.isArray(body.holidays)).toBe(true);
    expect(Array.isArray(body.cutiBersama)).toBe(true);
  });

  it("keeps refusing a user without performance access", async () => {
    currentUser.mockResolvedValue(null);
    expect((await call()).status).toBe(403);
  });
});
