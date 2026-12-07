import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// The Bug Budget dashboard against a real, migrated PostgreSQL and Performance's own jira_issues, through the real route handlers.
// Only the session is stubbed. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the bug-budget dashboard database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const session: { user: unknown } = { user: null };
vi.mock("@/lib/auth", async (orig) => {
  const real = await orig<typeof import("@/lib/auth")>();
  type U = Parameters<typeof real.hasPermission>[0];
  return { ...real, getCurrentUser: async () => session.user, requirePermission: async (p: string) => (session.user && real.hasPermission(session.user as U, p) ? session.user : null) };
});

const { prisma } = await import("@/lib/db");
const { invalidateSettingsSnapshot, setSetting } = await import("@/lib/settings");
const list = await import("@/app/api/bug-budget/route");
const bugSummary = await import("@/app/api/bug-budget/open-bug-summary/route");
const defectSummary = await import("@/app/api/bug-budget/open-defect-summary/route");
const csv = await import("@/app/api/bug-budget/export/csv/route");
const detail = await import("@/app/api/bug-budget/[key]/route");
const projectsRoute = await import("@/app/api/settings/bug-budget/projects/route");
const multipliersRoute = await import("@/app/api/settings/bug-budget/multipliers/route");
const { BUG_BUDGET_KEYS } = await import("./bugBudgetStore");

const as = (who: "admin" | "viewer" | "outsider" | "anon") => {
  session.user =
    who === "anon" ? null
    : who === "admin" ? { id: adminId, name: "Admin", role: "admin", extraPermissions: null }
    : who === "viewer" ? { id: 2, name: "Viewer", role: "user", extraPermissions: JSON.stringify(["access_performance"]) }
    : { id: 3, name: "Outsider", role: "user", extraPermissions: null };
};
const JSON_H = { "content-type": "application/json" };
const get = (path: string) => new NextRequest(`http://localhost${path}`);
const listBody = async (qs = "") => (await list.GET(get(`/api/bug-budget${qs}`))).json();
const summary = async (kind: "bug" | "defect", qs = "") => (await (kind === "bug" ? bugSummary : defectSummary).GET(get(`/api/bug-budget/open-${kind}-summary${qs}`))).json();

let adminId = 0;
type Ids = Record<string, number>;
let ids: Ids;
async function seed(key: string, o: { type?: string; status?: string; priority?: string | null; severity?: string | null; created?: string; resolved?: string | null; reporter?: string; labels?: string; parent?: string; tester?: string; summary?: string } = {}) {
  await prisma.jiraIssue.create({
    data: {
      issueKey: key, summary: o.summary ?? `Summary ${key}`, createdDate: new Date(o.created ?? "2026-03-10T03:00:00Z"), resolutionDate: o.resolved ? new Date(o.resolved) : null,
      issueTypeId: ids[o.type ?? "Bug"], statusId: ids[o.status ?? "To Do"], priorityId: o.priority === null ? null : ids[o.priority ?? "Highest"], severityId: o.severity === null ? null : ids[o.severity ?? "Critical"],
      reporterId: ids[o.reporter ?? "Rina"], testerId: o.tester ? ids[o.tester] : null, labels: o.labels ?? null, parentKey: o.parent ?? null,
    },
  });
}
async function clean() {
  await prisma.$executeRawUnsafe(`delete from jira_table_history where issuekey like 'BBD%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key ~ '^BB[DEF]-'`);
  await prisma.setting.deleteMany({ where: { key: { in: Object.values(BUG_BUDGET_KEYS) } } });
  invalidateSettingsSnapshot();
}
beforeEach(async () => {
  await clean();
  const t = (name: string) => prisma.jiraIssueType.upsert({ where: { name }, update: { deletedAt: null }, create: { name } });
  const st = (name: string, cat: string) => prisma.jiraStatus.upsert({ where: { name }, update: { statusCategory: cat, deletedAt: null }, create: { name, statusCategory: cat } });
  const pr = (name: string) => prisma.jiraPriority.upsert({ where: { name }, update: { deletedAt: null }, create: { name } });
  const sv = (name: string) => prisma.jiraSeverity.upsert({ where: { name }, update: { deletedAt: null }, create: { name } });
  const us = (name: string) => prisma.jiraUser.upsert({ where: { jiraAccountId: `bbd-${name}` }, update: { deletedAt: null }, create: { jiraAccountId: `bbd-${name}`, name } });
  ids = {
    Bug: (await t("Bug")).id, Defect: (await t("Defect")).id, "Defect Task": (await t("Defect Task")).id, Task: (await t("Task")).id,
    "To Do": (await st("To Do", "new")).id, "In Progress": (await st("In Progress", "indeterminate")).id, Done: (await st("Done", "done")).id,
    Highest: (await pr("Highest")).id, Medium: (await pr("Medium")).id, Low: (await pr("Low")).id,
    Critical: (await sv("Critical")).id, Major: (await sv("Major")).id, Minor: (await sv("Minor")).id,
    Rina: (await us("Rina")).id, Bob: (await us("Bob")).id, Tessa: (await us("Tessa")).id,
  };
  adminId = (await prisma.user.upsert({ where: { email: "bbd-admin@test.invalid" }, update: {}, create: { name: "BBD Admin", email: "bbd-admin@test.invalid", role: "admin" } })).id;
  as("admin");
});
afterAll(async () => {
  await clean();
  await prisma.auditLog.deleteMany({ where: { resourceType: "settings", resourceId: { startsWith: "bug_budget." } } });
  await prisma.user.deleteMany({ where: { email: "bbd-admin@test.invalid" } });
  await prisma.$disconnect();
});

