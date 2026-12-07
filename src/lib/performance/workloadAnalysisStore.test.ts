import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("@/lib/settings", () => ({ getSetting: async () => undefined, setSetting: async () => undefined }));

const {
  loadProfile,
  loadProjectEntries,
  loadSectionRows,
  saveProfile,
  saveProjectEntries,
  saveSectionRows,
  withPersonLock,
} = await import("./workloadAnalysisStore");
// What a write helper is handed inside withPersonLock: the transaction client (here, the same mock).
const tx = db.prisma as never;
const { emptyProfile } = await import("./workloadAnalysis");

const argsOf = (key: string) => db.calls.filter((c) => c.key === key).map((c) => c.args[0] as Record<string, unknown>);

beforeEach(() => {
  db.reset();
  db.on("$transaction", (ops: Promise<unknown>[]) => Promise.all(ops)); // array form, used by loadPersonSnapshot
});

describe("profile", () => {
  it("is empty when the person has no row, and maps a row back to a Profile", async () => {
    db.on("workloadAnalysisProfile.findUnique", null);
    expect(await loadProfile(1)).toEqual(emptyProfile());
    db.on("workloadAnalysisProfile.findUnique", {
      id: 9,
      jiraUserId: 1,
      departemen: "PTDD",
      jabatan: "SQS",
      level: "4B",
      remark: "First Join",
      creator: "E",
      verifier: "AI",
      approver: "R",
      useCalendar: true,
      firstJoin: new Date("2025-12-01T00:00:00.000Z"),
      resignDate: null,
      updatedAt: new Date(),
    });
    expect(await loadProfile(1)).toEqual({
      departemen: "PTDD",
      jabatan: "SQS",
      level: "4B",
      remark: "First Join",
      creator: "E",
      verifier: "AI",
      approver: "R",
      useCalendar: true,
      firstJoin: "2025-12-01",
      resignDate: "",
    });
  });

  it("upserts by person and records who saved it", async () => {
    db.on("workloadAnalysisProfile.upsert", {});
    await saveProfile(tx, 1, { ...emptyProfile(), departemen: "PTDD", firstJoin: "2025-12-01" }, 42, { creator: null, verifier: 9, approver: null });
    const [call] = argsOf("workloadAnalysisProfile.upsert");
    expect(call.create).toMatchObject({ firstJoin: new Date("2025-12-01T00:00:00.000Z"), resignDate: null });
    expect(call.where).toEqual({ jiraUserId: 1 });
    expect(call.create).toMatchObject({ jiraUserId: 1, departemen: "PTDD", updatedByUserId: 42 });
    expect(call.update).toMatchObject({ departemen: "PTDD", updatedByUserId: 42, creatorUserId: null, verifierUserId: 9, approverUserId: null });
  });
});

describe("section rows", () => {
  it("rebuilds each section in sheet order, filling gaps with blank rows", async () => {
    db.on("workloadAnalysisRow.findMany", [
      { sectionId: "daily", position: 0, text: "Standup", hour: 0.5, remark: "", source: "calendar" },
      { sectionId: "daily", position: 2, text: "Review", hour: 1, remark: "x", source: "manual" },
      { sectionId: "weekly", position: 0, text: "Planning", hour: 2, remark: "", source: "manual" },
    ]);
    expect(await loadSectionRows(1, 2026)).toEqual({
      daily: [
        { text: "Standup", hour: 0.5, remark: "", source: "calendar" },
        { text: "", hour: null, remark: "", source: "manual" },
        { text: "Review", hour: 1, remark: "x", source: "manual" },
      ],
      weekly: [{ text: "Planning", hour: 2, remark: "", source: "manual" }],
    });
  });

  it("replaces the person's rows on the transaction client: delete, then insert with positions", async () => {
    db.on("workloadAnalysisRow.deleteMany", { count: 3 });
    db.on("workloadAnalysisRow.createMany", { count: 2 });
    await saveSectionRows(
      tx,
      1,
      2026,
      {
        daily: [
          { text: "Standup", hour: 0.5, remark: "", source: "calendar" },
          { text: "Review", hour: null, remark: "n" },
        ],
      },
      42
    );
    expect(db.callKeys().filter((k) => k.startsWith("workloadAnalysisRow"))).toEqual([
      "workloadAnalysisRow.deleteMany",
      "workloadAnalysisRow.createMany",
    ]);
    expect(argsOf("workloadAnalysisRow.deleteMany")[0]).toEqual({ where: { jiraUserId: 1, year: 2026 } });
    expect((argsOf("workloadAnalysisRow.createMany")[0].data as unknown[])).toEqual([
      { jiraUserId: 1, year: 2026, sectionId: "daily", position: 0, text: "Standup", hour: 0.5, remark: "", source: "calendar", updatedByUserId: 42 },
      { jiraUserId: 1, year: 2026, sectionId: "daily", position: 1, text: "Review", hour: null, remark: "n", source: "manual", updatedByUserId: 42 },
    ]);
  });
});

