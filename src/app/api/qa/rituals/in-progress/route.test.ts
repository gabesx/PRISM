import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

vi.mock("@/lib/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/settings")>()),
  getCacheVersion: async () => 1,
  getAllSettings: async () => ({}),
}));

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const getJiraCreds = vi.fn();
const resolveChangelogDurations = vi.fn();
vi.mock("@/lib/performance/jira", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/jira")>()),
  getJiraCreds: () => getJiraCreds(),
  resolveChangelogDurations: (...args: unknown[]) => resolveChangelogDurations(...args),
}));

const findMany = vi.fn();
vi.mock("@/lib/db", () => {
  const client = { jiraIssue: { findMany: (...args: unknown[]) => findMany(...args) } };
  return { prisma: client, syncDb: () => client };
});

const { GET } = await import("./route");
const { resetRateLimitMemory } = await import("@/lib/rateLimit");

function actor(): ActorContext {
  return {
    cfg: testCfg({ jiraUrl: "https://jira.example.com" }),
    jiraUsers: [testJiraUser({ id: 1, name: "Alice", squad: "QA" })],
    roster: testRoster({ 1: "QA" }),
    visibleIds: null,
  };
}

const call = (qs: string) => GET(new NextRequest(`http://localhost/api/qa/rituals/in-progress?${qs}`));

beforeEach(() => {
  resetRateLimitMemory();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = actor();
  getJiraCreds.mockReset();
  resolveChangelogDurations.mockReset();
  findMany.mockReset();
  findMany.mockResolvedValue([
    { issueKey: "OPUS-1471", assigneeId: 1, createdDate: new Date("2026-07-01T10:18:23.283Z"), inProgressDurationSeconds: null },
  ]);
  getJiraCreds.mockResolvedValue({ email: "bot@example.com", token: "x", baseUrl: "https://jira.example.com" });
  resolveChangelogDurations.mockResolvedValue(
    new Map([["OPUS-1471", { inProgressSeconds: 51 * 60, statusLog: [] }]])
  );
});

describe("GET /api/qa/rituals/in-progress", () => {
  it("returns 403 when the user lacks access_performance", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    const res = await call("keys=OPUS-1471");
    expect(res.status).toBe(403);
  });

  it("allows a user role with access_performance", async () => {
    currentUser.mockResolvedValue(
      testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) })
    );
    const res = await call("keys=OPUS-1471");
    expect(res.status).toBe(200);
  });

  it("returns changelog in-progress minutes, not calendar days", async () => {
    const res = await call("keys=OPUS-1471");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      success: true,
      durations: { "OPUS-1471": { seconds: 51 * 60, label: "51m" } },
    });
    expect(resolveChangelogDurations).toHaveBeenCalled();
  });

  it("does not ask Jira for keys missing from the issue table", async () => {
    findMany.mockResolvedValue([]);
    const res = await call("keys=OD-2747");
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      success: true,
      durations: { "OD-2747": { seconds: null, label: null } },
    });
    expect(resolveChangelogDurations).toHaveBeenCalledWith(
      expect.anything(),
      [],
      expect.anything()
    );
  });
});

