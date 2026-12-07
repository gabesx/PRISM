import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LiveJiraIssue } from "./jira";

const sql: string[] = [];
let failTransactions = 0;
const executeRaw = vi.fn(async (strings: TemplateStringsArray) => {
  sql.push(strings.join("?").replace(/\s+/g, " ").trim());
  return 1;
});
const transaction = vi.fn(async (fn: (tx: { $executeRaw: typeof executeRaw }) => Promise<unknown>) => {
  if (failTransactions > 0) {
    failTransactions -= 1;
    throw new Error("deadlock detected");
  }
  return fn({ $executeRaw: executeRaw });
});
vi.mock("@/lib/db", () => ({ syncDb: () => ({ $transaction: (...a: unknown[]) => transaction(...(a as [never])) }) }));

const settings: Record<string, unknown> = {};
const setSetting = vi.fn(async (k: string, v: unknown) => void (settings[k] = v));
vi.mock("@/lib/settings", () => ({ getSetting: async (k: string) => settings[k], setSetting: (...a: [string, unknown]) => setSetting(...a) }));

const jiraFetch = vi.fn();
const fetchRawJqlPage = vi.fn();
vi.mock("./jira", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./jira")>()),
  jiraFetch: (...a: unknown[]) => jiraFetch(...a),
  fetchRawJqlPage: (...a: unknown[]) => fetchRawJqlPage(...a),
}));

const meta = await import("./jiraMetadata");
const CREDS = { url: "https://x.atlassian.net", email: "a@b.c", token: "t" };
const NOW = new Date("2026-11-05T12:00:00Z");

const issue = (key: string, id: string | null, over: Partial<LiveJiraIssue> = {}): LiveJiraIssue =>
  ({ key, jiraIssueId: id, projectKey: key.split("-")[0], sprintMeta: [], fixVersions: [], ...over }) as LiveJiraIssue;
const sprint = (id: number, state: "future" | "active" | "closed" = "closed") => ({ id, name: `S${id}`, state, boardId: 5, goal: null, startDate: "2026-01-01T00:00:00.000Z", endDate: null, completeDate: null });
const version = (id: number) => ({ id, name: `v${id}`, released: false, archived: false, releaseDate: null });
const okVersions = (rows: unknown[]) => ({ ok: true, status: 200, json: async () => rows });

