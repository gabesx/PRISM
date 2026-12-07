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
const { formVersion } = await import("@/lib/performance/workloadAnalysisStore");
const { profileFromRow, signatoryIdsFromRow } = await import("@/lib/performance/workloadAnalysis");

// The version of the form the signatory is looking at: computed from whatever the mocked row currently holds.
let storedRow: Record<string, unknown> = {};
const stored = (row: Record<string, unknown>) => {
  storedRow = row;
  db.on("workloadAnalysisProfile.findUnique", row);
};
const versionNow = () => formVersion({ profile: profileFromRow(storedRow), entries: {}, rows: {}, signatoryUserIds: signatoryIdsFromRow(storedRow) });
// Like the real form, a tick carries the version of the form it was given on, unless a test says otherwise.
const put = (body: unknown) =>
  PUT(
    new NextRequest("http://localhost/api/performance/workload-analysis/ack", {
      method: "PUT",
      body: typeof body === "string" ? body : JSON.stringify(typeof body === "object" && body && (body as { acknowledged?: unknown }).acknowledged === true && !("formVersion" in body) ? { ...body, formVersion: versionNow() } : body),
    })
  );
const argsOf = (key: string) => db.calls.filter((c) => c.key === key).map((c) => c.args[0] as Record<string, unknown>);
const ok = { person: 1, year: 2026 };

beforeEach(() => {
  db.reset();
  db.on("auditLog.create", {});
  db.on("workloadAnalysisProfile.upsert", {});
  // One stub answers every read of the row: names, links and acks.
  db.on("workloadAnalysisProjectHour.findMany", []);
  db.on("workloadAnalysisRow.findMany", []);
  stored({ creator: "Emile", verifier: "", approver: "Rizky Darmawan", creatorUserId: 42, verifierUserId: null, approverUserId: 9, acks: {} });
  isSelfJiraUser.mockReset();
  isSelfJiraUser.mockResolvedValue(false);
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ id: 42, name: "Emile Francois", role: "manager" }));
  actorContext = {
    cfg: testCfg(),
    jiraUsers: [testJiraUser({ id: 1, name: "Alice" }), testJiraUser({ id: 2, name: "Bob" })],
    roster: {} as ActorContext["roster"],
    visibleIds: [1],
  };
});

