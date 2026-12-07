import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { testCfg, testJiraUser, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => undefined, setSetting: async () => undefined }));

let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));

const isSelfJiraUser = vi.fn();
vi.mock("@/lib/performance/visibility", () => ({ isSelfJiraUser: (...a: unknown[]) => isSelfJiraUser(...a) }));

const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { PUT } = await import("./route");
const { contentVersion } = await import("@/lib/performance/workloadAnalysisStore");
const { emptyProfile } = await import("@/lib/performance/workloadAnalysis");

const put = (body: unknown) =>
  PUT(
    new NextRequest("http://localhost/api/performance/workload-analysis/profile", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    })
  );

const argsOf = (key: string) => db.calls.filter((c) => c.key === key).map((c) => c.args[0] as Record<string, unknown>);
const wrote = () => db.callKeys().filter((k) => k.startsWith("workloadAnalysis") && !/\.find(Unique|Many)$/.test(k));

beforeEach(() => {
  db.reset();
  db.on("auditLog.create", {});
  db.on("workloadAnalysisProfile.upsert", {});
  db.on("workloadAnalysisRow.deleteMany", {});
  db.on("workloadAnalysisRow.createMany", {});
  db.on("workloadAnalysisProjectHour.deleteMany", {});
  db.on("workloadAnalysisProjectHour.createMany", {});
  db.on("$transaction", (ops: Promise<unknown>[]) => Promise.all(ops));
  // the sign-off check reads the stored ticks (and, only if there are any, the whole snapshot)
  db.on("workloadAnalysisProfile.findUnique", { departemen: "PTDD", acks: {} });
  db.on("workloadAnalysisProjectHour.findMany", []);
  db.on("workloadAnalysisRow.findMany", []);
  db.on("personCalendar.findUnique", null);
  db.on("user.findMany", []); // the active app users a typed signatory name can resolve to
  db.on("jiraUser.findFirst", null); // the person's own identity row: who the form is about
  isSelfJiraUser.mockReset();
  isSelfJiraUser.mockResolvedValue(false);
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ id: 42, role: "manager" }));
  actorContext = {
    cfg: testCfg(),
    jiraUsers: [testJiraUser({ id: 1, name: "Alice" }), testJiraUser({ id: 2, name: "Bob" })],
    roster: {} as ActorContext["roster"],
    visibleIds: [1],
  };
});