beforeEach(() => {
  sql.length = 0;
  failTransactions = 0;
  executeRaw.mockClear();
  transaction.mockClear();
  setSetting.mockClear();
  jiraFetch.mockReset().mockResolvedValue(okVersions([]));
  fetchRawJqlPage.mockReset().mockResolvedValue({ issues: [], nextPageToken: null });
  for (const k of Object.keys(settings)) delete settings[k];
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("the feature flag", () => {
  it("is on only for an explicit true: missing, false, strings and numbers are all off", async () => {
    expect(await meta.isMetadataCaptureEnabled()).toBe(false);
    for (const v of [false, "true", 1, null, {}, "on"]) {
      settings[meta.CAPTURE_FLAG_KEY] = v;
      expect(await meta.isMetadataCaptureEnabled(), String(v)).toBe(false);
    }
    settings[meta.CAPTURE_FLAG_KEY] = true;
    expect(await meta.isMetadataCaptureEnabled()).toBe(true);
  });
});

describe("buildPagePayload", () => {
  it("turns a page into identities, sprints, versions and their links, once each", () => {
    const p = meta.buildPagePayload([
      issue("OD-1", "100", { sprintMeta: [sprint(1), sprint(2, "active")], fixVersions: [version(7)] }),
      issue("OD-2", "101", { sprintMeta: [sprint(1)], fixVersions: [version(7), version(8)] }),
    ]);
    expect(p.identities).toEqual([{ id: "100", key: "OD-1", project: "OD" }, { id: "101", key: "OD-2", project: "OD" }]);
    expect(p.sprints.map((s) => s.id).sort()).toEqual([1, 2]);
    expect(p.sprintPairs).toHaveLength(3);
    expect(p.versions.map((v) => v.id).sort()).toEqual([7, 8]);
    expect(p.versionPairs).toHaveLength(3);
    expect(p.versions.find((v) => v.id === 7)!.project_key).toBe("OD");
    expect(p.issueIds).toEqual(["100", "101"]);
  });
  it("skips issues without a usable Jira id, and counts them", () => {
    const p = meta.buildPagePayload([issue("OD-1", null), issue("OD-2", "abc"), issue("OD-3", "5")]);
    expect(p.issueIds).toEqual(["5"]);
    expect(p.withoutId).toBe(2);
  });
  it("the same issue twice keeps the later copy, links included, so a stale copy cannot resurrect a membership", () => {
    const p = meta.buildPagePayload([issue("OD-1", "1", { sprintMeta: [sprint(1)] }), issue("OD-1", "1", { sprintMeta: [sprint(2)] })]);
    expect(p.identities).toHaveLength(1);
    expect(p.sprintPairs).toEqual([{ issue_id: "1", sprint_id: 2 }]);
  });
  it("an issue that has left every sprint still appears in issueIds, so its old pairs are marked not current", () => {
    const p = meta.buildPagePayload([issue("OD-1", "1", { sprintMeta: [] })]);
    expect(p.issueIds).toEqual(["1"]);
    expect(p.sprintPairs).toEqual([]);
  });
});

describe("capturePage", () => {
  it("writes a page in one transaction, in dependency order, and counts what it wrote", async () => {
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("OD-1", "100", { sprintMeta: [sprint(1)], fixVersions: [version(7)] })], NOW);
    expect(transaction).toHaveBeenCalledTimes(1);
    const order = sql.map((s) => /INSERT INTO (\w+)|UPDATE (\w+)/.exec(s)!.slice(1).find(Boolean));
    expect(order).toEqual(["jira_issue_identity", "jira_sprints", "jira_issue_sprints", "jira_issue_sprints", "jira_versions", "jira_issue_versions", "jira_issue_versions"]);
    const stats = await cap.finish(NOW);
    expect(stats).toMatchObject({ issuesSeen: 1, pagesCaptured: 1, pagesFailed: 0 });
  });
  it("every write is an upsert on Jira's own ids, never a plain insert", async () => {
    await meta.createMetadataCapture(CREDS).capturePage([issue("OD-1", "100", { sprintMeta: [sprint(1)], fixVersions: [version(7)] })], NOW);
    for (const s of sql.filter((x) => x.startsWith("INSERT"))) expect(s, s.slice(0, 60)).toMatch(/ON CONFLICT \([^)]+\) DO UPDATE/);
    expect(sql.join("\n")).not.toMatch(/DELETE FROM|TRUNCATE|DROP /);
  });
  it("leaves existing tables alone: it names only the five new tables", async () => {
    await meta.createMetadataCapture(CREDS).capturePage([issue("OD-1", "100", { sprintMeta: [sprint(1)], fixVersions: [version(7)] })], NOW);
    const tables = new Set(sql.flatMap((s) => [...s.matchAll(/(?:INSERT INTO|UPDATE) (jira_\w+)/g)].map((m) => m[1])));
    expect([...tables].sort()).toEqual(["jira_issue_identity", "jira_issue_sprints", "jira_issue_versions", "jira_sprints", "jira_versions"]);
  });
  it("a page with no usable ids writes nothing", async () => {
    await meta.createMetadataCapture(CREDS).capturePage([issue("OD-1", null)], NOW);
    expect(executeRaw).not.toHaveBeenCalled();
  });
});

