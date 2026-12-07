import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Deleted-issue tracking against a real, migrated PostgreSQL, with Jira faked. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the deletion database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const jira = { page: vi.fn() };
vi.mock("./jira", async (orig) => ({
  ...(await orig<typeof import("./jira")>()),
  getJiraCreds: async () => ({ url: "https://x.atlassian.net", email: "a", token: "t" }),
  testJiraConnection: async () => "me",
  fetchRawJqlPage: (...a: unknown[]) => jira.page(...a),
}));

const { prisma } = await import("@/lib/db");
const { runDeletionReconcile, runDeletionReconcileTick, MODE_KEY, DRY_RUN_STATE_KEY, LEASE_KEY, LAST_RUN_KEY, ALERT_KEY, AUTO_CONFIRM_KEY } = await import("./deletionReconcile");
const { acquireLease, releaseLease } = await import("./deletionStore");
const { loadTrackerRows, earliestTrackerYear } = await import("./qaTrackerData");
const { applyTrackerFilters, trackerTabCounts } = await import("./qaTracker");
const { startCustomJqlSyncRun, runCustomJqlSyncBatch } = await import("./sync");
const { runBackfillFromHistory } = await import("@/lib/backfill");
type Probe = import("./jiraExistence").JiraProbe;
type Live = import("./jira").LiveJiraIssue;

// ---- a fake Jira ---------------------------------------------------------------------------------------------------------------
type St = "exists" | "missing" | "hidden" | "timeout" | "denied";
const world = new Map<string, St>();
let searchFails: string | null = null;
const fakeProbe = (): Probe => ({
  async search(keys) {
    if (searchFails) return { kind: "error", reason: searchFails };
    return { kind: "ok", found: new Set(keys.filter((k) => (world.get(k) ?? "exists") === "exists")) };
  },
  async getIssue(key) {
    const st = world.get(key) ?? "exists";
    if (st === "exists") return { kind: "exists", actualKey: key };
    if (st === "timeout") return { kind: "error", reason: "request failed: TimeoutError" };
    if (st === "denied") return { kind: "denied", status: 403 };
    return { kind: "not_found" };
  },
  async canBrowse(project) {
    return ![...world].some(([k, st]) => k.startsWith(`${project}-`) && st === "hidden");
  },
});

const H = 3_600_000;
const T0 = new Date("2026-11-10T00:00:00Z");
const at = (hours: number) => new Date(T0.getTime() + hours * H);
const opts = { trackerTypes: ["Bug"], delayMs: 0, sleep: async () => {} };
// autoConfirm is opted into here for the tests of the (legacy, default-OFF) automatic confirmation; the default is covered below.
const reconcile = (now: Date, over: Record<string, unknown> = {}) => runDeletionReconcile(null, { ...opts, now, probe: fakeProbe(), autoConfirm: true, ...over });

// ---- seed + read helpers -------------------------------------------------------------------------------------------------------
async function seed(n: number, over: { created?: string; status?: string; assignee?: string; type?: string; description?: string } = {}) {
  const type = await prisma.jiraIssueType.upsert({ where: { name: over.type ?? "Bug" }, update: {}, create: { name: over.type ?? "Bug" } });
  const status = await prisma.jiraStatus.upsert({ where: { name: over.status ?? "Open" }, update: {}, create: { name: over.status ?? "Open" } });
  const user = over.assignee ? await prisma.jiraUser.upsert({ where: { jiraAccountId: `acc-${over.assignee}` }, update: {}, create: { jiraAccountId: `acc-${over.assignee}`, name: over.assignee } }) : null;
  await prisma.jiraIssue.create({
    data: { issueKey: `DEL-${n}`, summary: `Issue ${n}`, createdDate: new Date(over.created ?? "2026-03-01T00:00:00Z"), issueTypeId: type.id, statusId: status.id, assigneeId: user?.id, description: over.description },
  });
}
const row = async (n: number) => (await prisma.jiraIssue.findUnique({ where: { issueKey: `DEL-${n}` } }))!;
const flags = async (n: number) => {
  const r = await row(n);
  return { deleted: r.jiraDeletedAt, verified: r.jiraVerifiedAt, missingSince: r.jiraMissingSince };
};
const setting = async (key: string) => {
  const raw = (await prisma.$queryRaw<{ value: unknown }[]>`select value from settings where key = ${key}`)[0]?.value;
  return typeof raw === "string" ? JSON.parse(raw) : raw;
};