describe("PUT /api/performance/workload-analysis/profile", () => {
  it("403s without engineering access", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    expect((await put({ person: 1, profile: {} })).status).toBe(403);
    expect(wrote()).toEqual([]);
  });

  it("400s a non-JSON body", async () => {
    expect((await put("nope")).status).toBe(400);
  });

  it("saves a sanitized profile for anyone in scope, records the editor, and audits field names only", async () => {
    const res = await put({ person: 1, profile: { departemen: "  PTDD ", level: "4B", evil: "x", remark: "First Join" } });
    expect(res.status).toBe(200);
    const [upsert] = argsOf("workloadAnalysisProfile.upsert");
    expect(upsert.where).toEqual({ jiraUserId: 1 });
    expect(upsert.create).toMatchObject({ departemen: "PTDD", level: "4B", remark: "First Join", jabatan: "", updatedByUserId: 42 });
    expect(upsert.create).not.toHaveProperty("evil");
    expect(db.callKeys()).toContain("auditLog.create");
    // profile only: rows and project hours are untouched when not sent
    expect(wrote()).toEqual(["workloadAnalysisProfile.upsert"]);
  });

  it("saves sanitized project hours for the given year", async () => {
    const res = await put({
      person: 1,
      year: 2026,
      profile: {},
      project: { "E-1": { hour: "8", remark: "Feb - Mid April" }, "E-2": { hour: null, remark: "" } },
    });
    expect(res.status).toBe(200);
    expect(argsOf("workloadAnalysisProjectHour.deleteMany")[0]).toEqual({ where: { jiraUserId: 1, year: 2026 } });
    expect(argsOf("workloadAnalysisProjectHour.createMany")[0].data).toEqual([
      { jiraUserId: 1, year: 2026, epicName: "E-1", hour: 8, remark: "Feb - Mid April", updatedByUserId: 42 },
    ]);
  });

  it("saves sanitized typed rows for the manual sections, per person", async () => {
    const res = await put({
      person: 1,
      year: 2026,
      profile: {},
      sections: { daily: [{ text: " Standup ", hour: "0.5" }, {}], project: [{ text: "ignored", hour: 9 }] },
    });
    expect(res.status).toBe(200);
    expect(argsOf("workloadAnalysisRow.deleteMany")[0]).toEqual({ where: { jiraUserId: 1, year: 2026 } });
    expect(argsOf("workloadAnalysisRow.createMany")[0].data).toEqual([
      { jiraUserId: 1, year: 2026, sectionId: "daily", position: 0, text: "Standup", hour: 0.5, remark: "", source: "manual", updatedByUserId: 42 },
    ]);
  });

  it("saves first join and resign date, and rejects resigning before joining", async () => {
    expect((await put({ person: 1, profile: { firstJoin: "2025-12-01", resignDate: "2026-06-30" } })).status).toBe(200);
    expect(argsOf("workloadAnalysisProfile.upsert")[0].create).toMatchObject({
      firstJoin: new Date("2025-12-01T00:00:00.000Z"),
      resignDate: new Date("2026-06-30T00:00:00.000Z"),
    });
    db.calls.length = 0;
    const bad = await put({ person: 1, profile: { firstJoin: "2026-06-30", resignDate: "2025-12-01" } });
    expect(bad.status).toBe(422);
    expect(wrote()).toEqual([]);
  });

  it("remembers the calendar toggle per person", async () => {
    await put({ person: 1, profile: { useCalendar: true } });
    expect(argsOf("workloadAnalysisProfile.upsert")[0].create).toMatchObject({ useCalendar: true });
    db.calls.length = 0;
    await put({ person: 1, profile: { useCalendar: "true" } });
    expect(argsOf("workloadAnalysisProfile.upsert")[0].create).toMatchObject({ useCalendar: false });
  });

  it("422s typed rows without a valid year too, writing nothing", async () => {
    const res = await put({ person: 1, profile: {}, sections: { daily: [{ text: "x", hour: 1 }] } });
    expect(res.status).toBe(422);
    expect(wrote()).toEqual([]);
  });

  it("keeps each year's typed rows separate: saving 2025 never touches 2026", async () => {
    await put({ person: 1, year: 2025, profile: {}, sections: { daily: [{ text: "Old standup", hour: 1 }] } });
    expect(argsOf("workloadAnalysisRow.deleteMany")).toEqual([{ where: { jiraUserId: 1, year: 2025 } }]);
    expect((argsOf("workloadAnalysisRow.createMany")[0].data as { year: number }[]).every((r) => r.year === 2025)).toBe(true);
  });

  it("422s project data without a valid year, writing nothing", async () => {
    const res = await put({ person: 1, profile: { departemen: "x" }, project: { "E-1": { hour: 1 } } });
    expect(res.status).toBe(422);
    expect(wrote()).toEqual([]);
  });

  it("404s a person outside the viewer's scope and writes nothing", async () => {
    const res = await put({ person: 2, profile: { departemen: "x" } });
    expect(res.status).toBe(404);
    expect(wrote()).toEqual([]);
  });

  it("answers a transaction that timed out waiting for another save of the same person with the same 503", async () => {
    db.on("workloadAnalysisProfile.upsert", () => {
      throw new Prisma.PrismaClientKnownRequestError("Transaction API error", { code: "P2028", clientVersion: "6" });
    });
    expect((await put({ person: 1, profile: { departemen: "x" } })).status).toBe(503);
  });

  it("answers a busy database (pool timeout) with a clear 503, not a bare 500", async () => {
    db.on("workloadAnalysisProfile.upsert", () => {
      throw new Prisma.PrismaClientKnownRequestError("Timed out fetching a new connection", { code: "P2024", clientVersion: "6" });
    });
    const res = await put({ person: 1, profile: { departemen: "x" } });
    expect(res.status).toBe(503);
    expect((await res.json()).message).toMatch(/busy.*Save details again/i);
  });

  it("answers any other failure with a JSON 500 that leaks nothing", async () => {
    db.on("workloadAnalysisProfile.upsert", () => {
      throw new Error("connection string postgresql://user:pw@host/db failed");
    });
    const res = await put({ person: 1, profile: { departemen: "x" } });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("postgresql");
  });

  describe("sign-offs", () => {
    const tick = { at: "2026-10-25T08:00:00.000Z", by: "Emile" };
    const signed = (profile: Record<string, unknown> = { departemen: "PTDD" }) =>
      db.on("workloadAnalysisProfile.findUnique", { ...profile, acks: { "2026": { creator: tick }, "2025": { creator: tick } } });
    const upsertAcks = () =>
      argsOf("workloadAnalysisProfile.upsert").filter((c) => !!(c.update as { acks?: unknown }).acks && Object.keys(c.update as object).length === 1);

    it("clears that year's ticks when a save changes the form, and says so", async () => {
      signed();
      const res = await put({ person: 1, year: 2026, profile: { departemen: "QA" } });
      const body = await res.json();
      expect(body.acksCleared).toBe(true);
      expect(body.acks).toEqual({});
      expect(upsertAcks()[0].update).toEqual({ acks: { "2025": { creator: tick } } }); // 2025's stay
    });

    it("keeps the ticks when the save changes nothing a signatory signed", async () => {
      signed();
      const same = await (await put({ person: 1, year: 2026, profile: { departemen: "PTDD" } })).json();
      expect(same.acksCleared).toBe(false);
      expect(same.acks).toEqual({ creator: tick });
      const toggle = await (await put({ person: 1, year: 2026, profile: { departemen: "PTDD", useCalendar: true } })).json();
      expect(toggle.acksCleared).toBe(false); // the calendar toggle is not content
      expect(upsertAcks()).toEqual([]);
    });

    it("clears them when the year's typed rows change, but not for a save that carries no rows", async () => {
      signed();
      db.on("workloadAnalysisRow.findMany", [{ sectionId: "daily", position: 0, text: "Standup", hour: 0.25, remark: "", source: "manual" }]);
      const withRows = await (await put({ person: 1, year: 2026, profile: { departemen: "PTDD" }, sections: { daily: [{ text: "Standup", hour: 1 }] } })).json();
      expect(withRows.acksCleared).toBe(true);
      signed();
      const noRows = await (await put({ person: 1, year: 2026, profile: { departemen: "PTDD" } })).json();
      expect(noRows.acksCleared).toBe(false);
    });

    it("does nothing about ticks when there are none", async () => {
      const body = await (await put({ person: 1, year: 2026, profile: { departemen: "QA" } })).json();
      expect(body.acksCleared).toBe(false);
      expect(upsertAcks()).toEqual([]);
    });

    it("returns which boxes this viewer may tick, from the users just linked", async () => {
      currentUser.mockResolvedValue(testUser({ id: 42, name: "Emile Francois", role: "manager" }));
      db.on("user.findMany", [{ id: 42, name: "Emile Francois", email: "e@x.id" }, { id: 9, name: "Rizky Darmawan", email: "r@x.id" }]);
      db.on("jiraUser.findFirst", { appUserId: 42, email: null }); // Emile may name himself Creator on his own form
      const body = await (await put({ person: 1, profile: { creator: "Emile", verifier: "AI", approver: "Rizky Darmawan" } })).json();
      expect(body.ackAllowed).toEqual({ creator: true, verifier: false, approver: false });
      currentUser.mockResolvedValue(testUser({ id: 1, name: "Boss", role: "admin" }));
      const admin = await (await put({ person: 1, profile: { creator: "Emile", verifier: "AI", approver: "R" } })).json();
      expect(admin.ackAllowed).toEqual({ creator: true, verifier: true, approver: true });
    });
  });

  describe("signatory assignment", () => {
    const users = [
      { id: 42, name: "Emile Francois", email: "emile@x.id" },
      { id: 9, name: "Rizky Darmawan", email: "rizky@x.id" },
      { id: 7, name: "Dewi Lestari", email: "dewi.l@x.id" },
      { id: 8, name: "Dewi Anggraini", email: "dewi.a@x.id" },
    ];
    const upserts = () => argsOf("workloadAnalysisProfile.upsert").map((u) => u.update as Record<string, unknown>);
    beforeEach(() => {
      db.on("user.findMany", users);
      currentUser.mockResolvedValue(testUser({ id: 42, name: "Emile Francois", role: "manager" }));
    });

    it("refuses a non-admin who names themselves as verifier or approver, and writes nothing", async () => {
      for (const role of ["verifier", "approver"]) {
        const res = await put({ person: 1, year: 2026, profile: { [role]: "Emile Francois" } });
        expect(res.status).toBe(403);
        expect((await res.json()).message).toMatch(/can't name yourself/i);
      }
      expect(wrote()).toEqual([]);
    });

    it("also refuses a looser spelling that resolves to the editor", async () => {
      expect((await put({ person: 1, profile: { approver: "Emile" } })).status).toBe(403);
      expect(wrote()).toEqual([]);
    });

    it("lets a non-admin name someone else, binding that person's user id", async () => {
      expect((await put({ person: 1, profile: { approver: "Rizky Darmawan" } })).status).toBe(200);
      expect(upserts()[0]).toMatchObject({ approver: "Rizky Darmawan", approverUserId: 9, verifierUserId: null, creatorUserId: null });
    });

    it("leaves the box unlinked when the name matches nobody, or more than one person", async () => {
      await put({ person: 1, profile: { verifier: "AI", approver: "Dewi" } });
      expect(upserts()[0]).toMatchObject({ verifierUserId: null, approverUserId: null });
    });

    it("lets a person name themselves as creator on their own form only", async () => {
      db.on("jiraUser.findFirst", { appUserId: 42, email: null }); // person 1 IS the editor
      expect((await put({ person: 1, profile: { creator: "Emile Francois" } })).status).toBe(200);
      expect(upserts()[0]).toMatchObject({ creatorUserId: 42 });
      db.on("jiraUser.findFirst", { appUserId: 99, email: null }); // someone else's form
      expect((await put({ person: 1, profile: { creator: "Emile Francois" } })).status).toBe(403);
    });

    it("lets an admin assign anyone, themselves included", async () => {
      currentUser.mockResolvedValue(testUser({ id: 42, name: "Emile Francois", role: "admin" }));
      expect((await put({ person: 1, profile: { approver: "Emile Francois" } })).status).toBe(200);
      expect(upserts()[0]).toMatchObject({ approverUserId: 42 });
    });

    it("does not reject a save that leaves an existing signatory untouched, even if that signatory is the editor", async () => {
      db.on("workloadAnalysisProfile.findUnique", { departemen: "PTDD", approver: "Emile Francois", approverUserId: 42, acks: {} });
      expect((await put({ person: 1, profile: { departemen: "QA", approver: "Emile Francois" } })).status).toBe(200);
      expect(upserts()[0]).toMatchObject({ approverUserId: 42 }); // stays as an admin set it
    });

    it("keeps an unchanged legacy name unlinked for a non-admin, and links it when an admin saves", async () => {
      db.on("workloadAnalysisProfile.findUnique", { approver: "Rizky Darmawan", approverUserId: null, acks: {} });
      await put({ person: 1, profile: { approver: "Rizky Darmawan" } });
      expect(upserts()[0]).toMatchObject({ approverUserId: null });
      currentUser.mockResolvedValue(testUser({ id: 1, name: "Boss", role: "admin" }));
      await put({ person: 1, profile: { approver: "Rizky Darmawan" } });
      expect(upserts()[1]).toMatchObject({ approverUserId: 9 });
    });

    it("a refused self-nomination leaves the year's existing ticks alone", async () => {
      db.on("workloadAnalysisProfile.findUnique", { approver: "Rizky Darmawan", approverUserId: 9, acks: { "2026": { approver: { at: "2026-10-25T08:00:00.000Z", by: "Rizky Darmawan" } } } });
      expect((await put({ person: 1, year: 2026, profile: { approver: "Emile Francois" } })).status).toBe(403);
      expect(wrote()).toEqual([]); // nothing, not even the tick-clearing write
    });

    it("refuses a non-admin who makes the person the form is about its Verifier or Approver, but allows Creator", async () => {
      db.on("jiraUser.findFirst", { appUserId: 9, email: null }); // person 1 is Rizky (user 9)
      for (const role of ["verifier", "approver"]) {
        const res = await put({ person: 1, profile: { [role]: "Rizky Darmawan" } });
        expect(res.status, role).toBe(403);
        expect((await res.json()).message).toMatch(/person this form is about/);
      }
      expect(wrote()).toEqual([]);
      expect((await put({ person: 1, profile: { creator: "Rizky Darmawan" } })).status).toBe(200);
      expect(upserts()[0]).toMatchObject({ creatorUserId: 9 });
    });

    it("recognises the form's person by email too, not only by a linked account", async () => {
      db.on("jiraUser.findFirst", { appUserId: null, email: "RIZKY@x.id" });
      expect((await put({ person: 1, profile: { approver: "Rizky Darmawan" } })).status).toBe(403);
    });

    it("lets an admin make the form's own person a signatory", async () => {
      currentUser.mockResolvedValue(testUser({ id: 1, name: "Boss", role: "admin" }));
      db.on("jiraUser.findFirst", { appUserId: 9, email: null });
      expect((await put({ person: 1, profile: { approver: "Rizky Darmawan" } })).status).toBe(200);
      expect(upserts()[0]).toMatchObject({ approverUserId: 9 });
    });

    it("an admin's save re-links a box whose linked account is no longer active, and clears that year's tick", async () => {
      currentUser.mockResolvedValue(testUser({ id: 1, name: "Boss", role: "admin" }));
      const tick = { at: "2026-10-25T08:00:00.000Z", by: "Rizky Darmawan", byUserId: 55 };
      // The name on the form is unchanged; it was linked to user 55, who has since been deactivated.
      db.on("workloadAnalysisProfile.findUnique", { approver: "Rizky Darmawan", approverUserId: 55, acks: { "2026": { approver: tick } } });
      const body = await (await put({ person: 1, year: 2026, profile: { approver: "Rizky Darmawan" } })).json();
      expect(upserts().some((u) => u.approverUserId === 9)).toBe(true);
      expect(body.acksCleared).toBe(true); // same display name, different account: the old tick must not carry over
      expect(body.acks).toEqual({});
    });

    it("a non-admin's save never re-links an existing box, even when its account is inactive", async () => {
      db.on("workloadAnalysisProfile.findUnique", { approver: "Rizky Darmawan", approverUserId: 55, acks: {} });
      await put({ person: 1, profile: { approver: "Rizky Darmawan" } });
      expect(upserts()[0]).toMatchObject({ approverUserId: 55 });
    });

    it("duplicate names leave the box unlinked, so only an admin can tick it", async () => {
      db.on("user.findMany", [...users, { id: 10, name: "Rizky Darmawan", email: "rizky2@x.id" }]);
      await put({ person: 1, profile: { approver: "Rizky Darmawan" } });
      expect(upserts()[0]).toMatchObject({ approverUserId: null });
    });

    it("runs the read, the tick-clearing and the writes under one per-person lock, in one transaction", async () => {
      db.on("workloadAnalysisProfile.findUnique", { approver: "Rizky Darmawan", approverUserId: 9, acks: { "2026": { approver: { at: "2026-10-25T08:00:00.000Z", by: "R" } } } });
      await put({ person: 1, year: 2026, profile: { approver: "" }, sections: {} });
      const keys = db.callKeys();
      const start = keys.indexOf("$transaction");
      expect(keys.slice(start, start + 3)).toEqual(["$transaction", "$personLock", "workloadAnalysisProfile.findUnique"]); // lock before the first read
      // nothing the save does touches the database outside that transaction
      const lock = keys.indexOf("$personLock");
      expect(keys.slice(0, start).filter((k) => k.startsWith("workloadAnalysis"))).toEqual([]);
      expect(keys.slice(lock).filter((k) => k === "$transaction")).toEqual([]);
    });

    it("with no year given, a changed signatory (by an admin) clears every year's ticks", async () => {
      currentUser.mockResolvedValue(testUser({ id: 1, name: "Boss", role: "admin" }));
      const tick = { at: "2026-10-25T08:00:00.000Z", by: "R" };
      db.on("workloadAnalysisProfile.findUnique", { approver: "Rizky Darmawan", approverUserId: 9, acks: { "2025": { approver: tick }, "2026": { approver: tick } } });
      const body = await (await put({ person: 1, profile: { approver: "" } })).json();
      expect(body.acksCleared).toBe(false); // no year, so no year to report on
      expect(upserts().some((u) => JSON.stringify(u.acks) === "{}")).toBe(true);
    });

    it("reports which saved signatories are still unlinked (named, but no account resolved)", async () => {
      const body = await (await put({ person: 1, profile: { creator: "Rizky Darmawan", verifier: "Nobody Known", approver: "" } })).json();
      expect(body.unlinkedSignatories).toEqual(["verifier"]);
    });

    it("returns the version of the saved form, read back from storage after the writes", async () => {
      const body = await (await put({ person: 1, year: 2026, profile: { approver: "Rizky Darmawan" } })).json();
      expect(body.formVersion).toMatch(/^[0-9a-f]{20}$/);
      // loadFormState runs twice under the lock: before the writes (to decide) and after (for the version)
      const reads = db.callKeys().filter((k) => k === "workloadAnalysisProfile.findUnique");
      expect(reads).toHaveLength(2);
    });

    it("clears the link when an admin empties the name, and the box's ticks with it", async () => {
      currentUser.mockResolvedValue(testUser({ id: 1, name: "Boss", role: "admin" }));
      db.on("workloadAnalysisProfile.findUnique", { approver: "Rizky Darmawan", approverUserId: 9, acks: { "2026": { approver: { at: "2026-10-25T08:00:00.000Z", by: "Rizky Darmawan", byUserId: 9 } } } });
      const body = await (await put({ person: 1, year: 2026, profile: { approver: "" } })).json();
      expect(body.acksCleared).toBe(true);
      expect(upserts().some((u) => u.approverUserId === null)).toBe(true);
    });

  });

  describe("signatory policy: acknowledged boxes, evidence, and linking an unlinked box", () => {
    const tick = (over: Record<string, unknown> = {}) => ({ at: "2026-10-25T08:00:00.000Z", by: "Rizky Darmawan", ...over });
    const users = [
      { id: 42, name: "Emile Francois", email: "emile@x.id" },
      { id: 9, name: "Rizky Darmawan", email: "rizky@x.id" },
      { id: 10, name: "Budi Santoso", email: "budi@x.id" },
    ];
    // The content version a tick records, for the form as these tests save it (only the approver filled in).
    const cv = contentVersion({ profile: { ...emptyProfile(), approver: "Rizky Darmawan" }, entries: {}, rows: {} });
    const upserts = () => argsOf("workloadAnalysisProfile.upsert").map((u) => u.update as Record<string, unknown>);
    const audits = (action: string) => argsOf("auditLog.create").map((c) => c.data as { userId: number; action: string; details: string }).filter((d) => d.action === action).map((d) => ({ userId: d.userId, ...JSON.parse(d.details) }));
    const stored = (row: Record<string, unknown>) => db.on("workloadAnalysisProfile.findUnique", { approver: "Rizky Darmawan", approverUserId: 9, ...row });
    const asAdmin = () => currentUser.mockResolvedValue(testUser({ id: 1, name: "Boss", role: "admin" }));
    beforeEach(() => {
      db.on("user.findMany", users);
      currentUser.mockResolvedValue(testUser({ id: 42, name: "Emile Francois", role: "manager" }));
    });

    it("a non-admin cannot replace or remove a signatory who has acknowledged, in any year, and nothing is written", async () => {
      stored({ acks: { "2025": { approver: tick({ byUserId: 9 }) } } }); // acknowledged for 2025; the form being saved is 2026
      for (const next of ["Budi Santoso", ""]) {
        const res = await put({ person: 1, year: 2026, profile: { approver: next } });
        expect(res.status, JSON.stringify(next)).toBe(403);
        expect((await res.json()).message).toMatch(/only an admin can replace or remove/);
      }
      expect(wrote()).toEqual([]);
      expect(audits("workload_analysis.signatory_changed")).toEqual([]);
    });

    it("a non-admin may still save the form when the acknowledged signatory is unchanged, and may change a box nobody has acknowledged", async () => {
      stored({ creator: "", acks: { "2026": { approver: tick({ byUserId: 9, contentVersion: cv }) } } });
      expect((await put({ person: 1, year: 2026, profile: { approver: "Rizky Darmawan", remark: "x" } })).status).toBe(200);
      expect((await put({ person: 1, year: 2026, profile: { approver: "Rizky Darmawan", verifier: "Budi Santoso" } })).status).toBe(200);
    });

    it("an admin replaces an acknowledged signatory: the box's ticks go in every year, and the change is audited with both ids", async () => {
      asAdmin();
      stored({ acks: { "2025": { approver: tick({ byUserId: 9 }) }, "2026": { approver: tick({ byUserId: 9, contentVersion: cv }), creator: tick({ by: "Emile", byUserId: 42 }) } }, creator: "Emile Francois", creatorUserId: 42 });
      const body = await (await put({ person: 1, year: 2026, profile: { creator: "Emile Francois", approver: "Budi Santoso" } })).json();
      expect(body.acksCleared).toBe(true);
      expect(upserts().some((u) => u.approverUserId === 10)).toBe(true);
      const [change] = audits("workload_analysis.signatory_changed");
      expect(change).toMatchObject({ userId: 1, jiraUserId: 1, role: "approver", kind: "replaced", previousUserId: 9, nextUserId: 10 });
      // the assignment's own record lists everything that box lost: the saved year's tick (the form changed in the same save)
      // and the other year's (the assignment changed), each with its reason
      expect(change.removedAcks.map((e: { year: number; reason: string }) => `${e.year}:${e.reason}`).sort()).toEqual(["2025:assignment_changed", "2026:content_changed"]);
      expect(change.removedAcks.find((e: { year: number }) => e.year === 2025)).toMatchObject({ role: "approver", byUserId: 9 });
      // …and the saved year's ticks (both boxes) are also recorded on their own
      const cleared = audits("workload_analysis.acknowledgements_cleared")[0];
      expect(cleared.removedAcks.map((e: { year: number; role: string; reason: string }) => `${e.year}:${e.role}:${e.reason}`).sort()).toEqual(["2026:approver:content_changed", "2026:creator:content_changed"]);
      expect(upserts().some((u) => JSON.stringify(u.acks) === "{}")).toBe(true); // nothing is left standing
    });

    it("assigning an empty box and removing a signatory are audited with their kinds", async () => {
      stored({ approver: "", approverUserId: null, acks: {} });
      await put({ person: 1, year: 2026, profile: { approver: "Rizky Darmawan" } });
      expect(audits("workload_analysis.signatory_changed")[0]).toMatchObject({ userId: 42, kind: "assigned", previousUserId: null, nextUserId: 9 });
      db.calls.length = 0;
      asAdmin();
      stored({ acks: {} });
      await put({ person: 1, year: 2026, profile: { approver: "" } });
      expect(audits("workload_analysis.signatory_changed")[0]).toMatchObject({ userId: 1, kind: "removed", previousUserId: 9, nextUserId: null });
    });

    it("a save that changes no assignment writes no assignment audit", async () => {
      stored({ acks: {} });
      await put({ person: 1, year: 2026, profile: { approver: "Rizky Darmawan", remark: "x" } });
      expect(audits("workload_analysis.signatory_changed")).toEqual([]);
    });

    describe("an admin links a box that had no link, over an existing acknowledgement", () => {
      const unlinked = (acks: Record<string, unknown>) => stored({ approverUserId: null, acks });
      const link = async () => (await put({ person: 1, year: 2026, profile: { approver: "Rizky Darmawan" } })).json();
      beforeEach(() => asAdmin());

      it("keeps it when the recorded actor is the newly linked user (by id) and the content is the content acknowledged", async () => {
        unlinked({ "2026": { approver: tick({ byUserId: 9, contentVersion: cv }) } });
        const body = await link();
        expect(body.acks.approver).toBeDefined();
        expect(body.acksCleared).toBe(false);
        const [change] = audits("workload_analysis.signatory_changed");
        expect(change).toMatchObject({ kind: "linked", previousUserId: null, nextUserId: 9 });
        expect(change.keptAcks[0]).toMatchObject({ year: 2026, byUserId: 9, reason: "matched" });
        expect(body.acksToRenew).toBe(0);
        expect(change.removedAcks).toEqual([]);
      });

      it.each([
        ["the recorded actor is a different user (an admin ticked an unlinked box)", { byUserId: 1, contentVersion: cv }, "actor_mismatch"],
        ["only a display name was recorded, even one that matches exactly one user", { by: "Rizky Darmawan" }, "actor_unknown"],
        ["no identity at all was recorded", { by: "" }, "actor_unknown"],
        ["the actor matches but no content version was recorded", { byUserId: 9 }, "version_unknown"],
        ["the actor matches but the content is no longer what was acknowledged", { byUserId: 9, contentVersion: "0".repeat(20) }, "version_changed"],
      ])("requires a fresh acknowledgement when %s", async (_label, over, reason) => {
        unlinked({ "2026": { approver: tick(over) } });
        const body = await link();
        expect(body.acks).toEqual({});
        const [change] = audits("workload_analysis.signatory_changed");
        expect(change.removedAcks[0]).toMatchObject({ year: 2026, role: "approver", reason }); // the evidence is kept in the audit log
        expect(body.acksToRenew).toBe(1); // and the admin is told it must be given again
        expect(change.keptAcks).toEqual([]);
        expect(upserts().some((u) => u.approverUserId === 9)).toBe(true); // the link itself still happens
      });

      it("an ambiguous name does not link the box, so the acknowledgement is left exactly as it was", async () => {
        db.on("user.findMany", [...users, { id: 11, name: "Rizky Darmawan", email: "rizky2@x.id" }]);
        unlinked({ "2026": { approver: tick({ byUserId: 9, contentVersion: cv }) } });
        const body = await link();
        expect(body.acks.approver).toBeDefined();
        expect(upserts().every((u) => u.approverUserId === null)).toBe(true);
        expect(audits("workload_analysis.signatory_changed")).toEqual([]);
      });

      it("judges each year's tick on that year's own content", async () => {
        db.on("workloadAnalysisRow.findMany", (a: { where: { year: number } }) => (a.where.year === 2025 ? [{ sectionId: "daily", position: 0, text: "Standup", hour: 1, remark: "", source: "manual" }] : []));
        // 2025's stored rows differ from what the tick covered; 2026's tick covered the saved (empty) content
        unlinked({ "2025": { approver: tick({ byUserId: 9, contentVersion: cv }) }, "2026": { approver: tick({ byUserId: 9, contentVersion: cv }) } });
        const body = await (await put({ person: 1, year: 2026, profile: { approver: "Rizky Darmawan" }, sections: {} })).json();
        const [change] = audits("workload_analysis.signatory_changed");
        expect(change.removedAcks.map((e: { year: number; reason: string }) => `${e.year}:${e.reason}`)).toEqual(["2025:version_changed"]);
        expect(body.acks.approver).toBeDefined();
      });
    });
  });

  it("lets a plain user save for someone in their scope, and refuses outside it", async () => {
    currentUser.mockResolvedValue(testUser({ id: 9, role: "user", extraPermissions: JSON.stringify(["access_performance"]) }));
    expect((await put({ person: 1, profile: { departemen: "x" } })).status).toBe(200);
    db.calls.length = 0;
    expect((await put({ person: 2, profile: { departemen: "x" } })).status).toBe(404);
    expect(wrote()).toEqual([]);
  });

  it("lets a viewer edit themselves even outside their scope", async () => {
    isSelfJiraUser.mockResolvedValue(true);
    expect((await put({ person: 2, profile: { departemen: "x" } })).status).toBe(200);
  });
});
