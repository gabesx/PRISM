import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const store = await import("./store");
const { invalidateSettingsSnapshot } = await import("@/lib/settings");

const NOW = new Date("2026-11-02T03:00:00.000Z");
const RANGE = { from: "2026-10-27", to: "2026-11-02" };
const admin = { id: 1, role: "admin" };
const manager = { id: 2, role: "manager" };

const where = (key: string) => (db.calls.find((c) => c.key === key)!.args[0] as { where: Record<string, unknown> }).where;
const auditCreates = () => db.calls.filter((c) => c.key === "auditLog.create");

beforeEach(() => {
  db.reset();
  invalidateSettingsSnapshot();
  db.on("userActivity.findMany", []);
  db.on("$queryRaw", []);
  db.on("auditLog.findFirst", null);
  db.on("auditLog.create", {});
});

describe("activity_log.enabled", () => {
  it("is off when nothing is stored", async () => {
    db.on("setting.findMany", []);
    expect(await store.isActivityLogEnabled()).toBe(false);
  });

  it("is on only for a stored true", async () => {
    db.on("setting.findMany", [{ key: "activity_log.enabled", value: "true" }]);
    expect(await store.isActivityLogEnabled()).toBe(true);
    invalidateSettingsSnapshot();
    db.on("setting.findMany", [{ key: "activity_log.enabled", value: "\"true\"" }]);
    expect(await store.isActivityLogEnabled()).toBe(false);
  });

  it("flipping it stores the value and writes one AuditLog row for the actor", async () => {
    db.on("setting.upsert", {});
    await store.setActivityLogEnabled({ id: 1 }, true);
    expect(db.calls.find((c) => c.key === "setting.upsert")!.args[0]).toMatchObject({
      where: { key: "activity_log.enabled" },
      update: { value: "true" },
    });
    expect(auditCreates()).toHaveLength(1);
    expect(auditCreates()[0].args[0]).toEqual({
      data: { userId: 1, action: "activity.setting_updated", details: JSON.stringify({ enabled: true }) },
    });
  });
});

describe("who can read whose activity", () => {
  it("an admin may pick any user, or none (everyone)", () => {
    expect(store.scopedUserId(admin, 7)).toBe(7);
    expect(store.scopedUserId(admin, null)).toBeNull();
  });

  it("everyone else is forced to their own id, whatever they ask for", () => {
    expect(store.scopedUserId(manager, 7)).toBe(2);
    expect(store.scopedUserId(manager, null)).toBe(2);
    expect(store.scopedUserId({ id: 3, role: "supervisor" }, 1)).toBe(3);
  });

  it("a non-admin asking for another user's timeline queries only their own rows", async () => {
    await store.loadActivityView(manager, { userId: 7, ...RANGE }, NOW);
    expect(where("userActivity.findMany")).toMatchObject({ userId: 2 });
    const query = JSON.stringify(db.calls.find((c) => c.key === "$queryRaw")!.args);
    expect(query).toContain("user_activity");
    expect(query).toContain("AND user_id");
    expect(query).toContain('"values":[2]');
  });

  it("an admin with no user selected gets page totals for everyone and no timeline", async () => {
    const view = await store.loadActivityView(admin, { userId: null, ...RANGE }, NOW);
    expect(db.callKeys()).not.toContain("userActivity.findMany");
    expect(JSON.stringify(db.calls.find((c) => c.key === "$queryRaw")!.args)).not.toContain("AND user_id");
    expect(view.timeline).toEqual([]);
  });

  it("aggregates pages by visits, then total time", async () => {
    db.on("$queryRaw", [
      { route: "/a", visits: BigInt(2), total_ms: BigInt(5000), users: BigInt(1) },
      { route: "/b", visits: BigInt(9), total_ms: BigInt(1000), users: BigInt(3) },
      { route: "/c", visits: BigInt(2), total_ms: BigInt(9000), users: BigInt(2) },
    ]);
    const view = await store.loadActivityView(manager, { userId: null, ...RANGE }, NOW);
    expect(view.pages.map((p) => p.route)).toEqual(["/b", "/c", "/a"]);
    expect(view.pages[0]).toEqual({ route: "/b", visits: 9, totalMs: 1000, users: 3 });
  });
});