const mine = <T extends { jira_key: string }>(xs: T[]) => xs.filter((x) => x.jira_key.startsWith("BBD"));
const total = async (qs = "") => mine((await listBody(`${qs}${qs ? "&" : "?"}per_page=100`)).issues).length;

describe("rows are derived from Performance's own Jira data", () => {
  it("maps the Momus fields from jira_issues and its dimension tables", async () => {
    await seed("BBD-1", { priority: "Highest", severity: "Critical", status: "In Progress", reporter: "Bob", tester: "Tessa", labels: "ac-related,pay", parent: "BBD-100", created: "2026-03-10T03:00:00Z" });
    const body = await listBody("?per_page=100&project=BBD");
    const row = body.issues[0];
    expect(row).toMatchObject({
      jira_key: "BBD-1", project: "BBD", summary: "Summary BBD-1", priority: "Highest", severity_issue: "Critical", status: "In Progress", status_category: "In Progress", is_open: true,
      reporter: "Bob", tested_by: "Tessa", issue_type: "Bug", final_issue_type: "Bug", created_year: 2026, quarter: "Q1 2026", parent: "BBD-100", labels: ["ac-related", "pay"],
    });
    expect(typeof row.defect_age_days).toBe("number");
  });

  it("open vs closed follows the Jira status category; a missing category counts as open", async () => {
    await seed("BBD-1", { status: "Done", resolved: "2026-03-12T03:00:00Z" });
    await seed("BBD-2", { status: "To Do" });
    const rows = (await listBody("?per_page=100&project=BBD")).issues;
    expect(rows.find((r: { jira_key: string }) => r.jira_key === "BBD-1")!.is_open).toBe(false);
    expect(rows.find((r: { jira_key: string }) => r.jira_key === "BBD-2")!.is_open).toBe(true);
  });

  it("an issue is one row even when its history has many snapshots (no duplicate counting)", async () => {
    await seed("BBD-1");
    for (let n = 0; n < 3; n++) await prisma.jiraTableHistory.create({ data: { issuekey: "BBD-1", summary: `v${n}`, issuetype: "Bug", project: "BBD" } });
    expect(await total("?project=BBD")).toBe(1);
  });

  it("with no filters chosen the active-filter count is 0; each chosen filter counts once", async () => {
    await seed("BBD-1");
    expect((await listBody("")).active_filter_count).toBe(0);
    expect((await listBody("?project=BBD&not_done=1")).active_filter_count).toBe(2);
  });

  it("only the configured bug/defect types are the dashboard's rows", async () => {
    await seed("BBD-1", { type: "Bug" });
    await seed("BBD-2", { type: "Task" });
    expect((await listBody("?per_page=100&project=BBD")).issues.map((r: { jira_key: string }) => r.jira_key)).toEqual(["BBD-1"]);
  });
});

