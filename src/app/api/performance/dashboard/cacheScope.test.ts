import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";
import { testCfg, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

/**
 * The SCM window is cached once, unscoped, and shared by Dashboard and Events;
 * each request applies its actor's §2.4 scope after the cache read. Unlike
 * route.test.ts (which bypasses the cache), these tests keep the cache ON: one
 * actor warms it, another reads it, in both directions.
 */

const db = createPrismaMock();
let actorContext: ActorContext;

vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
// Unique cache version: no leftover shared-cache entry can answer these reads.
vi.mock("@/lib/settings", () => {
  const version = Date.now() + 11;
  return { getSetting: async () => 3, getCacheVersion: async () => version };
});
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
    // cacheMinutesTeam > 0 keeps the shared window cache on.
    cfg: testCfg({ cacheMinutesTeam: 240 }),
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

let n = 0;
let range = "start_date=2026-07-01&end_date=2026-07-27";
const call = (extra = "") => GET(new NextRequest(`http://localhost/api/performance/dashboard?${range}${extra}`));

beforeEach(() => {
  n += 1;
  range = `start_date=2026-06-${String((n % 20) + 1).padStart(2, "0")}&end_date=2026-07-27`; // a cold cache window per test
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

const titles = (b: { tasks_done: { title: string }[] }) => b.tasks_done.map((t) => t.title).sort();
const manager = () => currentUser.mockResolvedValue(testUser({ id: 5, role: "manager" }));

describe("SCM Dashboard — warm shared cache", () => {
  it("an admin warms the window, then a scoped actor sees only their own people", async () => {
    expect(titles(await (await call()).json())).toEqual(["Alice PR", "Bob PR"]);
    const reads = db.calls.filter((c) => c.key === "scmActivity.findMany").length;
    manager();
    actorContext = actorWithScope([1]);
    const body = await (await call()).json();
    expect(titles(body)).toEqual(["Alice PR"]);
    expect(body.filters.people.map((p: { name: string }) => p.name)).toEqual(["Alice"]);
    expect(JSON.stringify(body)).not.toContain("Bob");
    expect(db.calls.filter((c) => c.key === "scmActivity.findMany").length).toBe(reads); // served from the cache
  });

  it("a scoped actor warms it first, and an unrestricted actor still sees everyone", async () => {
    manager();
    actorContext = actorWithScope([1]);
    expect(titles(await (await call()).json())).toEqual(["Alice PR"]);
    currentUser.mockResolvedValue(testUser({ role: "admin" }));
    actorContext = actorWithScope(null);
    expect(titles(await (await call()).json())).toEqual(["Alice PR", "Bob PR"]);
  });

  it("asking for an out-of-scope person or division returns nothing of theirs", async () => {
    await call(); // warm as admin
    manager();
    actorContext = actorWithScope([1]);
    for (const extra of ["&person_id=2", "&division=Backend&person_id=2"]) {
      const body = await (await call(extra)).json();
      expect(body.tasks_done, extra).toEqual([]);
      expect(JSON.stringify(body), extra).not.toContain("Bob");
    }
  });

  it("an empty scope gets an empty dashboard from a warm cache", async () => {
    await call();
    manager();
    actorContext = actorWithScope([]);
    const body = await (await call()).json();
    expect(body.tasks_done).toEqual([]);
    expect(body.filters.people).toEqual([]);
  });

  it("a restricted actor whose people are not linked to the roster sees nothing (fail-closed)", async () => {
    await call();
    manager();
    actorContext = actorWithScope([99]); // id 99 has no roster member / GitHub login
    expect(titles(await (await call()).json())).toEqual([]);
  });
});
