import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => undefined, setSetting: async () => undefined }));

let actorContext: ActorContext;
// In Progress hours come from the stored status history; these tests have no database for it.
vi.mock("@/lib/performance/inProgressHistory", () => ({ withHistoryInProgress: async (issues: unknown[]) => issues }));
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));

const loadPersonIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadPersonIssuesCached: (...args: unknown[]) => loadPersonIssuesCached(...args),
}));

const isSelfJiraUser = vi.fn();
const selfJiraUserIds = vi.fn();
vi.mock("@/lib/performance/visibility", () => ({
  isSelfJiraUser: (...args: unknown[]) => isSelfJiraUser(...args),
  selfJiraUserIds: (...args: unknown[]) => selfJiraUserIds(...args),
}));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");

const ALICE = testJiraUser({ id: 1, name: "Alice", role: "Backend Engineer" });
const BOB = testJiraUser({ id: 2, name: "Bob" });
const call = (qs = "") => GET(new NextRequest(`http://localhost/api/performance/workload-analysis?${qs}`));

beforeEach(() => {
  db.reset();
  db.on("workloadPersonMerge.findMany", []);
  db.on("workloadAnalysisProfile.findUnique", { departemen: "PTDD", level: "4B" });
  db.on("workloadAnalysisProjectHour.findMany", []);
  db.on("workloadAnalysisRow.findMany", []);
  db.on("personCalendar.findUnique", null);
  db.on("personLeaveDay.findMany", []);
  db.on("workloadAnalysisProfile.findMany", []);
  db.on("$transaction", (ops: Promise<unknown>[]) => Promise.all(ops));
  loadPersonIssuesCached.mockReset();
  isSelfJiraUser.mockReset();
  selfJiraUserIds.mockReset();
  selfJiraUserIds.mockResolvedValue([]);
  isSelfJiraUser.mockResolvedValue(false);
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = {
    cfg: testCfg(),
    jiraUsers: [ALICE, BOB],
    roster: {} as ActorContext["roster"],
    visibleIds: null,
  };
  loadPersonIssuesCached.mockResolvedValue({
    value: {
      issues: [
        testIssue({ assigneeId: 1, parentKey: "E-1", parentSummary: "Epic One", storyPoint: 3 }),
        testIssue({ assigneeId: 1, parentKey: "E-1", parentSummary: "Epic One", storyPoint: 5 }),
        testIssue({ assigneeId: 2, parentKey: "E-2", parentSummary: "Epic Two", storyPoint: 2 }),
      ],
      mode: "jira_table_history",
      latestCreatedDate: "2026-07-07",
    },
    refreshed: false,
    version: 1,
  });
});

describe("GET /api/performance/workload-analysis — open to every user with performance access", () => {
  const plainUser = () => testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) });

  it("lets a plain user (no admin/manager/supervisor role) open it, and lists only the people in their scope", async () => {
    currentUser.mockResolvedValue(plainUser());
    actorContext.visibleIds = [1];
    const body = await (await call("year=2026")).json();
    expect(body.success).toBe(true);
    expect(body.people).toEqual([{ id: 1, name: "Alice" }]);
  });

  it("still 404s a person outside a plain user's scope", async () => {
    currentUser.mockResolvedValue(plainUser());
    actorContext.visibleIds = [1];
    expect((await call("year=2026&person=2")).status).toBe(404);
    expect((await call("year=2026&person=1")).status).toBe(200);
  });

  it("a plain user can always open themselves, even outside their scope", async () => {
    currentUser.mockResolvedValue(plainUser());
    actorContext.visibleIds = [];
    isSelfJiraUser.mockResolvedValue(true);
    expect((await call("year=2026&person=2")).status).toBe(200);
  });
});

