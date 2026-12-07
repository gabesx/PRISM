import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ActorContext } from "@/lib/performance/actor";
import {
  LEAVE_CSV_MAX_BYTES,
  type LeaveCsvRowError,
} from "@/lib/performance/leaveCsv";
import { testCfg, testRoster, testUser } from "@/lib/performance/test-fixtures";
import { createPrismaMock } from "@/test/harness";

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

const { POST } = await import("./route");

const admin = testUser({ id: 9, role: "admin" });
const manager = testUser({ id: 3, role: "manager" });
const header = "Person,From,Until,Reason,Notes";

function scopedActor(visibleIds: number[] | null): ActorContext {
  return {
    cfg: testCfg(),
    jiraUsers: [],
    roster: testRoster(),
    visibleIds,
  };
}

function postJson(body: unknown) {
  return POST(
    new NextRequest("http://localhost/api/settings/person-leave/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}

function registerPeople(people: { id: number; name: string }[] = [{ id: 7, name: "Alice" }]) {
  db.on("jiraUser.findMany", people);
}

beforeEach(() => {
  db.reset();
  bumpCacheVersion.mockClear();
  currentUser.mockReset();
  currentUser.mockResolvedValue(admin);
  actorContext = scopedActor(null);
});

describe("POST /api/settings/person-leave/import", () => {
  it("403s for a supervisor without writing leave", async () => {
    currentUser.mockResolvedValue(testUser({ role: "supervisor" }));

    const res = await postJson({
      csv: `${header}\nAlice,2026-01-06,2026-01-06,On leave,cuti`,
    });

    expect(res.status).toBe(403);
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
  });

  it("imports a visible manager row, audits it, and bumps the cache", async () => {
    currentUser.mockResolvedValue(manager);
    actorContext = scopedActor([7]);
    registerPeople();
    db.on("personLeaveDay.upsert", {});
    db.on("auditLog.create", {});

    const res = await postJson({
      csv: `${header}\nAlice,2026-01-06,2026-01-06,On leave,cuti`,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      savedRanges: 1,
      savedDays: 1,
      errorCount: 0,
      errors: [],
      cache: { version: 2 },
    });
    expect(db.calls.find((call) => call.key === "personLeaveDay.upsert")?.args[0]).toEqual({
      where: {
        jiraUserId_onDate: {
          jiraUserId: 7,
          onDate: new Date("2026-01-06T00:00:00.000Z"),
        },
      },
      create: {
        jiraUserId: 7,
        onDate: new Date("2026-01-06T00:00:00.000Z"),
        reason: "annual",
        otherNote: "cuti",
      },
      update: { reason: "annual", otherNote: "cuti" },
    });
    expect(bumpCacheVersion).toHaveBeenCalledOnce();

    const audit = db.calls.find((call) => call.key === "auditLog.create")?.args[0] as {
      data: { action: string; details: string };
    };
    expect(audit.data.action).toBe("performance.person_leave_updated");
    expect(JSON.parse(audit.data.details)).toEqual({
      op: "csv_import",
      savedRanges: 1,
      savedDays: 1,
      errorCount: 0,
      cacheVersion: 2,
    });
    expect(audit.data.details).not.toContain("Alice");
  });

  it("reports a manager row outside visibility without writing or bumping", async () => {
    currentUser.mockResolvedValue(manager);
    actorContext = scopedActor([8]);
    registerPeople([]);

    const res = await postJson({
      csv: `${header}\nAlice,2026-01-06,2026-01-06,annual,cuti`,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      savedRanges: 0,
      savedDays: 0,
      errorCount: 1,
      errors: [{ row: 2, message: expect.stringMatching(/not found|forbidden/i) }],
    });
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
    expect(bumpCacheVersion).not.toHaveBeenCalled();
  });

  it("imports good rows while returning invalid row errors", async () => {
    registerPeople();
    db.on("personLeaveDay.upsert", {});
    db.on("auditLog.create", {});

    const res = await postJson({
      csv: [
        header,
        "Alice,2026-01-06,2026-01-06,annual,cuti",
        'Alice,"January 6, 2026",2026-01-06,annual,cuti',
      ].join("\n"),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      savedRanges: number;
      savedDays: number;
      errorCount: number;
      errors: LeaveCsvRowError[];
    };
    expect(body).toMatchObject({
      savedRanges: 1,
      savedDays: 1,
      errorCount: 1,
    });
    expect(body.errors).toEqual([
      { row: 3, message: expect.stringMatching(/YYYY-MM-DD|date/i) },
    ]);
    expect(db.calls.filter((call) => call.key === "personLeaveDay.upsert")).toHaveLength(1);
  });

  it("bumps and audits after a later upsert fails, then continues importing", async () => {
    registerPeople();
    let upsertCount = 0;
    db.on("personLeaveDay.upsert", () => {
      upsertCount += 1;
      if (upsertCount === 2) throw new Error("write failed");
      return {};
    });
    db.on("auditLog.create", {});

    const res = await postJson({
      csv: [
        header,
        "Alice,2026-01-06,2026-01-06,annual,first",
        "Alice,2026-01-07,2026-01-07,sick,second",
        "Alice,2026-01-08,2026-01-08,annual,third",
      ].join("\n"),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      savedRanges: 2,
      savedDays: 2,
      errorCount: 1,
      // the raw DB error stays in the server log, not the response
      errors: [{ row: 3, message: "Failed to save leave range." }],
      cache: { version: 2 },
    });
    expect(db.calls.filter((call) => call.key === "personLeaveDay.upsert")).toHaveLength(3);
    expect(bumpCacheVersion).toHaveBeenCalledOnce();

    const audit = db.calls.find((call) => call.key === "auditLog.create")?.args[0] as {
      data: { details: string };
    };
    expect(JSON.parse(audit.data.details)).toMatchObject({
      savedRanges: 2,
      savedDays: 2,
      errorCount: 1,
      cacheVersion: 2,
    });
  });

  it("422s when required headers are missing", async () => {
    registerPeople();

    const res = await postJson({
      csv: "Person,From,Until\nAlice,2026-01-06,2026-01-06",
    });

    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      success: false,
      message: expect.stringMatching(/header|Reason|Notes/i),
    });
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
  });

  it.each([{ csv: "" }, {}])("400s when CSV text is empty or missing: %o", async (body) => {
    const res = await postJson(body);

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      success: false,
      message: "CSV text is required.",
    });
    expect(db.callKeys()).not.toContain("jiraUser.findMany");
  });

  it("413s when the CSV exceeds the UTF-8 byte limit", async () => {
    const res = await postJson({ csv: "a".repeat(LEAVE_CSV_MAX_BYTES + 1) });

    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      success: false,
      message: "CSV is at most 1 MB.",
    });
    expect(db.callKeys()).not.toContain("jiraUser.findMany");
  });

  it("returns success without cache work when every row is invalid", async () => {
    registerPeople();

    const res = await postJson({
      csv: `${header}\nAlice,not-a-date,2026-01-06,annual,cuti`,
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      success: true,
      savedRanges: 0,
      savedDays: 0,
      errorCount: 1,
      errors: [{ row: 2 }],
    });
    expect(db.callKeys()).not.toContain("personLeaveDay.upsert");
    expect(db.callKeys()).not.toContain("auditLog.create");
    expect(bumpCacheVersion).not.toHaveBeenCalled();
  });

  it("scopes the people query to a manager's visible ids", async () => {
    currentUser.mockResolvedValue(manager);
    actorContext = scopedActor([7, 8]);
    registerPeople([]);

    await postJson({ csv: `${header}\nNobody,2026-01-06,2026-01-06,annual,cuti` });

    expect(db.calls.find((call) => call.key === "jiraUser.findMany")?.args[0]).toEqual({
      where: {
        deletedAt: null,
        isActive: true,
        id: { in: [7, 8] },
      },
      select: { id: true, name: true },
    });
  });
});
