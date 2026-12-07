import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Bug Budget settings against a real, migrated PostgreSQL, through the real route handlers. Only the session and Jira are replaced.
// Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the bug-budget database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const session: { user: unknown } = { user: null };
vi.mock("@/lib/auth", async (orig) => {
  const real = await orig<typeof import("@/lib/auth")>();
  type U = Parameters<typeof real.hasPermission>[0];
  return {
    ...real,
    getCurrentUser: async () => session.user,
    // the generic settings route calls requirePermission, which reads the session inside auth.ts: stub it the same way
    requirePermission: async (permission: string) => (session.user && real.hasPermission(session.user as U, permission) ? session.user : null),
  };
});
const jira = { creds: null as unknown, list: vi.fn() };
vi.mock("./jira", async (orig) => ({ ...(await orig<typeof import("./jira")>()), getJiraCreds: async () => jira.creds }));
vi.mock("./jiraProjects", () => ({ listJiraProjects: (...a: unknown[]) => jira.list(...a) }));

const { prisma } = await import("@/lib/db");
const { invalidateSettingsSnapshot, getSetting, setSetting } = await import("@/lib/settings");
const store = await import("./bugBudgetStore");
const { calculateCost, DEFAULT_PRIORITY_MULTIPLIERS, DEFAULT_SEVERITY_MULTIPLIERS } = await import("./bugBudget");
const config = await import("@/app/api/settings/bug-budget/route");
const projectsRoute = await import("@/app/api/settings/bug-budget/projects/route");
const multipliersRoute = await import("@/app/api/settings/bug-budget/multipliers/route");
const fetchRoute = await import("@/app/api/settings/bug-budget/fetch-projects/route");
const generalConfig = await import("@/app/api/settings/config/route");

