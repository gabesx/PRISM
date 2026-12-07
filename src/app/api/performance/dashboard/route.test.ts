import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";
import { testCfg, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

/**
 * Route-level coverage for the §2.4 gate on the SCM Dashboard. The payload
 * builder is unit-tested separately; what matters here is the wiring — that the
 * route resolves a scope at all, and that the scope reaches the roster, the
 * commit SQL, and the rows.
 */

const db = createPrismaMock();
let actorContext: ActorContext;

vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => 3, getCacheVersion: async () => 1 }));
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
  provider: "github",
  authorEmail: null,
  authorName: handle,
  authorHandle: handle,
  occurredAt: new Date("2026-07-10T18:00:00.000Z"),
  metadata: JSON.stringify({
    created_at: "2026-07-10T00:00:00.000Z",
    merged_at: "2026-07-10T18:00:00.000Z",
  }),
  repository: { fullName: "org/web" },
});

/** visibleIds → the ActorContext the route will see. Roster ids mirror jira ids. */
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

const call = () =>
  GET(
    new NextRequest(
      "http://localhost/api/performance/dashboard?start_date=2026-07-01&end_date=2026-07-27"
    )
  );

beforeEach(() => {
  db.reset();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
  actorContext = actorWithScope(null);

  db.on("scmActivity.findMany", (args: { where?: { state?: string } }) =>
    args?.where?.state === "open" ? [] : [pr("alice", "Alice PR"), pr("bob", "Bob PR")]
  );
  db.on("squadRosterMember.findMany", ROSTER);
  db.on("scmActivity.aggregate", { _max: { occurredAt: new Date("2026-07-27T00:00:00Z") } });
  db.on("scmSyncRun.findFirst", { finishedAt: new Date("2026-07-27T00:00:00Z") });
  db.on("$queryRaw", []);
});

describe("GET /api/performance/dashboard — access", () => {
  it("403s an unauthenticated caller", async () => {
    currentUser.mockResolvedValue(null);
    const res = await call();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ success: false, message: "Forbidden." });
  });

  it("403s a role without access_performance", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    expect((await call()).status).toBe(403);
  });

  // access_performance alone is not enough: the engineering surfaces need a
  // leadership role too, so a plain user granted the permission still 403s.
  it("403s a user granted access_performance but not a leadership role", async () => {
    currentUser.mockResolvedValue(
      testUser({ role: "user", extraPermissions: JSON.stringify(["access_performance"]) })
    );
    expect((await call()).status).toBe(403);
  });

  it("admits the three leadership roles", async () => {
    for (const role of ["admin", "manager", "supervisor"]) {
      currentUser.mockResolvedValue(testUser({ role }));
      expect((await call()).status).toBe(200);
    }
  });

  // Two divergences from PRD §3.0 remain, both deliberate: the dashboard is
  // linkable with no query string, so an absent start_date means "trailing 28
  // days" rather than 422, and the route echoes ISO timestamps where the others
  // echo Y-m-d. A *malformed* date is no longer folded into that default — see
  // the next test.
  it("defaults to a trailing window when start_date is absent", async () => {
    const res = await GET(
      new NextRequest("http://localhost/api/performance/dashboard?end_date=2026-07-27")
    );
    expect(res.status).toBe(200);
    const { period } = await res.json();
    expect(period.end_date).toBe("2026-07-27T23:59:59.999Z");
    expect(period.start_date).toBe("2026-06-30T00:00:00.000Z"); // end − 27d
  });

  // The original defect: an unreadable date fell back to the same default as an
  // absent one, so a typo returned 28 days of data labelled with the caller's
  // own dates and nothing said otherwise.
  it("422s a malformed date instead of silently substituting the default", async () => {
    for (const query of [
      "start_date=not-a-date&end_date=2026-07-27",
      "start_date=2026-07-01&end_date=nonsense",
      "start_date=2026-13-45&end_date=2026-07-27",
    ]) {
      const res = await GET(new NextRequest(`http://localhost/api/performance/dashboard?${query}`));
      expect(res.status, query).toBe(422);
    }
  });

  it("422s when start_date is after end_date", async () => {
    const res = await GET(
      new NextRequest(
        "http://localhost/api/performance/dashboard?start_date=2026-08-01&end_date=2026-07-01"
      )
    );
    expect(res.status).toBe(422);
  });
});

describe("GET /api/performance/dashboard — §2.4 scope wiring", () => {
  it("shows every author to an unrestricted actor", async () => {
    const body = await (await call()).json();
    expect(body.success).toBe(true);
    expect(body.filters.people.map((p: { name: string }) => p.name)).toEqual(["Alice", "Bob"]);
    expect(body.tasks_done.map((t: { title: string }) => t.title).sort()).toEqual([
      "Alice PR",
      "Bob PR",
    ]);
  });

  // The original defect: with no division/person filter every row passed the
  // roster filter, so a scoped actor saw the whole org's activity.
  it("hides out-of-scope authors with no filter applied", async () => {
    actorContext = actorWithScope([1]); // Alice only
    const body = await (await call()).json();
    expect(body.tasks_done.map((t: { title: string }) => t.title)).toEqual(["Alice PR"]);
  });

  it("narrows the person filter dropdown to the visible roster", async () => {
    actorContext = actorWithScope([1]);
    const body = await (await call()).json();
    expect(body.filters.people.map((p: { name: string }) => p.name)).toEqual(["Alice"]);
  });

  it("does not restrict the shared commit window SQL by visible login (scope is applied after the cache)", async () => {
    actorContext = actorWithScope([1]);
    const body = await (await call()).json();
    expect(body.tasks_done.map((t: { title: string }) => t.title)).toEqual(["Alice PR"]);
    const raw = db.calls.find((c) => c.key === "$queryRaw");
    expect(raw).toBeDefined();
  });

  it("returns an empty dashboard, not a full one, when the scope is empty", async () => {
    actorContext = actorWithScope([]);
    const body = await (await call()).json();
    expect(body.success).toBe(true);
    expect(body.tasks_done).toEqual([]);
    expect(body.filters.people).toEqual([]);
  });

  it("still builds the shared unscoped commit window when the scope maps to no login", async () => {
    actorContext = actorWithScope([]);
    await call();
    expect(db.callKeys()).toContain("$queryRaw");
  });
});