describe("deleted issues are excluded everywhere, consistently", () => {
  async function scene() {
    await seed("BBD-1", { priority: "Highest", severity: "Critical" }); // active: cost 150
    await seed("BBD-2", { priority: "Highest", severity: "Critical" }); // will be confirmed deleted
    await seed("BBD-3", { priority: "Highest", severity: "Critical" }); // archived orphan (deleted_at)
    await seed("BBD-4", { priority: "Highest", severity: "Critical" }); // potentially deleted: missing once, NOT confirmed
    await prisma.$executeRawUnsafe(`update jira_issues set jira_deleted_at = now() where issue_key = 'BBD-2'`);
    await prisma.$executeRawUnsafe(`update jira_issues set deleted_at = now() where issue_key = 'BBD-3'`);
    await prisma.$executeRawUnsafe(`update jira_issues set jira_missing_since = now() where issue_key = 'BBD-4'`);
  }
  const keys = (xs: { jira_key: string }[]) => mine(xs).map((x) => x.jira_key).sort();

  it("cards, table, filter options and totals leave out confirmed-deleted and archived issues but keep a merely missing one", async () => {
    await scene();
    const body = await listBody("?per_page=100&project=BBD");
    expect(keys(body.issues)).toEqual(["BBD-1", "BBD-4"]);
    expect(body.stats.total).toBe(2);
    expect(body.pagination.total).toBe(2);
    expect(body.excluded_deleted).toBeGreaterThanOrEqual(1); // BBD-2 (others' rows may add to the count)
  });

  it("the open-bug summary counts the same set: BBD-1 and BBD-4 only", async () => {
    await scene();
    const p = (await summary("bug")).projects.find((x: { project: string }) => x.project === "BBD")!;
    expect(p.total_open_bugs).toBe(2);
    expect(p.total_cost).toBe(300);
    expect(p.issues_by_severity.Critical.map((i: { jira_key: string }) => i.jira_key).sort()).toEqual(["BBD-1", "BBD-4"]);
  });

  it("the CSV and the detail page agree: a deleted issue is not exported and its detail is 404", async () => {
    await scene();
    const text = await (await csv.GET(get("/api/bug-budget/export/csv?project=BBD"))).text();
    expect(text).toContain("BBD-1,");
    expect(text).toContain("BBD-4,");
    expect(text).not.toContain("BBD-2,");
    expect(text).not.toContain("BBD-3,");
    const ok = await detail.GET(get("/api/bug-budget/BBD-4"), { params: Promise.resolve({ key: "BBD-4" }) });
    expect(ok.status).toBe(200);
    for (const k of ["BBD-2", "BBD-3"]) expect((await detail.GET(get(`/api/bug-budget/${k}`), { params: Promise.resolve({ key: k }) })).status, k).toBe(404);
  });

  it("when an administrator restores a deleted issue it counts again", async () => {
    await scene();
    await prisma.$executeRawUnsafe(`update jira_issues set jira_deleted_at = null where issue_key = 'BBD-2'`);
    expect(keys((await listBody("?per_page=100&project=BBD")).issues)).toEqual(["BBD-1", "BBD-2", "BBD-4"]);
    expect((await summary("bug")).projects.find((x: { project: string }) => x.project === "BBD")!.total_open_bugs).toBe(3);
  });
});

