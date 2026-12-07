import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The administrator-controlled deletion workflow against a real, migrated PostgreSQL, through the real route handler.
// Only Jira (a fake) and the session (a stub) are replaced. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the deletion-admin database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

// ---- fakes ---------------------------------------------------------------------------------------------------------------------
type St = "exists" | "missing" | "timeout";
const world = new Map<string, St>();
const probeRef: { current: import("./jiraExistence").JiraProbe | null } = { current: null };
const fakeProbe = (): import("./jiraExistence").JiraProbe => ({
  async search(keys) {
    return { kind: "ok", found: new Set(keys.filter((k) => (world.get(k) ?? "exists") === "exists")) };
  },
  async getIssue(key) {
    const st = world.get(key) ?? "exists";
    if (st === "exists") return { kind: "exists", actualKey: key };
    if (st === "timeout") return { kind: "error", reason: "request failed: TimeoutError" };
    return { kind: "not_found" };
  },
  async canBrowse() {
    return true;
  },
});

const session: { user: unknown } = { user: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), getCurrentUser: async () => session.user }));
vi.mock("./deletionProbe", () => ({ adminActionProbe: async () => probeRef.current }));
const jira = { page: vi.fn() };
vi.mock("./jira", async (orig) => ({
  ...(await orig<typeof import("./jira")>()),
  getJiraCreds: async () => ({ url: "https://x.atlassian.net", email: "a", token: "t" }),
  testJiraConnection: async () => "me",
  fetchRawJqlPage: (...a: unknown[]) => jira.page(...a),
}));

const { prisma } = await import("@/lib/db");
const { POST } = await import("@/app/api/qa/tracker/[key]/deletion/route");
const { runDeletionReconcile } = await import("./deletionReconcile");
const { pickBatch, countQueue } = await import("./deletionStore");
const { loadTrackerRows } = await import("./qaTrackerData");
const { ACTION_MARK, ACTION_RESTORE, ACTION_MARK_BLOCKED, deletionMarkers } = await import("./deletionAdmin");
const { ACTION_SYNC_RESTORE } = await import("./deletionStore");
const { startCustomJqlSyncRun, runCustomJqlSyncBatch } = await import("./sync");
type Live = import("./jira").LiveJiraIssue;

// ---- helpers -------------------------------------------------------------------------------------------------------------------
const T0 = new Date("2026-11-10T00:00:00Z");
const at = (h: number) => new Date(T0.getTime() + h * 3_600_000);
const opts = { trackerTypes: ["Bug"], delayMs: 0, sleep: async () => {} };
const reconcile = (now: Date, over: Record<string, unknown> = {}) => runDeletionReconcile(null, { ...opts, now, probe: fakeProbe(), ...over });

let adminId = 0;
let managerId = 0;
const as = (role: "admin" | "manager" | "anon") => {
  session.user = role === "anon" ? null : role === "admin" ? { id: adminId, name: "Dewi Admin", role: "admin", extraPermissions: null } : { id: managerId, name: "Mo Manager", role: "manager", extraPermissions: null };
};
const post = (key: string, body: unknown = { action: "mark_deleted", confirm: true }) =>
  POST(new NextRequest(`http://localhost/api/qa/tracker/${key}/deletion`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ key }) });
const mark = (key: string) => post(key, { action: "mark_deleted", confirm: true });
const restore = (key: string) => post(key, { action: "restore", confirm: true });

async function seed(n: number, over: { type?: string; created?: string; assignee?: string } = {}) {
  const type = await prisma.jiraIssueType.upsert({ where: { name: over.type ?? "Bug" }, update: {}, create: { name: over.type ?? "Bug" } });
  const status = await prisma.jiraStatus.upsert({ where: { name: "In Progress" }, update: {}, create: { name: "In Progress" } });
  await prisma.jiraIssue.create({ data: { issueKey: `ADM-${n}`, summary: `Issue ${n}`, createdDate: new Date(over.created ?? "2026-03-01T00:00:00Z"), issueTypeId: type.id, statusId: status.id } });
}
const row = async (n: number) => (await prisma.jiraIssue.findUnique({ where: { issueKey: `ADM-${n}` } }))!;
const audit = (action?: string) =>
  prisma.auditLog.findMany({ where: { resourceId: { startsWith: "ADM-" }, ...(action ? { action } : {}) }, orderBy: { id: "asc" } });
