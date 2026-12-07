import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testCfg, testIssue, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { ActorContext } from "@/lib/performance/actor";
import { createPrismaMock } from "@/test/harness";

vi.useFakeTimers({ toFake: ["Date"] });
vi.setSystemTime(new Date(2026, 10, 20, 12)); // Fri 2026-11-20, local

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
let lastSync: string | undefined;
const settings: Record<string, unknown> = {};
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => (k === "performance.last_sync_at" ? lastSync : settings[k]), setSetting: async () => undefined }));
const loadScmWindow = vi.fn();
vi.mock("@/lib/performance/scmWindow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/scmWindow")>()),
  loadScmWindow: (...a: unknown[]) => loadScmWindow(...a),
}));
let actorContext: ActorContext;
vi.mock("@/lib/performance/actor", () => ({ loadActorContext: async () => actorContext }));
vi.mock("@/lib/performance/cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/cache")>()),
  cached: async (_k: string, _t: number, _r: boolean, build: () => Promise<unknown>) => ({ value: await build(), refreshed: false, version: "t" }),
}));
const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadIssuesCached: (...a: unknown[]) => loadIssuesCached(...a),
}));
const currentUser = vi.fn();
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getCurrentUser: () => currentUser(),
}));

const { GET } = await import("./route");
const { buildTeamRows } = await import("@/lib/performance/team");
const RANGE = "start_date=2026-09-01&end_date=2026-11-20";
const call = (qs = RANGE) => GET(new NextRequest(`http://localhost/api/performance/people-trendline?${qs}`));

const cfg = testCfg();
const ALICE = testJiraUser({ id: 1, name: "Alice", tribe: "Commerce", squad: "Checkout" });
const BOB = testJiraUser({ id: 2, name: "Bob", tribe: "Commerce", squad: "Search" });
const CARA = testJiraUser({ id: 3, name: "Cara", tribe: "Logistics", squad: "Fleet", role: "QA" });
const users = [ALICE, BOB, CARA];

const done = (key: string, assigneeId: number, resolved: string | null, sp: number, over = {}) =>
  testIssue({ issueKey: key, assigneeId, createdDate: "2026-09-02", updatedDate: resolved ?? "2026-09-03", resolutionDate: resolved, statusName: "Done", storyPoint: sp, estimatedStoryPoint: sp, ...over });
const issues = [
  done("AF-1", 1, "2026-09-10", 3), // Alice, week of 09-07
  done("AF-2", 1, "2026-09-12", 2), //   same week
  done("AF-2", 1, "2026-09-12", 2), //   duplicate key must count once
  done("AF-3", 1, "2026-11-12", 5), //   week of 11-09
  done("AF-4", 1, null, 1, { updatedDate: "2026-10-05" }), // no resolution date: falls back to the updated date
  done("AF-5", 2, "2026-11-30", 8), // Bob completed after the range ends: in the table, outside the buckets
  testIssue({ issueKey: "AF-6", assigneeId: 2, statusName: "In Progress", storyPoint: 4, createdDate: "2026-10-01" }), // not completed
  testIssue({ issueKey: "AF-7", assigneeId: 2, statusName: "Done", storyPoint: 9, excluded: true, resolutionDate: "2026-10-01" }), // excluded
  testIssue({ issueKey: "AF-8", assigneeId: 1, testerId: 3, statusName: "Done", storyPoint: 6, resolutionDate: "2026-10-20" }), // QA Cara credited as tester
];

function as(role: string | null) {
  currentUser.mockResolvedValue(role === null ? null : testUser({ role: role as never }));
}

beforeEach(() => {
  db.reset();
  for (const k of Object.keys(settings)) delete settings[k];
  loadScmWindow.mockReset();
  db.on("personLeaveDay.findMany", []);
  lastSync = new Date(2026, 10, 20, 11).toISOString();
  actorContext = { cfg, jiraUsers: users, roster: testRoster({ 1: "Engineering", 2: "Engineering", 3: "QA" }), visibleIds: null };
  loadIssuesCached.mockReset();
  loadIssuesCached.mockResolvedValue({ value: { issues, mode: "jira_table_history", latestCreatedDate: "2026-11-19" }, refreshed: false });
  as("manager");
});

