import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Administrator row edit + forced soft delete against a real, migrated PostgreSQL, through the real route handlers.
// Only Jira (a fake) and the session (a stub) are replaced. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the row-admin database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const jiraHas = { current: false };
const probe = {
  async search(keys: string[]) { return { kind: "ok" as const, found: new Set(jiraHas.current ? keys : []) }; },
  async getIssue(key: string) { return jiraHas.current ? { kind: "exists" as const, actualKey: key } : { kind: "not_found" as const }; },
  async canBrowse() { return true; },
};
const session: { user: unknown } = { user: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user }));
vi.mock("./deletionProbe", () => ({ adminActionProbe: async () => probe }));
const jira = { page: vi.fn() };
vi.mock("./jira", async (orig) => ({
  ...(await orig<typeof import("./jira")>()),
  getJiraCreds: async () => ({ url: "https://x.atlassian.net", email: "a", token: "t" }),
  testJiraConnection: async () => "me",
  fetchRawJqlPage: (...a: unknown[]) => jira.page(...a),
}));

const { prisma } = await import("@/lib/db");
const edit = await import("@/app/api/qa/tracker/[key]/edit/route");
const deletion = await import("@/app/api/qa/tracker/[key]/deletion/route");
const { loadTrackerRows } = await import("./qaTrackerData");
const { getCacheVersion } = await import("@/lib/settings");
const { ACTION_EDIT } = await import("./rowAdmin");
const { ACTION_MARK } = await import("./deletionAdmin");
const { startCustomJqlSyncRun, runCustomJqlSyncBatch } = await import("./sync");
const { runBackfillFromHistory } = await import("@/lib/backfill");
type Live = import("./jira").LiveJiraIssue;

// ---- helpers -------------------------------------------------------------------------------------------------------------------
let adminId = 0;
let managerId = 0;
const as = (who: "admin" | "manager" | "anon") => {
  session.user = who === "anon" ? null : who === "admin" ? { id: adminId, name: "Dewi Admin", role: "admin", extraPermissions: null } : { id: managerId, name: "Mo Manager", role: "manager", extraPermissions: JSON.stringify(["access_performance", "manage_settings"]) };
};
const ctx = (key: string) => ({ params: Promise.resolve({ key }) });
const JSON_H = { "content-type": "application/json" };
const getEdit = (key: string) => edit.GET(new NextRequest(`http://localhost/api/qa/tracker/${key}/edit`), ctx(key));
const patch = (key: string, body: unknown) => edit.PATCH(new NextRequest(`http://localhost/api/qa/tracker/${key}/edit`, { method: "PATCH", headers: JSON_H, body: JSON.stringify(body) }), ctx(key));
const del = (key: string, force = true) => deletion.POST(new NextRequest(`http://localhost/api/qa/tracker/${key}/deletion`, { method: "POST", headers: JSON_H, body: JSON.stringify({ action: "mark_deleted", confirm: true, ...(force ? { force: true } : {}) }) }), ctx(key));

type Ids = { open: number; done: number; bug: number; defect: number; task: number; sevMajor: number; sevMinor: number; svcPay: number; svcOrd: number; ana: number; bob: number };
let ids: Ids;
const row = async (n: number) => (await prisma.jiraIssue.findUnique({ where: { issueKey: `RW-${n}` } }))!;
const audit = (action?: string) => prisma.auditLog.findMany({ where: { resourceId: { startsWith: "RW-" }, ...(action ? { action } : {}) }, orderBy: { id: "asc" } });
const version = async (n: number) => (await row(n)).updatedAt.toISOString();