const keysIn = async (scope: "active" | "deleted" | "candidates") => (await loadTrackerRows(2026, ["Bug"], [], scope)).filter((r) => r.key.startsWith("ADM-")).map((r) => r.key).sort();
/** A candidate: Jira reported it missing (the reconciliation job only ever gets this far on its own). */
async function makeCandidate(n: number) {
  await seed(n);
  world.set(`ADM-${n}`, "missing");
  await reconcile(T0);
  expect((await row(n)).jiraMissingSince).not.toBeNull();
}

async function clean() {
  await prisma.$executeRawUnsafe(`delete from audit_logs where resource_id like 'ADM-%' or action like 'performance.deleted_issue.%'`);
  await prisma.$executeRawUnsafe(`delete from jira_table_history where issuekey like 'ADM-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_links where from_key like 'ADM-%' or to_key like 'ADM-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'ADM-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_sync_runs`);
}
beforeEach(async () => {
  await clean();
  world.clear();
  probeRef.current = fakeProbe();
  jira.page.mockReset();
  adminId = (await prisma.user.upsert({ where: { email: "adm-admin@test.invalid" }, update: {}, create: { name: "Dewi Admin", email: "adm-admin@test.invalid", role: "admin" } })).id;
  managerId = (await prisma.user.upsert({ where: { email: "adm-manager@test.invalid" }, update: {}, create: { name: "Mo Manager", email: "adm-manager@test.invalid", role: "manager" } })).id;
  as("admin");
});
afterAll(async () => {
  await clean();
  await prisma.user.deleteMany({ where: { email: { in: ["adm-admin@test.invalid", "adm-manager@test.invalid"] } } });
  await prisma.$disconnect();
});

// ---------------------------------------------------------------------------------------------------------------------------------
describe("discovery never deletes", () => {
  it("a missing issue becomes a candidate and stays one, however long it has been missing; it remains ACTIVE until an administrator acts", async () => {
    await makeCandidate(1);
    for (const h of [25, 24 * 8, 24 * 90]) {
      const s = await reconcile(at(h)); // default options: no automatic confirmation
      expect(s.confirmedDeleted).toEqual([]);
    }
    const r = await row(1);
    expect([r.jiraDeletedAt, r.jiraMissingSince]).toEqual([null, T0]);
    expect(await keysIn("candidates")).toEqual(["ADM-1"]);
    expect(await keysIn("active")).toEqual(["ADM-1"]); // still counted as active everywhere else
    expect(await keysIn("deleted")).toEqual([]);
  });

  it("a partial / windowed sync that omits an issue, or an old updated date, never makes it a candidate or deleted", async () => {
    await seed(1);
    await seed(2);
    await prisma.$executeRawUnsafe(`update jira_issues set updated_date = '2019-01-01' where issue_key = 'ADM-1'`); // looks long-dead
    const live = (n: number): Live => ({
      key: `ADM-${n}`, summary: `Issue ${n}`, created: "2026-03-01T00:00:00.000Z", updated: "2026-03-02T00:00:00.000Z", resolutiondate: null, issueTypeName: "Bug", statusName: "Open",
      statusCategoryKey: "new", priorityName: null, severityName: null, projectKey: "ADM", assignee: null, reporter: null, tester: null, owner: null, engineer: null, storyPoints: null,
      storyPointEstimate: null, sprints: [], actualStart: null, actualEnd: null, dueDate: null, service: null, parentKey: null, parentSummary: null, parentType: null, labels: [], rawLinks: [],
    }) as Live;
    jira.page.mockResolvedValueOnce({ issues: [live(3)], nextPageToken: null }); // a page with neither ADM-1 nor ADM-2
    const { runId } = await startCustomJqlSyncRun("project = ADM", null);
    await runCustomJqlSyncBatch({ runId, jql: "project = ADM", batchSize: 50, maxIssues: 100, cursor: null, actorUserId: null });
    for (const n of [1, 2]) {
      const r = await row(n);
      expect([r.jiraDeletedAt, r.jiraMissingSince, r.jiraVerifiedAt]).toEqual([null, null, null]);
    }
    expect(await keysIn("candidates")).toEqual([]);
  });
});

