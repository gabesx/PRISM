import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCfg, testJiraUser, testRoster, testUser } from "@/lib/performance/test-fixtures";
import type { TeamRow } from "@/lib/performance/team";
import type { SourceReport } from "@/lib/performance/dataHealthLoad";

const settings: Record<string, unknown> = {};
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => settings[k] }));

const actor = { visibleIds: null as number[] | null };
const actorCalls = vi.fn();
vi.mock("@/lib/performance/actor", () => ({
  loadActorContext: async () => (actorCalls(), { cfg: testCfg(), jiraUsers: [testJiraUser({ id: 1 })], roster: testRoster({}), visibleIds: actor.visibleIds }),
}));

// Real summarize/rollupBy, stubbed row loading: every window gets rows from `rowsByStart`.
const rowsByStart = new Map<string, TeamRow[]>();
const buildCalls: string[] = [];
vi.mock("@/lib/performance/team", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/team")>()),
  loadTeamRowsCached: async (_cfg: unknown, a: { startDate: string }) => (buildCalls.push(a.startDate), { value: { rows: rowsByStart.get(a.startDate) ?? [] }, refreshed: false, version: 1 }),
}));

const qualityCalls: unknown[][] = [];
let sources: SourceReport[] = [];
const sourceCalls = vi.fn();
const counts: Record<string, number | null> = {};
vi.mock("@/lib/performance/dataHealthLoad", () => ({
  loadSourceReports: async (...a: unknown[]) => (sourceCalls(...a), sources),
  loadQualityCount: async (id: string, scope?: unknown) => (qualityCalls.push([id, scope]), counts[id] ?? 0),
}));

const { evaluateAlerts, evaluateAlertsShared, resetAlertsCache, MIN_GROUP_MEMBERS } = await import("./evaluate");
const { comparisonWindows, defaultConfig } = await import("./engine");
const { summarize, rollupBy } = await import("@/lib/performance/team");

const NOW = new Date("2026-11-05T12:00:00Z");
vi.useFakeTimers({ toFake: ["Date"] });
const [W0, W1, W2] = comparisonWindows("2026-11-05", 30, 90);

let uid = 0;
const row = (squad: string | null, completed: number, total: number, over: Partial<TeamRow> = {}): TeamRow =>
  ({
    user_id: ++uid, display_id: null, name: `P${uid}`, role: null, level: null, tribe: null, squad, primary_project_key: null,
    expected_points: 40, leave_days: 0, completion_rate: total ? completed / total : 0, kpi_state: "green", utilization_status: "AS_EXPECTED", utilization_ratio: 1,
    total_task: total, total_point: total, in_progress_task: 0, in_progress_point: 0, completed_task: completed, completed_point: completed, backlog_task: 0, backlog_point: 0,
    defect_count: 0, defect_count_ac: 0, defect_count_non_ac: 0, bug_count: 0, bug_count_ac: 0, bug_count_non_ac: 0,
    carry_over_rate: 0, avg_sprint: 0, velocity: 0, score: 0, estimation_classification: "ON_TIME", confluence_created: 0, confluence_updated: 0, github_pr_total: 0,
    ...over,
  }) as unknown as TeamRow;

/** `n` members of a squad, each with `total` tasks of which `done` are completed. */
const squad = (name: string, n: number, done: number, total: number, over: Partial<TeamRow> = {}) => Array.from({ length: n }, () => row(name, done, total, over));
const setWindow = (w: { start: string }, rows: TeamRow[]) => rowsByStart.set(w.start, rows);

const source = (key: "jira" | "github" | "confluence", over: Partial<SourceReport> = {}): SourceReport => ({
  key, label: key[0].toUpperCase() + key.slice(1), configured: true, integration: "Connected",
  schedule: { label: "daily", reason: null, intervalMs: 86_400_000, staleAfterMs: 99_000_000 },
  state: "healthy", reason: "", lastSuccessAt: NOW.toISOString(), ageMs: 3_600_000, lastAttempt: null, attemptsTracked: true, lastRecords: null, stored: null,
  consecutiveFailures: 0, recentErrors: [], runs: [], gaps: [], gapNote: null, limitations: [], ...over,
});