async function clean() {
  await prisma.$executeRawUnsafe(`delete from jira_issue_links where from_key like 'DEL-%' or to_key like 'DEL-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_table_history where issuekey like 'DEL-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'DEL-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_sync_runs`);
  await prisma.$executeRawUnsafe(`delete from settings where key in ('${MODE_KEY}', '${DRY_RUN_STATE_KEY}', '${LEASE_KEY}', '${LAST_RUN_KEY}', '${ALERT_KEY}', '${AUTO_CONFIRM_KEY}')`);
}
beforeEach(async () => {
  await clean();
  world.clear();
  searchFails = null;
  jira.page.mockReset();
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("migration", () => {
  it("adds three nullable columns, leaves existing rows active + unverified, and indexes them", async () => {
    const cols = await prisma.$queryRaw<{ column_name: string; is_nullable: string; column_default: string | null }[]>`
      select column_name, is_nullable, column_default from information_schema.columns where table_name = 'jira_issues' and column_name in ('jira_deleted_at','jira_verified_at','jira_missing_since') order by 1`;
    expect(cols).toEqual([
      { column_name: "jira_deleted_at", is_nullable: "YES", column_default: null },
      { column_name: "jira_missing_since", is_nullable: "YES", column_default: null },
      { column_name: "jira_verified_at", is_nullable: "YES", column_default: null },
    ]);
    await seed(1);
    expect(await flags(1)).toEqual({ deleted: null, verified: null, missingSince: null });
    const idx = await prisma.$queryRaw<{ indexname: string }[]>`select indexname from pg_indexes where tablename = 'jira_issues' and indexname like 'jira_issues_jira_%'`;
    expect(idx.map((i) => i.indexname).sort()).toEqual(["jira_issues_jira_deleted_at_idx", "jira_issues_jira_verified_at_id_idx"]);
  });
});

describe("reconciliation", () => {
  it("an issue Jira still has stays active and is stamped verified", async () => {
    await seed(1);
    const s = await reconcile(T0);
    expect(s).toMatchObject({ checked: 1, exists: 1, completed: true });
    expect(await flags(1)).toEqual({ deleted: null, verified: T0, missingSince: null });
  });

  it("deletion needs TWO sightings a day apart: first records missing_since only, the second confirms", async () => {
    await seed(1);
    await seed(2);
    world.set("DEL-2", "missing");

    const first = await reconcile(T0);
    expect(first.firstSighting).toEqual(["DEL-2"]);
    expect(first.confirmedDeleted).toEqual([]);
    expect(await flags(2)).toEqual({ deleted: null, verified: T0, missingSince: T0 }); // NOT deleted yet

    const soon = await reconcile(at(7)); // due for a re-check (6h), but not 24h after the first sighting
    expect(soon.waiting).toEqual(["DEL-2"]);
    expect((await flags(2)).deleted).toBeNull();

    const confirmed = await reconcile(at(25));
    expect(confirmed.confirmedDeleted).toEqual(["DEL-2"]);
    expect(await flags(2)).toEqual({ deleted: at(25), verified: at(25), missingSince: T0 });
    expect((await flags(1)).deleted).toBeNull(); // the neighbour is untouched
  });

  it("a Jira timeout / rate limit / 5xx on the search deletes nothing and writes nothing", async () => {
    await seed(1);
    world.set("DEL-1", "missing");
    await reconcile(T0);
    searchFails = "request failed: TimeoutError";
    const s = await reconcile(at(30));
    expect(s).toMatchObject({ unverifiable: 1, confirmedDeleted: [], aborted: null });
    expect(await flags(1)).toEqual({ deleted: null, verified: T0, missingSince: T0 }); // exactly as the first run left it
  });

  it("a timeout on the direct lookup deletes nothing", async () => {
    await seed(1);
    world.set("DEL-1", "timeout");
    const s = await reconcile(T0);
    expect(s.unverifiable).toBe(1);
    expect(s.unverifiableSample[0]).toMatchObject({ key: "DEL-1", reason: expect.stringContaining("Timeout") });
    expect(await flags(1)).toEqual({ deleted: null, verified: null, missingSince: null });
  });

  it("a 403 stops the run and deletes nothing, even for issues that were already 'missing once'", async () => {
    await seed(1);
    await seed(2);
    world.set("DEL-1", "missing");
    await reconcile(T0);
    world.set("DEL-1", "denied");
    const s = await reconcile(at(30));
    expect(s.aborted).toMatch(/403/);
    expect(s.confirmedDeleted).toEqual([]);
    expect((await flags(1)).deleted).toBeNull();
  });

  it("a 404 for a project the account cannot browse is 'inaccessible', not deleted", async () => {
    await seed(1);
    world.set("DEL-1", "hidden");
    const s = await reconcile(T0);
    expect(s.unverifiable).toBe(1);
    expect(s.unverifiableSample[0].reason).toMatch(/Browse permission/);
    await reconcile(at(30));
    expect(await flags(1)).toEqual({ deleted: null, verified: null, missingSince: null });
  });

  it("a candidate Jira shows again is cleared; an issue already marked deleted is NOT re-checked by the job (restoring it is a sync or an administrator)", async () => {
    await seed(1);
    await seed(2);
    world.set("DEL-1", "missing");
    await reconcile(T0);
    await reconcile(at(25)); // legacy automatic confirmation (opted in by this helper): DEL-1 is now deleted
    expect((await flags(1)).deleted).not.toBeNull();

    // Jira has it again, but a deleted issue is out of the reconciliation queue: the job neither checks nor restores it
    world.set("DEL-1", "exists");
    const later = await reconcile(at(25 + 24 * 8));
    expect(later.checked).toBe(1); // only DEL-2
    expect((await flags(1)).deleted).not.toBeNull();

    // a candidate (not yet deleted) that Jira shows again IS cleared by the job
    world.set("DEL-2", "missing");
    await reconcile(at(500), { autoConfirm: false });
    expect((await flags(2)).missingSince).not.toBeNull();
    world.set("DEL-2", "exists");
    await reconcile(at(507), { autoConfirm: false });
    expect((await flags(2)).missingSince).toBeNull(); // saw it again: the strike is forgotten
  });

  it("a sync that returns the issue restores it; a sync that OMITS it changes nothing (partial sync never deletes)", async () => {
    await seed(1);
    await seed(2);
    world.set("DEL-1", "missing");
    await reconcile(T0);
    await reconcile(at(25));
    await prisma.$executeRawUnsafe(`update jira_issues set jira_missing_since = '2026-11-01' where issue_key = 'DEL-2'`);
    const before = await flags(2);

    const live = (n: number): Live => ({
      key: `DEL-${n}`, summary: `Issue ${n}`, created: "2026-03-01T00:00:00.000Z", updated: "2026-03-02T00:00:00.000Z", resolutiondate: null, issueTypeName: "Bug",
      statusName: "Open", statusCategoryKey: "new", priorityName: null, severityName: null, projectKey: "DEL", assignee: null, reporter: null, tester: null, owner: null,
      engineer: null, storyPoints: null, storyPointEstimate: null, sprints: [], actualStart: null, actualEnd: null, dueDate: null, service: null, parentKey: null,
      parentSummary: null, parentType: null, labels: [], rawLinks: [],
    }) as Live;
    const runBatch = async (issues: Live[]) => {
      jira.page.mockResolvedValueOnce({ issues, nextPageToken: null });
      const { runId } = await startCustomJqlSyncRun("project = DEL", null);
      await runCustomJqlSyncBatch({ runId, jql: "project = DEL", batchSize: 50, maxIssues: 100, cursor: null, actorUserId: null });
      await prisma.$executeRawUnsafe(`delete from jira_sync_runs`);
    };

    await runBatch([live(3)]); // a page containing neither DEL-1 nor DEL-2
    expect(await flags(2)).toEqual(before); // omitted != deleted: untouched
    expect((await flags(1)).deleted).not.toBeNull();

    await runBatch([live(1)]); // Jira returned DEL-1: it exists
    expect(await flags(1)).toMatchObject({ deleted: null, missingSince: null });
  });

  it("is idempotent: an immediate re-run has nothing to do and changes nothing", async () => {
    await seed(1);
    await seed(2);
    world.set("DEL-2", "missing");
    await reconcile(T0);
    const snap = [await flags(1), await flags(2)];
    const again = await reconcile(T0);
    expect(again).toMatchObject({ checked: 0, completed: true });
    expect([await flags(1), await flags(2)]).toEqual(snap);
  });

  it("is resumable: a limited run leaves the rest queued and a later run continues from them", async () => {
    for (let i = 1; i <= 5; i++) await seed(i);
    const first = await reconcile(T0, { batchSize: 2, limit: 2 });
    expect(first).toMatchObject({ checked: 2, completed: false });
    const rest = await reconcile(T0, { batchSize: 2 });
    expect(rest).toMatchObject({ checked: 3, completed: true });
    for (let i = 1; i <= 5; i++) expect((await flags(i)).verified).toEqual(T0);
  });

  it("dry run asks Jira but writes nothing", async () => {
    await seed(1);
    world.set("DEL-1", "missing");
    const s = await reconcile(T0, { dryRun: true });
    expect(s).toMatchObject({ dryRun: true, firstSighting: ["DEL-1"] });
    expect(await flags(1)).toEqual({ deleted: null, verified: null, missingSince: null });
  });

  it("holds back a batch where most issues look missing at once (a Jira/permission problem, not a purge)", async () => {
    for (let i = 1; i <= 20; i++) {
      await seed(i);
      if (i <= 12) world.set(`DEL-${i}`, "missing");
    }
    const s = await reconcile(T0, { batchSize: 20 });
    expect(s.suspiciousBatches).toBe(1);
    expect(s.firstSighting).toEqual([]);
    expect(s.unverifiable).toBe(12);
    for (let i = 1; i <= 20; i++) expect(await flags(i)).toMatchObject({ missingSince: null });
  });

  it("caps newly confirmed deletions per run, leaving the rest as 'missing once'", async () => {
    for (let i = 1; i <= 4; i++) {
      await seed(i);
      world.set(`DEL-${i}`, "missing");
    }
    await seed(5);
    await seed(6);
    await seed(7);
    await seed(8);
    await seed(9);
    await seed(10);
    await reconcile(T0, { batchSize: 50 });
    const s = await reconcile(at(25), { batchSize: 50, maxNewDeleted: 2 });
    expect(s.confirmedDeleted).toHaveLength(2);
    expect(s.capped).toHaveLength(2);
  });

  it("never touches archived rows (deleted_at), and changes no issue data, relationship or history", async () => {
    await seed(1, { assignee: "Ana", status: "In Progress", description: "keep me" });
    await seed(2);
    await prisma.$executeRawUnsafe(`update jira_issues set deleted_at = now() where issue_key = 'DEL-2'`);
    world.set("DEL-1", "missing");
    world.set("DEL-2", "missing");
    const before = await row(1);
    const historyBefore = await prisma.jiraTableHistory.count({ where: { issuekey: { startsWith: "DEL-" } } });

    await reconcile(T0);
    await reconcile(at(25));

    const after = await row(1);
    expect(after.jiraDeletedAt).not.toBeNull();
    expect({ ...after, jiraDeletedAt: null, jiraVerifiedAt: null, jiraMissingSince: null, updatedAt: null }).toEqual({ ...before, jiraDeletedAt: null, jiraVerifiedAt: null, jiraMissingSince: null, updatedAt: null });
    expect(after.deletedAt).toBeNull();
    expect((await row(2)).jiraVerifiedAt).toBeNull(); // archived: out of scope
    expect(await prisma.jiraTableHistory.count({ where: { issuekey: { startsWith: "DEL-" } } })).toBe(historyBefore);
  });

  it("a star-schema rebuild from history neither clears nor sets the deletion flags", async () => {
    await seed(1);
    world.set("DEL-1", "missing");
    await reconcile(T0);
    await reconcile(at(25));
    await prisma.jiraTableHistory.create({ data: { issuekey: "DEL-1", summary: "Renamed", issuetype: "Bug", status: "Open", project: "DEL", createdDate: new Date("2026-03-01T00:00:00Z"), updatedDate: new Date("2026-03-02T00:00:00Z") } });
    await runBackfillFromHistory(null, { issueKeys: ["DEL-1"] });
    expect((await row(1)).summary).toBe("Renamed");
    expect((await flags(1)).deleted).not.toBeNull();
  });
});

describe("tracker read path", () => {
  async function deleteIssue(n: number) {
    world.set(`DEL-${n}`, "missing");
  }

  it("moves a confirmed-deleted issue out of All Issues and into Deleted Issues, with the fields the tab needs", async () => {
    await seed(1, { assignee: "Ana", status: "In Progress" });
    await seed(2);
    await deleteIssue(1);
    await reconcile(T0);
    await reconcile(at(25));

    const active = (await loadTrackerRows(2026, ["Bug"], [], "active")).filter((r) => r.key.startsWith("DEL-"));
    const deleted = (await loadTrackerRows(2026, ["Bug"], [], "deleted")).filter((r) => r.key.startsWith("DEL-"));
    expect(active.map((r) => r.key)).toEqual(["DEL-2"]);
    expect(deleted).toHaveLength(1);
    expect(deleted[0]).toMatchObject({ key: "DEL-1", summary: "Issue 1", status: "In Progress", assignee: "Ana", jiraDeletedAt: at(25).toISOString(), jiraVerifiedAt: at(25).toISOString() });
  });

  it("a 'missing once' issue is still ACTIVE (not shown as deleted)", async () => {
    await seed(1);
    await deleteIssue(1);
    await reconcile(T0);
    expect((await loadTrackerRows(2026, ["Bug"], [], "active")).some((r) => r.key === "DEL-1")).toBe(true);
    expect((await loadTrackerRows(2026, ["Bug"], [], "deleted")).some((r) => r.key === "DEL-1")).toBe(false);
  });

  it("keeps year filtering, counts and pagination consistent across the two sets", async () => {
    // 2026: 6 active + 3 deleted; 2025: 2 active + 1 deleted
    for (let i = 1; i <= 9; i++) await seed(i, { created: "2026-05-01T00:00:00Z" });
    for (let i = 10; i <= 12; i++) await seed(i, { created: "2025-05-01T00:00:00Z" });
    for (const n of [7, 8, 9, 12]) await deleteIssue(n);
    await reconcile(T0);
    await reconcile(at(25));

    const labels = { acLabels: [], nonAcLabels: [] };
    const base = { year: 2026 as const, project: null, excludeProjects: [], issueType: null, q: "", missingField: null, reporter: null, creator: null, owner: null };
    const load = async (year: number | "all") => ({
      active: (await loadTrackerRows(year, ["Bug"], [], "active")).filter((r) => r.key.startsWith("DEL-")),
      deleted: (await loadTrackerRows(year, ["Bug"], [], "deleted")).filter((r) => r.key.startsWith("DEL-")),
    });

    const y26 = await load(2026);
    expect(y26.active).toHaveLength(6);
    expect(y26.deleted.map((r) => r.key).sort()).toEqual(["DEL-7", "DEL-8", "DEL-9"]);
    const counts = trackerTabCounts(y26.active, base, labels, [], y26.deleted);
    expect(counts).toMatchObject({ all: 6, deleted: 3 });
    // pagination over the deleted set (page size 2): 2 + 1, no overlap, nothing lost
    const filtered = applyTrackerFilters(y26.deleted, { ...base, tab: "deleted" }, labels);
    const pages = [filtered.slice(0, 2), filtered.slice(2, 4)];
    expect(pages.flat().map((r) => r.key).sort()).toEqual(["DEL-7", "DEL-8", "DEL-9"]);

    const y25 = await load(2025);
    expect([y25.active.length, y25.deleted.map((r) => r.key)]).toEqual([2, ["DEL-12"]]);
    const all = await load("all");
    expect([all.active.length, all.deleted.length]).toEqual([8, 4]);
  });

  it("deleted issues do not influence the year options", async () => {
    await seed(1, { created: "2026-05-01T00:00:00Z" });
    await seed(2, { created: "2023-05-01T00:00:00Z" });
    world.set("DEL-2", "missing");
    await reconcile(T0);
    await reconcile(at(25));
    expect(await earliestTrackerYear(["Bug"], [])).toBe(2026);
  });
});

describe("cron tick", () => {
  const setMode = async (mode: string) => { const { setSetting } = await import("@/lib/settings"); await setSetting(MODE_KEY, mode); };

  it("ships OFF: with no setting it does nothing, even with a missing issue", async () => {
    await seed(1);
    world.set("DEL-1", "missing");
    expect(await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0 })).toEqual({ ran: false, reason: "off" });
    expect(await flags(1)).toEqual({ deleted: null, verified: null, missingSince: null });
  });

  it("dry_run walks the table once, records findings in a setting, writes no flags, then stops", async () => {
    await seed(1);
    await seed(2);
    world.set("DEL-2", "missing");
    await setMode("dry_run");
    const out = await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0 });
    expect(out).toMatchObject({ ran: true, reason: "dry run complete" });
    expect(await setting(DRY_RUN_STATE_KEY)).toMatchObject({ checked: 2, missing: ["DEL-2"], completedAt: T0.toISOString() });
    expect(await flags(2)).toEqual({ deleted: null, verified: null, missingSince: null });
    expect((await runDeletionReconcileTick({ now: at(1), probe: fakeProbe(), delayMs: 0 })).ran).toBe(false);
  });

  it("on: runs the real reconciliation (automatic confirmation explicitly enabled)", async () => {
    await seed(1);
    world.set("DEL-1", "missing");
    await setMode("on");
    const { setSetting } = await import("@/lib/settings");
    await setSetting(AUTO_CONFIRM_KEY, true);
    const first = await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0 });
    expect(first).toMatchObject({ ran: true, reason: "queue empty" });
    expect((await flags(1)).missingSince).toEqual(T0);
    await runDeletionReconcileTick({ now: at(25), probe: fakeProbe(), delayMs: 0 });
    expect((await flags(1)).deleted).toEqual(at(25));
  });
});