describe("failure handling: the sync is never affected", () => {
  it("a failed page is rolled back, logged, counted, and does not throw", async () => {
    failTransactions = 1;
    const cap = meta.createMetadataCapture(CREDS);
    await expect(cap.capturePage([issue("OD-1", "100", { sprintMeta: [sprint(1)] })], NOW)).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("[jira-metadata]"), expect.anything());
    const stats = await cap.finish(NOW);
    expect(stats).toMatchObject({ pagesFailed: 1, pagesCaptured: 0, pendingKeys: 1 });
    expect(settings[meta.PENDING_KEYS_SETTING]).toEqual([{ k: "OD-1", a: 0 }]);
  });
  it("later pages still go in after an earlier one failed", async () => {
    failTransactions = 1;
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("OD-1", "1")], NOW);
    await cap.capturePage([issue("OD-2", "2")], NOW);
    expect((await cap.finish(NOW)).pagesCaptured).toBe(1);
  });
  it("keys that failed in this run are not retried in the same run", async () => {
    failTransactions = 1;
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("OD-1", "1")], NOW);
    await cap.finish(NOW);
    expect(fetchRawJqlPage).not.toHaveBeenCalled();
  });
  it("the next run retries keys saved by an earlier one, fetches them with the extra field, and clears them once stored", async () => {
    settings[meta.PENDING_KEYS_SETTING] = ["OD-1", "OD-2"];
    fetchRawJqlPage.mockResolvedValue({ issues: [issue("OD-1", "1", { sprintMeta: [sprint(1)] }), issue("OD-2", "2")], nextPageToken: null });
    const stats = await meta.createMetadataCapture(CREDS).finish(NOW);
    expect(fetchRawJqlPage).toHaveBeenCalledTimes(1);
    expect(fetchRawJqlPage.mock.calls[0][1]).toBe('key in ("OD-1","OD-2")');
    expect(fetchRawJqlPage.mock.calls[0][2]).toMatchObject({ extraFields: ["fixVersions"] });
    expect(stats).toMatchObject({ retriedIssues: 2, retryRequests: 1, pendingKeys: 0, retryAbandoned: 0 });
    expect(settings[meta.PENDING_KEYS_SETTING]).toEqual([]);
  });
  it("retries are bounded: at most three pages of 100 per run; entries Jira did not return stay queued with one attempt used, the rest untouched", async () => {
    settings[meta.PENDING_KEYS_SETTING] = Array.from({ length: 450 }, (_, i) => `OD-${i + 1}`);
    const stats = await meta.createMetadataCapture(CREDS).finish(NOW);
    expect(fetchRawJqlPage).toHaveBeenCalledTimes(meta.MAX_RETRY_PAGES_PER_RUN);
    expect(stats.retryRequests).toBe(3);
    const q = settings[meta.PENDING_KEYS_SETTING] as { k: string; a: number }[];
    expect(q).toHaveLength(450);
    expect(q.filter((e) => e.a === 1)).toHaveLength(300);
    expect(q.filter((e) => e.a === 0)).toHaveLength(150);
  });
  it("only entries actually returned and stored are cleared; the others keep waiting", async () => {
    settings[meta.PENDING_KEYS_SETTING] = ["OD-1", "OD-2", "OD-3"];
    fetchRawJqlPage.mockResolvedValue({ issues: [issue("OD-2", "2")], nextPageToken: null });
    const stats = await meta.createMetadataCapture(CREDS).finish(NOW);
    expect(stats.retriedIssues).toBe(1);
    expect(settings[meta.PENDING_KEYS_SETTING]).toEqual([{ k: "OD-1", a: 1 }, { k: "OD-3", a: 1 }]);
  });
  it("an entry Jira never returns is given up on after three attempts, and that is counted and logged, not silent", async () => {
    settings[meta.PENDING_KEYS_SETTING] = [{ k: "OD-9", a: 2 }];
    const stats = await meta.createMetadataCapture(CREDS).finish(NOW);
    expect(stats).toMatchObject({ retryAbandoned: 1, pendingKeys: 0 });
    expect(settings[meta.PENDING_KEYS_SETTING]).toEqual([]);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("giving up on OD-9"));
  });
  it("a retry the database refuses recovers nothing, clears nothing and uses up no attempt", async () => {
    settings[meta.PENDING_KEYS_SETTING] = [{ k: "OD-1", a: 1 }];
    fetchRawJqlPage.mockResolvedValue({ issues: [issue("OD-1", "1", { sprintMeta: [sprint(1)] })], nextPageToken: null });
    failTransactions = 1;
    const stats = await meta.createMetadataCapture(CREDS).finish(NOW);
    expect(stats.retriedIssues).toBe(0);
    expect(settings[meta.PENDING_KEYS_SETTING]).toEqual([{ k: "OD-1", a: 1 }]);
  });
  it("an issue returned without a Jira id is not counted as recovered", async () => {
    settings[meta.PENDING_KEYS_SETTING] = ["OD-1"];
    fetchRawJqlPage.mockResolvedValue({ issues: [issue("OD-1", null)], nextPageToken: null });
    const stats = await meta.createMetadataCapture(CREDS).finish(NOW);
    expect(stats.retriedIssues).toBe(0);
    expect(settings[meta.PENDING_KEYS_SETTING]).toEqual([{ k: "OD-1", a: 1 }]);
  });
  it("the queue is bounded: past the ceiling keys are dropped, counted and logged, in memory and in the setting", async () => {
    const cap = meta.createMetadataCapture(CREDS);
    failTransactions = 3;
    for (let page = 0; page < 3; page++) {
      await cap.capturePage(Array.from({ length: 1000 }, (_, i) => issue(`OD-${page * 1000 + i + 1}`, String(page * 1000 + i + 1))), NOW);
    }
    const stats = await cap.finish(NOW);
    expect(stats.pendingKeys).toBe(meta.MAX_PENDING_KEYS);
    expect(stats.keysDropped).toBe(1000);
    expect((settings[meta.PENDING_KEYS_SETTING] as unknown[]).length).toBe(meta.MAX_PENDING_KEYS);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("did not fit"));
  });
  it("the retry queue is in the settings table, so it survives a restart: a new capture reads what an earlier one saved", async () => {
    failTransactions = 1;
    const first = meta.createMetadataCapture(CREDS);
    await first.capturePage([issue("OD-7", "7")], NOW);
    await first.finish(NOW);
    fetchRawJqlPage.mockResolvedValue({ issues: [issue("OD-7", "7")], nextPageToken: null });
    const second = await meta.createMetadataCapture(CREDS).finish(NOW); // "after a restart": a new object, the same settings
    expect(second.retriedIssues).toBe(1);
  });
  it("junk in the retry list is never put into a query", async () => {
    settings[meta.PENDING_KEYS_SETTING] = ['OD-1") OR project = X OR key in ("', "OD-2", 5, null];
    await meta.createMetadataCapture(CREDS).finish(NOW);
    expect(fetchRawJqlPage.mock.calls[0]?.[1]).toBe('key in ("OD-2")');
    expect(JSON.stringify(settings[meta.PENDING_KEYS_SETTING])).not.toMatch(/project = X/);
  });
  it("writes nothing to settings when there is nothing pending and nothing was stored", async () => {
    await meta.createMetadataCapture(CREDS).finish(NOW);
    expect(setSetting).not.toHaveBeenCalled();
  });
});

