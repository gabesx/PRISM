import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings: Record<string, unknown> = {};
vi.mock("@/lib/settings", () => ({ getSetting: async (key: string) => settings[key] ?? null }));

type Run = { id: number; status: string; mode?: string; startedAt: Date; finishedAt: Date | null; summary: string | null; error: string | null };
const calls: string[] = [];
const queried: unknown[] = [];
const db = {
  jira: [] as Run[],
  scm: [] as Run[],
  confluenceRows: 0,
  confluenceLatest: null as Date | null,
};
const byNewest = (rows: Run[]) => [...rows].sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
const pick = (rows: Run[], where: { status?: string | { in: string[] }; startedAt?: { gte: Date } } | undefined) =>
  rows.filter((r) => {
    const s = where?.status;
    if (typeof s === "string" && r.status !== s) return false;
    if (s && typeof s === "object" && !s.in.includes(r.status)) return false;
    if (where?.startedAt && r.startedAt < where.startedAt.gte) return false;
    return true;
  });
vi.mock("@/lib/db", () => ({
  prisma: {
    jiraSyncRun: {
      findMany: async (a: { where?: never; take?: number }) => (calls.push(`jira.findMany:${a.take ?? "all"}`), byNewest(pick(db.jira.filter((r) => r.mode !== "custom"), a.where)).slice(0, a.take ?? 1000)),
      findFirst: async (a: { where?: never }) => (calls.push("jira.findFirst"), byNewest(pick(db.jira.filter((r) => r.mode !== "custom"), a.where))[0] ?? null),
    },
    scmSyncRun: {
      findMany: async (a: { where?: never; take?: number }) => (calls.push(`scm.findMany:${a.take ?? "all"}`), byNewest(pick(db.scm, a.where)).slice(0, a.take ?? 1000)),
      findFirst: async (a: { where?: never }) => (calls.push("scm.findFirst"), byNewest(pick(db.scm, a.where))[0] ?? null),
    },
    $queryRaw: async (q: unknown) => (queried.push(q), [{ n: 7 }]),
    confluencePageActivity: { aggregate: async () => (calls.push("confluence.aggregate"), { _count: { _all: db.confluenceRows }, _max: { updatedAt: db.confluenceLatest } }) },
  },
}));

const { loadSourceReports, summarizeSources, qualityCountSql, loadOverallFreshness, resetFreshnessCache, loadQualityCount } = await import("./dataHealthLoad");
const { CONFLUENCE_INTERVAL_MS, QUALITY_CHECK_IDS } = await import("./dataHealth");
const { CONFLUENCE_SYNC_MIN_INTERVAL_MS } = await import("./confluenceScheduler");

const H = 3_600_000;
const now = new Date("2026-11-05T12:00:00Z");
const run = (id: number, status: string, hoursAgo: number, extra: Partial<Run> = {}): Run => ({
  id,
  status,
  mode: "incremental",
  startedAt: new Date(now.getTime() - hoursAgo * H),
  finishedAt: new Date(now.getTime() - hoursAgo * H + 90_000),
  summary: null,
  error: null,
  ...extra,
});

beforeEach(() => {
  for (const k of Object.keys(settings)) delete settings[k];
  Object.assign(settings, {
    "jira.enabled": true,
    "jira.url": "https://x.atlassian.net",
    "jira.username": "a@b.c",
    "jira.api_token": "t",
    "performance.auto_sync_enabled": true,
    "performance.auto_sync_frequency": "daily",
    "github.enabled": true,
    "github.api_url": "https://api.github.com",
    "github.org": "org",
    "github.api_token": "t",
    "scm.auto_sync_frequency": "weekly",
    "confluence.enabled": true,
    "confluence.last_sync_at": new Date(now.getTime() - 6 * H).toISOString(),
  });
  calls.length = 0;
  resetFreshnessCache();
  db.jira = [];
  db.scm = [];
  db.confluenceRows = 120;
  db.confluenceLatest = new Date(now.getTime() - 6 * H);
});

const get = async (key: string, history = true) => (await loadSourceReports(now, history)).find((s) => s.key === key)!;