describe("PUT /api/performance/workload-analysis/ack", () => {
  it("403s without engineering access, 400s junk, 422s a bad role, flag or year", async () => {
    currentUser.mockResolvedValue(testUser({ role: "user" }));
    expect((await put({ ...ok, role: "creator", acknowledged: true })).status).toBe(403);
    currentUser.mockResolvedValue(testUser({ name: "Emile Francois", role: "manager" }));
    expect((await put("nope")).status).toBe(400);
    expect((await put({ ...ok, role: "boss", acknowledged: true })).status).toBe(422);
    expect((await put({ ...ok, role: "creator", acknowledged: "yes" })).status).toBe(422);
    expect((await put({ person: 1, role: "creator", acknowledged: true })).status).toBe(422); // no year
    expect(db.callKeys()).not.toContain("workloadAnalysisProfile.upsert");
  });

  it("lets a signatory tick their own box for a year, recording who and when", async () => {
    const res = await put({ ...ok, role: "creator", acknowledged: true });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.acks.creator.by).toBe("Emile Francois");
    expect(body.acks.creator.byUserId).toBe(42);
    expect(argsOf("workloadAnalysisProfile.upsert")[0].update).toEqual({ acks: { "2026": body.acks } });
    const audit = argsOf("auditLog.create")[0].data as { action: string; details: string };
    expect(audit.action).toBe("workload_analysis.acknowledged");
    expect(JSON.parse(audit.details)).toEqual({ jiraUserId: 1, role: "creator", year: 2026 });
  });

  it("a plain user can tick their own box when the person is in their scope, nobody else's", async () => {
    currentUser.mockResolvedValue(testUser({ id: 9, name: "Rizky Darmawan", role: "user", extraPermissions: JSON.stringify(["access_performance"]) }));
    expect((await put({ ...ok, role: "approver", acknowledged: true })).status).toBe(200); // "Rizky Darmawan" is the approver on the form
    expect((await put({ ...ok, role: "creator", acknowledged: true })).status).toBe(403); // "Emile" is not them
  });

  it("ignores how the typed name compares to the viewer's name: an unlinked box is admin-only", async () => {
    // Legacy or self-typed row: the name says Emile Francois, but nobody is linked.
    stored({ creator: "Emile Francois", approver: "Emile Francois", creatorUserId: null, approverUserId: null, acks: {} });
    for (const role of ["creator", "approver"]) {
      const res = await put({ ...ok, role, acknowledged: true });
      expect(res.status).toBe(403);
    }
    expect(db.callKeys()).not.toContain("workloadAnalysisProfile.upsert");
  });

  it("authorizes by the linked user id even when the display name has changed", async () => {
    currentUser.mockResolvedValue(testUser({ id: 9, name: "Rizky D. (renamed)", role: "manager" }));
    expect((await put({ ...ok, role: "approver", acknowledged: true })).status).toBe(200);
    currentUser.mockResolvedValue(testUser({ id: 77, name: "Rizky Darmawan", role: "manager" })); // same name, different account
    expect((await put({ ...ok, role: "approver", acknowledged: true })).status).toBe(403);
  });

  it("refuses a manager ticking someone else's box, and leaves nothing written", async () => {
    const res = await put({ ...ok, role: "approver", acknowledged: true });
    expect(res.status).toBe(403);
    expect((await res.json()).message).toMatch(/Only Rizky Darmawan or an admin/);
    expect(db.callKeys()).not.toContain("workloadAnalysisProfile.upsert");
  });

  it("lets an admin tick any box, including one named after a non-user", async () => {
    currentUser.mockResolvedValue(testUser({ id: 1, name: "Some Admin", role: "admin" }));
    stored({ creator: "Emile", verifier: "AI", approver: "R", acks: {} });
    expect((await put({ ...ok, role: "verifier", acknowledged: true })).status).toBe(200);
  });

  it("refuses to tick a signatory with no saved name", async () => {
    currentUser.mockResolvedValue(testUser({ role: "admin" }));
    expect((await put({ ...ok, role: "verifier", acknowledged: true })).status).toBe(422);
    expect(db.callKeys()).not.toContain("workloadAnalysisProfile.upsert");
  });

  it("applies the same rule to unticking, and audits it", async () => {
    stored({ creator: "Emile", approver: "Rizky Darmawan", creatorUserId: 42, approverUserId: 9, acks: { "2026": { approver: { at: "2026-10-25T08:00:00.000Z", by: "R" } } } });
    expect((await put({ ...ok, role: "approver", acknowledged: false })).status).toBe(403); // not Emile's box
    const res = await put({ ...ok, role: "creator", acknowledged: false });
    expect(res.status).toBe(200);
    expect((argsOf("auditLog.create")[0].data as { action: string }).action).toBe("workload_analysis.acknowledgement_removed");
  });

  it("404s a person outside the viewer's scope, and writes nothing", async () => {
    expect((await put({ person: 2, year: 2026, role: "creator", acknowledged: true })).status).toBe(404);
    expect(db.callKeys()).not.toContain("workloadAnalysisProfile.upsert");
  });

  it("records who ticked (by id) and the content version it covered", async () => {
    const res = await put({ ...ok, role: "creator", acknowledged: true });
    const tick = (await res.json()).acks.creator;
    expect(tick).toMatchObject({ by: "Emile Francois", byUserId: 42 });
    expect(tick.contentVersion).toMatch(/^[0-9a-f]{20}$/);
  });

  it("refuses a tick given on an out-of-date view of the form, and writes nothing", async () => {
    const opened = versionNow(); // the signatory opened the form here…
    stored({ ...storedRow, remark: "changed by someone else meanwhile" }); // …and someone saved a change before they ticked
    const res = await put({ ...ok, role: "creator", acknowledged: true, formVersion: opened });
    expect(res.status).toBe(409);
    expect((await res.json()).message).toMatch(/Reload the page/);
    expect(db.callKeys()).not.toContain("workloadAnalysisProfile.upsert");
    expect((await put({ ...ok, role: "creator", acknowledged: true })).status).toBe(200); // a tick on the current version is fine
  });

  it("the version also changes when a signatory's linked account changes, with the same display name", async () => {
    const opened = versionNow();
    stored({ ...storedRow, creatorUserId: 77 }); // same typed name, different person
    expect((await put({ ...ok, role: "creator", acknowledged: true, formVersion: opened })).status).toBe(403 /* 42 is no longer linked */);
    stored({ ...storedRow, creatorUserId: 42, approverUserId: 10 });
    expect((await put({ ...ok, role: "creator", acknowledged: true, formVersion: opened })).status).toBe(409);
  });

  it("the version covers the year's hours and typed rows", async () => {
    const opened = versionNow();
    db.on("workloadAnalysisRow.findMany", [{ sectionId: "daily", position: 0, text: "Standup", hour: 1, remark: "", source: "manual" }]);
    expect((await put({ ...ok, role: "creator", acknowledged: true, formVersion: opened })).status).toBe(409);
  });

  it("422s a tick that names no version, but removing a tick needs none", async () => {
    const body = JSON.stringify({ ...ok, role: "creator", acknowledged: true });
    const res = await PUT(new NextRequest("http://localhost/x", { method: "PUT", body }));
    expect(res.status).toBe(422);
    stored({ ...storedRow, acks: { "2026": { creator: { at: "2026-10-25T08:00:00.000Z", by: "Emile" } } } });
    const untick = await PUT(new NextRequest("http://localhost/x", { method: "PUT", body: JSON.stringify({ ...ok, role: "creator", acknowledged: false }) }));
    expect(untick.status).toBe(200);
  });

  it("reads the signatory links and writes the tick under the per-person lock, in one transaction", async () => {
    await put({ ...ok, role: "creator", acknowledged: true });
    const keys = db.callKeys();
    const start = keys.indexOf("$transaction");
    expect(keys.slice(start, start + 3)).toEqual(["$transaction", "$personLock", "workloadAnalysisProfile.findUnique"]);
    expect(keys.slice(0, start).filter((k) => k.startsWith("workloadAnalysis"))).toEqual([]);
    expect(keys).toContain("workloadAnalysisProfile.upsert");
    expect(keys.indexOf("workloadAnalysisProfile.upsert")).toBeGreaterThan(start);
  });

  it("a refused tick still takes the lock but writes nothing", async () => {
    currentUser.mockResolvedValue(testUser({ id: 77, role: "manager" }));
    expect((await put({ ...ok, role: "creator", acknowledged: true })).status).toBe(403);
    expect(db.callKeys()).not.toContain("workloadAnalysisProfile.upsert");
    expect(db.callKeys()).not.toContain("auditLog.create");
  });

  it("answers a transaction timeout (P2028) with the same 503", async () => {
    db.on("workloadAnalysisProfile.upsert", () => {
      throw new Prisma.PrismaClientKnownRequestError("tx", { code: "P2028", clientVersion: "6" });
    });
    expect((await put({ ...ok, role: "creator", acknowledged: true })).status).toBe(503);
  });

  it("answers a busy database with a clear 503", async () => {
    db.on("workloadAnalysisProfile.upsert", () => {
      throw new Prisma.PrismaClientKnownRequestError("pool", { code: "P2024", clientVersion: "6" });
    });
    expect((await put({ ...ok, role: "creator", acknowledged: true })).status).toBe(503);
  });
});