async function seed(n: number, over: { type?: "bug" | "task"; archived?: boolean } = {}) {
  await prisma.jiraIssue.create({
    data: {
      issueKey: `RW-${n}`, summary: `Issue ${n}`, createdDate: new Date("2026-03-01T08:30:00Z"), issueTypeId: over.type === "task" ? ids.task : ids.bug, statusId: ids.open,
      assigneeId: ids.ana, severityId: ids.sevMajor, serviceId: ids.svcPay, labels: "ac-related,pay", parentKey: "RW-100", parentSummary: "Epic", description: "Original text",
      ...(over.archived ? { deletedAt: new Date() } : {}),
    },
  });
}
async function clean() {
  await prisma.$executeRawUnsafe(`delete from audit_logs where resource_id like 'RW-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_table_history where issuekey like 'RW-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_links where from_key like 'RW-%' or to_key like 'RW-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'RW-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_sync_runs`);
}
beforeEach(async () => {
  await clean();
  jiraHas.current = false;
  jira.page.mockReset();
  // un-archive: another suite's `backfill --reset` may have archived these dimension rows (deletedAt), and archived choices are (correctly) not offered
  const t = (name: string) => prisma.jiraIssueType.upsert({ where: { name }, update: { deletedAt: null }, create: { name } });
  const st = (name: string) => prisma.jiraStatus.upsert({ where: { name }, update: { deletedAt: null }, create: { name } });
  const sv = (name: string) => prisma.jiraSeverity.upsert({ where: { name }, update: { deletedAt: null }, create: { name } });
  const se = (name: string) => prisma.jiraService.upsert({ where: { name }, update: { deletedAt: null }, create: { name } });
  const us = (name: string) => prisma.jiraUser.upsert({ where: { jiraAccountId: `rw-${name}` }, update: { deletedAt: null }, create: { jiraAccountId: `rw-${name}`, name } });
  ids = {
    open: (await st("RW Open")).id, done: (await st("RW Done")).id, bug: (await t("Bug")).id, defect: (await t("Defect")).id, task: (await t("Task")).id,
    sevMajor: (await sv("RW Major")).id, sevMinor: (await sv("RW Minor")).id, svcPay: (await se("RW Payments")).id, svcOrd: (await se("RW Orders")).id, ana: (await us("RW Ana")).id, bob: (await us("RW Bob")).id,
  };
  adminId = (await prisma.user.upsert({ where: { email: "rw-admin@test.invalid" }, update: {}, create: { name: "Dewi Admin", email: "rw-admin@test.invalid", role: "admin" } })).id;
  managerId = (await prisma.user.upsert({ where: { email: "rw-manager@test.invalid" }, update: {}, create: { name: "Mo Manager", email: "rw-manager@test.invalid", role: "manager" } })).id;
  as("admin");
});
afterAll(async () => {
  await clean();
  await prisma.user.deleteMany({ where: { email: { in: ["rw-admin@test.invalid", "rw-manager@test.invalid"] } } });
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe("GET edit: the current values and the choices", () => {
  it("returns the row's editable values with ids, a version, and the dropdown options (tracker issue types only)", async () => {
    await seed(1);
    const res = await getEdit("RW-1");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ success: true, key: "RW-1", state: "active", version: await version(1) });
    expect(body.values).toMatchObject({ summary: "Issue 1", statusId: ids.open, issueTypeId: ids.bug, assigneeId: ids.ana, reporterId: null, severityId: ids.sevMajor, serviceId: ids.svcPay, labels: ["ac-related", "pay"], parentKey: "RW-100", description: "Original text", endDate: null });
    expect(body.options.issueTypes.map((o: { name: string }) => o.name)).toEqual(expect.arrayContaining(["Bug", "Defect"]));
    expect(body.options.issueTypes.map((o: { name: string }) => o.name)).not.toContain("Task");
    expect(body.options.people.map((o: { name: string }) => o.name)).toEqual(expect.arrayContaining(["RW Ana", "RW Bob"]));
  });

  it("404 for a missing issue, an archived row, and a non-tracker issue type", async () => {
    await seed(2, { archived: true });
    await seed(3, { type: "task" });
    for (const k of ["RW-404", "RW-2", "RW-3"]) expect((await getEdit(k)).status).toBe(404);
  });
});