describe("Mark as Deleted", () => {
  it("moves a candidate to Deleted Issues, records who and when in the audit log, and shows the administrator's name", async () => {
    await makeCandidate(1);
    await makeCandidate(2);
    const before = Date.now();
    const res = await mark("ADM-1");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, key: "ADM-1", state: "deleted", jiraCheck: "confirmed_missing" });

    const r = await row(1);
    expect(r.jiraDeletedAt).not.toBeNull();
    expect(r.deletedAt).toBeNull(); // archived-orphan semantics untouched
    expect(await keysIn("deleted")).toEqual(["ADM-1"]);
    expect(await keysIn("active")).toEqual(["ADM-2"]); // gone from All Issues
    expect(await keysIn("candidates")).toEqual(["ADM-2"]); // gone from Potentially Deleted; the other candidate is untouched

    const [entry] = await audit(ACTION_MARK);
    expect(entry).toMatchObject({ userId: adminId, resourceType: "jira_issue", resourceId: "ADM-1", category: "general" });
    expect(entry.createdAt.getTime()).toBeGreaterThanOrEqual(before - 2000);
    expect(JSON.parse(entry.details!)).toMatchObject({ issueKey: "ADM-1", jiraCheck: "confirmed_missing" });
    expect(JSON.parse(entry.beforeState!)).toMatchObject({ jira_deleted_at: null });
    expect(JSON.parse(entry.afterState!).jira_deleted_at).toBe(r.jiraDeletedAt!.toISOString());

    const shown = (await loadTrackerRows(2026, ["Bug"], [], "deleted")).find((x) => x.key === "ADM-1")!;
    expect(shown).toMatchObject({ deletedBy: "Dewi Admin", status: "In Progress", jiraDeletedAt: r.jiraDeletedAt!.toISOString() });
  });

  it("a manually deleted issue is excluded from further reconciliation checks (no Jira call, not in the queue)", async () => {
    await makeCandidate(1);
    await mark("ADM-1");
    const q = { afterId: 0, take: 50, allTypes: false, types: ["Bug"], staleBefore: at(24 * 365), recheckMissingBefore: at(24 * 365) }; // everything is "stale"
    expect((await pickBatch(q)).map((x) => x.issue_key)).not.toContain("ADM-1");
    expect(await countQueue({ ...q })).toBe(0);
    const search = vi.fn(async () => ({ kind: "ok", found: new Set<string>() }) as const);
    const s = await runDeletionReconcile(null, { ...opts, now: at(24 * 30), probe: { ...fakeProbe(), search } });
    expect(s.checked).toBe(0);
    expect(search).not.toHaveBeenCalled();
  });

  it("asks Jira first: if Jira still has the issue it is NOT marked, the candidate flag is cleared, and the attempt is audited", async () => {
    await makeCandidate(1);
    world.set("ADM-1", "exists"); // it came back
    const res = await mark("ADM-1");
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ success: false, code: "jira_has_issue", cleared: true });
    const r = await row(1);
    expect([r.jiraDeletedAt, r.jiraMissingSince]).toEqual([null, null]);
    expect(await keysIn("deleted")).toEqual([]);
    expect(await audit(ACTION_MARK)).toHaveLength(0);
    const [blocked] = await audit(ACTION_MARK_BLOCKED);
    expect(blocked).toMatchObject({ userId: adminId, resourceId: "ADM-1" });
  });

  it("if Jira cannot be reached the administrator's decision stands, and the audit row says the check was unverifiable", async () => {
    await makeCandidate(1);
    world.set("ADM-1", "timeout");
    expect((await mark("ADM-1")).status).toBe(200);
    expect((await row(1)).jiraDeletedAt).not.toBeNull();
    expect(JSON.parse((await audit(ACTION_MARK))[0].details!).jiraCheck).toMatch(/^unverifiable: .*Timeout/);

    await makeCandidate(2);
    probeRef.current = null; // Jira not configured
    expect((await mark("ADM-2")).status).toBe(200);
    expect(JSON.parse((await audit(ACTION_MARK))[1].details!).jiraCheck).toBe("unverifiable: Jira is not configured");
  });

  it("refuses what is not a candidate, what is already deleted, and what is not a tracker issue", async () => {
    await seed(1); // active, never reported missing
    expect((await mark("ADM-1")).status).toBe(409);
    expect((await (await mark("ADM-1")).json()).code).toBe("not_a_candidate");

    await makeCandidate(2);
    expect((await mark("ADM-2")).status).toBe(200);
    const again = await mark("ADM-2"); // a double click
    expect(again.status).toBe(409);
    expect((await again.json()).code).toBe("already_deleted");
    expect(await audit(ACTION_MARK)).toHaveLength(1); // exactly one record

    expect((await mark("ADM-999")).status).toBe(404);
    await seed(3, { type: "Task" });
    await prisma.$executeRawUnsafe(`update jira_issues set jira_missing_since = now() where issue_key = 'ADM-3'`);
    expect((await mark("ADM-3")).status).toBe(404); // outside the tracker's bug/defect scope

    await makeCandidate(4);
    await prisma.$executeRawUnsafe(`update jira_issues set deleted_at = now() where issue_key = 'ADM-4'`); // archived orphan
    expect((await mark("ADM-4")).status).toBe(404);
  });

  it("two administrators racing: exactly one wins, one audit row", async () => {
    await makeCandidate(1);
    const [a, b] = await Promise.all([mark("ADM-1"), mark("ADM-1")]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect(await audit(ACTION_MARK)).toHaveLength(1);
    expect((await row(1)).jiraDeletedAt).not.toBeNull();
  });
});