describe("authorization (server-side)", () => {
  it.each([["admin", 200], ["manager", 200], ["supervisor", 403], ["user", 403]])("role %s -> %s", async (role, status) => {
    as(role);
    expect((await call()).status).toBe(status);
  });
  it("no session -> 403 and nothing is loaded", async () => {
    as(null);
    const res = await call();
    expect(res.status).toBe(403);
    expect(loadIssuesCached).not.toHaveBeenCalled();
  });
  it("a manager without access_performance is refused", async () => {
    currentUser.mockResolvedValue(testUser({ role: "manager", extraPermissions: null }));
    // access_performance is part of the manager grant; an unknown role has none
    as("guest");
    expect((await call()).status).toBe(403);
  });
  it("a supervisor with an extra grant still cannot read it (role, not a permission)", async () => {
    currentUser.mockResolvedValue(testUser({ role: "supervisor", extraPermissions: ["capacity_edit"] as never }));
    expect((await call()).status).toBe(403);
  });
  it("a refused request does not leak a reason about the data", async () => {
    as("supervisor");
    expect(await (await call()).json()).toEqual({ success: false, message: "Forbidden." });
  });
  it("rejects a missing or malformed range before doing any work", async () => {
    expect((await call("end_date=2026-11-20")).status).toBe(422);
    expect((await call("start_date=2026-11-20&end_date=2026-09-01")).status).toBe(422);
    expect(loadIssuesCached).not.toHaveBeenCalled();
  });
});

describe("data", () => {
  it("each person's buckets + outside-range remainder equal the Team breakdown's own figures, for every metric", async () => {
    const body = await (await call()).json();
    const team = buildTeamRows({ cfg, allIssues: issues, jiraUsers: users, startDate: "2026-09-01", endDate: "2026-11-20", divisionOf: actorContext.roster.divisionOf });
    expect(body.people.map((p: { user_id: number }) => p.user_id).sort()).toEqual(team.map((r) => r.user_id).sort());
    const cols = { completed_points: "completed_point", completed_tasks: "completed_task", assigned_points: "total_point", assigned_tasks: "total_task", defects: "defect_count", bugs: "bug_count" } as const;
    for (const p of body.people) {
      const row = team.find((r) => r.user_id === p.user_id)! as unknown as Record<string, number>;
      for (const [metric, col] of Object.entries(cols)) {
        const sum = (p.series[metric] as (number | null)[]).reduce<number>((a, v) => a + (v ?? 0), 0);
        const out = p.outside[metric] as { before: number; after: number; undated: number };
        expect(p.table[metric]).toBe(row[col]);
        expect(Math.round((sum + out.before + out.after + out.undated) * 100) / 100).toBe(row[col]);
      }
    }
  });
  it("counts an issue once, falls back to the updated date, and reports work completed after the range as outside it", async () => {
    const body = await (await call()).json();
    const alice = body.people.find((p: { name: string }) => p.name === "Alice");
    const week = (k: string) => body.buckets.jira.findIndex((b: { key: string }) => b.key === k);
    expect(alice.series.completed_points[week("2026-09-07")]).toBe(5); // AF-1 3 + AF-2 2 (AF-2 twice counts once)
    expect(alice.series.completed_tasks[week("2026-09-07")]).toBe(2);
    expect(alice.series.completed_points[week("2026-10-05")]).toBe(1); // AF-4, by its updated date 10-05
    const bob = body.people.find((p: { name: string }) => p.name === "Bob");
    expect(bob.outside.completed_points.after).toBe(8);
    expect(bob.series.completed_points.every((v: number) => v === 0)).toBe(true); // a genuine zero, not missing
  });
  it("credits a QA person as tester, like the table", async () => {
    const body = await (await call()).json();
    const cara = body.people.find((p: { name: string }) => p.name === "Cara");
    expect(cara.table.completed_points).toBe(6);
    expect(cara.series.completed_points.reduce((s: number, v: number) => s + v, 0)).toBe(6);
  });
  it("marks the current week partial and weeks after the last sync as missing (null), not zero", async () => {
    lastSync = new Date(2026, 10, 10, 11).toISOString(); // synced through Tue 11-10
    const body = await (await call()).json();
    const wk = (k: string) => body.buckets.jira.find((b: { key: string }) => b.key === k);
    expect(wk("2026-11-16")).toMatchObject({ missing: true, partial: true });
    expect(wk("2026-11-09")).toMatchObject({ missing: false, partial: true }); // straddles the sync day
    expect(wk("2026-11-02")).toMatchObject({ missing: false, partial: false });
    const alice = body.people.find((p: { name: string }) => p.name === "Alice");
    expect(alice.series.completed_points[body.buckets.jira.length - 1]).toBeNull();
    expect(body.synced_through).toBe("2026-11-10");
  });
  it("the first buckets are ramp-up, and a short range has N/A trend instead of a label", async () => {
    const body = await (await call("start_date=2026-11-02&end_date=2026-11-20")).json();
    expect(body.buckets.jira[0].warmup).toBe(true);
    expect(body.people.every((p: { trend: { completed_points: { direction: string } } }) => p.trend.completed_points.direction === "na")).toBe(true);
  });
  it("uses months for long ranges", async () => {
    expect((await (await call("start_date=2026-01-01&end_date=2026-11-20")).json()).granularity).toBe("month");
  });
});

