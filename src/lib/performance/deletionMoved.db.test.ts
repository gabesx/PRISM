import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Moved / deleted flagging and the project focus of the reconcile, against a real, migrated PostgreSQL with Jira faked. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the moved-issue database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

vi.mock("./jira", async (orig) => ({
  ...(await orig<typeof import("./jira")>()),
  getJiraCreds: async () => ({ url: "https://x.atlassian.net", email: "a", token: "t" }),
}));

const { prisma } = await import("@/lib/db");
const { runDeletionReconcile, runDeletionReconcileTick, MODE_KEY, DRY_RUN_STATE_KEY, LEASE_KEY, LAST_RUN_KEY, ALERT_KEY, AUTO_CONFIRM_KEY, FOCUS_KEY } = await import("./deletionReconcile");
const { applyVerdicts, markSeenInJira, pickBatch, countQueue } = await import("./deletionStore");
const { restoreIssue } = await import("./deletionAdmin");
const { loadTrackerRows } = await import("./qaTrackerData");
type Probe = import("./jiraExistence").JiraProbe;

// ---- a fake Jira that can also MOVE an issue (the old key answers under a new key) ------------------------------------------------
type St = "exists" | "missing" | { movedTo: string };
const world = new Map<string, St>();
const fakeProbe = (): Probe => ({
  async search(keys) {
    // like Jira: a search returns an issue under its CURRENT key, so a moved issue's old key is not in the result
    return { kind: "ok", found: new Set(keys.filter((k) => (world.get(k) ?? "exists") === "exists")) };
  },
  async getIssue(key) {
    const st = world.get(key) ?? "exists";
    if (st === "exists") return { kind: "exists", actualKey: key };
    if (st === "missing") return { kind: "not_found" };
    return { kind: "exists", actualKey: st.movedTo };
  },
  async canBrowse() {
    return true;
  },
});

const H = 3_600_000;
const T0 = new Date("2026-11-10T00:00:00Z");
const at = (hours: number) => new Date(T0.getTime() + hours * H);
const base = { delayMs: 0, sleep: async () => {}, trackerTypes: ["Bug"] };

// ---- seed + read helpers -------------------------------------------------------------------------------------------------------
async function seed(key: string, type = "Task") {
  const t = await prisma.jiraIssueType.upsert({ where: { name: type }, update: {}, create: { name: type } });
  await prisma.jiraIssue.create({ data: { issueKey: key, summary: `Issue ${key}`, createdDate: new Date("2026-03-01T00:00:00Z"), issueTypeId: t.id } });
}
const row = async (key: string) => (await prisma.jiraIssue.findUnique({ where: { issueKey: key } }))!;
const state = async (key: string) => {
  const r = await row(key);
  return { deleted: r.jiraDeletedAt !== null, movedTo: r.jiraMovedToKey, missingSince: r.jiraMissingSince !== null, verified: r.jiraVerifiedAt !== null };
};
const setting = async (key: string) => {
  const raw = (await prisma.$queryRaw<{ value: unknown }[]>`select value from settings where key = ${key}`)[0]?.value;
  return typeof raw === "string" ? JSON.parse(raw) : raw;
};
const putSetting = (key: string, value: unknown) =>
  prisma.$executeRaw`insert into settings (key, value, updated_at) values (${key}, ${JSON.stringify(value)}, now()) on conflict (key) do update set value = excluded.value`;

