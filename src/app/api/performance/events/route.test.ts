import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";
import { testCfg, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

/** Route-level coverage for the §2.4 gate on the Events page. */

const db = createPrismaMock();
let actorContext: ActorContext;

vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
vi.mock("@/lib/settings", () => ({
  getSetting: async () => 3,
  getCacheVersion: async () => 1,
}));
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");

const ROSTER = [
  { id: 1, name: "Alice", division: "Backend", githubLogin: "alice" },
  { id: 2, name: "Bob", division: "Backend", githubLogin: "bob" },
];

const pr = (handle: string, title: string) => ({
  kind: "pr",
  state: "merged",
  title,
  url: `https://gh/${title}`,
  authorHandle: handle,
  occurredAt: new Date("2026-07-10T18:00:00.000Z"),
  metadata: JSON.stringify({ created_at: "2026-07-10T00:00:00.000Z" }),
  repositoryId: 1,
  repository: { fullName: "org/web" },
});

function actorWithScope(visibleIds: number[] | null): ActorContext {
  return {
    // cacheMinutesTeam: 0 skips the cache-hit branch so every call rebuilds —
    // these tests assert on fresh reads, not the cache layer itself.
    cfg: testCfg({ cacheMinutesTeam: 0 }),
    jiraUsers: [],
    roster: {
      divisionOf: new Map(),
      tribeOf: new Map(),
      squadOf: new Map(),
      githubLoginOf: new Map(),
      rosterJiraUserIds: [1, 2],
      memberIdOf: new Map([
        [1, 1],
        [2, 2],
      ]),
      memberCount: 2,
    },
    visibleIds,
  };
}

const call = (extra = "") =>
  GET(
    new NextRequest(
      `http://localhost/api/performance/events?start_date=2026-07-01&end_date=2026-07-27${extra}`
    )
  );

const names = (summary: Array<{ name: string }>) => summary.map((p) => p.name).sort();

beforeEach(() => {
  db.reset();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = actorWithScope(null);

  db.on("scmActivity.findMany", [pr("alice", "Alice PR"), pr("bob", "Bob PR")]);
  db.on("squadRosterMember.findMany", ROSTER);
  db.on("scmActivity.aggregate", { _max: { occurredAt: new Date("2026-07-27T00:00:00Z") } });
  db.on("scmSyncRun.findFirst", { finishedAt: new Date("2026-07-27T00:00:00Z") });
  db.on("$queryRaw", []);
});

describe("GET /api/performance/events — access", () => {
  it("403s an unauthenticated caller", async () => {
    currentUser.mockResolvedValue(null);
    expect((await call()).status).toBe(403);
  });

  it("403s a user granted access_performance but not a leadership role", async () => {
    currentUser.mockResolvedValue(
      testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) })
    );
    expect((await call()).status).toBe(403);
  });

  it("422s a missing start_date", async () => {
    const res = await GET(new NextRequest("http://localhost/api/performance/events"));
    expect(res.status).toBe(422);
  });

  it("422s when end_date precedes start_date", async () => {
    const res = await GET(
      new NextRequest(
        "http://localhost/api/performance/events?start_date=2026-08-01&end_date=2026-07-01"
      )
    );
    expect(res.status).toBe(422);
  });
});

describe("GET /api/performance/events — §2.4 scope wiring", () => {
  it("summarizes every author for an unrestricted actor", async () => {
    const body = await (await call()).json();
    expect(body.success).toBe(true);
    expect(names(body.summary)).toEqual(["Alice", "Bob"]);
  });

  // The original defect: this page attributes every row to a person and had no
  // scope at all, so a squad-scoped supervisor saw the whole org.
  it("omits out-of-scope people from the summary", async () => {
    actorContext = actorWithScope([1]);
    const body = await (await call()).json();
    expect(names(body.summary)).toEqual(["Alice"]);
  });

  it("returns an empty summary when the scope is empty", async () => {
    actorContext = actorWithScope([]);
    const body = await (await call()).json();
    expect(body.summary).toEqual([]);
    expect(body.meta.empty_reason).toBe("no_activity");
  });

  it("returns detail for an in-scope login", async () => {
    actorContext = actorWithScope([1]);
    const body = await (await call("&login=alice")).json();
    expect(body.detail).not.toBeNull();
  });

  // Null rather than an empty detail object, so the response cannot be used to
  // confirm that an out-of-scope person exists.
  it("returns no detail for an out-of-scope login", async () => {
    actorContext = actorWithScope([1]);
    const body = await (await call("&login=bob")).json();
    expect(body.detail).toBeNull();
  });

  it("still returns detail for any login when unrestricted", async () => {
    const body = await (await call("&login=bob")).json();
    expect(body.detail).not.toBeNull();
  });

  // Egress fix: a drill-down click re-sends `summary` for a window the
  // client already has from its initial load — the response should omit it.
  it("omits summary/meta/truncation from a login drill-down response", async () => {
    const body = await (await call("&login=alice")).json();
    expect(body.summary).toBeUndefined();
    expect(body.meta).toBeUndefined();
    expect(body.truncation).toBeUndefined();
    expect(body.detail).not.toBeNull();
  });
});
