import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createPrismaMock } from "@/test/harness";
import { testCfg, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma, syncDb: () => db.prisma }));

const bumpCacheVersion = vi.fn(async () => 2);
vi.mock("@/lib/settings", () => ({
  bumpCacheVersion: () => bumpCacheVersion(),
}));

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({
  loadActorContext: async () => actorContext,
}));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET, POST, PATCH, DELETE } = await import("./route");

const admin = testUser({ id: 9, role: "admin" });
const manager = testUser({ id: 3, role: "manager" });

function scopedActor(visibleIds: number[] | null): ActorContext {
  return {
    cfg: testCfg(),
    jiraUsers: [],
    roster: testRoster(),
    visibleIds,
  };
}

function post(body: unknown) {
  return POST(
    new NextRequest("http://localhost/api/settings/person-leave", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

beforeEach(() => {
  db.reset();
  bumpCacheVersion.mockClear();
  currentUser.mockReset();
  currentUser.mockResolvedValue(admin);
  actorContext = scopedActor(null);
});

describe("POST /api/settings/person-leave", () => {
  it("403s for a supervisor", async () => {
    currentUser.mockResolvedValue(testUser({ role: "supervisor" }));
    const res = await post({ jiraUserId: 1, onDate: "2026-09-01" });
    expect(res.status).toBe(403);
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
  });

  it("403s when a manager posts leave for someone outside their visibility", async () => {
    currentUser.mockResolvedValue(manager);
    actorContext = scopedActor([7]);
    db.on("jiraUser.findUnique", { id: 99 });
    const res = await post({ jiraUserId: 99, onDate: "2026-09-01" });
    expect(res.status).toBe(403);
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
  });

  it("lets a manager record leave for a visible subordinate", async () => {
    currentUser.mockResolvedValue(manager);
    actorContext = scopedActor([7]);
    db.on("jiraUser.findUnique", { id: 7 });
    db.on("personLeaveDay.upsert", {});
    db.on("auditLog.create", {});
    const res = await post({ jiraUserId: 7, onDate: "2026-09-01" });
    expect(res.status).toBe(200);
    expect(db.callKeys()).toContain("personLeaveDay.upsert");
  });

  it("422s an invalid date", async () => {
    const res = await post({ jiraUserId: 1, onDate: "2026-13-40" });
    expect(res.status).toBe(422);
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
  });

  it("422s when jiraUserId does not exist", async () => {
    db.on("jiraUser.findUnique", null);
    const res = await post({ jiraUserId: 99, onDate: "2026-09-01" });
    expect(res.status).toBe(422);
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
    expect(bumpCacheVersion).not.toHaveBeenCalled();
  });

  it("upserts a single onDate with default annual reason", async () => {
    const onDate = new Date("2026-09-01T00:00:00.000Z");
    db.on("jiraUser.findUnique", { id: 7 });
    db.on("personLeaveDay.upsert", {});
    db.on("auditLog.create", {});

    const first = await post({ jiraUserId: 7, onDate: "2026-09-01" });
    expect(first.status).toBe(200);
    const second = await post({ jiraUserId: 7, onDate: "2026-09-01", reason: "sick" });
    expect(second.status).toBe(200);

    const writes = db.calls.filter((c) => c.key === "personLeaveDay.upsert");
    expect(writes).toHaveLength(2);
    expect(writes[0].args[0]).toMatchObject({
      where: { jiraUserId_onDate: { jiraUserId: 7, onDate } },
      create: { jiraUserId: 7, onDate, reason: "annual", otherNote: "" },
      update: { reason: "annual", otherNote: "" },
    });
    expect(writes[1].args[0]).toMatchObject({
      update: { reason: "sick", otherNote: "" },
    });
    expect(bumpCacheVersion).toHaveBeenCalled();
  });

  it("upserts each day in startDate..endDate", async () => {
    db.on("jiraUser.findUnique", { id: 7 });
    db.on("personLeaveDay.upsert", {});
    db.on("auditLog.create", {});
    const res = await post({
      jiraUserId: 7,
      startDate: "2026-01-05",
      endDate: "2026-01-07",
      reason: "maternity",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      saved: 3,
      startDate: "2026-01-05",
      endDate: "2026-01-07",
      reason: "maternity",
    });
    const writes = db.calls.filter((c) => c.key === "personLeaveDay.upsert");
    expect(writes).toHaveLength(3);
    expect(
      writes.map((w) => (w.args[0] as { create: { onDate: Date } }).create.onDate.toISOString().slice(0, 10))
    ).toEqual(["2026-01-05", "2026-01-06", "2026-01-07"]);
  });

  it("422s other without a note", async () => {
    const res = await post({ jiraUserId: 7, onDate: "2026-09-01", reason: "other" });
    expect(res.status).toBe(422);
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
  });

  it("persists a note on sick leave", async () => {
    db.on("jiraUser.findUnique", { id: 7 });
    db.on("personLeaveDay.upsert", {});
    db.on("auditLog.create", {});
    const res = await post({
      jiraUserId: 7,
      onDate: "2026-09-01",
      reason: "sick",
      otherNote: "flu",
    });
    expect(res.status).toBe(200);
    const write = db.calls.find((c) => c.key === "personLeaveDay.upsert")?.args[0] as {
      create: { reason: string; otherNote: string };
    };
    expect(write.create).toMatchObject({ reason: "sick", otherNote: "flu" });
  });

  it("422s when endDate is before startDate", async () => {
    const res = await post({
      jiraUserId: 7,
      startDate: "2026-01-10",
      endDate: "2026-01-01",
    });
    expect(res.status).toBe(422);
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
  });
});

describe("GET /api/settings/person-leave", () => {
  it("joins jira user name and orders onDate desc", async () => {
    db.on("personLeaveDay.findMany", [
      {
        id: 2,
        jiraUserId: 7,
        onDate: new Date("2026-09-02T00:00:00.000Z"),
        jiraUser: { name: "Alice" },
      },
    ]);
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      success: true,
      days: [
        {
          id: 2,
          jiraUserId: 7,
          onDate: "2026-09-02",
          name: "Alice",
          reason: "annual",
          otherNote: "",
        },
      ],
    });
    expect(db.calls.find((c) => c.key === "personLeaveDay.findMany")?.args[0]).toMatchObject({
      orderBy: { onDate: "desc" },
    });
  });

  it("scopes a manager GET to their visible jira users", async () => {
    currentUser.mockResolvedValue(manager);
    actorContext = scopedActor([7, 8]);
    db.on("personLeaveDay.findMany", []);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(db.calls.find((c) => c.key === "personLeaveDay.findMany")?.args[0]).toMatchObject({
      where: { jiraUserId: { in: [7, 8] } },
    });
  });
});

describe("DELETE /api/settings/person-leave", () => {
  it("404s when the row is missing", async () => {
    db.on("personLeaveDay.findUnique", null);
    const res = await DELETE(
      new NextRequest("http://localhost/api/settings/person-leave?id=99", { method: "DELETE" })
    );
    expect(res.status).toBe(404);
    expect(db.callKeys()).not.toContain("personLeaveDay.delete");
    expect(bumpCacheVersion).not.toHaveBeenCalled();
  });

  it("deletes by JSON id, bumps cache, and writes an audit row", async () => {
    const existing = {
      id: 4,
      jiraUserId: 7,
      onDate: new Date("2026-09-01T00:00:00.000Z"),
    };
    db.on("personLeaveDay.findUnique", existing);
    db.on("personLeaveDay.delete", existing);
    db.on("auditLog.create", {});

    const res = await DELETE(
      new NextRequest("http://localhost/api/settings/person-leave", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: 4 }),
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, deleted: 1 });
    expect(db.calls.find((c) => c.key === "personLeaveDay.delete")?.args[0]).toEqual({
      where: { id: 4 },
    });
    expect(bumpCacheVersion).toHaveBeenCalled();
    const audit = db.calls.find((c) => c.key === "auditLog.create")?.args[0] as {
      data: { action: string; details: string };
    };
    expect(audit.data.action).toBe("performance.person_leave_updated");
    expect(JSON.parse(audit.data.details)).toMatchObject({
      op: "delete",
      id: 4,
      jiraUserId: 7,
      onDate: "2026-09-01",
    });
  });

  it("403s when a manager deletes leave outside their visibility", async () => {
    currentUser.mockResolvedValue(manager);
    actorContext = scopedActor([7]);
    db.on("personLeaveDay.findUnique", {
      id: 4,
      jiraUserId: 99,
      onDate: new Date("2026-09-01T00:00:00.000Z"),
    });
    const res = await DELETE(
      new NextRequest("http://localhost/api/settings/person-leave?id=4", { method: "DELETE" })
    );
    expect(res.status).toBe(403);
    expect(db.callKeys()).not.toContain("personLeaveDay.delete");
  });

  it("deletes inclusive ranges", async () => {
    db.on("personLeaveDay.deleteMany", { count: 3 });
    db.on("auditLog.create", {});
    const res = await DELETE(
      new NextRequest("http://localhost/api/settings/person-leave", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ranges: [{ jiraUserId: 7, startDate: "2026-01-05", endDate: "2026-01-07" }],
        }),
      })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, deleted: 3 });
    expect(db.calls.find((c) => c.key === "personLeaveDay.deleteMany")?.args[0]).toMatchObject({
      where: { jiraUserId: 7 },
    });
  });
});