async function clean() {
  await prisma.$executeRawUnsafe(`delete from audit_logs where resource_id like 'MV%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'MV%'`);
  await prisma.$executeRawUnsafe(`delete from settings where key in ('${MODE_KEY}', '${DRY_RUN_STATE_KEY}', '${LEASE_KEY}', '${LAST_RUN_KEY}', '${ALERT_KEY}', '${AUTO_CONFIRM_KEY}', '${FOCUS_KEY}')`);
}
beforeEach(async () => {
  await clean();
  world.clear();
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("schema", () => {
  it("jira_moved_to_key is a nullable text column and existing rows are untouched", async () => {
    const cols = await prisma.$queryRaw<{ is_nullable: string; data_type: string; column_default: string | null }[]>`
      select is_nullable, data_type, column_default from information_schema.columns where table_name = 'jira_issues' and column_name = 'jira_moved_to_key'`;
    expect(cols).toEqual([{ is_nullable: "YES", data_type: "text", column_default: null }]);
    await seed("MVA-1");
    expect((await state("MVA-1")).movedTo).toBeNull();
  });
});

describe("a moved issue is flagged, not deleted and not left as exists", () => {
  it("flags the old key as moved to the new key (and as deleted so reports exclude it), after ONE sighting", async () => {
    await seed("MVA-1");
    await seed("MVA-2");
    world.set("MVA-2", { movedTo: "MVB-77" });
    const s = await runDeletionReconcile(null, { ...base, now: T0, probe: fakeProbe(), allTypes: true, projects: ["MVA", "MVB"] });
    expect(s.moved).toEqual(["MVA-2"]);
    expect(s.movedSample).toEqual([{ key: "MVA-2", to: "MVB-77" }]);
    expect(await state("MVA-1")).toEqual({ deleted: false, movedTo: null, missingSince: false, verified: true });
    expect(await state("MVA-2")).toEqual({ deleted: true, movedTo: "MVB-77", missingSince: false, verified: true });
  });

  it("is idempotent: the flagged row leaves the queue, a second run changes and reports nothing, and a changed destination is reported again", async () => {
    await seed("MVA-2");
    world.set("MVA-2", { movedTo: "MVB-77" });
    await runDeletionReconcile(null, { ...base, now: T0, probe: fakeProbe(), allTypes: true, projects: ["MVA"] });
    const before = await row("MVA-2");
    const again = await runDeletionReconcile(null, { ...base, now: at(24 * 30), probe: fakeProbe(), allTypes: true, projects: ["MVA"] });
    expect(again.checked).toBe(0); // flagged rows are not asked again
    expect((await row("MVA-2")).jiraDeletedAt).toEqual(before.jiraDeletedAt);
    // the store, called directly with the same move, reports nothing new; with a different destination it does
    const same = await applyVerdicts([], [], { now: at(1), confirmAfterMs: 0, maxNewDeleted: 10, alreadyConfirmedThisRun: 0, dryRun: false, moved: new Map([["MVA-2", "MVB-77"]]) });
    expect(same.moved).toEqual([]);
    const changed = await applyVerdicts([], [], { now: at(2), confirmAfterMs: 0, maxNewDeleted: 10, alreadyConfirmedThisRun: 0, dryRun: false, moved: new Map([["MVA-2", "MVC-5"]]) });
    expect(changed.moved).toEqual(["MVA-2"]);
    expect((await state("MVA-2")).movedTo).toBe("MVC-5");
    expect((await row("MVA-2")).jiraDeletedAt).toEqual(before.jiraDeletedAt); // the original flag time is kept
  });

  it("an issue an administrator had already marked deleted keeps its deleted time when it is then found to have moved", async () => {
    await seed("MVA-3");
    const when = new Date("2026-11-01T00:00:00Z");
    await prisma.jiraIssue.update({ where: { issueKey: "MVA-3" }, data: { jiraDeletedAt: when } });
    await applyVerdicts([], [], { now: at(1), confirmAfterMs: 0, maxNewDeleted: 10, alreadyConfirmedThisRun: 0, dryRun: false, moved: new Map([["MVA-3", "MVB-1"]]) });
    const r = await row("MVA-3");
    expect(r.jiraMovedToKey).toBe("MVB-1");
    expect(r.jiraDeletedAt).toEqual(when);
  });

  it("a moved key that is not in our table changes nothing (no row is invented)", async () => {
    const r = await applyVerdicts([], [], { now: T0, confirmAfterMs: 0, maxNewDeleted: 10, alreadyConfirmedThisRun: 0, dryRun: false, moved: new Map([["MVZ-9", "MVB-1"]]) });
    expect(r.moved).toEqual([]);
    expect(await prisma.jiraIssue.findUnique({ where: { issueKey: "MVZ-9" } })).toBeNull();
  });

  it("a dry run reports the move and writes nothing", async () => {
    await seed("MVA-2");
    world.set("MVA-2", { movedTo: "MVB-77" });
    const s = await runDeletionReconcile(null, { ...base, now: T0, probe: fakeProbe(), allTypes: true, projects: ["MVA"], dryRun: true });
    expect(s.moved).toEqual(["MVA-2"]);
    expect(await state("MVA-2")).toEqual({ deleted: false, movedTo: null, missingSince: false, verified: false });
  });
});

describe("a deleted issue still needs two sightings, then is flagged deleted (not moved)", () => {
  it("first sighting records it, the second (later) sighting confirms it when auto-confirm is on", async () => {
    await seed("MVA-5");
    world.set("MVA-5", "missing");
    const common = { ...base, probe: fakeProbe(), allTypes: true, projects: ["MVA"], autoConfirm: true, confirmAfterHours: 1, recheckMissingAfterHours: 1 };
    const first = await runDeletionReconcile(null, { ...common, now: T0 });
    expect(first.firstSighting).toEqual(["MVA-5"]);
    expect(await state("MVA-5")).toEqual({ deleted: false, movedTo: null, missingSince: true, verified: true });
    const tooSoon = await runDeletionReconcile(null, { ...common, now: at(0.5) });
    expect(tooSoon.checked).toBe(0); // not due again yet
    const second = await runDeletionReconcile(null, { ...common, now: at(2) });
    expect(second.confirmedDeleted).toEqual(["MVA-5"]);
    expect(await state("MVA-5")).toEqual({ deleted: true, movedTo: null, missingSince: true, verified: true });
  });

  it("without auto-confirm the issue stays a candidate (nothing deletes it behind an administrator's back)", async () => {
    await seed("MVA-5");
    world.set("MVA-5", "missing");
    const common = { ...base, probe: fakeProbe(), allTypes: true, projects: ["MVA"], confirmAfterHours: 1, recheckMissingAfterHours: 1 };
    await runDeletionReconcile(null, { ...common, now: T0 });
    await runDeletionReconcile(null, { ...common, now: at(5) });
    expect((await state("MVA-5")).deleted).toBe(false);
  });
});

describe("the focus: only the chosen projects, every issue type", () => {
  it("pickBatch and countQueue honour `projects`", async () => {
    for (const k of ["MVA-1", "MVB-1", "MVC-1"]) await seed(k);
    const o = { afterId: 0, allTypes: true, types: [] as string[], staleBefore: at(0), recheckMissingBefore: at(0) };
    expect((await pickBatch({ ...o, take: 50, projects: ["MVA", "MVB"] })).map((r) => r.issue_key).filter((k) => k.startsWith("MV")).sort()).toEqual(["MVA-1", "MVB-1"]);
    expect(await countQueue({ ...o, projects: ["MVC"] })).toBeGreaterThanOrEqual(1);
    expect((await pickBatch({ ...o, take: 50, projects: ["NOPE"] })).length).toBe(0);
    expect((await pickBatch({ ...o, take: 50 })).map((r) => r.issue_key)).toEqual(expect.arrayContaining(["MVA-1", "MVB-1", "MVC-1"]));
  });

  it("a run with projects leaves other projects completely alone and checks every issue type", async () => {
    await seed("MVA-1", "Task");
    await seed("MVA-2", "Story");
    await seed("MVC-1", "Task");
    world.set("MVC-1", "missing");
    const s = await runDeletionReconcile(null, { ...base, now: T0, probe: fakeProbe(), allTypes: true, projects: ["MVA", "MVB"] });
    expect(s.checked).toBe(2);
    expect((await state("MVA-1")).verified).toBe(true);
    expect((await state("MVA-2")).verified).toBe(true); // a Story, not a bug type
    expect(await state("MVC-1")).toEqual({ deleted: false, movedTo: null, missingSince: false, verified: false });
  });

  it("the cron tick reads the focus setting: scope, every type, auto-confirm and thresholds; delete the setting and it is the default scope again", async () => {
    await seed("MVA-1", "Task");
    await seed("MVA-2", "Task");
    await seed("MVC-1", "Task");
    world.set("MVA-2", { movedTo: "MVB-9" });
    await putSetting(MODE_KEY, "on");
    await putSetting(FOCUS_KEY, { projects: ["mva", "MVB"], autoConfirm: false, maxNewMissingPerRun: 500 });
    const out = await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0 });
    expect(out.ran).toBe(true);
    expect(out.summary!.moved).toEqual(["MVA-2"]);
    expect((await state("MVA-1")).verified).toBe(true);
    expect((await state("MVC-1")).verified).toBe(false); // outside the focus
    const last = await setting(LAST_RUN_KEY);
    expect(last.last.moved).toBe(1);
    expect(last.last.newMissingSample).toContain("MVA-2 -> MVB-9");
    // without the focus the job is back to bug/defect types only: a Task is not looked at
    await prisma.$executeRawUnsafe(`delete from settings where key = '${FOCUS_KEY}'`);
    const plain = await runDeletionReconcileTick({ now: at(24 * 30), probe: fakeProbe(), delayMs: 0 });
    expect(plain.summary!.checked).toBe(0);
  });

  it("an invalid focus setting is ignored, never half-applied", async () => {
    await seed("MVA-1", "Task");
    await putSetting(MODE_KEY, "on");
    for (const bad of [{ projects: [] }, { projects: ["A B"] }, { projects: "MVA" }, "MVA", { projects: ["MVA; drop table"] }]) {
      await putSetting(FOCUS_KEY, bad);
      const out = await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0, maxMs: 5000 });
      expect(out.summary?.checked ?? 0).toBe(0); // default scope: a Task is not a bug type
      await prisma.$executeRawUnsafe(`delete from settings where key in ('${LEASE_KEY}')`);
    }
    expect((await state("MVA-1")).verified).toBe(false);
  });

  it("dry-run mode with a focus collects the moved issues for review and writes no flag", async () => {
    await seed("MVA-1", "Task");
    await seed("MVA-2", "Task");
    world.set("MVA-2", { movedTo: "MVB-9" });
    await putSetting(MODE_KEY, "dry_run");
    await putSetting(FOCUS_KEY, { projects: ["MVA"] });
    const out = await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0 });
    expect(out.ran).toBe(true);
    const st = await setting(DRY_RUN_STATE_KEY);
    expect(st.moved).toEqual([{ key: "MVA-2", to: "MVB-9" }]);
    expect(await state("MVA-2")).toEqual({ deleted: false, movedTo: null, missingSince: false, verified: false });
  });
});