describe("permissions are enforced by the server", () => {
  it("a manager (and an anonymous caller) can neither mark nor restore, and nothing changes or is audited", async () => {
    await makeCandidate(1);
    await makeCandidate(2);
    await mark("ADM-2"); // as admin
    const snapshot = [await row(1), await row(2)];
    const auditBefore = (await audit()).length;

    for (const who of ["manager", "anon"] as const) {
      as(who);
      expect((await mark("ADM-1")).status).toBe(403);
      expect((await restore("ADM-2")).status).toBe(403);
    }
    expect([await row(1), await row(2)]).toEqual(snapshot);
    expect((await audit()).length).toBe(auditBefore);
  });

  it("the explicit confirmation flag is required even for an administrator", async () => {
    await makeCandidate(1);
    expect((await post("ADM-1", { action: "mark_deleted" })).status).toBe(422);
    expect((await row(1)).jiraDeletedAt).toBeNull();
  });
});

describe("Restore", () => {
  it("an administrator restores a deleted issue: it is active again, audited, and rejoins the reconciliation queue", async () => {
    await makeCandidate(1);
    await mark("ADM-1");
    const startedAt = Date.now();
    const res = await restore("ADM-1");
    expect(res.status).toBe(200);
    const r = await row(1);
    expect([r.jiraDeletedAt, r.jiraMissingSince]).toEqual([null, null]);
    expect(r.jiraVerifiedAt!.getTime()).toBeGreaterThanOrEqual(startedAt - 2000); // stamped now, so it is not instantly re-flagged
    expect(await keysIn("active")).toEqual(["ADM-1"]);
    expect(await keysIn("deleted")).toEqual([]);
    expect(await keysIn("candidates")).toEqual([]);
    const [entry] = await audit(ACTION_RESTORE);
    expect(entry).toMatchObject({ userId: adminId, resourceId: "ADM-1" });
    expect(JSON.parse(entry.afterState!)).toEqual({ jira_deleted_at: null });
    // it is checked again (once its verification is older than the window)
    expect(await countQueue({ afterId: 0, allTypes: false, types: ["Bug"], staleBefore: at(24 * 365), recheckMissingBefore: at(24 * 365) })).toBe(1);
  });

  it("refuses to restore what is not deleted, and what does not exist", async () => {
    await seed(1);
    expect((await restore("ADM-1")).status).toBe(409);
    expect((await restore("ADM-404")).status).toBe(404);
  });

  it("a restored issue that is genuinely gone is simply found missing again later (a candidate, never auto-deleted)", async () => {
    await makeCandidate(1);
    await mark("ADM-1");
    await restore("ADM-1");
    const s = await reconcile(at(24 * 8 + 24 * 400)); // far later: re-verified, still gone
    expect(s.firstSighting).toEqual(["ADM-1"]);
    expect((await row(1)).jiraDeletedAt).toBeNull();
  });
});

