import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";
import { createPrismaMock } from "@/test/harness";

// The sub totals divide by the months so far in the current year; pin the clock to a year after the forms' 2026 so those tests mean a full year.
vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2027, 0, 15));

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => undefined, setSetting: async () => undefined }));
let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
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
const call = (qs = "year=2026") => GET(new NextRequest(`http://localhost/api/performance/workload-analysis/overview?${qs}`));

const ALICE = testJiraUser({ id: 1, name: "Alice", role: "Backend Engineer" });
const BOB = testJiraUser({ id: 2, name: "Bob", role: "QA" });
const CARA = testJiraUser({ id: 3, name: "Cara", role: "QA" });
const tick = { at: "2026-10-25T08:00:00.000Z", by: "Emile" };

beforeEach(() => {
  db.reset();
  db.on("$transaction", (ops: Promise<unknown>[]) => Promise.all(ops));
  db.on("workloadPersonMerge.findMany", []);
  db.on("workloadAnalysisProfile.findMany", [
    { jiraUserId: 1, departemen: "PTDD", jabatan: "", level: "", remark: "", creator: "Emile", verifier: "", approver: "R", useCalendar: false, firstJoin: new Date("2025-12-01T00:00:00Z"), resignDate: null, acks: { "2026": { creator: tick } } },
    { jiraUserId: 3, departemen: "", jabatan: "", level: "", remark: "", creator: "", verifier: "", approver: "", useCalendar: false, firstJoin: new Date("2027-01-10T00:00:00Z"), resignDate: null, acks: {} },
  ]);
  db.on("workloadAnalysisRow.findMany", [{ jiraUserId: 1, sectionId: "daily", position: 0, text: "Standup", hour: 1, remark: "", source: "manual" }]);
  db.on("workloadAnalysisProjectHour.findMany", []);
  // Mon 5 and Tue 6 Jan are working days; Sat 10 Jan is a weekend row and takes nothing off.
  db.on("personLeaveDay.findMany", [
    { jiraUserId: 1, onDate: new Date("2026-01-05T00:00:00Z"), reason: "" },
    { jiraUserId: 1, onDate: new Date("2026-01-06T00:00:00Z"), reason: "" },
    { jiraUserId: 1, onDate: new Date("2026-01-10T00:00:00Z"), reason: "" },
  ]);
  loadIssuesCached.mockReset();
  loadIssuesCached.mockResolvedValue({
    value: {
      issues: [
        testIssue({ assigneeId: 1, issueKey: "AF-1", parentKey: "E-1", parentSummary: "Epic", storyPoint: 12 }),
        testIssue({ assigneeId: 2, issueKey: "AF-2", parentKey: "E-1", parentSummary: "Epic", storyPoint: 24 }),
      ],
      mode: "jira_table_history",
      latestCreatedDate: "2026-07-01",
    },
    refreshed: false,
    version: 1,
  });
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "manager" }));
  actorContext = { cfg: testCfg(), jiraUsers: [ALICE, BOB, CARA], roster: {} as ActorContext["roster"], visibleIds: null };
});

describe("GET /api/performance/workload-analysis/overview", () => {
  it("is open to a plain user with performance access, who sees only the people in their scope", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) }));
    actorContext.visibleIds = [2];
    const body = await (await call()).json();
    expect(body.success).toBe(true);
    expect(body.rows.map((r: { name: string }) => r.name)).toEqual(["Bob"]);
  });

  it("403s without engineering access and 422s a bad year", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" })); // no access_performance at all
    expect((await call()).status).toBe(403);
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    expect((await call("year=1800")).status).toBe(422);
    expect((await call("year=abc")).status).toBe(422);
  });

  it("totals each person from the same numbers their own form shows", async () => {
    const body = await (await call()).json();
    const byName = Object.fromEntries(body.rows.map((r: { name: string }) => [r.name, r]));
    // Alice: 12 SP -> 12 h / 12 = 1, plus a typed daily 1 h x 22 = 22  => 23, man power 23 / 176
    expect(byName.Alice).toMatchObject({ totalManHours: 23, manPower: 0.13, departemen: "PTDD", employed: true });
    // Bob: no saved form; 24 SP -> 2
    expect(byName.Bob).toMatchObject({ totalManHours: 2, manPower: 0.01, departemen: "QA" });
    expect(body.totals).toMatchObject({ people: 2, manHours: 25 });
  });

  it("leaves out people not employed that year unless asked, and counts them", async () => {
    const body = await (await call()).json();
    expect(body.rows.map((r: { name: string }) => r.name)).toEqual(["Alice", "Bob"]); // Cara joins in 2027
    expect(body.totals.notEmployed).toBe(1);
    const all = await (await call("year=2026&include_not_employed=true")).json();
    expect(all.rows.map((r: { name: string; employed: boolean }) => [r.name, r.employed])).toEqual([["Alice", true], ["Bob", true], ["Cara", false]]);
  });

  it("reports the year's sign-offs per signatory", async () => {
    const body = await (await call()).json();
    const alice = body.rows.find((r: { name: string }) => r.name === "Alice");
    expect(alice.signoffs).toEqual({ creator: "signed", verifier: "no_name", approver: "pending" });
    expect(body.rows.find((r: { name: string }) => r.name === "Bob").signoffs).toEqual({ creator: "no_name", verifier: "no_name", approver: "no_name" });
  });

  it("only includes people in the viewer's scope, and reads the saved forms in one batch", async () => {
    actorContext.visibleIds = [2];
    const body = await (await call()).json();
    expect(body.rows.map((r: { name: string }) => r.name)).toEqual(["Bob"]);
    expect(db.callKeys().filter((k) => k === "$transaction")).toHaveLength(1);
    const asked = db.calls.find((c) => c.key === "workloadAnalysisProfile.findMany")!.args[0] as { where: { jiraUserId: { in: number[] } } };
    expect(asked.where.jiraUserId.in).toEqual([2]);
  });

  it("asks the issue cache for the whole year, open-ended for the current one", async () => {
    await call("year=2025");
    expect(loadIssuesCached).toHaveBeenCalledWith(expect.anything(), "2025-01-01", "2025-12-31", false);
  });

  it("counts weekday leave and takes it off the available hours", async () => {
    const body = await (await call()).json();
    const alice = body.rows.find((r: { name: string }) => r.name === "Alice");
    expect(alice.leaveDays).toBe(2);
    // 2 days x 8 h spread over the 12 months of 2026: 176 - 16/12 hours a month.
    expect(alice.availableHours).toBe(174.7);
    expect(alice.manPowerAfterLeave).toBeGreaterThanOrEqual(alice.manPower);
  });
});