describe("a moved or deleted flag comes off when the issue is back", () => {
  async function flaggedMoved(key: string) {
    await seed(key);
    await applyVerdicts([], [], { now: T0, confirmAfterMs: 0, maxNewDeleted: 10, alreadyConfirmedThisRun: 0, dryRun: false, moved: new Map([[key, "MVB-1"]]) });
    expect((await state(key)).movedTo).toBe("MVB-1");
  }
  it("an `exists` verdict clears moved and deleted together", async () => {
    await flaggedMoved("MVA-6");
    const r = await applyVerdicts(["MVA-6"], [], { now: at(1), confirmAfterMs: 0, maxNewDeleted: 10, alreadyConfirmedThisRun: 0, dryRun: false });
    expect(r.restored).toEqual(["MVA-6"]);
    expect(await state("MVA-6")).toEqual({ deleted: false, movedTo: null, missingSince: false, verified: true });
  });
  it("a sync that receives the issue from Jira clears it too", async () => {
    await flaggedMoved("MVA-7");
    await markSeenInJira(["MVA-7"], at(1));
    expect(await state("MVA-7")).toEqual({ deleted: false, movedTo: null, missingSince: false, verified: true });
  });
  it("an administrator's Restore clears it too", async () => {
    await flaggedMoved("MVA-8");
    const res = await restoreIssue("MVA-8", { id: null, name: "Admin" } as never, ["Task"], at(1));
    expect("ok" in res ? res.ok : true).toBe(true);
    expect(await state("MVA-8")).toEqual({ deleted: false, movedTo: null, missingSince: false, verified: true });
  });
});

describe("what people see", () => {
  it("a moved issue is out of the active tracker and in the Deleted tab with its new key", async () => {
    await seed("MVA-9", "Bug");
    await applyVerdicts([], [], { now: T0, confirmAfterMs: 0, maxNewDeleted: 10, alreadyConfirmedThisRun: 0, dryRun: false, moved: new Map([["MVA-9", "OPUS-2286"]]) });
    const active = (await loadTrackerRows(2026, ["Bug"], [], "active")).filter((r) => r.key === "MVA-9");
    const deleted = (await loadTrackerRows(2026, ["Bug"], [], "deleted")).filter((r) => r.key === "MVA-9");
    expect(active).toHaveLength(0);
    expect(deleted).toHaveLength(1);
    expect(deleted[0].jiraMovedToKey).toBe("OPUS-2286");
  });
});