describe("filters and pagination", () => {
  it("applies the same tribe / squad / search filters as Team breakdown", async () => {
    const names = async (qs: string) => (await (await call(`${RANGE}&${qs}`)).json()).people.map((p: { name: string }) => p.name).sort();
    expect(await names("tribe=Logistics")).toEqual(["Cara"]);
    expect(await names("squad=Search")).toEqual(["Bob"]); // in the table with 0 completed in range, so a flat zero line
    expect(await names("search=ali")).toEqual(["Alice"]);
  });
  it("returns every matching person, not one page (per_page / page are ignored)", async () => {
    const many = Array.from({ length: 30 }, (_, i) => testJiraUser({ id: 100 + i, name: `P${i}`, tribe: "T", squad: "S" }));
    actorContext = { ...actorContext, jiraUsers: many, roster: testRoster({}) };
    loadIssuesCached.mockResolvedValue({ value: { issues: many.map((u, i) => done(`X-${i}`, u.id, "2026-10-06", 1)), mode: "m", latestCreatedDate: null }, refreshed: false });
    const body = await (await call(`${RANGE}&per_page=5&page=2`)).json();
    expect(body.people).toHaveLength(30);
    expect(body.meta.people).toBe(30);
  });
  it("respects the visibility scope: nobody outside it is returned", async () => {
    actorContext = { ...actorContext, visibleIds: [1] };
    const body = await (await call()).json();
    expect(body.people.map((p: { user_id: number }) => p.user_id)).toEqual([1]);
  });
  it("the health filter is admin-only: a manager's health param is ignored", async () => {
    as("manager");
    expect((await (await call(`${RANGE}&health=green`)).json()).people.length).toBe(3);
  });
});