describe("version requests are bounded and measured", () => {
  it("asks once per project, never more than the ceiling, reports the rest as skipped, and says coverage is partial", async () => {
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage(Array.from({ length: 30 }, (_, i) => issue(`P${String.fromCharCode(65 + (i % 26))}${i >= 26 ? "Z" : ""}${i}-1`, String(i + 1), { fixVersions: [version(i + 1)] })), NOW);
    const stats = await cap.finish(NOW);
    expect(jiraFetch).toHaveBeenCalledTimes(meta.MAX_VERSION_PROJECTS_PER_RUN);
    expect(stats).toMatchObject({ versionProjectRequests: 25, versionProjectsSkipped: 5, versionProjectsCarried: 5, versionCoveragePartial: true });
    expect(typeof stats.versionRequestMs).toBe("number");
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("version coverage is PARTIAL"));
    expect((settings[meta.PENDING_VERSION_PROJECTS_SETTING] as string[]).length).toBe(5);
  });
  it("coverage is complete, and says so, when every project was fetched", async () => {
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("AA-1", "1", { fixVersions: [version(1)] })], NOW);
    expect(await cap.finish(NOW)).toMatchObject({ versionCoveragePartial: false, versionProjectsSkipped: 0, versionProjectsCarried: 0 });
  });
  it("projects skipped or failed are carried to the next run and fetched first", async () => {
    settings[meta.PENDING_VERSION_PROJECTS_SETTING] = ["ZZ", "YY"];
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("AA-1", "1", { fixVersions: [version(1)] })], NOW);
    await cap.finish(NOW);
    expect(jiraFetch.mock.calls.map((c) => c[1])).toEqual(["/rest/api/3/project/ZZ/versions", "/rest/api/3/project/YY/versions", "/rest/api/3/project/AA/versions"]);
    expect(settings[meta.PENDING_VERSION_PROJECTS_SETTING]).toEqual([]);
  });
  it("a project whose request failed stays owed for the next run, and a 429 is counted separately", async () => {
    jiraFetch.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) });
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("AA-1", "1", { fixVersions: [version(1)] })], NOW);
    const stats = await cap.finish(NOW);
    expect(stats).toMatchObject({ versionProjectsFailed: 1, versionRateLimited: 1, versionCoveragePartial: true });
    expect(settings[meta.PENDING_VERSION_PROJECTS_SETTING]).toEqual(["AA"]);
  });
  it("makes no version request when no issue had a version", async () => {
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("OD-1", "1", { sprintMeta: [sprint(1)] })], NOW);
    await cap.finish(NOW);
    expect(jiraFetch).not.toHaveBeenCalled();
  });
  it("stores the full project versions it receives and counts them", async () => {
    jiraFetch.mockResolvedValue(okVersions([{ id: "7", name: "v7", released: true, archived: false, startDate: "2026-01-01", releaseDate: "2026-02-01", projectId: 10438 }]));
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("OD-1", "1", { fixVersions: [version(7)] })], NOW);
    const stats = await cap.finish(NOW);
    expect(jiraFetch).toHaveBeenCalledWith(CREDS, "/rest/api/3/project/OD/versions");
    expect(stats.versionsUpserted).toBe(1);
  });
  it("a failing project is logged and counted, and the others still run", async () => {
    jiraFetch.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) }).mockResolvedValue(okVersions([]));
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("AA-1", "1", { fixVersions: [version(1)] }), issue("BB-1", "2", { fixVersions: [version(2)] })], NOW);
    const stats = await cap.finish(NOW);
    expect(stats).toMatchObject({ versionProjectRequests: 2, versionProjectsFailed: 1 });
    expect(console.warn).toHaveBeenCalled();
  });
  it("only valid project keys go into a request path", async () => {
    const cap = meta.createMetadataCapture(CREDS);
    await cap.capturePage([issue("A-1", "1", { fixVersions: [version(1)], projectKey: "../x" })], NOW);
    await cap.finish(NOW);
    expect(jiraFetch).not.toHaveBeenCalled();
  });
});