describe("project hours", () => {
  it("loads a year's overrides keyed by epic name", async () => {
    db.on("workloadAnalysisProjectHour.findMany", [
      { epicName: "TMS", hour: 202.5, remark: "Feb - Mid April" },
      { epicName: "WMS", hour: null, remark: "note" },
    ]);
    expect(await loadProjectEntries(1, 2026)).toEqual({
      TMS: { hour: 202.5, remark: "Feb - Mid April" },
      WMS: { hour: null, remark: "note" },
    });
    expect(argsOf("workloadAnalysisProjectHour.findMany")[0]).toEqual({ where: { jiraUserId: 1, year: 2026 } });
  });

  it("replaces only that person's year", async () => {
    db.on("workloadAnalysisProjectHour.deleteMany", { count: 0 });
    db.on("workloadAnalysisProjectHour.createMany", { count: 1 });
    await saveProjectEntries(tx, 1, 2026, { TMS: { hour: 8, remark: "r" } }, 42);
    expect(argsOf("workloadAnalysisProjectHour.deleteMany")[0]).toEqual({ where: { jiraUserId: 1, year: 2026 } });
    expect(argsOf("workloadAnalysisProjectHour.createMany")[0].data).toEqual([
      { jiraUserId: 1, year: 2026, epicName: "TMS", hour: 8, remark: "r", updatedByUserId: 42 },
    ]);
  });
});

describe("sign-off ticks (per year)", () => {
  const T = (d: string) => ({ at: `${d}T08:00:00.000Z`, by: "Emile" });

  it("ticks one signatory for one year without touching the others or other years", async () => {
    const { setAck } = await import("./workloadAnalysisStore");
    db.on("workloadAnalysisProfile.findUnique", { acks: { "2025": { approver: T("2025-12-01") }, "2026": { verifier: T("2026-10-24") } } });
    db.on("workloadAnalysisProfile.upsert", {});
    const out = await setAck(tx, 1, 2026, "creator", T("2026-10-25"));
    expect(out).toEqual({ verifier: T("2026-10-24"), creator: T("2026-10-25") });
    const [call] = argsOf("workloadAnalysisProfile.upsert");
    expect(call.update).toEqual({ acks: { "2025": { approver: T("2025-12-01") }, "2026": out } });
    expect(call.create).toMatchObject({ jiraUserId: 1 });
  });

  it("unticks just that signatory, and removes a year that ends up empty", async () => {
    const { setAck } = await import("./workloadAnalysisStore");
    db.on("workloadAnalysisProfile.findUnique", { acks: { "2026": { creator: T("2026-10-25") } } });
    db.on("workloadAnalysisProfile.upsert", {});
    expect(await setAck(tx, 1, 2026, "creator", null)).toEqual({});
    expect(argsOf("workloadAnalysisProfile.upsert")[0].update).toEqual({ acks: {} });
  });

  it("clears one year's ticks only, and writes nothing when there are none", async () => {
    const { clearAcks } = await import("./workloadAnalysisStore");
    db.on("workloadAnalysisProfile.upsert", {});
    db.on("workloadAnalysisProfile.findUnique", { acks: { "2025": { creator: T("2025-12-01") }, "2026": { creator: T("2026-10-25") } } });
    await clearAcks(tx, 1, 2026);
    expect(argsOf("workloadAnalysisProfile.upsert")[0].update).toEqual({ acks: { "2025": { creator: T("2025-12-01") } } });
    db.calls.length = 0;
    await clearAcks(tx, 1, 2030);
    expect(db.callKeys()).not.toContain("workloadAnalysisProfile.upsert");
  });

  it("can clear every year's ticks at once", async () => {
    const { clearAcks } = await import("./workloadAnalysisStore");
    db.on("workloadAnalysisProfile.upsert", {});
    db.on("workloadAnalysisProfile.findUnique", { acks: { "2025": { creator: T("2025-12-01") }, "2026": { creator: T("2026-10-25") } } });
    await clearAcks(tx, 1, "all");
    expect(argsOf("workloadAnalysisProfile.upsert")[0].update).toEqual({ acks: {} });
  });

  it("saving the form never writes the ticks", async () => {
    db.on("workloadAnalysisProfile.upsert", {});
    await saveProfile(tx, 1, { ...emptyProfile(), creator: "Emile" }, 42, { creator: 42, verifier: null, approver: null });
    const [call] = argsOf("workloadAnalysisProfile.upsert");
    expect(call.create).not.toHaveProperty("acks");
    expect(call.update).not.toHaveProperty("acks");
  });
});