describe("hardening", () => {
  const setMode = async (mode: string) => { const { setSetting } = await import("@/lib/settings"); await setSetting(MODE_KEY, mode); };
  const clearSetting = async (key: string) => { const { setSetting } = await import("@/lib/settings"); await prisma.$executeRawUnsafe(`delete from settings where key = '${key}'`); await setSetting("performance.__noop", 1); };

  it("lease: only one holder at a time, an expired lease can be taken over, release frees it", async () => {
    expect(await acquireLease(LEASE_KEY, 60_000)).toBe(true);
    expect(await acquireLease(LEASE_KEY, 60_000)).toBe(false); // live lease held
    await releaseLease(LEASE_KEY);
    expect(await acquireLease(LEASE_KEY, 60_000)).toBe(true);
    await prisma.$executeRawUnsafe(`update settings set value = '{"until":"2020-01-01T00:00:00.000Z"}' where key = '${LEASE_KEY}'`); // a crashed holder
    expect(await acquireLease(LEASE_KEY, 60_000)).toBe(true);
  });

  it("two overlapping ticks: the second does nothing and touches no Jira", async () => {
    await seed(1);
    await setMode("on");
    expect(await acquireLease(LEASE_KEY, 60_000)).toBe(true); // a run is already in progress
    const search = vi.fn();
    const out = await runDeletionReconcileTick({ now: T0, probe: { ...fakeProbe(), search }, delayMs: 0 });
    expect(out).toEqual({ ran: false, reason: "another reconcile run is in progress" });
    expect(search).not.toHaveBeenCalled();
    expect((await flags(1)).verified).toBeNull();
  });

  it("the lease is released after a run, even when the run throws", async () => {
    await seed(1);
    await setMode("on");
    const boom: Probe = { ...fakeProbe(), search: async () => { throw new Error("boom"); } };
    await expect(runDeletionReconcileTick({ now: T0, probe: boom, delayMs: 0 })).rejects.toThrow("boom");
    expect(await acquireLease(LEASE_KEY, 60_000)).toBe(true); // free again
  });

  it("saves a summary of every run, with a short history, readable from one setting", async () => {
    await seed(1);
    await seed(2);
    world.set("DEL-2", "missing");
    await setMode("on");
    await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0 });
    await runDeletionReconcileTick({ now: at(7), probe: fakeProbe(), delayMs: 0 });
    const rec = await setting(LAST_RUN_KEY);
    expect(rec.last).toMatchObject({ mode: "on", checked: 1, newMissing: 0, pendingReview: 1, anomaly: null, completed: true, reason: "queue empty" }); // second run: only the re-check of DEL-2: not a first sighting, still pending review
    expect(rec.recent).toHaveLength(2);
    expect(rec.recent[0]).toMatchObject({ checked: 2, newMissing: 1 });
    expect(rec.recent[0].durationMs).toBeGreaterThanOrEqual(0);
    expect((await setting(LAST_RUN_KEY)).last.newMissingSample).toEqual([]);
    const first = rec.recent[0];
    expect(first.at).toBe(T0.toISOString());
  });

  it("breaker: a run that finds an implausible number of NEW missing issues stops, records nothing from that batch, and halts 'on'", async () => {
    for (let i = 1; i <= 20; i++) {
      await seed(i);
      if (i <= 6) world.set(`DEL-${i}`, "missing"); // 6 of 20: below the per-batch majority rule, above the run limit below
    }
    await setMode("on");
    const out = await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0, maxNewMissingPerRun: 3 });
    expect(out.reason).toMatch(/halted by anomaly/);
    expect(out.summary!.anomaly).toMatch(/limit 3/);
    for (let i = 1; i <= 6; i++) expect(await flags(i)).toMatchObject({ missingSince: null, deleted: null }); // the held-back batch left no trace

    const alert = await setting(ALERT_KEY);
    expect(alert).toMatchObject({ at: T0.toISOString(), newMissing: 0 });

    // halted: the next tick does not even ask Jira
    const search = vi.fn();
    const again = await runDeletionReconcileTick({ now: at(1), probe: { ...fakeProbe(), search }, delayMs: 0 });
    expect(again.ran).toBe(false);
    expect(again.reason).toMatch(/halted by an anomaly alert/);
    expect(search).not.toHaveBeenCalled();

    // an operator reviews and clears the alert: it resumes
    await clearSetting(ALERT_KEY);
    const resumed = await runDeletionReconcileTick({ now: at(2), probe: fakeProbe(), delayMs: 0, maxNewMissingPerRun: 50 });
    expect(resumed.ran).toBe(true);
    expect(resumed.summary!.firstSighting).toHaveLength(6);
  });

  it("breaker: counts FIRST sightings only, so a growing review backlog (re-checks of candidates) never trips it", async () => {
    for (let i = 1; i <= 8; i++) {
      await seed(i);
      world.set(`DEL-${i}`, "missing");
    }
    await seed(9);
    await reconcile(T0, { batchSize: 50, maxNewMissingPerRun: 50, autoConfirm: false });
    // days later the same 8 are still missing and still awaiting review: re-checks are not first sightings, so a limit of 2 does not trip
    const later = await reconcile(at(24 * 8), { batchSize: 50, maxNewMissingPerRun: 2, autoConfirm: false });
    expect(later.anomaly).toBeNull();
    expect(later.checked).toBe(9);
    expect(later.pendingReview).toBe(8);
    expect(later.newMissing).toBe(0);
  });

  it("a backlog of 100 pending candidates does not halt the job: only first sightings count", async () => {
    // 200 issues, every other one missing (so no batch is a majority-missing batch): 100 candidates already awaiting review
    for (let i = 1; i <= 200; i++) {
      await seed(i);
      if (i % 2 === 0) world.set(`DEL-${i}`, "missing");
    }
    await prisma.$executeRawUnsafe(`update jira_issues set jira_missing_since = '2026-11-01', jira_verified_at = '2026-11-01' where issue_key like 'DEL-%' and split_part(issue_key, '-', 2)::int % 2 = 0`);
    const s = await reconcile(T0, { batchSize: 50, autoConfirm: false }); // default limit max(25, 1%) = 25, but nothing here is a first sighting
    expect(s).toMatchObject({ anomaly: null, newMissing: 0, pendingReview: 100, confirmedDeleted: [], suspiciousBatches: 0 });
  });

  it("the default limit is max(25, 1% of the queue): a normal handful of deletions never trips it", async () => {
    for (let i = 1; i <= 30; i++) await seed(i);
    for (let i = 1; i <= 5; i++) world.set(`DEL-${i}`, "missing");
    const s = await reconcile(T0, { batchSize: 50 });
    expect(s.anomaly).toBeNull();
    expect(s.firstSighting).toHaveLength(5);
  });

  it("dry run records an anomaly in its state but never raises the halting alert", async () => {
    for (let i = 1; i <= 20; i++) {
      await seed(i);
      if (i <= 6) world.set(`DEL-${i}`, "missing");
    }
    await setMode("dry_run");
    const out = await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0, maxNewMissingPerRun: 3 });
    expect(out.reason).toMatch(/anomaly/);
    expect(await setting(ALERT_KEY)).toBeUndefined();
    expect((await setting(DRY_RUN_STATE_KEY)).aborted).toMatch(/limit 3/);
  });
});