describe("loadSourceReports", () => {
  it("Jira is healthy with a recent success, and reports duration and records from the run itself", async () => {
    db.jira = [run(2, "success", 5, { summary: '{"issuesSynced":321}' }), run(1, "success", 29)];
    const jira = await get("jira");
    expect(jira.state).toBe("healthy");
    expect(jira.lastAttempt?.durationSeconds).toBe(90);
    expect(jira.lastRecords).toBe(321);
    expect(jira.consecutiveFailures).toBe(0);
    expect(jira.schedule.label).toBe("daily");
  });
  it("Jira is stale when the last success is older than a daily schedule allows", async () => {
    db.jira = [run(1, "success", 40)];
    expect((await get("jira")).state).toBe("stale");
  });
  it("Jira is failed when the newest attempt failed, with the error shown and the failures counted", async () => {
    db.jira = [run(3, "failed", 1, { error: "401 Unauthorized" }), run(2, "failed", 25, { error: "boom" }), run(1, "success", 49)];
    const jira = await get("jira");
    expect(jira.state).toBe("failed");
    expect(jira.consecutiveFailures).toBe(2);
    expect(jira.recentErrors.map((e) => e.error)).toEqual(["401 Unauthorized", "boom"]);
  });
  it("Jira with no runs at all is unknown, never healthy", async () => {
    const jira = await get("jira");
    expect(jira.state).toBe("unknown");
    expect(jira.lastSuccessAt).toBeNull();
    expect(jira.runs).toEqual([]);
  });
  it("Jira with automatic sync off has no expected interval, so it is unknown even after a fresh success", async () => {
    settings["performance.auto_sync_enabled"] = false;
    db.jira = [run(1, "success", 2)];
    const jira = await get("jira");
    expect(jira.state).toBe("unknown");
    expect(jira.schedule.intervalMs).toBeNull();
  });
  it("custom-JQL runs are not counted as the Jira sync", async () => {
    db.jira = [run(2, "success", 1, { mode: "custom" }), run(1, "success", 40)];
    expect((await get("jira")).state).toBe("stale");
  });
  it("GitHub is judged against its own weekly schedule", async () => {
    db.scm = [run(1, "success", 72, { summary: '{"events_persisted":50}' })];
    const github = await get("github");
    expect(github.state).toBe("healthy");
    expect(github.lastRecords).toBe(50);
    db.scm = [run(1, "success", 24 * 9)];
    expect((await get("github")).state).toBe("stale");
  });
  it("GitHub with automatic sync off is unknown", async () => {
    settings["scm.auto_sync_frequency"] = "off";
    db.scm = [run(1, "success", 2)];
    expect((await get("github")).state).toBe("unknown");
  });
  it("an unconfigured integration is unknown and ignored by the overall state", async () => {
    settings["github.enabled"] = false;
    db.jira = [run(1, "success", 2)];
    const sources = await loadSourceReports(now, true);
    expect(sources.find((s) => s.key === "github")).toMatchObject({ state: "unknown", configured: false });
    expect(summarizeSources(sources).overall).toBe("healthy");
  });
  it("Confluence is judged from its last success alone and says what it does not track", async () => {
    const c = await get("confluence");
    expect(c.state).toBe("healthy");
    expect(c.attemptsTracked).toBe(false);
    expect(c.lastAttempt).toBeNull();
    expect(c.consecutiveFailures).toBeNull();
    expect(c.runs).toEqual([]);
    expect(c.stored).toMatchObject({ label: "Pages stored", count: 120 });
    expect(c.limitations.join(" ")).toMatch(/failed attempts/i);
    settings["confluence.last_sync_at"] = new Date(now.getTime() - 40 * H).toISOString();
    expect((await get("confluence")).state).toBe("stale");
  });
  it("Confluence that has never synced is unknown", async () => {
    delete settings["confluence.last_sync_at"];
    expect((await get("confluence")).state).toBe("unknown");
  });
  it("finds gaps in the success history, from the first success on", async () => {
    db.jira = [run(4, "success", 2), run(3, "success", 26), run(2, "success", 26 + 24 * 6), run(1, "success", 26 + 24 * 7)];
    const jira = await get("jira");
    expect(jira.gaps).toHaveLength(1);
    expect(jira.gaps[0].hours).toBe(24 * 6);
  });
  it("the light read used by the dashboard returns the same state without the history", async () => {
    db.jira = [run(1, "failed", 1, { error: "x" })];
    const light = await get("jira", false);
    expect(light.state).toBe("failed");
    expect(light.runs).toEqual([]);
    expect(light.recentErrors).toEqual([]);
  });
});

describe("the data-quality SQL", () => {
  it("exists for every check and only reads", () => {
    for (const id of QUALITY_CHECK_IDS) {
      const sql = qualityCountSql(id);
      expect(sql, id).toMatch(/^\s*SELECT count\(\*\)/i);
      expect(sql, id).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|GRANT)\b/i);
    }
    expect(qualityCountSql("nope")).toBeNull();
  });
});