describe("GET /api/qa/rituals/in-progress — scoping, validation and limits", () => {
  const issue = (issueKey: string, assigneeId: number | null) => ({ issueKey, assigneeId, createdDate: new Date("2026-07-01T10:00:00Z"), inProgressDurationSeconds: null });
  const sentToJira = () => (resolveChangelogDurations.mock.calls[0]?.[1] as { issueKey: string }[] | undefined)?.map((i) => i.issueKey) ?? [];
  const scoped = (ids: number[]) => {
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    actorContext = { ...actor(), visibleIds: ids };
  };

  it("asks Jira only about issues the actor may see", async () => {
    scoped([1]);
    findMany.mockResolvedValue([issue("OPUS-1", 1), issue("OPUS-2", null)]);
    const body = await (await call("keys=OPUS-1,OPUS-2")).json();
    expect(sentToJira()).toEqual(["OPUS-1", "OPUS-2"]); // assigned in scope, and unassigned (same rule as the board)
    expect(Object.keys(body.durations)).toEqual(["OPUS-1", "OPUS-2"]);
  });

  it("asks Jira about an out-of-scope person's bug or defect, but not about their other work", async () => {
    scoped([1]);
    actorContext = { ...actorContext, cfg: testCfg({ jiraUrl: "https://jira.example.com", bugIssueTypeNames: ["Bug"], defectIssueTypeNames: ["Defect"] }) };
    const typed = (key: string, name: string | null) => ({ ...issue(key, 2), issueType: name ? { name } : null });
    findMany.mockResolvedValue([typed("OPUS-11", "Bug"), typed("OPUS-12", "Defect"), typed("OPUS-13", "Task"), typed("OPUS-14", null)]);
    await call("keys=OPUS-11,OPUS-12,OPUS-13,OPUS-14");
    expect(sentToJira()).toEqual(["OPUS-11", "OPUS-12"]);
  });

  it("answers an out-of-scope key exactly like a missing one, and makes no Jira call for it", async () => {
    scoped([1]);
    findMany.mockResolvedValue([issue("OPUS-9", 2)]); // assigned to someone outside the scope
    const outOfScope = await (await call("keys=OPUS-9")).json();
    findMany.mockResolvedValue([]);
    resolveChangelogDurations.mockClear();
    const missing = await (await call("keys=OPUS-9")).json();
    expect(outOfScope).toEqual(missing);
    expect(outOfScope.durations["OPUS-9"]).toEqual({ seconds: null, label: null });
    expect(resolveChangelogDurations.mock.calls.every(([, items]) => (items as unknown[]).length === 0)).toBe(true);
  });

  it("with a mix, resolves only the visible keys", async () => {
    scoped([1]);
    findMany.mockResolvedValue([issue("OPUS-1", 1), issue("OPUS-2", 2), issue("OPUS-3", 1)]);
    resolveChangelogDurations.mockResolvedValue(new Map([["OPUS-1", { inProgressSeconds: 60, statusLog: [] }], ["OPUS-3", { inProgressSeconds: 120, statusLog: [] }]]));
    const body = await (await call("keys=OPUS-1,OPUS-2,OPUS-3")).json();
    expect(sentToJira()).toEqual(["OPUS-1", "OPUS-3"]);
    expect(body.durations["OPUS-2"]).toEqual({ seconds: null, label: null });
    expect(body.durations["OPUS-1"].seconds).toBe(60);
  });

  it("lets an unrestricted actor (admin) see every key", async () => {
    findMany.mockResolvedValue([issue("OPUS-9", 2)]);
    await call("keys=OPUS-9");
    expect(sentToJira()).toEqual(["OPUS-9"]);
  });

  it("rejects malformed keys before touching the database or Jira", async () => {
    for (const keys of ["opus", "OPUS-1,drop table", "OPUS-1;OPUS-2", "OPUS-", "-12", "OPUS-1,../x", "A-1"]) {
      const res = await call(`keys=${encodeURIComponent(keys)}`);
      expect(res.status, keys).toBe(422);
    }
    expect((await call("keys=")).status).toBe(400);
    expect((await call("")).status).toBe(400);
    expect(findMany).not.toHaveBeenCalled();
    expect(resolveChangelogDurations).not.toHaveBeenCalled();
  });

  it("rejects more than 40 distinct keys and over-long input, instead of truncating", async () => {
    const many = Array.from({ length: 41 }, (_, i) => `OPUS-${i + 1}`).join(",");
    expect((await call(`keys=${many}`)).status).toBe(413);
    expect((await call(`keys=${"OPUS-1,".repeat(300)}`)).status).toBe(413);
    const exactly = Array.from({ length: 40 }, (_, i) => `OPUS-${i + 1}`).join(",");
    expect((await call(`keys=${exactly}`)).status).toBe(200);
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("counts duplicate and differently-cased keys once", async () => {
    await call("keys=opus-1,OPUS-1, Opus-1");
    expect((findMany.mock.calls[0][0] as { where: { issueKey: { in: string[] } } }).where.issueKey.in).toEqual(["OPUS-1"]);
  });

  it("429s a user over the per-minute budget, per user, with Retry-After and no more work", async () => {
    for (let i = 0; i < 60; i++) expect((await call("keys=OPUS-1471")).status).toBe(200);
    findMany.mockClear();
    const res = await call("keys=OPUS-1471");
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBeTruthy();
    expect(findMany).not.toHaveBeenCalled();
    currentUser.mockResolvedValue(testUser({ id: 777, role: "admin" })); // another user has their own budget
    expect((await call("keys=OPUS-1471")).status).toBe(200);
  });

  it("429s a fourth simultaneous request from one user, and frees the slot afterwards", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    resolveChangelogDurations.mockImplementation(async () => {
      await gate;
      return new Map();
    });
    const slow = [call("keys=OPUS-1471"), call("keys=OPUS-1471"), call("keys=OPUS-1471")];
    await vi.waitFor(() => expect(resolveChangelogDurations).toHaveBeenCalledTimes(3));
    expect((await call("keys=OPUS-1471")).status).toBe(429);
    release();
    expect((await Promise.all(slow)).map((r) => r.status)).toEqual([200, 200, 200]);
    expect((await call("keys=OPUS-1471")).status).toBe(200);
  });
});