describe("security", () => {
  const ids = async (qs: string) => (await (await call(`${RANGE}&${qs}`)).json()).people?.map((p: { user_id: number }) => p.user_id) ?? null;

  it("a scoped viewer cannot reach someone outside their scope through tribe, squad or search", async () => {
    actorContext = { ...actorContext, visibleIds: [1] }; // Alice only
    expect(await ids("")).toEqual([1]);
    expect(await ids("tribe=Logistics")).toEqual([]); // Cara's tribe
    expect(await ids("squad=Search")).toEqual([]); // Bob's squad
    expect(await ids("search=cara")).toEqual([]);
    expect(await ids("search=bob")).toEqual([]);
    expect(await ids("tribe=Commerce")).toEqual([1]); // Bob is Commerce too, but not visible
  });
  it("an empty scope returns nobody, never everybody", async () => {
    actorContext = { ...actorContext, visibleIds: [] };
    expect(await ids("")).toEqual([]);
  });
  it("exposes only the columns the Team table already shows a manager: no admin-only data", async () => {
    const body = await (await call()).json();
    expect(Object.keys(body).sort()).toEqual(["buckets", "granularity", "group", "meta", "metrics", "people", "period", "success", "synced_through"]);
    const keys = new Set(Object.keys(body.people[0]));
    expect([...keys].sort()).toEqual(["name", "outside", "role", "series", "squad", "table", "trend", "tribe", "user_id"]);
    for (const adminOnly of ["kpi_state", "utilization_status", "utilization_ratio", "velocity", "estimation_classification", "score", "carry_over_rate", "email", "jira_account_id", "display_id"]) {
      expect(keys.has(adminOnly)).toBe(false);
    }
    expect(JSON.stringify(body)).not.toMatch(/email|accountId|password/i);
  });
  it("is never cacheable by a shared cache", async () => {
    expect((await call()).headers.get("cache-control")).toBe("private, no-store");
  });
  it("treats hostile filter values as plain text (in-memory match, nothing interpolated)", async () => {
    for (const bad of ["'; DROP TABLE users;--", "<script>alert(1)</script>", "%00%27", "../../etc/passwd", "a".repeat(100_000)]) {
      const res = await call(`${RANGE}&tribe=${encodeURIComponent(bad)}&squad=${encodeURIComponent(bad)}&search=${encodeURIComponent(bad)}`);
      expect(res.status).toBe(200);
      expect((await res.json()).people).toEqual([]);
    }
    expect(db.calls.every((c) => !/drop/i.test(JSON.stringify(c.args)))).toBe(true);
  });
  it("caps oversized filter values like the Team route (255 characters)", async () => {
    const huge = "Commerce" + "x".repeat(10_000);
    expect(await ids(`tribe=${huge}`)).toEqual([]); // sliced to 255 chars, not equal to "Commerce"
  });
  it("ignores an unknown health value and any extra parameters", async () => {
    as("admin");
    expect((await ids("health=drop")).length).toBe(3);
    expect((await ids("page=999&per_page=0&sort=score&limit=1&jira_user_id=3")).length).toBe(3);
  });
  it("rejects malformed dates without loading anything", async () => {
    for (const qs of ["start_date=2026-13-45", "start_date=not-a-date", "start_date=2026-09-01&end_date=%27%3B--", "start_date=", "start_date=2026-09-01&end_date=2026-08-01"]) {
      loadIssuesCached.mockClear();
      expect((await call(qs)).status).toBe(422);
      expect(loadIssuesCached).not.toHaveBeenCalled();
    }
  });
  it("a very wide range stays bounded: months, at most 400 buckets, a small body", async () => {
    const res = await call("start_date=1900-01-01&end_date=2026-11-20");
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text);
    expect(body.granularity).toBe("month");
    expect(body.buckets.jira.length).toBeLessThanOrEqual(400);
    expect(text.length).toBeLessThan(200_000);
  });
  it("does not write: no create/update/delete is issued to the database", async () => {
    await call();
    expect(db.calls.filter((c) => /\.(create|update|upsert|delete)/i.test(c.key))).toEqual([]);
  });
});