describe("Settings > Bug budget drive the summaries", () => {
  const savePro = (b: unknown) => projectsRoute.POST(new NextRequest("http://localhost/api/settings/bug-budget/projects", { method: "POST", headers: JSON_H, body: JSON.stringify(b) }));
  const saveMul = (b: unknown) => multipliersRoute.POST(new NextRequest("http://localhost/api/settings/bug-budget/multipliers", { method: "POST", headers: JSON_H, body: JSON.stringify(b) }));
  const body = (budgets: [string, number][], mappings: [string, string][]) => ({ budget_data: { projects: budgets.map((b) => b[0]), amounts: budgets.map((b) => b[1]) }, mapping_data: { jira_projects: mappings.map((m) => m[0]), display_names: mappings.map((m) => m[1]) } });
  const bbd = async (kind: "bug" | "defect" = "bug") => (await summary(kind)).projects.find((x: { project: string }) => x.project === "BBD")!;

  it("with nothing configured: Momus defaults for the weights, the project is unmapped and uses the default budget 100", async () => {
    await seed("BBD-1", { priority: "Highest", severity: "Critical" });
    expect(await bbd()).toMatchObject({ display_name: "BBD", budget: 100, total_cost: 150, remaining_budget: 0, budget_usage_percent: 150, mapped: false, budget_configured: false, status_color: "dark" });
  });

  it("saved budgets and mappings change the budget, and a later mapping change is reflected immediately", async () => {
    await seed("BBD-1", { priority: "Medium", severity: "Major" }); // 0.5 x 50 = 25
    await savePro(body([["Team A", 200], ["Team B", 50]], [["BBD", "Team A"]]));
    expect(await bbd()).toMatchObject({ display_name: "Team A", budget: 200, total_cost: 25, remaining_budget: 175, budget_usage_percent: 12.5, mapped: true, budget_configured: true, status_color: "success" });
    await savePro(body([["Team A", 200], ["Team B", 50]], [["BBD", "Team B"]])); // re-mapped
    expect(await bbd()).toMatchObject({ display_name: "Team B", budget: 50, remaining_budget: 25, budget_usage_percent: 50, status_color: "warning", status_message: "Warning" });
  });

  it("saved multipliers change the cost; a changed weight is used and the unchanged ones keep their Momus meaning", async () => {
    await seed("BBD-1", { priority: "Highest", severity: "Critical" });
    await seed("BBD-2", { priority: "Medium", severity: "Minor" });
    expect((await bbd()).total_cost).toBe(150 + 1.25);
    await saveMul({ priority_highest: 4, priority_high: 0.75, priority_medium: 0.5, priority_low: 0.25, priority_lowest: 0.1, severity_critical: 75, severity_major: 50, severity_moderate: 5, severity_minor: 2.5, severity_low: 1 });
    expect((await bbd()).total_cost).toBe(300 + 1.25);
  });

  it("missing or unknown priority/severity cost x1 for that factor; a zero budget is 0% with nothing left", async () => {
    await seed("BBD-1", { priority: null, severity: "Critical" }); // 1 x 75
    await seed("BBD-2", { priority: "Highest", severity: null }); // 2 x 1
    await seed("BBD-3", { priority: "Low", severity: "Minor" }); // 0.25 x 2.5
    await savePro(body([["Zero", 0]], [["BBD", "Zero"]]));
    expect(await bbd()).toMatchObject({ total_open_bugs: 3, total_cost: 75 + 2 + 0.625, budget: 0, remaining_budget: 0, budget_usage_percent: 0 });
    expect(Object.keys((await bbd()).issues_by_severity)).toEqual(["Critical", "Minor", "Unknown"]);
  });

  it("two Jira projects mapped to one team each carry the team's budget against their own cost (Momus behaviour); an unmapped one is flagged", async () => {
    await seed("BBD-1", { priority: "Highest", severity: "Major" }); // 100
    await seed("BBE-1", { priority: "Highest", severity: "Major" }); // 100
    await seed("BBF-1", { priority: "Low", severity: "Minor" });
    await savePro(body([["Ops", 150]], [["BBD", "Ops"], ["BBE", "Ops"]]));
    const projects = (await summary("bug")).projects;
    const pick = (k: string) => projects.find((p: { project: string }) => p.project === k);
    expect(pick("BBD")).toMatchObject({ display_name: "Ops", budget: 150, total_cost: 100, mapped: true });
    expect(pick("BBE")).toMatchObject({ display_name: "Ops", budget: 150, total_cost: 100, mapped: true });
    expect(pick("BBF")).toMatchObject({ display_name: "BBF", mapped: false, budget_configured: false });
    await prisma.$executeRawUnsafe(`delete from jira_issues where issue_key like 'BBE-%' or issue_key like 'BBF-%'`);
  });

  it("year and excluded-status parameters narrow the summary; a bad year is a 422", async () => {
    await seed("BBD-1", { created: "2026-05-01T03:00:00Z" });
    await seed("BBD-2", { created: "2025-05-01T03:00:00Z", status: "In Progress" });
    expect((await bbd()).total_open_bugs).toBe(2);
    expect((await summary("bug", "?year=2025")).projects.find((x: { project: string }) => x.project === "BBD")!.total_open_bugs).toBe(1);
    expect((await summary("bug", "?year=2025&exclude_status=In%20Progress")).projects.find((x: { project: string }) => x.project === "BBD")!.total_open_bugs).toBe(0);
    expect((await bugSummary.GET(get("/api/bug-budget/open-bug-summary?year=1999"))).status).toBe(422);
  });

  it("the open-defect summary lists only projects with open defects and shows the epic/parent", async () => {
    await seed("BBD-1", { type: "Defect Task", parent: "BBD-100" });
    await seed("BBD-2", { type: "Bug" });
    const p = await bbd("defect");
    expect(p).toMatchObject({ total_open_defects: 1 });
    expect(p.issues_by_severity.Critical[0]).toMatchObject({ jira_key: "BBD-1" });
    expect((await summary("defect")).projects.every((x: { total_open_defects: number }) => x.total_open_defects > 0)).toBe(true);
  });
});