describe("withPersonLock", () => {
  it("takes the per-person advisory lock inside a transaction before anything else runs", async () => {
    db.on("workloadAnalysisProfile.findUnique", null);
    const out = await withPersonLock(7, async (client) => {
      await (client as never as { workloadAnalysisProfile: { findUnique: (a: unknown) => Promise<unknown> } }).workloadAnalysisProfile.findUnique({ where: { jiraUserId: 7 } });
      return "done";
    });
    expect(out).toBe("done");
    expect(db.callKeys()).toEqual(["$transaction", "$personLock", "workloadAnalysisProfile.findUnique"]);
    expect(db.calls.find((c) => c.key === "$personLock")!.args).toEqual([7421, 7]); // (namespace, jira user id)
  });

  it("propagates a failure so the transaction rolls back", async () => {
    await expect(withPersonLock(7, async () => { throw new Error("boom"); })).rejects.toThrow("boom");
  });
});

describe("loadFormState", () => {
  it("reads the form for a year, one query after another", async () => {
    const { loadFormState } = await import("./workloadAnalysisStore");
    db.on("workloadAnalysisProfile.findUnique", { creator: "Emile", creatorUserId: 42, acks: { "2026": { creator: { at: "2026-10-25T08:00:00.000Z", by: "Emile" } } } });
    db.on("workloadAnalysisProjectHour.findMany", [{ epicName: "TMS", hour: 8, remark: "" }]);
    db.on("workloadAnalysisRow.findMany", [{ sectionId: "daily", position: 0, text: "Standup", hour: 1, remark: "", source: "manual" }]);
    const state = await loadFormState(tx, 1, 2026);
    expect(state.profile.creator).toBe("Emile");
    expect(state.signatoryUserIds).toEqual({ creator: 42, verifier: null, approver: null });
    expect(state.projectEntries).toEqual({ TMS: { hour: 8, remark: "" } });
    expect(state.sectionRows.daily).toHaveLength(1);
    expect(Object.keys(state.acks)).toEqual(["2026"]);
  });

  it("without a year, reads the person-level row only", async () => {
    const { loadFormState } = await import("./workloadAnalysisStore");
    db.on("workloadAnalysisProfile.findUnique", null);
    const state = await loadFormState(tx, 1, null);
    expect(state.projectEntries).toEqual({});
    expect(db.callKeys()).toEqual(["workloadAnalysisProfile.findUnique"]);
  });
});