const enable = (rules: Record<string, object> = {}) => {
  const c = defaultConfig();
  settings["alerts.config"] = { ...c, enabled: true, rules: Object.fromEntries(Object.entries(rules)) };
};

beforeEach(() => {
  vi.setSystemTime(NOW);
  for (const k of Object.keys(settings)) delete settings[k];
  rowsByStart.clear();
  buildCalls.length = 0;
  actorCalls.mockReset();
  sourceCalls.mockReset();
  for (const k of Object.keys(counts)) delete counts[k];
  actor.visibleIds = null;
  sources = [source("jira"), source("github", { schedule: { label: "weekly", reason: null, intervalMs: 7 * 86_400_000, staleAfterMs: 1 } }), source("confluence", { attemptsTracked: false, consecutiveFailures: null })];
  resetAlertsCache();
  uid = 0;
});

const admin = testUser({ id: 1, role: "admin" });
const manager = testUser({ id: 2, role: "manager" });
const find = (r: Awaited<ReturnType<typeof evaluateAlerts>>, ruleId: string, scopeId?: string) => r.evaluations.find((e) => e.ruleId === ruleId && (scopeId === undefined || e.scope.id === scopeId));

describe("when alerts are off", () => {
  it("does no work at all: no actor context, no row builds, no source reads", async () => {
    const r = await evaluateAlerts(admin, NOW);
    expect(r.enabled).toBe(false);
    expect(r.evaluations).toEqual([]);
    expect(actorCalls).not.toHaveBeenCalled();
    expect(sourceCalls).not.toHaveBeenCalled();
    expect(buildCalls).toEqual([]);
  });
  it("a corrupt stored configuration reads as off", async () => {
    settings["alerts.config"] = { enabled: "yes please" };
    expect((await evaluateAlerts(admin, NOW)).enabled).toBe(false);
  });
});