const KEYS = Object.values(store.BUG_BUDGET_KEYS);
const JSON_H = { "content-type": "application/json" };
let adminId = 0;
let viewerId = 0;
const as = (who: "admin" | "editor" | "viewer" | "anon") => {
  session.user =
    who === "anon" ? null
    : who === "admin" ? { id: adminId, name: "Dewi Admin", role: "admin", extraPermissions: null }
    : who === "editor" ? { id: adminId, name: "Eddie Editor", role: "settings-editor", extraPermissions: JSON.stringify(["access_performance", "manage_settings"]) }
    : { id: viewerId, name: "Vic Viewer", role: "user", extraPermissions: JSON.stringify(["access_performance"]) };
};
const req = (path: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost/api/settings/bug-budget${path}`, { method, headers: JSON_H, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const savePro = (b: unknown) => projectsRoute.POST(req("/projects", "POST", b));
const saveMul = (b: unknown) => multipliersRoute.POST(req("/multipliers", "POST", b));
const body = (budgets: [string, number][], mappings: [string, string][]) => ({
  budget_data: { projects: budgets.map((b) => b[0]), amounts: budgets.map((b) => b[1]) },
  mapping_data: { jira_projects: mappings.map((m) => m[0]), display_names: mappings.map((m) => m[1]) },
});
const GOOD_MULT = { priority_highest: 3, priority_high: 1, priority_medium: 0.5, priority_low: 0.25, priority_lowest: 0.1, severity_critical: 100, severity_major: 50, severity_moderate: 5, severity_minor: 2.5, severity_low: 1 };
const raw = async (key: string) => (await prisma.setting.findUnique({ where: { key } }))?.value ?? null;
const audits = (action?: string) => prisma.auditLog.findMany({ where: { resourceType: "settings", resourceId: { startsWith: "bug_budget." }, ...(action ? { action } : {}) }, orderBy: { id: "asc" } });

async function clean() {
  await prisma.setting.deleteMany({ where: { key: { in: KEYS } } });
  await prisma.auditLog.deleteMany({ where: { resourceType: "settings", resourceId: { startsWith: "bug_budget." } } });
  invalidateSettingsSnapshot();
}
beforeEach(async () => {
  await clean();
  jira.creds = null;
  jira.list.mockReset();
  adminId = (await prisma.user.upsert({ where: { email: "bb-admin@test.invalid" }, update: {}, create: { name: "Dewi Admin", email: "bb-admin@test.invalid", role: "admin" } })).id;
  viewerId = (await prisma.user.upsert({ where: { email: "bb-viewer@test.invalid" }, update: {}, create: { name: "Vic Viewer", email: "bb-viewer@test.invalid", role: "user" } })).id;
  as("admin");
});
afterAll(async () => {
  await clean();
  await prisma.$executeRawUnsafe(`delete from jira_projects where project_key like 'BBT%'`);
  await prisma.user.deleteMany({ where: { email: { in: ["bb-admin@test.invalid", "bb-viewer@test.invalid"] } } });
  await prisma.$disconnect();
});

describe("nothing configured yet", () => {
  it("reads as Momus's defaults for the multipliers and empty budgets/mappings, flagged as not configured; nothing is seeded", async () => {
    const c = await store.loadBugBudgetConfig();
    expect(c).toEqual({ priority_multipliers: DEFAULT_PRIORITY_MULTIPLIERS, severity_multipliers: DEFAULT_SEVERITY_MULTIPLIERS, project_budgets: {}, project_mappings: {}, configured: { projects: false, multipliers: false } });
    expect(await prisma.setting.count({ where: { key: { in: KEYS } } })).toBe(0); // reading never writes
    const res = await config.GET(req("", "GET"));
    expect((await res.json()).config.configured).toEqual({ projects: false, multipliers: false });
  });
});

describe("Project Budget & Mapping", () => {
  it("create: saves, persists across a cold read (as after a restart), and is audited with before/after", async () => {
    const res = await savePro(body([["SWAT", 100], ["Operation Upstream", 150]], [["al", "SWAT"], ["OPUS", "Operation Upstream"]]));
    expect(res.status).toBe(200);
    invalidateSettingsSnapshot(); // a fresh process re-reads the table
    const c = await store.loadBugBudgetConfig();
    expect(c).toMatchObject({ project_budgets: { SWAT: 100, "Operation Upstream": 150 }, project_mappings: { AL: "SWAT", OPUS: "Operation Upstream" }, configured: { projects: true } });
    expect(JSON.parse((await raw(store.BUG_BUDGET_KEYS.projectBudgets))!)).toEqual({ SWAT: 100, "Operation Upstream": 150 });

    const [entry] = await audits(store.ACTION_PROJECTS_SAVED);
    expect(entry).toMatchObject({ userId: adminId, resourceType: "settings", resourceId: "bug_budget.projects" });
    expect(JSON.parse(entry.beforeState!)).toEqual({ project_budgets: {}, project_mappings: {} });
    expect(JSON.parse(entry.afterState!)).toMatchObject({ project_budgets: { SWAT: 100 }, project_mappings: { AL: "SWAT" } });
  });

  it("edit and delete: a later save replaces the whole configuration (removed rows are gone), and the audit keeps the previous values", async () => {
    await savePro(body([["SWAT", 100], ["Finance", 100]], [["AL", "SWAT"], ["FIN", "Finance"]]));
    await savePro(body([["SWAT", 120]], [["AL", "SWAT"]]));
    const c = await store.loadBugBudgetConfig();
    expect(c.project_budgets).toEqual({ SWAT: 120 });
    expect(c.project_mappings).toEqual({ AL: "SWAT" });
    const entries = await audits(store.ACTION_PROJECTS_SAVED);
    expect(entries).toHaveLength(2);
    expect(JSON.parse(entries[1].beforeState!).project_budgets).toEqual({ SWAT: 100, Finance: 100 });
    await savePro(body([], [])); // clearing everything is allowed
    expect((await store.loadBugBudgetConfig()).project_budgets).toEqual({});
  });

  it("several Jira keys can share one team name and persist that way; a Jira key listed twice is rejected and changes nothing", async () => {
    expect((await savePro(body([["Operations", 100]], [["AO", "Operations"], ["OD", "Operations"], ["OPK", "Operations"]]))).status).toBe(200);
    expect((await store.loadBugBudgetConfig()).project_mappings).toEqual({ AO: "Operations", OD: "Operations", OPK: "Operations" });
    const before = await raw(store.BUG_BUDGET_KEYS.projectMappings);
    const bad = await savePro(body([["Operations", 100]], [["AO", "Operations"], ["ao", "Other"]]));
    expect(bad.status).toBe(422);
    expect(await raw(store.BUG_BUDGET_KEYS.projectMappings)).toBe(before);
    expect(await audits(store.ACTION_PROJECTS_SAVED)).toHaveLength(1);
  });

  it("invalid input (blank, duplicate, negative, non-numeric) is 422 and writes neither key nor audit row", async () => {
    for (const b of [body([["", 1]], []), body([["A", 1], ["a", 2]], []), body([["A", -1]], []), body([["A", NaN]], []), body([], [["", "X"]]), body([], [["AL", ""]])]) {
      expect((await savePro(b)).status).toBe(422);
    }
    expect(await prisma.setting.count({ where: { key: { in: KEYS } } })).toBe(0);
    expect(await audits()).toHaveLength(0);
  });

  it("a mapping to a name with no budget is saved (Momus applies the default 100) and reported as a warning", async () => {
    const res = await savePro(body([["Commercial Growth & Payment", 200]], [["GROWPAY", "PAYMENT & GROWTH"]]));
    expect(res.status).toBe(200);
    const warnings: string[] = (await res.json()).warnings;
    expect(warnings.some((w) => w.includes("GROWPAY maps to") && w.includes("default budget of 100"))).toBe(true);
    expect(warnings.some((w) => w.includes("Commercial Growth & Payment") && w.includes("not used"))).toBe(true);
  });

  it("is ATOMIC: if the audit row cannot be written, neither the budgets nor the mappings are written", async () => {
    await savePro(body([["SWAT", 100]], [["AL", "SWAT"]]));
    const beforeB = await raw(store.BUG_BUDGET_KEYS.projectBudgets);
    const beforeM = await raw(store.BUG_BUDGET_KEYS.projectMappings);
    // an actor id that is not a user violates audit_logs.user_id's foreign key inside the transaction
    await expect(store.saveProjectSettings({ budgets: { Hacked: 1 }, mappings: { ZZ: "Hacked" } }, 2_000_000_000)).rejects.toThrow();
    expect(await raw(store.BUG_BUDGET_KEYS.projectBudgets)).toBe(beforeB);
    expect(await raw(store.BUG_BUDGET_KEYS.projectMappings)).toBe(beforeM);
  });

  it("does not touch the multipliers or any unrelated setting", async () => {
    await setSetting("performance.bug_budget_per_squad", 7);
    await setSetting("jira.url", "https://example.atlassian.net");
    await saveMul(GOOD_MULT);
    const mulBefore = await raw(store.BUG_BUDGET_KEYS.priorityMultipliers);
    await savePro(body([["SWAT", 100]], [["AL", "SWAT"]]));
    expect(await raw(store.BUG_BUDGET_KEYS.priorityMultipliers)).toBe(mulBefore);
    invalidateSettingsSnapshot();
    expect(await getSetting("performance.bug_budget_per_squad")).toBe(7);
    expect(await getSetting("jira.url")).toBe("https://example.atlassian.net");
    await prisma.setting.deleteMany({ where: { key: { in: ["performance.bug_budget_per_squad", "jira.url"] } } });
  });
});

describe("Bug Cost Multiplier Settings", () => {
  it("saves both groups, persists across a cold read, is audited, and the calculation then uses the saved weights", async () => {
    expect((await saveMul(GOOD_MULT)).status).toBe(200);
    invalidateSettingsSnapshot();
    const c = await store.loadBugBudgetConfig();
    expect(c.priority_multipliers).toEqual({ highest: 3, high: 1, medium: 0.5, low: 0.25, lowest: 0.1 });
    expect(c.severity_multipliers).toEqual({ critical: 100, major: 50, moderate: 5, minor: 2.5, low: 1 });
    expect(c.configured.multipliers).toBe(true);
    // calculation compatibility: changed weights flow into the (Momus) formula; unchanged ones keep their Momus meaning
    const m = { priority: c.priority_multipliers as Record<string, number>, severity: c.severity_multipliers as Record<string, number> };
    expect(calculateCost("Highest", "Critical", m)).toBe(300);
    expect(calculateCost("Medium", "Minor", m)).toBe(1.25);
    expect(calculateCost(null, null, m)).toBe(1);
    const [entry] = await audits(store.ACTION_MULTIPLIERS_SAVED);
    expect(JSON.parse(entry.beforeState!).priority_multipliers.highest).toBe(2); // the defaults it replaced
    expect(JSON.parse(entry.afterState!).priority_multipliers.highest).toBe(3);
  });

  it("boundary values 0.1 and 1000 save; anything outside is 422 and leaves the stored values alone", async () => {
    expect((await saveMul({ ...GOOD_MULT, priority_lowest: 0.1, severity_critical: 1000 })).status).toBe(200);
    const stored = await raw(store.BUG_BUDGET_KEYS.severityMultipliers);
    for (const bad of [{ priority_high: 0.09 }, { severity_major: 1001 }, { priority_low: "abc" }, { severity_low: 0 }]) {
      expect((await saveMul({ ...GOOD_MULT, ...bad })).status).toBe(422);
    }
    expect(await raw(store.BUG_BUDGET_KEYS.severityMultipliers)).toBe(stored);
  });

  it("a partial or corrupt stored value reads as the defaults for the missing/bad entries, never throws", async () => {
    await prisma.setting.upsert({ where: { key: store.BUG_BUDGET_KEYS.priorityMultipliers }, update: { value: JSON.stringify({ highest: 4, high: "x" }) }, create: { key: store.BUG_BUDGET_KEYS.priorityMultipliers, value: JSON.stringify({ highest: 4, high: "x" }) } });
    await prisma.setting.upsert({ where: { key: store.BUG_BUDGET_KEYS.projectBudgets }, update: { value: "[1,2]" }, create: { key: store.BUG_BUDGET_KEYS.projectBudgets, value: "[1,2]" } });
    await prisma.setting.upsert({ where: { key: store.BUG_BUDGET_KEYS.projectMappings }, update: { value: JSON.stringify({ AL: 5, OD: "Ops" }) }, create: { key: store.BUG_BUDGET_KEYS.projectMappings, value: JSON.stringify({ AL: 5, OD: "Ops" }) } });
    invalidateSettingsSnapshot();
    const c = await store.loadBugBudgetConfig();
    expect(c.priority_multipliers).toEqual({ ...DEFAULT_PRIORITY_MULTIPLIERS, highest: 4 });
    expect(c.project_budgets).toEqual({});
    expect(c.project_mappings).toEqual({ OD: "Ops" });
  });
});

describe("authorization, end to end", () => {
  it("viewer and anonymous: 403 on read and write, and the database does not change", async () => {
    await savePro(body([["SWAT", 100]], [["AL", "SWAT"]]));
    const snapshot = [await raw(store.BUG_BUDGET_KEYS.projectBudgets), await raw(store.BUG_BUDGET_KEYS.projectMappings)];
    const auditCount = (await audits()).length;
    for (const who of ["viewer", "anon"] as const) {
      as(who);
      expect((await config.GET(req("", "GET"))).status).toBe(403);
      expect((await savePro(body([["Hacked", 1]], []))).status).toBe(403);
      expect((await saveMul(GOOD_MULT)).status).toBe(403);
      expect((await fetchRoute.POST(req("/fetch-projects", "POST", {}))).status).toBe(403);
    }
    expect([await raw(store.BUG_BUDGET_KEYS.projectBudgets), await raw(store.BUG_BUDGET_KEYS.projectMappings)]).toEqual(snapshot);
    expect(await raw(store.BUG_BUDGET_KEYS.priorityMultipliers)).toBeNull();
    expect((await audits()).length).toBe(auditCount);
  });

  it("an editor (a role granted manage_settings) can save, and the audit row names them", async () => {
    as("editor");
    expect((await savePro(body([["SWAT", 100]], [["AL", "SWAT"]]))).status).toBe(200);
    expect((await saveMul(GOOD_MULT)).status).toBe(200);
    expect((await audits()).every((a) => a.userId === adminId)).toBe(true);
  });
});

describe("no duplicate or conflicting configuration source; the existing Settings still work", () => {
  it("the generic General-settings save cannot write these keys (they are not in its registry)", async () => {
    await savePro(body([["SWAT", 100]], [["AL", "SWAT"]]));
    const before = await raw(store.BUG_BUDGET_KEYS.projectBudgets);
    const res = await generalConfig.POST(new NextRequest("http://localhost/api/settings/config", { method: "POST", headers: JSON_H, body: JSON.stringify({ settings: { [store.BUG_BUDGET_KEYS.projectBudgets]: { Hacked: 1 }, [store.BUG_BUDGET_KEYS.priorityMultipliers]: { highest: 9999 } } }) }));
    expect(res.status).toBe(200);
    expect(await raw(store.BUG_BUDGET_KEYS.projectBudgets)).toBe(before);
    expect(await raw(store.BUG_BUDGET_KEYS.priorityMultipliers)).toBeNull();
  });

  it("the generic General-settings read does not expose them either, and a normal General save (the old count-based bug budget) still works", async () => {
    await savePro(body([["SWAT", 100]], [["AL", "SWAT"]]));
    const read = await (await generalConfig.GET()).json();
    expect(Object.keys(read.settings).some((k) => k.startsWith("performance.bug_budget."))).toBe(false);
    const res = await generalConfig.POST(new NextRequest("http://localhost/api/settings/config", { method: "POST", headers: JSON_H, body: JSON.stringify({ settings: { "performance.bug_budget_per_squad": 9 } }) }));
    expect(res.status).toBe(200);
    invalidateSettingsSnapshot();
    expect(await getSetting("performance.bug_budget_per_squad")).toBe(9);
    expect((await store.loadBugBudgetConfig()).project_budgets).toEqual({ SWAT: 100 }); // the two budgets do not interact
    await prisma.setting.deleteMany({ where: { key: "performance.bug_budget_per_squad" } });
  });
});

describe("Fetch from Jira", () => {
  it("merges Jira's projects with the projects already synced into Performance (Jira's name wins)", async () => {
    await prisma.jiraProject.upsert({ where: { projectKey: "BBT1" }, update: { name: "Synced Name", deletedAt: null }, create: { projectKey: "BBT1", name: "Synced Name" } });
    await prisma.jiraProject.upsert({ where: { projectKey: "BBT2" }, update: { name: "Only Synced", deletedAt: null }, create: { projectKey: "BBT2", name: "Only Synced" } });
    jira.creds = { url: "https://x.atlassian.net", email: "a", token: "t" };
    jira.list.mockResolvedValue([{ key: "BBT1", name: "Jira Name" }, { key: "BBT3", name: "Only In Jira" }]);
    const body = await (await fetchRoute.POST(req("/fetch-projects", "POST", {}))).json();
    const mine = body.projects.filter((p: { key: string }) => p.key.startsWith("BBT"));
    expect(mine).toEqual([{ key: "BBT1", name: "Jira Name" }, { key: "BBT2", name: "Only Synced" }, { key: "BBT3", name: "Only In Jira" }]);
    expect(body.warning).toBeUndefined();
  });

  it("without Jira credentials it still lists the synced projects, with a warning", async () => {
    await prisma.jiraProject.upsert({ where: { projectKey: "BBT1" }, update: { name: "Synced Name", deletedAt: null }, create: { projectKey: "BBT1", name: "Synced Name" } });
    const body = await (await fetchRoute.POST(req("/fetch-projects", "POST", {}))).json();
    expect(body.projects.some((p: { key: string }) => p.key === "BBT1")).toBe(true);
    expect(body.warning).toMatch(/not configured/);
  });
});