describe("GET /api/performance/workload-analysis", () => {
  it("403s without engineering access", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    expect((await call()).status).toBe(403);
  });

  it.each([["admin", true], ["manager", true], ["supervisor", false]])("Capacity and effort is for admins and managers only: role %s gets canViewCapacityEffort=%s", async (role, allowed) => {
    currentUser.mockResolvedValue(testUser({ role }));
    const body = await (await call("year=2026")).json();
    expect(body.canViewCapacityEffort).toBe(allowed);
  });

  it("lists visible people without loading issues when no person is chosen", async () => {
    const body = await (await call("year=2026")).json();
    expect(body.people).toEqual([{ id: 1, name: "Alice" }, { id: 2, name: "Bob" }]);
    expect(body.project).toBeNull();
    expect(loadPersonIssuesCached).not.toHaveBeenCalled();
  });

  it("returns the person's saved form fields and the template", async () => {
    const body = await (await call("year=2026&person=1")).json();
    expect(body.profile).toMatchObject({ departemen: "PTDD", level: "4B", jabatan: "" });
    expect(body.template.workHoursPerMonth).toBe(176);
    expect(body.template.sections.map((s: { id: string }) => s.id)).toContain("project");
  });

  it("defaults Departemen to the person's role when none is saved", async () => {
    db.on("workloadAnalysisProfile.findUnique", { level: "4B" });
    const body = await (await call("year=2026&person=1")).json();
    expect(body.profile).toMatchObject({ departemen: "Backend Engineer", level: "4B" });
    db.on("workloadAnalysisProfile.findUnique", null); // never saved at all
    const fresh = await (await call("year=2026&person=1")).json();
    expect(fresh.profile).toMatchObject({ departemen: "Backend Engineer", level: "" });
  });

  it("lists only people employed in the year, unless asked for everyone", async () => {
    // Bob resigned in mid 2025: listed for 2025, gone from 2026; Alice has no dates saved, so is always listed.
    db.on("workloadAnalysisProfile.findMany", [{ jiraUserId: 2, firstJoin: null, resignDate: new Date("2025-06-30T00:00:00Z") }]);
    const names = async (qs: string) => ((await (await call(qs)).json()).people as { name: string }[]).map((p) => p.name);
    expect(await names("year=2025")).toEqual(["Alice", "Bob"]);
    expect(await names("year=2026")).toEqual(["Alice"]);
    const all = await (await call("year=2026&include_not_employed=true")).json();
    expect(all.people.map((p: { name: string }) => p.name)).toEqual(["Alice", "Bob"]);
    expect((await (await call("year=2026")).json()).notEmployedHidden).toBe(1);
    // someone who joins later is not listed before they join
    db.on("workloadAnalysisProfile.findMany", [{ jiraUserId: 2, firstJoin: new Date("2026-03-01T00:00:00Z"), resignDate: null }]);
    expect(await names("year=2025")).toEqual(["Alice"]);
  });

  it("says who to open the form on: the viewer's own person if listed, else the first listed", async () => {
    expect((await (await call("year=2026")).json()).defaultPerson).toBe(1); // first listed: Alice
    selfJiraUserIds.mockResolvedValue([2]);
    expect((await (await call("year=2026")).json()).defaultPerson).toBe(2); // the viewer is Bob
    // their own person is not employed that year: falls back to the first listed
    db.on("workloadAnalysisProfile.findMany", [{ jiraUserId: 2, firstJoin: null, resignDate: new Date("2025-06-30T00:00:00Z") }]);
    expect((await (await call("year=2026")).json()).defaultPerson).toBe(1);
  });

  it("lists a merged person once, adds the other account's issues and leave to theirs, and opens an account on the person it is merged into", async () => {
    db.on("workloadPersonMerge.findMany", [{ aliasJiraUserId: 2, primaryJiraUserId: 1 }]); // Bob is Alice's other account
    loadPersonIssuesCached.mockImplementation(async (_cfg: unknown, person: { id: number }) => ({
      value: {
        issues:
          person.id === 1
            ? [testIssue({ issueKey: "AF-1", assigneeId: 1, parentSummary: "Epic A", storyPoint: 3 }), testIssue({ issueKey: "AF-9", assigneeId: 1, parentSummary: "Shared", storyPoint: 1 })]
            : [testIssue({ issueKey: "AF-2", assigneeId: 2, parentSummary: "Epic B", storyPoint: 5 }), testIssue({ issueKey: "AF-9", assigneeId: 1, parentSummary: "Shared", storyPoint: 1 })],
        mode: "x",
        latestCreatedDate: null,
      },
      refreshed: false,
      version: 1,
    }));
    db.on("personLeaveDay.findMany", [
      { jiraUserId: 1, onDate: new Date("2026-03-02T00:00:00Z"), reason: "annual" },
      { jiraUserId: 2, onDate: new Date("2026-03-03T00:00:00Z"), reason: "sick" },
      { jiraUserId: 2, onDate: new Date("2026-03-02T00:00:00Z"), reason: "annual" }, // the same day on both accounts: once
    ]);
    const body = await (await call("year=2026&person=1")).json();
    expect(body.people.map((p: { name: string }) => p.name)).toEqual(["Alice"]); // Bob is not listed on his own
    expect(body.mergedAliases).toEqual([{ id: 2, name: "Bob" }]);
    // both accounts' issues, the shared one once, all under the person
    expect(body.project.map((r: { key: string }) => r.key).sort()).toEqual(["Epic A", "Epic B", "Shared"]);
    expect(loadPersonIssuesCached).toHaveBeenCalledTimes(2);
    expect(body.leave.dates).toEqual(["2026-03-02", "2026-03-03"]);
    const lookup = db.calls.find((c) => c.key === "personLeaveDay.findMany")!.args[0] as { where: { jiraUserId: { in: number[] } } };
    expect(lookup.where.jiraUserId.in).toEqual([1, 2]);
    // Bob's id opens Alice's form
    const viaAlias = await (await call("year=2026&person=2")).json();
    expect(viaAlias.person).toBe(1);
    expect(viaAlias.profile).toBeTruthy();
  });

  it("returns the weekday leave days taken in the year, by reason, ignoring weekends", async () => {
    db.on("personLeaveDay.findMany", [
      { jiraUserId: 1, onDate: new Date("2026-03-02T00:00:00Z"), reason: "annual" }, // Monday
      { jiraUserId: 1, onDate: new Date("2026-03-03T00:00:00Z"), reason: "annual" },
      { jiraUserId: 1, onDate: new Date("2026-03-04T00:00:00Z"), reason: "sick" },
      { jiraUserId: 1, onDate: new Date("2026-03-07T00:00:00Z"), reason: "annual" }, // Saturday
    ]);
    const body = await (await call("year=2026&person=1")).json();
    expect(body.leave).toEqual({ days: 3, byReason: { annual: 2, sick: 1 }, dates: ["2026-03-02", "2026-03-03", "2026-03-04"] });
    const lookup = db.calls.find((c) => c.key === "personLeaveDay.findMany")!.args[0] as { where: { jiraUserId: { in: number[] } } };
    expect(lookup.where.jiraUserId.in).toEqual([1]);
  });

  it("returns no leave until a person is chosen", async () => {
    expect((await (await call("year=2026")).json()).leave).toBeNull();
  });

  it("keeps a saved Departemen over the role", async () => {
    const body = await (await call("year=2026&person=1")).json(); // beforeEach saves departemen: PTDD
    expect(body.profile.departemen).toBe("PTDD");
  });

  it("returns saved project entries and typed section rows for the person", async () => {
    db.on("workloadAnalysisProjectHour.findMany", [{ epicName: "Epic One", hour: 8, remark: "Feb" }]);
    db.on("workloadAnalysisRow.findMany", [
      { sectionId: "daily", position: 0, text: "Standup", hour: 0.5, remark: "", source: "calendar" },
    ]);
    const body = await (await call("year=2026&person=1")).json();
    expect(body.projectEntries).toEqual({ "Epic One": { hour: 8, remark: "Feb" } });
    expect(body.sectionRows).toEqual({
      daily: [{ text: "Standup", hour: 0.5, remark: "", source: "calendar" }],
    });
    // rows are looked up for the requested year only
    const lookup = db.calls.find((c) => c.key === "workloadAnalysisRow.findMany")!.args[0] as { where: unknown };
    expect(lookup.where).toEqual({ jiraUserId: 1, year: 2026 });
  });

  it("returns only the requested year's sign-offs, and reads the first version's flat ticks as the year they were ticked", async () => {
    const t26 = { at: "2026-10-25T08:00:00.000Z", by: "Emile" };
    const t25 = { at: "2025-12-01T08:00:00.000Z", by: "R" };
    db.on("workloadAnalysisProfile.findUnique", { acks: { "2026": { approver: t26 }, "2025": { creator: t25 }, junk: 1 } });
    expect((await (await call("year=2026&person=1")).json()).acks).toEqual({ approver: t26 });
    expect((await (await call("year=2025&person=1")).json()).acks).toEqual({ creator: t25 });
    db.on("workloadAnalysisProfile.findUnique", { acks: { creator: t26 } }); // legacy flat shape
    expect((await (await call("year=2026&person=1")).json()).acks).toEqual({ creator: t26 });
    db.on("workloadAnalysisProfile.findUnique", null);
    expect((await (await call("year=2026&person=1")).json()).acks).toEqual({});
  });

  it("says which signatory boxes the viewer may tick", async () => {
    // the typed names are display text: a box is tickable by the user it is linked to
    db.on("workloadAnalysisProfile.findUnique", { creator: "Emile", verifier: "AI", approver: "Rizky Darmawan", creatorUserId: 42, approverUserId: 9, acks: {} });
    currentUser.mockResolvedValue(testUser({ id: 42, role: "manager", name: "Emile Francois" }));
    expect((await (await call("year=2026&person=1")).json()).ackAllowed).toEqual({ creator: true, verifier: false, approver: false });
    currentUser.mockResolvedValue(testUser({ role: "admin", name: "Boss" }));
    expect((await (await call("year=2026&person=1")).json()).ackAllowed).toEqual({ creator: true, verifier: true, approver: true });
    expect((await (await call("year=2026")).json()).ackAllowed).toBeNull(); // no person chosen
  });

  it("returns the form's version, which a tick must echo, and none when no person is chosen", async () => {
    db.on("workloadAnalysisProfile.findUnique", { creator: "Emile", creatorUserId: 42, acks: {} });
    const body = await (await call("year=2026&person=1")).json();
    expect(body.formVersion).toMatch(/^[0-9a-f]{20}$/);
    db.on("workloadAnalysisProfile.findUnique", { creator: "Emile", creatorUserId: 43, acks: {} });
    expect((await (await call("year=2026&person=1")).json()).formVersion).not.toBe(body.formVersion); // same typed name, another account
    expect((await (await call("year=2026")).json()).formVersion).toBeNull();
  });

  it("says which named signatories have no linked account, and whether the viewer (an admin) can link them", async () => {
    db.on("workloadAnalysisProfile.findUnique", { creator: "Emile", creatorUserId: 42, verifier: "Dewi Lestari", approver: "", acks: {} });
    currentUser.mockResolvedValue(testUser({ role: "manager", name: "Mona" }));
    const manager = await (await call("year=2026&person=1")).json();
    expect(manager.unlinkedSignatories).toEqual(["verifier"]); // named but not linked; a blank box is not "unlinked"
    expect(manager.canLinkSignatories).toBe(false);
    currentUser.mockResolvedValue(testUser({ role: "admin", name: "Boss" }));
    expect((await (await call("year=2026&person=1")).json()).canLinkSignatories).toBe(true);
  });

  it("returns the person's calendar status in the same response, without the address", async () => {
    db.on("personCalendar.findUnique", { lastFetchedAt: null, lastError: null });
    const body = await (await call("year=2026&person=1")).json();
    expect(body.calendar).toEqual({ available: true, connected: true, lastFetchedAt: null, lastError: null });
    db.on("personCalendar.findUnique", null);
    expect((await (await call("year=2026&person=1")).json()).calendar).toMatchObject({ connected: false });
    expect(JSON.stringify(body)).not.toContain("private-");
  });

  it("reads the person's four small tables as one batch on one connection, alongside the issue load", async () => {
    // A pool of ~7 connections is shared by every request; fanning the small
    // reads out in parallel starved a concurrent save (P2024). They go through a
    // single $transaction instead, and only the issue load runs next to it.
    let issuesStarted = false;
    let batchStarted = false;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    loadPersonIssuesCached.mockImplementation(async () => {
      issuesStarted = true;
      if (batchStarted) release();
      await gate;
      return { value: { issues: [], mode: "x", latestCreatedDate: null }, refreshed: false, version: 1 };
    });
    db.on("$transaction", async (ops: Promise<unknown>[]) => {
      batchStarted = true;
      if (issuesStarted) release();
      await gate;
      return Promise.all(ops);
    });
    expect((await call("year=2026&person=1")).status).toBe(200);
    expect(issuesStarted && batchStarted).toBe(true); // both in flight together
    expect(db.callKeys().filter((k) => k === "$transaction")).toHaveLength(1);
    const inBatch = db.callKeys().filter((k) => /^(workloadAnalysis|personCalendar)/.test(k)).sort();
    // plus the one small read of everyone's First Join / Resign Date that filters the person list, made before the batch
    expect(inBatch).toEqual(["personCalendar.findUnique", "workloadAnalysisProfile.findMany", "workloadAnalysisProfile.findUnique", "workloadAnalysisProjectHour.findMany", "workloadAnalysisRow.findMany"]);
  });

  it("still loads the form when the calendar table does not exist yet", async () => {
    let call$ = 0;
    db.on("$transaction", (ops: Promise<unknown>[]) => {
      call$ += 1;
      if (call$ === 1) {
        Promise.allSettled(ops); // the batch with the calendar read fails as a whole
        throw new Prisma.PrismaClientKnownRequestError("table missing", { code: "P2021", clientVersion: "6" });
      }
      return Promise.all(ops);
    });
    const body = await (await call("year=2026&person=1")).json();
    expect(body.calendar).toEqual({ available: false, connected: false, lastFetchedAt: null, lastError: null });
    expect(body.profile).toBeTruthy();
  });

  it("returns the template but no profile when no person is chosen", async () => {
    const body = await (await call("year=2026")).json();
    expect(body.profile).toBeNull();
    expect(body.template.sections).toHaveLength(7);
  });

  it("returns the chosen person's epics for a closed past year", async () => {
    const body = await (await call("year=2025&person=1")).json();
    expect(body.project).toHaveLength(1);
    expect(body.project[0]).toMatchObject({ key: "Epic One", issueCount: 2, storyPoints: 8 });
    // the epic's issues travel with the row so the page can open them without another request
    expect(body.project[0].issues.map((i: { storyPoints: number }) => i.storyPoints)).toEqual([5, 3]);
    expect(loadPersonIssuesCached).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 1, name: "Alice" }), // only this person's issues are read
      "2025-01-01",
      "2025-12-31",
      false
    );
  });

  it("only lists people in the viewer's scope, and 404s one outside it", async () => {
    actorContext.visibleIds = [1];
    expect((await (await call("year=2026")).json()).people).toEqual([{ id: 1, name: "Alice" }]);
    expect((await call("year=2026&person=2")).status).toBe(404);
  });

  it("lets a viewer open themselves even outside their scope", async () => {
    actorContext.visibleIds = [1];
    isSelfJiraUser.mockResolvedValue(true);
    expect((await call("year=2026&person=2")).status).toBe(200);
  });

  it("rejects a future or malformed year", async () => {
    expect((await call("year=2999")).status).toBe(422);
    expect((await call("year=abc")).status).toBe(422);
  });
});