describe("Confluence's expected interval", () => {
  it("is the one the scheduler really uses", () => {
    expect(CONFLUENCE_INTERVAL_MS).toBe(CONFLUENCE_SYNC_MIN_INTERVAL_MS);
  });
});

describe("the dashboard indicator's read", () => {
  // The fixtures are dated relative to the fixed `now` above, but loadOverallFreshness() reads the real clock. Pin only Date (not timers) to
  // that instant, otherwise these tests silently stop being "healthy" once real time moves a day past it.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it("is light: the newest run and the last success per source, no history lists and no table count", async () => {
    db.jira = [run(2, "success", 3), run(1, "success", 27)];
    db.scm = [run(1, "success", 30)];
    calls.length = 0;
    await loadSourceReports(now, false);
    expect(calls.sort()).toEqual(["jira.findFirst", "jira.findMany:1", "scm.findFirst", "scm.findMany:1"]);
  });
  it("is shared for a minute: a second call makes no further queries", async () => {
    db.jira = [run(1, "success", 3)];
    const first = await loadOverallFreshness();
    const used = calls.length;
    expect(used).toBeGreaterThan(0);
    expect(await loadOverallFreshness()).toEqual(first);
    expect(calls.length).toBe(used);
  });
  it("a failed read is not cached and is never turned into a state", async () => {
    const original = db.jira;
    Object.defineProperty(db, "jira", { configurable: true, get: () => { throw new Error("db down"); } });
    await expect(loadOverallFreshness()).rejects.toThrow("db down");
    Object.defineProperty(db, "jira", { configurable: true, writable: true, value: original });
    db.jira = [run(1, "success", 3)];
    expect((await loadOverallFreshness()).counts.healthy).toBeGreaterThan(0); // the next call really re-reads
  });
  it("agrees with the full report", async () => {
    db.jira = [run(2, "failed", 1, { error: "x" }), run(1, "success", 27)];
    const light = (await loadOverallFreshness()).overall;
    expect(light).toBe(summarizeSources(await loadSourceReports(now, true)).overall);
    expect(light).toBe("failed");
  });
});

describe("sync errors on the page are sanitized", () => {
  it("redacts secrets, addresses and paths in recent errors and in the last attempt", async () => {
    db.jira = [run(1, "failed", 1, { error: ["POST https://x.atlassian.net/rest/api?", "tok", "en=abc failed for jane@allofresh.id with ", "Bear", "er ", "k".repeat(16), " at /app/server.js"].join("") })];
    const jira = await get("jira");
    const text = JSON.stringify([jira.recentErrors, jira.lastAttempt, jira.runs]);
    expect(text).not.toMatch(/k{8}|jane@allofresh|en=abc|\/app\/server/);
    expect(jira.recentErrors[0].error).toContain("[redacted]");
  });
});

describe("data-quality scope: people outside the viewer's visibility are outside their watch", () => {
  it("the 'no squad' count is limited to the visible people, passed as a parameter and never spliced into the SQL", () => {
    const scoped = qualityCountSql("issues_assignee_no_squad", { visibleIds: [3, 4] })!;
    expect(scoped).toMatch(/u\.id = ANY\(\$\d+::int\[\]\)/);
    expect(scoped).not.toMatch(/\b3, 4\b/);
    expect(qualityCountSql("issues_assignee_no_squad", { visibleIds: null })).not.toMatch(/ANY\(/);
    expect(qualityCountSql("issues_assignee_no_squad")).not.toMatch(/ANY\(/);
  });
  it("no other check is narrowed: they stay organisation-wide", () => {
    for (const id of QUALITY_CHECK_IDS.filter((x) => x !== "issues_assignee_no_squad")) {
      expect(qualityCountSql(id, { visibleIds: [1] }), id).toBe(qualityCountSql(id));
    }
  });
  it("an empty visibility counts nothing: it filters to no one, it does not fall back to everyone", async () => {
    queried.length = 0;
    await loadQualityCount("issues_assignee_no_squad", { visibleIds: [] });
    const q = queried[0] as { values: unknown[]; sql: string };
    expect(q.sql).toMatch(/ANY\(/);
    expect(q.values).toContainEqual([]);
  });
  it("the visible ids reach the query as one array parameter", async () => {
    queried.length = 0;
    await loadQualityCount("issues_assignee_no_squad", { visibleIds: [5, 9] });
    expect((queried[0] as { values: unknown[] }).values).toContainEqual([5, 9]);
  });
});