describe("admin views write to the audit log", () => {
  it("writes one activity.view row when an admin opens someone else's timeline", async () => {
    await store.loadActivityView(admin, { userId: 7, ...RANGE }, NOW);
    expect(auditCreates()).toHaveLength(1);
    expect(auditCreates()[0].args[0]).toEqual({
      data: { userId: 1, action: "activity.view", details: JSON.stringify({ targetUserId: 7 }) },
    });
  });

  it("does not write another row for the same admin and target within the hour", async () => {
    db.on("auditLog.findFirst", { id: 99 });
    await store.loadActivityView(admin, { userId: 7, ...RANGE }, NOW);
    expect(auditCreates()).toEqual([]);
    expect(where("auditLog.findFirst")).toMatchObject({
      userId: 1,
      action: "activity.view",
      details: JSON.stringify({ targetUserId: 7 }),
      createdAt: { gte: new Date(NOW.getTime() - 3_600_000) },
    });
  });

  it("writes nothing when viewing your own activity, as admin or not", async () => {
    await store.loadActivityView(admin, { userId: 1, ...RANGE }, NOW);
    await store.loadActivityView(manager, { userId: null, ...RANGE }, NOW);
    await store.loadActivityView(manager, { userId: 7, ...RANGE }, NOW);
    expect(db.callKeys()).not.toContain("auditLog.findFirst");
    expect(auditCreates()).toEqual([]);
  });

  it("writes nothing for the everyone view", async () => {
    await store.loadActivityView(admin, { userId: null, ...RANGE }, NOW);
    expect(auditCreates()).toEqual([]);
  });
});

describe("who is recorded", () => {
  const base = { role: "manager", extraPermissions: null, mustChangePassword: false };

  it("records users with access_performance", () => {
    expect(store.canRecordActivity(base)).toBe(true);
    expect(store.canRecordActivity({ ...base, role: "admin" })).toBe(true);
    expect(store.canRecordActivity({ ...base, role: "supervisor" })).toBe(true);
    expect(store.canRecordActivity({ ...base, role: "user", extraPermissions: JSON.stringify(["access_performance"]) })).toBe(true);
  });

  it("does not record the user role without the grant, an unknown role, or an account that must change its password", () => {
    expect(store.canRecordActivity({ ...base, role: "user" })).toBe(false);
    expect(store.canRecordActivity({ ...base, role: "guest" })).toBe(false);
    expect(store.canRecordActivity({ ...base, mustChangePassword: true })).toBe(false);
  });
});

describe("remainingDailyRows", () => {
  it("is the cap minus the rows of the last 24 hours, never below zero", async () => {
    db.on("userActivity.count", 150);
    expect(await store.remainingDailyRows(2, NOW)).toBe(1850);
    db.on("userActivity.count", 5000);
    expect(await store.remainingDailyRows(2, NOW)).toBe(0);
    expect(store.ACTIVITY_DAILY_ROW_CAP).toBe(2000);
  });
});

describe("pruneUserActivity", () => {
  it("deletes in chunks of 10,000 until a short chunk, with a cutoff 90 days back", async () => {
    const chunks = [10_000, 10_000, 3];
    db.on("$executeRaw", () => chunks.shift());
    expect(await store.pruneUserActivity(NOW)).toBe(20_003);
    const raws = db.calls.filter((c) => c.key === "$executeRaw");
    expect(raws).toHaveLength(3);
    const [strings, cutoff, limit] = raws[0].args as [string[], Date, number];
    expect(strings.join("?")).toContain("DELETE FROM user_activity");
    expect(cutoff).toEqual(new Date(NOW.getTime() - 90 * 86_400_000));
    expect(limit).toBe(10_000);
  });

  it("stops after one call when nothing is old enough", async () => {
    db.on("$executeRaw", 0);
    expect(await store.pruneUserActivity(NOW)).toBe(0);
    expect(db.calls.filter((c) => c.key === "$executeRaw")).toHaveLength(1);
  });
});

describe("normalizeActivityRange", () => {
  it("defaults to the last 7 days ending today", () => {
    expect(store.normalizeActivityRange(undefined, undefined, "2026-11-02")).toEqual({ from: "2026-10-27", to: "2026-11-02" });
  });

  it("keeps a valid range", () => {
    expect(store.normalizeActivityRange("2026-10-01", "2026-10-15", "2026-11-02")).toEqual({ from: "2026-10-01", to: "2026-10-15" });
  });

  it("clamps to the 90 days that are kept, and never into the future", () => {
    expect(store.normalizeActivityRange("2025-01-01", "2030-01-01", "2026-11-02")).toEqual({ from: "2026-08-05", to: "2026-11-02" });
  });

  it("ignores garbage and an inverted range", () => {
    expect(store.normalizeActivityRange("nope", "2026-13-45", "2026-11-02")).toEqual({ from: "2026-10-27", to: "2026-11-02" });
    expect(store.normalizeActivityRange("2026-10-20", "2026-10-10", "2026-11-02")).toEqual({ from: "2026-10-04", to: "2026-10-10" });
  });

  it("turns a Jakarta day into UTC bounds", () => {
    const { start, end } = store.activityRange("2026-11-02", "2026-11-02");
    expect(start.toISOString()).toBe("2026-11-01T17:00:00.000Z");
    expect(end.toISOString()).toBe("2026-11-02T17:00:00.000Z");
  });
});