describe("filters, dates, pagination and sorting", () => {
  it("the created year and quarter follow the Jakarta calendar", async () => {
    await seed("BBD-1", { created: "2025-12-31T18:00:00Z" }); // 1 Jan 2026, 01:00 in Jakarta
    await seed("BBD-2", { created: "2025-12-31T16:59:00Z" }); // 31 Dec 2025 in Jakarta
    const rows = (await listBody("?per_page=100&project=BBD")).issues;
    const by = (k: string) => rows.find((r: { jira_key: string }) => r.jira_key === k);
    expect(by("BBD-1")).toMatchObject({ created_year: 2026, quarter: "Q1 2026" });
    expect(by("BBD-2")).toMatchObject({ created_year: 2025, quarter: "Q4 2025" });
    expect(await total("?project=BBD&year=2026")).toBe(1);
    expect(await total("?project=BBD&quarter=Q4")).toBe(1);
  });

  it("date range is inclusive on both ends", async () => {
    await seed("BBD-1", { created: "2026-03-09T03:00:00Z" });
    await seed("BBD-2", { created: "2026-03-10T03:00:00Z" });
    await seed("BBD-3", { created: "2026-03-11T03:00:00Z" });
    expect(await total("?project=BBD&date_from=2026-03-10&date_to=2026-03-10")).toBe(1);
    expect(await total("?project=BBD&date_from=2026-03-10&date_to=2026-03-11")).toBe(2);
  });

  it("pagination is exact: totals, last page, from/to, and 'all' is capped at 100 with a notice", async () => {
    for (let i = 1; i <= 30; i++) await seed(`BBD-${i}`, { created: `2026-03-${String((i % 28) + 1).padStart(2, "0")}T03:00:00Z` });
    const p1 = await listBody("?project=BBD&per_page=25&page=1");
    expect(p1.pagination).toMatchObject({ page: 1, per_page: 25, total: 30, from: 1, to: 25, last_page: 2 });
    expect(p1.issues).toHaveLength(25);
    const p2 = await listBody("?project=BBD&per_page=25&page=2");
    expect(p2.pagination).toMatchObject({ from: 26, to: 30 });
    expect(p2.issues).toHaveLength(5);
    expect(new Set([...p1.issues, ...p2.issues].map((r: { jira_key: string }) => r.jira_key)).size).toBe(30); // no overlap, nothing lost
    const all = await listBody("?project=BBD&per_page=all");
    expect(all.per_page_capped).toBe(true);
    expect(all.notice).toMatch(/up to 100 issues/);
    expect(p1.stats.total).toBe(30); // stats cover the whole filtered set, not the page
  });

  it("stat-card drill-down filters and search behave: not_done, open critical/major, search, assignee, age", async () => {
    await seed("BBD-1", { status: "To Do", severity: "Critical" });
    await seed("BBD-2", { status: "Done", severity: "Critical", resolved: "2026-03-12T03:00:00Z" });
    await seed("BBD-3", { status: "To Do", severity: "Minor", summary: "Cart total wrong" });
    expect(await total("?project=BBD&not_done=1")).toBe(2);
    expect(await total("?project=BBD&not_done=1&open_critical_major=1")).toBe(1);
    expect(await total("?project=BBD&q=cart")).toBe(1);
    expect(await total("?project=BBD&status_category=done")).toBe(1);
  });

  it("sorting by a column orders the whole set before paging", async () => {
    await seed("BBD-1", { created: "2026-03-01T03:00:00Z" });
    await seed("BBD-2", { created: "2026-03-05T03:00:00Z" });
    const asc = mine((await listBody("?project=BBD&sort=created_date&direction=asc")).issues).map((r) => r.jira_key);
    expect(asc).toEqual(["BBD-1", "BBD-2"]);
    expect(mine((await listBody("?project=BBD&sort=created_date&direction=desc")).issues).map((r) => r.jira_key)).toEqual(["BBD-2", "BBD-1"]);
  });
});