describe("automatic confirmation is OFF by default (deletion is an administrator decision)", () => {
  const setMode = async (mode: string) => { const { setSetting } = await import("@/lib/settings"); await setSetting(MODE_KEY, mode); };

  it("a repeatedly-missing issue stays a candidate however long it has been missing", async () => {
    await seed(1);
    world.set("DEL-1", "missing");
    const probe = fakeProbe();
    await runDeletionReconcile(null, { ...opts, now: T0, probe }); // default options: autoConfirm not set
    for (const h of [25, 24 * 8, 24 * 30]) {
      const s = await runDeletionReconcile(null, { ...opts, now: at(h), probe });
      expect(s.confirmedDeleted).toEqual([]);
    }
    expect(await flags(1)).toMatchObject({ deleted: null, missingSince: T0 });
    expect((await flags(1)).verified).toEqual(at(24 * 30)); // still re-checked, so it can be cleared if Jira shows it again
  });

  it("the cron tick does not confirm unless the setting is explicitly true", async () => {
    await seed(1);
    world.set("DEL-1", "missing");
    await setMode("on");
    await runDeletionReconcileTick({ now: T0, probe: fakeProbe(), delayMs: 0 });
    const out = await runDeletionReconcileTick({ now: at(30), probe: fakeProbe(), delayMs: 0 });
    expect(out.summary!.confirmedDeleted).toEqual([]);
    expect(await flags(1)).toMatchObject({ deleted: null, missingSince: T0 });
    expect((await setting(LAST_RUN_KEY)).last).toMatchObject({ confirmedDeleted: 0, pendingReview: 1 });
  });

  it("a candidate that Jira shows again is cleared (still no admin action needed)", async () => {
    await seed(1);
    world.set("DEL-1", "missing");
    await runDeletionReconcile(null, { ...opts, now: T0, probe: fakeProbe() });
    world.set("DEL-1", "exists");
    await runDeletionReconcile(null, { ...opts, now: at(7), probe: fakeProbe() });
    expect(await flags(1)).toMatchObject({ deleted: null, missingSince: null });
  });
});