describe("normal synchronisation still recognises a returning issue", () => {
  it("a sync that returns an issue restores it, and the audit log says the sync did", async () => {
    await makeCandidate(1);
    await mark("ADM-1");
    const live: Live = {
      key: "ADM-1", summary: "Issue 1", created: "2026-03-01T00:00:00.000Z", updated: "2026-03-02T00:00:00.000Z", resolutiondate: null, issueTypeName: "Bug", statusName: "Open",
      statusCategoryKey: "new", priorityName: null, severityName: null, projectKey: "ADM", assignee: null, reporter: null, tester: null, owner: null, engineer: null, storyPoints: null,
      storyPointEstimate: null, sprints: [], actualStart: null, actualEnd: null, dueDate: null, service: null, parentKey: null, parentSummary: null, parentType: null, labels: [], rawLinks: [],
    } as Live;
    jira.page.mockResolvedValueOnce({ issues: [live], nextPageToken: null });
    const { runId } = await startCustomJqlSyncRun("project = ADM", null);
    await runCustomJqlSyncBatch({ runId, jql: "project = ADM", batchSize: 50, maxIssues: 100, cursor: null, actorUserId: null });

    const r = await row(1);
    expect([r.jiraDeletedAt, r.jiraMissingSince]).toEqual([null, null]);
    expect(await keysIn("active")).toEqual(["ADM-1"]);
    const [entry] = await audit(ACTION_SYNC_RESTORE);
    expect(entry.userId).toBeNull();
    expect(JSON.parse(entry.details!)).toMatchObject({ issueKeys: ["ADM-1"], count: 1 });
  });
});

describe("history, archive semantics and dashboard inputs are untouched", () => {
  it("mark + restore change nothing but the three flags: no issue column, no history row, no archived row, no star/history count", async () => {
    await seed(1, { assignee: "Ana" });
    await prisma.jiraTableHistory.create({ data: { issuekey: "ADM-1", summary: "Issue 1", issuetype: "Bug", status: "In Progress", project: "ADM", createdDate: new Date("2026-03-01T00:00:00Z") } });
    world.set("ADM-1", "missing");
    await reconcile(T0);
    const strip = (r: Awaited<ReturnType<typeof row>>) => ({ ...r, jiraDeletedAt: null, jiraMissingSince: null, jiraVerifiedAt: null, updatedAt: null });
    const counts = async () => ({
      history: Number((await prisma.$queryRaw<{ n: bigint }[]>`select count(*) n from jira_table_history where issuekey like 'ADM-%'`)[0].n),
      starLive: Number((await prisma.$queryRaw<{ n: bigint }[]>`select count(*) n from jira_issues where deleted_at is null`)[0].n), // what star-schema dashboards count
      archived: Number((await prisma.$queryRaw<{ n: bigint }[]>`select count(*) n from jira_issues where deleted_at is not null`)[0].n),
    });
    const before = { issue: strip(await row(1)), ...(await counts()) };
    await mark("ADM-1");
    await restore("ADM-1");
    await mark("ADM-1");
    expect({ issue: strip(await row(1)), ...(await counts()) }).toEqual(before);
  });
});

describe("who marked it", () => {
  it("reports the administrator for a manual mark, the latest mark if re-marked, and nothing for an issue deleted without an audit entry", async () => {
    await makeCandidate(1);
    await mark("ADM-1");
    expect((await deletionMarkers(["ADM-1"])).get("ADM-1")!.name).toBe("Dewi Admin");
    await restore("ADM-1");
    await reconcile(at(24 * 8 + 24 * 400)); // gone again -> candidate
    await mark("ADM-1");
    expect(await audit(ACTION_MARK)).toHaveLength(2);
    expect((await deletionMarkers(["ADM-1"])).get("ADM-1")!.name).toBe("Dewi Admin");

    await makeCandidate(2);
    await prisma.$executeRawUnsafe(`update jira_issues set jira_deleted_at = now() where issue_key = 'ADM-2'`); // e.g. the job's optional automatic confirmation
    expect((await deletionMarkers(["ADM-2"])).has("ADM-2")).toBe(false);
    const shown = (await loadTrackerRows(2026, ["Bug"], [], "deleted")).find((x) => x.key === "ADM-2")!;
    expect(shown.deletedBy).toBe("System");
  });
});