describe("PATCH edit", () => {
  it("writes the changed fields directly to the row, audits who/when/before/after, and the tracker shows them", async () => {
    await seed(1);
    const v = await version(1);
    const cacheBefore = await getCacheVersion();
    const t0 = Date.now();
    const res = await patch("RW-1", {
      version: v, confirm: true,
      changes: { summary: "Fixed summary", statusId: ids.done, assigneeId: ids.bob, reporterId: ids.ana, ownerId: ids.bob, severityId: ids.sevMinor, serviceId: ids.svcOrd, labels: ["pay", "new"], parentKey: "rw-200", parentSummary: "New epic", description: "Edited text\nline 2", createdDate: "2026-02-15", endDate: "2026-04-02" },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.changed.sort()).toEqual(["assigneeId", "createdDate", "description", "endDate", "labels", "ownerId", "parentKey", "parentSummary", "reporterId", "serviceId", "severityId", "statusId", "summary"]);
    expect(body.version).not.toBe(v);

    const r = await row(1);
    expect(r).toMatchObject({ summary: "Fixed summary", statusId: ids.done, assigneeId: ids.bob, reporterId: ids.ana, ownerId: ids.bob, severityId: ids.sevMinor, serviceId: ids.svcOrd, labels: "pay,new", parentKey: "RW-200", parentSummary: "New epic", description: "Edited text\nline 2" });
    expect(r.createdDate!.toISOString()).toBe("2026-02-15T00:00:00.000Z");
    expect(r.resolutionDate!.toISOString()).toBe("2026-04-02T00:00:00.000Z");

    const [entry] = await audit(ACTION_EDIT);
    expect(entry).toMatchObject({ userId: adminId, resourceType: "jira_issue", resourceId: "RW-1" });
    expect(entry.createdAt.getTime()).toBeGreaterThanOrEqual(t0 - 2000);
    expect(JSON.parse(entry.details!)).toMatchObject({ issueKey: "RW-1", changedFields: expect.arrayContaining(["summary", "description"]) });
    expect(JSON.parse(entry.beforeState!)).toMatchObject({ summary: "Issue 1", statusId: ids.open, description: "Original text", labels: ["ac-related", "pay"] });
    expect(JSON.parse(entry.afterState!)).toMatchObject({ summary: "Fixed summary", statusId: ids.done, description: "Edited text\nline 2", labels: ["pay", "new"] });

    const shown = (await loadTrackerRows(2026, ["Bug"], [], "active")).find((x) => x.key === "RW-1")!;
    expect(shown).toMatchObject({ summary: "Fixed summary", status: "RW Done", assignee: "RW Bob", severity: "RW Minor", service: "RW Orders", parentKey: "RW-200" });
    expect(await getCacheVersion()).toBeGreaterThan(cacheBefore); // star-schema readers refresh
  });

  it("can clear optional fields (assignee, severity, service, parent, end date, labels)", async () => {
    await seed(1);
    await patch("RW-1", { version: await version(1), confirm: true, changes: { assigneeId: null, severityId: null, serviceId: null, parentKey: "", parentSummary: null, labels: [], endDate: null } });
    expect(await row(1)).toMatchObject({ assigneeId: null, severityId: null, serviceId: null, parentKey: null, parentSummary: null, labels: null, resolutionDate: null });
  });

  it("an edit that changes nothing is a successful no-op: no write, no audit row", async () => {
    await seed(1);
    const v = await version(1);
    const res = await patch("RW-1", { version: v, confirm: true, changes: { summary: "Issue 1", statusId: ids.open, labels: ["ac-related", "pay"], description: "Original text" } });
    expect(await res.json()).toMatchObject({ success: true, changed: [], version: v });
    expect(await version(1)).toBe(v);
    expect(await audit(ACTION_EDIT)).toHaveLength(0);
  });

  it("changes ONLY the editable fields: flags, archive state, ids, history and every other column are untouched", async () => {
    await seed(1);
    await prisma.jiraTableHistory.create({ data: { issuekey: "RW-1", summary: "Issue 1", issuetype: "Bug", project: "RW" } });
    await prisma.$executeRawUnsafe(`update jira_issues set jira_missing_since = now(), jira_verified_at = now() where issue_key = 'RW-1'`);
    const before = await row(1);
    const historyBefore = await prisma.jiraTableHistory.count({ where: { issuekey: "RW-1" } });
    await patch("RW-1", { version: await version(1), confirm: true, changes: { summary: "Changed", description: "x" } });
    const after = await row(1);
    const strip = (r: typeof before) => ({ ...r, summary: null, description: null, updatedAt: null });
    expect(strip(after)).toEqual(strip(before));
    expect(await prisma.jiraTableHistory.count({ where: { issuekey: "RW-1" } })).toBe(historyBefore);
  });

  it("works on a candidate and on a deleted row, and keeps their deletion state", async () => {
    await seed(1);
    await seed(2);
    await prisma.$executeRawUnsafe(`update jira_issues set jira_missing_since = now() where issue_key = 'RW-1'`);
    await prisma.$executeRawUnsafe(`update jira_issues set jira_deleted_at = now() where issue_key = 'RW-2'`);
    expect((await patch("RW-1", { version: await version(1), confirm: true, changes: { summary: "a" } })).status).toBe(200);
    expect((await patch("RW-2", { version: await version(2), confirm: true, changes: { summary: "b" } })).status).toBe(200);
    expect([(await row(1)).jiraMissingSince !== null, (await row(2)).jiraDeletedAt !== null]).toEqual([true, true]);
  });

  it("a stale version is refused (409) and nothing is written: a sync or another administrator got there first", async () => {
    await seed(1);
    const stale = await version(1);
    await new Promise((r) => setTimeout(r, 15));
    await prisma.jiraIssue.update({ where: { issueKey: "RW-1" }, data: { summary: "Changed by a sync" } }); // bumps updated_at
    const res = await patch("RW-1", { version: stale, confirm: true, changes: { summary: "My edit" } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: "state_changed" });
    expect((await row(1)).summary).toBe("Changed by a sync");
    expect(await audit(ACTION_EDIT)).toHaveLength(0);
  });

  it("two administrators saving from the same version: exactly one wins, one audit row", async () => {
    await seed(1);
    const v = await version(1);
    const [a, b] = await Promise.all([
      patch("RW-1", { version: v, confirm: true, changes: { summary: "A" } }),
      patch("RW-1", { version: v, confirm: true, changes: { summary: "B" } }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await audit(ACTION_EDIT)).toHaveLength(1);
  });

  it("rejects invalid input with per-field messages, and writes nothing", async () => {
    await seed(1);
    const v = await version(1);
    const bad = async (changes: Record<string, unknown>, field: string) => {
      const res = await patch("RW-1", { version: v, confirm: true, changes });
      expect(res.status, JSON.stringify(changes)).toBe(422);
      expect((await res.json()).fields).toHaveProperty(field);
    };
    await bad({ statusId: 999999 }, "statusId"); // no such status
    await bad({ statusId: null }, "statusId"); // required
    await bad({ issueTypeId: ids.task }, "issueTypeId"); // not a bug/defect type
    await bad({ assigneeId: "5" }, "assigneeId"); // not a number
    await bad({ severityId: -1 }, "severityId");
    await bad({ labels: ["a,b"] }, "labels");
    await bad({ labels: [""] }, "labels");
    await bad({ labels: "pay" }, "labels");
    await bad({ parentKey: "not a key" }, "parentKey");
    await bad({ createdDate: "yesterday" }, "createdDate");
    await bad({ createdDate: null }, "createdDate");
    await bad({ endDate: "2026-13-45" }, "endDate");
    await bad({ summary: "x".repeat(501) }, "summary");
    await bad({ summary: 5 }, "summary");
    await bad({ description: "x".repeat(200_001) }, "description");
    expect(await row(1)).toMatchObject({ summary: "Issue 1", description: "Original text" });
    expect(await audit(ACTION_EDIT)).toHaveLength(0);
  });

  it("mass assignment is impossible: naming any column outside the allow-list is rejected", async () => {
    await seed(1);
    const v = await version(1);
    for (const field of ["jiraDeletedAt", "jiraMissingSince", "deletedAt", "id", "issueKey", "jira_deleted_at", "createdAt", "updatedAt", "projectId", "resolutionDate", "sprintCount"]) {
      const res = await patch("RW-1", { version: v, confirm: true, changes: { [field]: field === "id" || field === "projectId" || field === "sprintCount" ? 1 : "2026-01-01" } });
      expect(res.status, field).toBe(422);
      expect((await res.json()).fields).toHaveProperty(field);
    }
    const r = await row(1);
    expect([r.jiraDeletedAt, r.deletedAt, r.issueKey]).toEqual([null, null, "RW-1"]);
  });

  it("is not durable against Jira, and says so: a rebuild from a newer history snapshot overwrites edited fields (the description is not part of history, so it survives)", async () => {
    await seed(1);
    await patch("RW-1", { version: await version(1), confirm: true, changes: { summary: "Admin summary", description: "Admin description" } });
    await prisma.jiraTableHistory.create({ data: { issuekey: "RW-1", summary: "Jira summary", issuetype: "Bug", status: "RW Open", project: "RW", createdDate: new Date("2026-03-01T08:30:00Z"), updatedDate: new Date("2026-06-01T00:00:00Z") } });
    await runBackfillFromHistory(null, { issueKeys: ["RW-1"] });
    const r = await row(1);
    expect(r.summary).toBe("Jira summary"); // overwritten, as the editor's warning states
    expect(r.description).toBe("Admin description");
  });
});

describe("edit permissions are enforced by the server", () => {
  it("a manager (even holding manage_settings) and an anonymous caller can neither read nor edit; nothing changes or is audited", async () => {
    await seed(1);
    const v = await version(1);
    for (const who of ["manager", "anon"] as const) {
      as(who);
      expect((await getEdit("RW-1")).status).toBe(403);
      expect((await patch("RW-1", { version: v, confirm: true, changes: { summary: "hacked" } })).status).toBe(403);
    }
    expect(await row(1)).toMatchObject({ summary: "Issue 1" });
    expect(await version(1)).toBe(v);
    expect(await audit()).toHaveLength(0);
  });

  it("confirm: true is required even for an administrator", async () => {
    await seed(1);
    expect((await patch("RW-1", { version: await version(1), changes: { summary: "x" } })).status).toBe(422);
    expect((await row(1)).summary).toBe("Issue 1");
  });
});

describe("Delete: a soft delete of any active row", () => {
  it("moves an ordinary active row to Deleted Issues, audited as forced, with the administrator shown", async () => {
    await seed(1);
    jiraHas.current = false;
    const res = await del("RW-1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, state: "deleted", jiraCheck: "confirmed_missing" });
    expect((await row(1)).jiraDeletedAt).not.toBeNull();
    expect((await row(1)).deletedAt).toBeNull(); // not an archive, not a hard delete: the row is still there
    const [entry] = await audit(ACTION_MARK);
    expect(entry).toMatchObject({ userId: adminId, resourceId: "RW-1" });
    expect(JSON.parse(entry.details!)).toMatchObject({ forced: true });
    const shown = (await loadTrackerRows(2026, ["Bug"], [], "deleted")).find((x) => x.key === "RW-1")!;
    expect(shown.deletedBy).toBe("Dewi Admin");
    expect((await loadTrackerRows(2026, ["Bug"], [], "active")).some((x) => x.key === "RW-1")).toBe(false);
  });

  it("without force an ordinary row is still refused (only candidates), and nothing is hard-deleted by either path", async () => {
    await seed(1);
    expect((await del("RW-1", false)).status).toBe(409);
    expect(await prisma.jiraIssue.count({ where: { issueKey: "RW-1" } })).toBe(1);
  });

  it("if Jira still has the issue the delete proceeds WITH A WARNING, and the next sync that returns it restores it", async () => {
    await seed(1);
    jiraHas.current = true;
    const res = await del("RW-1");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.warning).toMatch(/restore it/);
    expect(JSON.parse((await audit(ACTION_MARK))[0].details!)).toMatchObject({ forced: true, jiraCheck: "exists_overridden" });
    expect((await row(1)).jiraDeletedAt).not.toBeNull();

    const live = {
      key: "RW-1", summary: "Issue 1", created: "2026-03-01T00:00:00.000Z", updated: "2026-03-02T00:00:00.000Z", resolutiondate: null, issueTypeName: "Bug", statusName: "Open", statusCategoryKey: "new",
      priorityName: null, severityName: null, projectKey: "RW", assignee: null, reporter: null, tester: null, owner: null, engineer: null, storyPoints: null, storyPointEstimate: null, sprints: [],
      actualStart: null, actualEnd: null, dueDate: null, service: null, parentKey: null, parentSummary: null, parentType: null, labels: [], rawLinks: [],
    } as Live;
    jira.page.mockResolvedValueOnce({ issues: [live], nextPageToken: null });
    const { runId } = await startCustomJqlSyncRun("project = RW", null);
    await runCustomJqlSyncBatch({ runId, jql: "project = RW", batchSize: 50, maxIssues: 100, cursor: null, actorUserId: null });
    expect((await row(1)).jiraDeletedAt).toBeNull();
  });

  it("only administrators; not archived, not out of scope, not twice", async () => {
    await seed(1);
    for (const who of ["manager", "anon"] as const) {
      as(who);
      expect((await del("RW-1")).status).toBe(403);
    }
    expect((await row(1)).jiraDeletedAt).toBeNull();
    as("admin");
    await seed(2, { archived: true });
    await seed(3, { type: "task" });
    expect((await del("RW-2")).status).toBe(404);
    expect((await del("RW-3")).status).toBe(404);
    expect((await del("RW-1")).status).toBe(200);
    expect((await del("RW-1")).status).toBe(409);
    expect(await audit(ACTION_MARK)).toHaveLength(1);
  });

  it("an edited-then-deleted row can be restored by an administrator and keeps its edits", async () => {
    await seed(1);
    await patch("RW-1", { version: await version(1), confirm: true, changes: { summary: "Edited" } });
    await del("RW-1");
    const restore = await deletion.POST(new NextRequest("http://localhost/api/qa/tracker/RW-1/deletion", { method: "POST", headers: JSON_H, body: JSON.stringify({ action: "restore", confirm: true }) }), ctx("RW-1"));
    expect(restore.status).toBe(200);
    expect(await row(1)).toMatchObject({ summary: "Edited", jiraDeletedAt: null });
  });
});
