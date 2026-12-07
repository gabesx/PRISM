import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";
import { testCfg, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => undefined, setSetting: async () => undefined }));

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET, PUT } = await import("./route");

const admin = testUser({ id: 9, role: "admin" });
const manager = testUser({ id: 3, role: "manager" });
const supervisor = testUser({ id: 4, role: "supervisor" });
const plain = testUser({ id: 5, role: "user" });

const PEOPLE = [1, 2, 3, 4, 5, 6].map((id) => ({ id, name: `P${id}`, email: `p${id}@x.id`, isActive: true }));
const put = (merges: unknown) =>
  PUT(new NextRequest("http://localhost/api/settings/workload-analysis/merges", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ merges }) }));

type Row = { id: number; aliasJiraUserId: number; primaryJiraUserId: number };
let rows: Row[];
let created: unknown[];
let deleted: unknown[];

beforeEach(() => {
  db.reset();
  created = [];
  deleted = [];
  // groups: P2 -> P1 (inside a manager's scope [1,2]); P5 -> P4 (outside it)
  rows = [
    { id: 10, aliasJiraUserId: 2, primaryJiraUserId: 1 },
    { id: 11, aliasJiraUserId: 5, primaryJiraUserId: 4 },
  ];
  actorContext = { cfg: testCfg(), jiraUsers: [], roster: testRoster(), visibleIds: [1, 2] };
  db.on("$transaction", async (fn: (tx: unknown) => Promise<unknown>) => fn(db.prisma));
  db.on("workloadPersonMerge.findMany", (a: { include?: unknown; select?: unknown }) =>
    a?.include ? rows.map((r) => ({ ...r, createdByUserId: 9, createdAt: new Date("2026-11-16T00:00:00Z"), alias: { name: `P${r.aliasJiraUserId}`, email: null, isActive: true }, primary: { name: `P${r.primaryJiraUserId}`, email: null } })) : rows
  );
  db.on("workloadPersonMerge.deleteMany", (a: unknown) => (deleted.push(a), { count: 0 }));
  db.on("workloadPersonMerge.createMany", (a: unknown) => (created.push(a), { count: 0 }));
  db.on("jiraUser.findMany", (a: { where: { id?: { in: number[] } } }) => (a.where.id?.in ? PEOPLE.filter((p) => a.where.id!.in.includes(p.id)) : PEOPLE));
  db.on("user.findMany", [{ id: 9, name: "Admin" }]);
  db.on("auditLog.create", {});
});

describe("who may open People Groups", () => {
  it.each([["a supervisor", supervisor], ["a plain user", plain], ["nobody signed in", null]])("%s is refused, for reading and for saving", async (_who, user) => {
    currentUser.mockResolvedValue(user);
    expect((await GET()).status).toBe(403);
    expect((await put([{ primaryId: 1, aliasIds: [2] }])).status).toBe(403);
    expect(created).toEqual([]);
    expect(deleted).toEqual([]);
  });
});

describe("a manager is limited to the people they can see", () => {
  beforeEach(() => currentUser.mockResolvedValue(manager));

  it("is offered only their visible people and shown only the groups inside that scope", async () => {
    const body = await (await GET()).json();
    expect(body.people.map((p: { id: number }) => p.id)).toEqual([1, 2]);
    expect(body.merges).toEqual([{ primaryId: 1, aliasIds: [2] }]); // the P5 -> P4 group is someone else's
    expect(body.details.map((d: { aliasId: number }) => d.aliasId)).toEqual([2]);
  });

  it("cannot group someone outside their visibility, whatever the request says", async () => {
    const res = await put([{ primaryId: 1, aliasIds: [3] }]);
    expect(res.status).toBe(403);
    expect((await res.json()).message).toMatch(/can see/);
    expect(created).toEqual([]);
  });

  it("saves a group inside their scope without touching a group outside it", async () => {
    rows = [{ id: 10, aliasJiraUserId: 2, primaryJiraUserId: 1 }, { id: 11, aliasJiraUserId: 5, primaryJiraUserId: 4 }];
    const res = await put([]); // they remove their own group
    expect(res.status).toBe(200);
    expect(deleted).toEqual([{ where: { id: { in: [10] } } }]); // only the group inside the scope; P5 -> P4 stays
    expect(created).toEqual([]);
  });

  it("is refused (409) when an account they can see already belongs to a group that reaches outside their scope", async () => {
    rows = [{ id: 12, aliasJiraUserId: 6, primaryJiraUserId: 1 }]; // P1's group includes P6, whom the manager cannot see
    actorContext.visibleIds = [1, 2];
    const res = await put([{ primaryId: 2, aliasIds: [1] }]);
    expect(res.status).toBe(409);
    expect(created).toEqual([]);
  });
});

describe("an administrator with no scope assigned sees the whole organisation", () => {
  beforeEach(() => {
    currentUser.mockResolvedValue(admin);
    actorContext.visibleIds = null; // an admin with no stored scope is organisation-wide
  });

  it("sees every person and every group", async () => {
    const body = await (await GET()).json();
    expect(body.people).toHaveLength(6);
    expect(body.merges).toEqual([{ primaryId: 1, aliasIds: [2] }, { primaryId: 4, aliasIds: [5] }]);
  });

  it("replaces the groups, keeps what is unchanged, and stamps new accounts with who saved them", async () => {
    const res = await put([{ primaryId: 1, aliasIds: [2, 3] }, { primaryId: 4, aliasIds: [5, 6] }, { primaryId: 4, aliasIds: [99] }]);
    expect(res.status).toBe(200);
    expect(deleted).toEqual([{ where: { id: { in: [] } } }]); // both existing accounts are unchanged
    expect(created).toEqual([{ data: [{ aliasJiraUserId: 3, primaryJiraUserId: 1, createdByUserId: 9 }, { aliasJiraUserId: 6, primaryJiraUserId: 4, createdByUserId: 9 }] }]);
  });

  it("drops accounts that do not exist", async () => {
    await put([{ primaryId: 1, aliasIds: [2, 999] }]);
    expect(created).toEqual([]); // P2 -> P1 is already there; 999 is not an account
  });
});

describe("an administrator who has been assigned a scope is held to it, like anyone else", () => {
  beforeEach(() => {
    currentUser.mockResolvedValue(admin);
    actorContext.visibleIds = [1, 2];
  });

  it("is offered only the people in that scope, and shown only the groups inside it", async () => {
    const body = await (await GET()).json();
    expect(body.people.map((p: { id: number }) => p.id)).toEqual([1, 2]);
    expect(body.merges).toEqual([{ primaryId: 1, aliasIds: [2] }]);
  });

  it("cannot group someone outside it", async () => {
    expect((await put([{ primaryId: 1, aliasIds: [3] }])).status).toBe(403);
    expect(created).toEqual([]);
  });
});