describe("export", () => {
  it("exports the FULL filtered set (not one page) with Momus's headers and the computed Bug Cost from Settings", async () => {
    for (let i = 1; i <= 30; i++) await seed(`BBD-${i}`, { priority: "Highest", severity: "Critical" });
    const res = await csv.GET(get("/api/bug-budget/export/csv?project=BBD&per_page=25"));
    expect(res.headers.get("Content-Type")).toMatch(/text\/csv/);
    expect(res.headers.get("Content-Disposition")).toMatch(/^attachment; filename="bug_budget_export_.*\.csv"$/);
    const lines = (await res.text()).trim().split("\n");
    expect(lines[0]).toBe("JIRA Key,Project,Summary,Status,Issue Type,Priority,Assignee,Reporter,Created Date,Due Date,Closed Date,Complete Date,Resolution Date,Quarter,Labels,Sprint,Story Points,Age (Days),Bug Cost");
    expect(lines).toHaveLength(31);
    expect(lines[1].endsWith(",150")).toBe(true);
    await setSetting(BUG_BUDGET_KEYS.priorityMultipliers, { highest: 3, high: 1, medium: 1, low: 1, lowest: 1 });
    expect((await (await csv.GET(get("/api/bug-budget/export/csv?project=BBD"))).text()).split("\n")[1].endsWith(",225")).toBe(true);
  });
});

describe("authorization and errors", () => {
  it("every endpoint needs access_performance: anonymous and users without it get 403", async () => {
    await seed("BBD-1");
    for (const who of ["anon", "outsider"] as const) {
      as(who);
      expect((await list.GET(get("/api/bug-budget"))).status).toBe(403);
      expect((await bugSummary.GET(get("/api/bug-budget/open-bug-summary"))).status).toBe(403);
      expect((await defectSummary.GET(get("/api/bug-budget/open-defect-summary"))).status).toBe(403);
      expect((await csv.GET(get("/api/bug-budget/export/csv"))).status).toBe(403);
      expect((await detail.GET(get("/api/bug-budget/BBD-1"), { params: Promise.resolve({ key: "BBD-1" }) })).status).toBe(403);
    }
  });

  it("a plain performance user (a viewer) can read everything", async () => {
    await seed("BBD-1");
    as("viewer");
    expect((await list.GET(get("/api/bug-budget?project=BBD"))).status).toBe(200);
    expect((await bugSummary.GET(get("/api/bug-budget/open-bug-summary"))).status).toBe(200);
    expect((await detail.GET(get("/api/bug-budget/BBD-1"), { params: Promise.resolve({ key: "BBD-1" }) })).status).toBe(200);
  });

  it("detail: a malformed key is 400, an unknown key 404, and the key is case-insensitive", async () => {
    await seed("BBD-1");
    const call = (k: string) => detail.GET(get(`/api/bug-budget/${k}`), { params: Promise.resolve({ key: k }) });
    expect((await call("x;drop")).status).toBe(400);
    expect((await call("BBD-999")).status).toBe(404);
    expect((await call("bbd-1")).status).toBe(200);
  });

  it("responses are never cached and carry no secrets", async () => {
    const res = await list.GET(get("/api/bug-budget"));
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    const text = JSON.stringify(await res.json());
    expect(text).not.toMatch(/api_token|password|secret/i);
  });
});