describe("completion and carry-over", () => {
  it("raises an organisation alert when completion fell by 10+ points between equivalent periods, using the canonical rows", async () => {
    enable();
    setWindow(W1, [...squad("Red", 5, 8, 10), ...squad("Blue", 5, 8, 10)]); // 80% of 100 tasks
    setWindow(W0, [...squad("Red", 5, 6, 10), ...squad("Blue", 5, 6, 10)]); // 60%
    setWindow(W2, [...squad("Red", 5, 8, 10), ...squad("Blue", 5, 8, 10)]);
    const r = await evaluateAlerts(admin, NOW);
    const e = find(r, "team_completion_decline")!;
    expect(e).toMatchObject({ status: "breached", lifecycle: "active", scope: { type: "organization" }, currentValue: 0.6, previousValue: 0.8, absoluteChange: -20 });
    expect(e.currentPeriod).toEqual(W0);
    expect(e.previousPeriod).toEqual(W1);
    expect(e.history.map((h) => h.value)).toEqual([0.8, 0.8, 0.6]);
    expect(r.periods).toEqual({ current: W0, previous: W1, before: W2 });
    expect(r.summary.active).toBeGreaterThanOrEqual(1);
    expect(buildCalls.sort()).toEqual([W0.start, W1.start, W2.start].sort()); // three cached builds, nothing else
  });
  it("says no longer breached, not resolved: the previous comparison breached and this one does not", async () => {
    enable();
    setWindow(W2, squad("Red", 6, 8, 10)); // 80%
    setWindow(W1, squad("Red", 6, 5, 10)); // 50%: the fall happened here
    setWindow(W0, squad("Red", 6, 5, 10)); // 50% again: no new fall
    const e = find(await evaluateAlerts(admin, NOW), "team_completion_decline")!;
    expect(e.status).toBe("ok");
    expect(e.lifecycle).toBe("no_longer_breached");
  });
  it("does not warn on too small a sample, and says why", async () => {
    enable();
    setWindow(W1, squad("Red", 3, 4, 2)); // 6 tasks
    setWindow(W0, squad("Red", 3, 1, 2));
    const e = find(await evaluateAlerts(admin, NOW), "team_completion_decline")!;
    expect(e.status).toBe("insufficient_data");
    expect(e.reason).toMatch(/too few observations/);
  });
  it("does not warn when a period has no data at all", async () => {
    enable();
    setWindow(W0, squad("Red", 5, 5, 10));
    expect(find(await evaluateAlerts(admin, NOW), "team_completion_decline")!.status).toBe("insufficient_data");
  });
  it("judges nothing while Jira data is stale", async () => {
    enable();
    sources = [source("jira", { state: "stale" }), source("github"), source("confluence", { consecutiveFailures: null })];
    setWindow(W1, squad("Red", 5, 8, 10));
    setWindow(W0, squad("Red", 5, 2, 10));
    const e = find(await evaluateAlerts(admin, NOW), "team_completion_decline")!;
    expect(e).toMatchObject({ status: "insufficient_data", dataFreshness: "stale" });
  });
  it("evaluates each squad separately, skips Unassigned, and will not report a squad of fewer than 3 people", async () => {
    enable({ squad_completion_decline: { enabled: true, threshold: 10, severity: "warning", minSample: 10 } });
    setWindow(W1, [...squad("Red", MIN_GROUP_MEMBERS, 8, 10), ...squad("Pair", 2, 8, 10), ...squad("", 4, 8, 10)]);
    setWindow(W0, [...squad("Red", MIN_GROUP_MEMBERS, 5, 10), ...squad("Pair", 2, 3, 10), ...squad("", 4, 3, 10)]);
    setWindow(W2, [...squad("Red", MIN_GROUP_MEMBERS, 8, 10)]);
    const r = await evaluateAlerts(admin, NOW);
    expect(find(r, "squad_completion_decline", "Red")).toMatchObject({ status: "breached", scope: { type: "squad", id: "Red" } });
    expect(find(r, "squad_completion_decline", "Pair")!.status).toBe("insufficient_data");
    expect(find(r, "squad_completion_decline", "Pair")!.reason).toMatch(/fewer than 3 members/);
    expect(r.evaluations.some((e) => e.scope.id === "Unassigned" || e.scope.id === "")).toBe(false);
  });
  it("carry-over uses percentage points: +12 points breaches, +9 does not", async () => {
    enable();
    setWindow(W1, squad("Red", 5, 5, 10, { carry_over_rate: 0.1 }));
    setWindow(W0, squad("Red", 5, 5, 10, { carry_over_rate: 0.22 }));
    setWindow(W2, squad("Red", 5, 5, 10, { carry_over_rate: 0.1 }));
    let r = await evaluateAlerts(admin, NOW);
    expect(find(r, "carry_over_increase", "Red")!.status).toBe("breached");
    expect(find(r, "carry_over_increase", "all")!.status).toBe("breached");
    setWindow(W0, squad("Red", 5, 5, 10, { carry_over_rate: 0.19 }));
    resetAlertsCache();
    r = await evaluateAlerts(admin, NOW);
    expect(find(r, "carry_over_increase", "Red")!.status).toBe("ok");
  });
  it("a disabled rule produces nothing", async () => {
    enable({ team_completion_decline: { enabled: false, threshold: 10, severity: "warning", minSample: 10 } });
    setWindow(W1, squad("Red", 5, 8, 10));
    setWindow(W0, squad("Red", 5, 2, 10));
    expect(find(await evaluateAlerts(admin, NOW), "team_completion_decline")).toBeUndefined();
  });
  it("never repeats a rule, scope and period", async () => {
    enable();
    setWindow(W1, squad("Red", 5, 8, 10));
    setWindow(W0, squad("Red", 5, 2, 10));
    const keys = (await evaluateAlerts(admin, NOW)).evaluations.map((e) => e.dedupeKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("authorization and scope", () => {
  const seed = () => {
    setWindow(W2, [...squad("Red", 5, 8, 10), ...squad("Blue", 5, 8, 10)]);
    setWindow(W1, [...squad("Red", 5, 8, 10), ...squad("Blue", 5, 8, 10)]);
    setWindow(W0, [...squad("Red", 5, 2, 10), ...squad("Blue", 5, 2, 10)]);
  };
  it("a manager with unrestricted visibility gets completion but not administrator-only figures", async () => {
    enable({ workload_over_utilized_share: { enabled: true, threshold: 40, severity: "warning", minSample: 5 }, carry_over_increase: { enabled: true, threshold: 10, severity: "warning", minSample: 10 } });
    seed();
    const r = await evaluateAlerts(manager, NOW);
    expect(find(r, "team_completion_decline", "all")).toBeDefined();
    expect(find(r, "workload_over_utilized_share")).toBeUndefined();
    expect(find(r, "carry_over_increase", "all")).toBeUndefined(); // the organisation carry-over is admin-only elsewhere
    expect(find(r, "carry_over_increase", "Red")).toBeDefined(); // the squad figure is not
  });
  it("a manager limited to some people never gets an organisation figure and sees only those people's squads", async () => {
    enable();
    const red = squad("Red", 5, 2, 10);
    const blue = squad("Blue", 5, 2, 10);
    setWindow(W2, [...squad("Red", 5, 8, 10), ...squad("Blue", 5, 8, 10)]);
    setWindow(W1, [...squad("Red", 5, 8, 10), ...squad("Blue", 5, 8, 10)]);
    setWindow(W0, [...red, ...blue]);
    actor.visibleIds = red.map((r) => r.user_id); // only Red's current members; the earlier windows hold other user ids
    const r = await evaluateAlerts(manager, NOW);
    expect(find(r, "team_completion_decline")).toBeUndefined();
    expect(r.evaluations.some((e) => e.scope.id === "Blue")).toBe(false);
    expect(r.scopeNote).toMatch(/only the people your performance visibility allows/);
  });
  it("no evaluation carries a person's name or an error message", async () => {
    enable({ sync_failures: { enabled: true, threshold: 3, severity: "critical", minSample: 0 } });
    sources = [source("jira", { consecutiveFailures: 4, recentErrors: [{ at: NOW.toISOString(), error: "secret-ish error text" }] }), source("github"), source("confluence", { consecutiveFailures: null })];
    seed();
    const text = JSON.stringify(await evaluateAlerts(admin, NOW));
    expect(text).not.toMatch(/P\d+"|secret-ish/);
  });
});

describe("data reliability rules reuse Data Health", () => {
  it("source freshness at twice the interval, from Data Health's own age and interval", async () => {
    enable();
    sources = [source("jira", { ageMs: 2 * 86_400_000 }), source("github", { ageMs: 86_400_000, schedule: { label: "weekly", reason: null, intervalMs: 7 * 86_400_000, staleAfterMs: 1 } }), source("confluence", { consecutiveFailures: null })];
    const r = await evaluateAlerts(admin, NOW);
    expect(find(r, "source_freshness", "jira")).toMatchObject({ status: "breached", currentValue: 2 });
    expect(find(r, "source_freshness", "github")!.status).toBe("ok");
  });
  it("three failures in a row is critical; a source that does not record failures is not judged", async () => {
    enable();
    sources = [source("jira", { consecutiveFailures: 3 }), source("github", { consecutiveFailures: 2 }), source("confluence", { consecutiveFailures: null })];
    const r = await evaluateAlerts(admin, NOW);
    expect(find(r, "sync_failures", "jira")).toMatchObject({ status: "breached", severity: "critical" });
    expect(find(r, "sync_failures", "github")!.status).toBe("ok");
    expect(find(r, "sync_failures", "confluence")!.status).toBe("insufficient_data");
    expect(sourceCalls).toHaveBeenCalledWith(expect.anything(), true); // run history is needed for this rule
  });
  it("a source that was never synced is not called overdue", async () => {
    enable();
    sources = [source("jira", { ageMs: null, lastSuccessAt: null }), source("github"), source("confluence", { consecutiveFailures: null })];
    expect(find(await evaluateAlerts(admin, NOW), "source_freshness", "jira")!.status).toBe("insufficient_data");
  });
  it("mapping counts are off until enabled, then compared with the limit", async () => {
    enable();
    counts.issues_assignee_no_squad = 900;
    expect(find(await evaluateAlerts(admin, NOW), "unmapped_squad_issues")).toBeUndefined();
    enable({ unmapped_squad_issues: { enabled: true, threshold: 500, severity: "warning", minSample: 0 } });
    resetAlertsCache();
    const e = find(await evaluateAlerts(admin, NOW), "unmapped_squad_issues")!;
    expect(e).toMatchObject({ status: "breached", currentValue: 900 });
    expect(e.explanation).toMatch(/900 recent issues/);
  });
});

describe("evaluateAlertsShared", () => {
  it("shares one evaluation per user for a minute and never keeps a failure", async () => {
    enable();
    setWindow(W1, squad("Red", 5, 8, 10));
    setWindow(W0, squad("Red", 5, 8, 10));
    await evaluateAlertsShared(admin);
    const used = buildCalls.length;
    await evaluateAlertsShared(admin);
    expect(buildCalls.length).toBe(used);
    resetAlertsCache();
    sourceCalls.mockImplementationOnce(() => {
      throw new Error("db down");
    });
    await expect(evaluateAlertsShared(admin)).rejects.toThrow("db down");
    await expect(evaluateAlertsShared(admin)).resolves.toBeDefined(); // the failure was not cached
  });
  it("a configuration change is picked up immediately", async () => {
    enable();
    expect((await evaluateAlertsShared(admin)).enabled).toBe(true);
    settings["alerts.config"] = { enabled: false };
    expect((await evaluateAlertsShared(admin)).enabled).toBe(false);
  });
});

describe("the maturity lag", () => {
  const today = "2026-11-05";
  it("is applied to every window of every completion and carry-over comparison, at the configured length", async () => {
    settings["alerts.config"] = { ...defaultConfig(), enabled: true, lagDays: 45, windowDays: 20 };
    await evaluateAlerts(admin, NOW);
    const [a, b, c] = comparisonWindows(today, 20, 45);
    expect(buildCalls.sort()).toEqual([a.start, b.start, c.start].sort());
    // the newest window ends 45 days before today, and none of the three reaches into the immature last 45 days
    expect(a.end).toBe("2026-09-21");
    for (const w of [a, b, c]) expect(w.end <= "2026-09-21").toBe(true);
  });
  it("uses the 90-day default when nothing is configured", async () => {
    enable();
    await evaluateAlerts(admin, NOW);
    expect(buildCalls.sort()).toEqual([W0.start, W1.start, W2.start].sort());
    expect(W0.end).toBe("2026-08-07"); // 90 days before 2026-11-05
  });
  it("only the workload rule, which does not depend on issues finishing, looks at the latest period", async () => {
    enable({ workload_over_utilized_share: { enabled: true, threshold: 40, severity: "warning", minSample: 5 } });
    await evaluateAlerts(admin, NOW);
    const latest = comparisonWindows(today, 30, 0);
    expect(buildCalls).toEqual(expect.arrayContaining([latest[0].start, latest[1].start]));
    expect(buildCalls.length).toBe(5); // three lagged windows plus two latest ones
  });
  it("the result says the comparison is retrospective: the periods it reports end well before today", async () => {
    enable();
    const r = await evaluateAlerts(admin, NOW);
    expect(r.lagDays).toBe(90);
    expect(r.periods!.current.end <= "2026-08-07").toBe(true);
  });
});

describe("canonical KPI calculations", () => {
  it("the values compared are exactly summarize() and rollupBy() over the same rows", async () => {
    enable();
    const rows0 = [...squad("Red", 4, 3, 7, { carry_over_rate: 0.2 }), ...squad("Blue", 4, 5, 8, { carry_over_rate: 0.05 })];
    const rows1 = [...squad("Red", 4, 6, 7, { carry_over_rate: 0.1 }), ...squad("Blue", 4, 6, 8, { carry_over_rate: 0.05 })];
    setWindow(W0, rows0);
    setWindow(W1, rows1);
    const r = await evaluateAlerts(admin, NOW);
    expect(find(r, "team_completion_decline", "all")!.currentValue).toBe(summarize(rows0).team_completion_rate);
    expect(find(r, "team_completion_decline", "all")!.previousValue).toBe(summarize(rows1).team_completion_rate);
    expect(find(r, "carry_over_increase", "all")!.currentValue).toBe(summarize(rows0).avg_carry_over_rate);
    for (const key of ["Red", "Blue"]) {
      const roll = (rows: TeamRow[]) => rollupBy(rows, "squad").find((x) => x.key === key)!;
      expect(find(r, "squad_completion_decline", key)!.currentValue).toBe(roll(rows0).completion_rate);
      expect(find(r, "squad_completion_decline", key)!.previousValue).toBe(roll(rows1).completion_rate);
      expect(find(r, "carry_over_increase", key)!.currentValue).toBe(roll(rows0).carry_over_rate);
    }
  });
});

describe("the shared cache never crosses accounts or scopes", () => {
  const seed = () => {
    setWindow(W1, squad("Red", 5, 8, 10));
    setWindow(W0, squad("Red", 5, 8, 10));
  };
  it("two accounts never share an entry", async () => {
    enable();
    seed();
    const a = await evaluateAlertsShared(admin);
    const used = buildCalls.length;
    actor.visibleIds = [999]; // the second account sees nobody
    const b = await evaluateAlertsShared(manager);
    expect(b).not.toBe(a);
    expect(buildCalls.length).toBeGreaterThan(used); // it was evaluated for them, not served from the other account
    expect(find(b, "team_completion_decline")).toBeUndefined();
    expect(find(a, "team_completion_decline")).toBeDefined();
  });
  it("narrowing the same account's visibility, or changing their role, is picked up on the next request", async () => {
    enable();
    seed();
    const first = await evaluateAlertsShared(manager);
    const used = buildCalls.length;
    expect(await evaluateAlertsShared(manager)).toBe(first); // unchanged: shared
    expect(buildCalls.length).toBe(used);
    const narrowed = { ...manager, performanceJiraUserIdsScope: "[1]" } as typeof manager;
    expect(await evaluateAlertsShared(narrowed)).not.toBe(first);
    const demoted = { ...manager, role: "supervisor" } as typeof manager;
    expect(await evaluateAlertsShared(demoted)).not.toBe(first);
  });
});

describe("the mapping rule counts only the people the viewer can see", () => {
  it("passes the viewer's visibility to the 'no squad' count, and an unrestricted viewer counts everyone", async () => {
    enable({ unmapped_squad_issues: { enabled: true, threshold: 1, severity: "warning", minSample: 0 } });
    counts.issues_assignee_no_squad = 5;
    qualityCalls.length = 0;
    await evaluateAlerts(admin, NOW);
    expect(qualityCalls).toContainEqual(["issues_assignee_no_squad", { visibleIds: null }]);
    resetAlertsCache();
    qualityCalls.length = 0;
    actor.visibleIds = [1, 2];
    await evaluateAlerts(manager, NOW);
    expect(qualityCalls).toContainEqual(["issues_assignee_no_squad", { visibleIds: [1, 2] }]);
  });
});