describe("PATCH /api/settings/person-leave", () => {
  function patch(body: unknown) {
    return PATCH(
      new NextRequest("http://localhost/api/settings/person-leave", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
    );
  }

  it("updates reason on stored days in the windows", async () => {
    db.on("personLeaveDay.updateMany", { count: 2 });
    db.on("auditLog.create", {});
    const res = await patch({
      reason: "sick",
      ranges: [{ jiraUserId: 7, startDate: "2026-01-05", endDate: "2026-01-07" }],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, updated: 2 });
    expect(db.calls.find((c) => c.key === "personLeaveDay.updateMany")?.args[0]).toMatchObject({
      data: { reason: "sick", otherNote: "" },
    });
  });

  it("403s when a manager patches someone outside visibility", async () => {
    currentUser.mockResolvedValue(manager);
    actorContext = scopedActor([7]);
    const res = await patch({
      reason: "sick",
      ranges: [{ jiraUserId: 99, startDate: "2026-01-05", endDate: "2026-01-05" }],
    });
    expect(res.status).toBe(403);
    expect(db.callKeys()).not.toContain("personLeaveDay.updateMany");
  });

  it("persists a note on sick leave", async () => {
    db.on("personLeaveDay.updateMany", { count: 1 });
    db.on("auditLog.create", {});
    const res = await patch({
      reason: "sick",
      otherNote: "flu",
      ranges: [{ jiraUserId: 7, startDate: "2026-01-05", endDate: "2026-01-05" }],
    });
    expect(res.status).toBe(200);
    expect(db.calls.find((c) => c.key === "personLeaveDay.updateMany")?.args[0]).toMatchObject({
      data: { reason: "sick", otherNote: "flu" },
    });
  });
});