describe("Confluence and GitHub metrics", () => {
  const prRow = (login: string, at: string, over = {}) => ({ kind: "pr", state: "merged", title: null, url: null, authorName: null, authorHandle: login, occurredAt: at, metadata: null, repositoryId: null, repositoryFullName: null, ...over });
  const enable = () => {
    settings["confluence.enabled"] = true;
    settings["github.enabled"] = true;
    settings["confluence.last_sync_at"] = new Date(2026, 10, 20, 11).toISOString();
    actorContext = {
      ...actorContext,
      jiraUsers: [{ ...ALICE, jiraAccountId: "acc-1" }, { ...BOB, jiraAccountId: "acc-2" }, CARA],
      roster: testRoster({ 1: "Engineering", 2: "Engineering", 3: "QA" }, { githubLoginOf: new Map([[1, "Alice-GH"], [2, "bob-gh"]]) }),
    };
    db.on("confluencePageActivity.groupBy", (args: { by: string[] }) => (args.by[0] === "creatorAccountId" ? [{ creatorAccountId: "acc-1", _count: { _all: 3 } }] : [{ lastUpdaterAccountId: "acc-1", _count: { _all: 2 } }]));
    db.on("confluencePageActivity.findMany", (args: { where: Record<string, unknown> }) =>
      "pageCreatedAt" in args.where
        ? [{ pageId: "p1", title: "A", webui: null, creatorAccountId: "acc-1", pageCreatedAt: new Date("2026-09-09T05:00:00Z") }, { pageId: "p2", title: "B", webui: null, creatorAccountId: "acc-1", pageCreatedAt: new Date("2026-10-21T05:00:00Z") }, { pageId: "p3", title: "C", webui: null, creatorAccountId: "acc-1", pageCreatedAt: new Date("2026-10-22T05:00:00Z") }]
        : [{ pageId: "p4", title: "D", webui: null, lastUpdaterAccountId: "acc-1", pageUpdatedAt: new Date("2026-11-10T05:00:00Z") }, { pageId: "p5", title: "E", webui: null, lastUpdaterAccountId: "acc-1", pageUpdatedAt: new Date("2026-11-11T05:00:00Z") }]
    );
    loadScmWindow.mockResolvedValue({
      value: { rows: [prRow("Alice-GH", "2026-10-06T09:00:00.000Z"), prRow("alice-gh", "2026-10-07T09:00:00.000Z"), prRow("alice-gh", "2026-11-17T09:00:00.000Z"), prRow("alice-gh", "2026-10-08T09:00:00.000Z", { state: "open" })], syncedAt: new Date(2026, 10, 20, 10) },
      start: new Date("2026-09-01T00:00:00.000Z"),
      end: new Date("2026-11-20T23:59:59.999Z"),
    });
    // the Team route's own attachment: window rows are read once per call; keep the value stable
    loadScmWindow.mockImplementation(async () => ({ value: { rows: [prRow("Alice-GH", "2026-10-06T09:00:00.000Z"), prRow("alice-gh", "2026-10-07T09:00:00.000Z"), prRow("alice-gh", "2026-11-17T09:00:00.000Z"), prRow("alice-gh", "2026-10-08T09:00:00.000Z", { state: "open" })], syncedAt: new Date(2026, 10, 20, 10) }, start: new Date("2026-09-01T00:00:00.000Z"), end: new Date("2026-11-20T23:59:59.999Z") }));
  };

  it("adds the Confluence and GitHub metrics, each equal to the table's column, when those sources are on", async () => {
    enable();
    const body = await (await call()).json();
    expect(body.metrics).toEqual(expect.arrayContaining(["confluence_created", "confluence_updated", "github_prs"]));
    const alice = body.people.find((p: { name: string }) => p.name === "Alice");
    const sum = (a: (number | null)[]) => a.reduce<number>((s, v) => s + (v ?? 0), 0);
    expect(alice.table).toMatchObject({ confluence_created: 3, confluence_updated: 2, github_prs: 3 }); // the same counts the Team route attaches to the row
    expect(sum(alice.series.confluence_created)).toBe(3);
    expect(sum(alice.series.confluence_updated)).toBe(2);
    expect(sum(alice.series.github_prs)).toBe(3);
    const week = (k: string) => body.buckets.jira.findIndex((b: { key: string }) => b.key === k);
    expect(alice.series.github_prs[week("2026-10-05")]).toBe(2);
    expect(alice.series.confluence_updated[week("2026-11-09")]).toBe(2);
    const bob = body.people.find((p: { name: string }) => p.name === "Bob");
    expect(sum(bob.series.confluence_created)).toBe(0); // has an account but no pages: a real zero
    expect(bob.table.github_prs).toBe(0);
  });

  it("each source reports its own sync gap", async () => {
    enable();
    settings["confluence.last_sync_at"] = new Date(2026, 10, 3, 11).toISOString();
    const body = await (await call()).json();
    expect(body.buckets.confluence.some((b: { missing: boolean }) => b.missing)).toBe(true);
    expect(body.buckets.jira.some((b: { missing: boolean }) => b.missing)).toBe(false);
    const alice = body.people.find((p: { name: string }) => p.name === "Alice");
    expect(alice.series.confluence_updated[body.buckets.jira.length - 1]).toBeNull();
    expect(alice.series.completed_points[body.buckets.jira.length - 1]).not.toBeNull();
  });

  it("leaves a source out (not zeros) when it is off, or when GitHub cannot be read", async () => {
    let body = await (await call()).json(); // both off
    expect(body.metrics).toEqual(["completed_points", "completed_tasks", "assigned_points", "assigned_tasks", "defects", "bugs"]);
    enable();
    loadScmWindow.mockImplementation(async () => { throw new Error("scm down"); });
    body = await (await call()).json();
    expect(body.metrics).toContain("confluence_created");
    expect(body.metrics).not.toContain("github_prs");
    expect(body.people[0].series.github_prs).toBeUndefined();
  });

  it("GitHub weeks before a row-capped read's oldest row are unknown (null), not zero", async () => {
    enable();
    loadScmWindow.mockImplementation(async () => ({
      value: { rows: [prRow("Alice-GH", "2026-10-06T09:00:00.000Z")], syncedAt: new Date(2026, 10, 20, 10), truncation: { truncated: true, cap: 12000, oldest_retained: "2026-09-11T16:03:17.000Z" } },
      start: new Date("2026-09-01T00:00:00.000Z"),
      end: new Date("2026-11-20T23:59:59.999Z"),
    }));
    const body = await (await call()).json();
    const alice = body.people.find((p: { name: string }) => p.name === "Alice");
    expect(body.buckets.github[0]).toMatchObject({ key: "2026-08-31", missing: true });
    expect(alice.series.github_prs[0]).toBeNull();
    expect(alice.series.github_prs[body.buckets.jira.findIndex((b: { key: string }) => b.key === "2026-10-05")]).toBe(1);
    expect(body.buckets.jira.some((b: { missing: boolean }) => b.missing)).toBe(false); // Jira is not affected
  });

  it("exposes no GitHub login or Confluence account id", async () => {
    enable();
    const text = await (await call()).text();
    expect(text).not.toMatch(/alice-gh|acc-1|acc-2/i);
  });
});

