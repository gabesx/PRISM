import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(
    `Refusing to run the activity database tests against host '${host}': pruning is table-wide, so only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`
  );
}

const { prisma } = await import("@/lib/db");
const store = await import("./store");

const tag = randomBytes(4).toString("hex");
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

let userId: number;
let adminId: number;

beforeAll(async () => {
  const make = (role: string, name: string) =>
    prisma.user.create({ data: { name, email: `${name}-${tag}@example.test`, passwordHash: "x", role } });
  userId = (await make("manager", `act-user-${tag}`)).id;
  adminId = (await make("admin", `act-admin-${tag}`)).id;
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { userId: { in: [userId, adminId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [userId, adminId] } } });
  await prisma.$disconnect();
});

const row = (over: Record<string, unknown> = {}) => ({
  userId,
  sessionId: randomUUID(),
  route: "/performance",
  enteredAt: new Date(),
  durationMs: 1000,
  ...over,
});

describe("user_activity schema", () => {
  it("has the (user_id, created_at) index and the created_at index used by the prune", async () => {
    const rows = await prisma.$queryRaw<Array<{ indexdef: string }>>`
      SELECT indexdef FROM pg_indexes WHERE tablename = 'user_activity'`;
    const defs = rows.map((r) => r.indexdef);
    expect(defs.some((d) => d.includes("(user_id, created_at)"))).toBe(true);
    expect(defs.some((d) => d.includes("(created_at)"))).toBe(true);
  });

  it("rejects a duration outside 0..7200000 ms and accepts the bounds", async () => {
    await expect(prisma.userActivity.create({ data: row({ durationMs: 7_200_001 }) })).rejects.toThrow();
    await expect(prisma.userActivity.create({ data: row({ durationMs: -1 }) })).rejects.toThrow();
    const edges = await Promise.all([0, 7_200_000].map((durationMs) => prisma.userActivity.create({ data: row({ durationMs }) })));
    expect(edges).toHaveLength(2);
    await prisma.userActivity.deleteMany({ where: { id: { in: edges.map((e) => e.id) } } });
  });

  it("removes a user's rows when the user is deleted (ON DELETE CASCADE)", async () => {
    const doomed = await prisma.user.create({
      data: { name: `act-doomed-${tag}`, email: `doomed-${tag}@example.test`, passwordHash: "x" },
    });
    await prisma.userActivity.create({ data: row({ userId: doomed.id }) });
    await prisma.user.delete({ where: { id: doomed.id } });
    expect(await prisma.userActivity.count({ where: { userId: doomed.id } })).toBe(0);
  });
});

describe("pruneUserActivity", () => {
  it("keeps a row created 89 days ago and deletes one created 91 days ago", async () => {
    const sessionId = randomUUID();
    await prisma.userActivity.createMany({
      data: [row({ sessionId, createdAt: daysAgo(89) }), row({ sessionId, createdAt: daysAgo(91) })],
    });
    await store.pruneUserActivity();
    const left = await prisma.userActivity.findMany({ where: { sessionId } });
    expect(left).toHaveLength(1);
    expect(Date.now() - left[0].createdAt.getTime()).toBeLessThan(90 * DAY);
  });

  it("deletes across several chunks of 10,000", async () => {
    const sessionId = randomUUID();
    await prisma.userActivity.createMany({
      data: Array.from({ length: 10_005 }, () => row({ sessionId, createdAt: daysAgo(120) })),
    });
    expect(await store.pruneUserActivity()).toBeGreaterThanOrEqual(10_005);
    expect(await prisma.userActivity.count({ where: { sessionId } })).toBe(0);
  });
});

describe("recording and reading", () => {
  it("stores visits and reads back a timeline and per-page totals", async () => {
    const sessionId = randomUUID();
    await store.recordVisits(userId, sessionId, [
      { route: "/performance", targetJiraUserId: null, enteredAt: daysAgo(0.1), durationMs: 30_000 },
      { route: "/performance", targetJiraUserId: null, enteredAt: daysAgo(0.05), durationMs: 10_000 },
      { route: "/performance/people/[id]", targetJiraUserId: 12, enteredAt: daysAgo(0.02), durationMs: 5000 },
    ]);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
    const range = store.normalizeActivityRange(undefined, today, today);
    const view = await store.loadActivityView({ id: userId, role: "manager" }, { userId: adminId, ...range });
    expect(view.userId).toBe(userId);
    expect(view.timeline.map((t) => t.route)).toEqual(["/performance/people/[id]", "/performance", "/performance"]);
    expect(view.timeline[0].targetJiraUserId).toBe(12);
    expect(view.pages).toEqual([
      { route: "/performance", visits: 2, totalMs: 40_000, users: 1 },
      { route: "/performance/people/[id]", visits: 1, totalMs: 5000, users: 1 },
    ]);
  });

  it("counts distinct users per route in the everyone view", async () => {
    const route = "/qa/rituals";
    const visitAt = () => ({ route, targetJiraUserId: null, enteredAt: daysAgo(0.01), durationMs: 1000 });
    await store.recordVisits(userId, randomUUID(), [visitAt(), visitAt()]);
    await store.recordVisits(adminId, randomUUID(), [visitAt()]);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
    const range = store.normalizeActivityRange(undefined, today, today);
    const view = await store.loadActivityView({ id: adminId, role: "admin" }, { userId: null, ...range });
    expect(view.pages.find((p) => p.route === route)).toMatchObject({ visits: 3, users: 2 });
  });

  it("an admin viewing the user's timeline writes a single audit row per hour", async () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" });
    const range = store.normalizeActivityRange(undefined, today, today);
    await store.loadActivityView({ id: adminId, role: "admin" }, { userId, ...range });
    await store.loadActivityView({ id: adminId, role: "admin" }, { userId, ...range });
    expect(await prisma.auditLog.count({ where: { userId: adminId, action: "activity.view" } })).toBe(1);
  });
});