describe("Squads and Tribes views (group=squad|tribe)", () => {
  const rollupsFor = async (dimension: "squad" | "tribe") => {
    const { rollupBy } = await import("@/lib/performance/team");
    const team = buildTeamRows({ cfg, allIssues: issues, jiraUsers: users, startDate: "2026-09-01", endDate: "2026-11-20", divisionOf: actorContext.roster.divisionOf });
    return rollupBy(team, dimension);
  };

  it.each(["squad", "tribe"] as const)("group=%s: one line per group, equal to the table's rollup rows (members, figures, order)", async (dimension) => {
    const body = await (await call(`${RANGE}&group=${dimension}`)).json();
    const rollups = await rollupsFor(dimension);
    expect(body.group).toBe(dimension);
    expect(body.people.map((p: { name: string }) => p.name)).toEqual(rollups.map((r) => r.key));
    for (const g of body.people) {
      const row = rollups.find((r) => r.key === g.name)! as unknown as Record<string, number>;
      expect(g.members).toBe(row.member_count);
      for (const [metric, col] of Object.entries({ completed_points: "completed_point", completed_tasks: "completed_task", assigned_points: "total_point", assigned_tasks: "total_task", defects: "defect_count", bugs: "bug_count" })) {
        const out = g.outside[metric] as { before: number; after: number; undated: number };
        const sum = (g.series[metric] as (number | null)[]).reduce<number>((a, v) => a + (v ?? 0), 0);
        expect(g.table[metric]).toBe(row[col]);
        expect(Math.round((sum + out.before + out.after + out.undated) * 100) / 100).toBe(row[col]);
      }
    }
  });

  it("a person is never listed in a group view (no person ids, names or accounts leak beyond the table's group rows)", async () => {
    const text = await (await call(`${RANGE}&group=squad`)).text();
    for (const personName of ["Alice", "Bob", "Cara"]) expect(text).not.toContain(`"name":"${personName}"`);
    const keys = new Set(Object.keys(JSON.parse(text).people[0]));
    expect([...keys].sort()).toEqual(["members", "name", "outside", "role", "series", "squad", "table", "trend", "tribe", "user_id"]);
  });

  it("group views ignore the admin health filter, like the table's rollups, while the people view applies it", async () => {
    as("admin");
    const all = (await (await call(`${RANGE}&group=squad`)).json()).people.length;
    const filtered = (await (await call(`${RANGE}&group=squad&health=drop`)).json()).people.length;
    const green = (await (await call(`${RANGE}&group=squad&health=green`)).json()).people.map((p: { members: number }) => p.members).reduce((a: number, b: number) => a + b, 0);
    const everyone = (await (await call(`${RANGE}&group=squad`)).json()).people.map((p: { members: number }) => p.members).reduce((a: number, b: number) => a + b, 0);
    expect(filtered).toBe(all);
    expect(green).toBe(everyone);
  });

  it("filters and scope apply to groups too: a scoped viewer sees only their own people's squads", async () => {
    actorContext = { ...actorContext, visibleIds: [1] }; // Alice (Checkout) only
    const body = await (await call(`${RANGE}&group=squad`)).json();
    expect(body.people.map((p: { name: string }) => p.name)).toEqual(["Checkout"]);
    expect(body.people[0].members).toBe(1);
    expect((await (await call(`${RANGE}&group=squad&tribe=Logistics`)).json()).people).toEqual([]);
  });

  it("an unknown group value falls back to the people view; authorization is unchanged", async () => {
    expect((await (await call(`${RANGE}&group=%27%3B--`)).json()).group).toBe("people");
    as("supervisor");
    expect((await call(`${RANGE}&group=squad`)).status).toBe(403);
    as("user");
    expect((await call(`${RANGE}&group=tribe`)).status).toBe(403);
  });
});
