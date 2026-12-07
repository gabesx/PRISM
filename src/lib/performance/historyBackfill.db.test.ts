import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Stage 3B-3 backfill run loop against a real, migrated PostgreSQL, with Jira mocked. Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the backfill database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const jira = {
  search: vi.fn(),
  fetch: vi.fn(),
  count: vi.fn(),
};
vi.mock("./jira", async (orig) => ({
  ...(await orig<typeof import("./jira")>()),
  getJiraCreds: async () => ({ url: "https://x.atlassian.net", email: "a", token: "t" }),
  getJiraFieldIds: async () => ({ storyPoints: "customfield_10029", storyPointEstimate: "customfield_10016", sprint: "customfield_10020" }),
  fetchRawJqlPage: (...a: unknown[]) => jira.search(...a),
  jiraFetch: (...a: unknown[]) => jira.fetch(...a),
  fetchJqlApproximateCount: (...a: unknown[]) => jira.count(...a),
}));

const { prisma } = await import("@/lib/db");
const bf = await import("./historyBackfill");

const SCOPE = { projectKeys: ["BFX"] };
const issue = (n: number) => ({ key: `BFX-${n}`, jiraIssueId: String(70000 + n), projectKey: "BFX", sprintMeta: [], fixVersions: [] });
const PAGES: Record<string, { issues: ReturnType<typeof issue>[]; next: string | null }> = {
  "": { issues: [issue(1), issue(2)], next: "p2" },
  p2: { issues: [issue(3)], next: null },
};
const changelog = (n: number) => ({ ok: true, status: 200, json: async () => ({ total: 2, isLast: true, values: [
  { id: String(n * 10 + 1), created: "2026-01-05T00:00:00.000Z", items: [{ fieldId: "customfield_10020", field: "Sprint", from: "", to: "7" }] },
  { id: String(n * 10 + 2), created: "2026-01-09T00:00:00.000Z", items: [{ fieldId: "status", fromString: "To Do", toString: "Done" }] },
] }) });

function wire() {
  jira.search.mockImplementation(async (_c: unknown, _q: string, o: { pageToken: string | null }) => {
    const p = PAGES[o.pageToken ?? ""];
    return { issues: p.issues, nextPageToken: p.next };
  });
  jira.fetch.mockImplementation(async (_c: unknown, path: string) => changelog(Number(/BFX-(\d+)/.exec(path)![1])));
  jira.count.mockResolvedValue(3);
}
const n = async (t: string) => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from ${t}`))[0].n);
async function settle(id: number) {
  for (let i = 0; i < 400; i++) {
    const [r] = await prisma.$queryRaw<{ status: string }[]>`select status from jira_history_backfill_runs where id = ${id}`;
    if (r.status !== "running") return r.status;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("run did not settle");
}
const run = async (id: number) => (await bf.listRuns(100)).find((r) => r.id === id)!;

async function clean() {
  await prisma.$executeRawUnsafe(`delete from jira_history_backfill_runs`);
  for (const t of ["jira_issue_sprint_events", "jira_issue_field_events", "jira_issue_history_coverage"]) await prisma.$executeRawUnsafe(`delete from ${t}`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key like 'BFX-%'`);
  await prisma.$executeRawUnsafe(`delete from jira_sprints where jira_sprint_id = 7`);
}
beforeEach(async () => {
  jira.search.mockReset(); jira.fetch.mockReset(); jira.count.mockReset();
  wire();
  await clean();
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

describe("execute", () => {
  it("walks every page, stores events and coverage, and completes", async () => {
    const { id } = await bf.startRun(1, { mode: "execute", scope: SCOPE });
    expect(await settle(id)).toBe("completed");
    const r = await run(id);
    expect(r.counters).toMatchObject({ pages: 2, issuesSeen: 3, issuesRead: 3, complete: 3, sprintEventsNew: 3, fieldEventsNew: 3, storeErrors: 0 });
    expect(await n("jira_issue_sprint_events")).toBe(3);
    expect(await n("jira_issue_history_coverage")).toBe(3);
  });

  it("a second run over the same scope is a cheap replay: nothing new, no changelog requests", async () => {
    const first = await bf.startRun(1, { mode: "execute", scope: SCOPE });
    await settle(first.id);
    jira.fetch.mockClear();
    const { id } = await bf.startRun(1, { mode: "execute", scope: SCOPE });
    expect(await settle(id)).toBe("completed");
    expect((await run(id)).counters).toMatchObject({ issuesSkippedComplete: 3, issuesRead: 0, changelogRequests: 0, sprintEventsNew: 0 });
    expect(jira.fetch).not.toHaveBeenCalled();
    expect(await n("jira_issue_sprint_events")).toBe(3);
  });

  it("pauses at the request budget without advancing past an unfinished page, and a resume completes with no duplicates", async () => {
    const { id } = await bf.startRun(1, { mode: "execute", scope: SCOPE, requestBudget: 2 });
    expect(await settle(id)).toBe("paused");
    let r = await run(id);
    expect(r.pauseReason).toBe("request_budget");
    expect(r.counters.pages).toBe(1);
    const [{ checkpoint }] = await prisma.$queryRaw<{ checkpoint: { pageToken: string | null } }[]>`select checkpoint from jira_history_backfill_runs where id = ${id}`;
    expect(checkpoint.pageToken).toBeNull(); // page 1 was not finished, so the checkpoint is still at the start
    expect((await bf.resumeRun(1, id, { requestBudget: 100 })).ok).toBe(true);
    expect(await settle(id)).toBe("completed");
    r = await run(id);
    expect(r.counters.complete).toBe(3);
    expect(await n("jira_issue_sprint_events")).toBe(3);
  });

  it("only one run may be running; the database refuses a second", async () => {
    jira.search.mockImplementation(() => new Promise(() => undefined)); // hangs: the run stays 'running'
    const first = await bf.startRun(1, { mode: "execute", scope: SCOPE });
    await expect(bf.startRun(1, { mode: "execute", scope: SCOPE })).rejects.toThrow(/already running/);
    await prisma.$executeRaw`update jira_history_backfill_runs set status = 'stopped', finished_at = now() where id = ${first.id}`;
  });

  it("pause is resumable; stop is final", async () => {
    let calls = 0;
    let id = 0;
    jira.search.mockImplementation(async (_c: unknown, _q: string, o: { pageToken: string | null }) => {
      calls++;
      if (calls === 1) await bf.requestStop(1, id, "pause");
      const p = PAGES[o.pageToken ?? ""];
      return { issues: p.issues, nextPageToken: p.next };
    });
    id = (await bf.startRun(1, { mode: "execute", scope: SCOPE })).id;
    expect(await settle(id)).toBe("paused");
    expect((await run(id)).pauseReason).toBe("requested");
    jira.search.mockImplementation(async (_c: unknown, _q: string, o: { pageToken: string | null }) => { const p = PAGES[o.pageToken ?? ""]; if (calls++ === 1) await bf.requestStop(1, id, "stop"); return { issues: p.issues, nextPageToken: p.next }; });
    expect((await bf.resumeRun(1, id)).ok).toBe(true);
    expect(await settle(id)).toBe("stopped");
    expect((await bf.resumeRun(1, id)).ok).toBe(false);
  });

  it("a failed search pauses the run with the error and it can be resumed", async () => {
    jira.search.mockRejectedValueOnce(new Error("Jira search failed (503)"));
    const { id } = await bf.startRun(1, { mode: "execute", scope: SCOPE });
    expect(await settle(id)).toBe("paused");
    const r = await run(id);
    expect(r).toMatchObject({ pauseReason: "error" });
    expect(r.lastError).toMatch(/503/);
    expect((await bf.resumeRun(1, id)).ok).toBe(true);
    expect(await settle(id)).toBe("completed");
  });

  it("an issue whose changelog cannot be read is recorded as unavailable and the run carries on", async () => {
    jira.fetch.mockImplementation(async (_c: unknown, path: string) => (path.includes("BFX-2") ? { ok: false, status: 403 } : changelog(Number(/BFX-(\d+)/.exec(path)![1]))));
    const { id } = await bf.startRun(1, { mode: "execute", scope: SCOPE });
    expect(await settle(id)).toBe("completed");
    expect((await run(id)).counters).toMatchObject({ complete: 2, unavailable: 1 });
    const [c] = await prisma.$queryRaw<{ status: string }[]>`select status from jira_issue_history_coverage where jira_issue_id = 70002`;
    expect(c.status).toBe("unavailable");
  });

  it("resumes a run whose process died (stale heartbeat), but not a live one", async () => {
    jira.search.mockImplementation(() => new Promise(() => undefined));
    const { id } = await bf.startRun(1, { mode: "execute", scope: SCOPE });
    // startRun returns before the background loop reaches its first search. Swapping the mock back before that would let the "dead" loop run to
    // completion alongside the resumed one, and its late writes would leak into the next test. Wait until it is actually stuck in the hung search.
    await vi.waitFor(() => expect(jira.search).toHaveBeenCalledTimes(1));
    expect((await bf.resumeRun(1, id)).ok).toBe(false); // heartbeat is fresh
    wire();
    await prisma.$executeRaw`update jira_history_backfill_runs set heartbeat_at = now() - interval '10 minutes' where id = ${id}`;
    expect((await bf.resumeRun(1, id)).ok).toBe(true);
    expect(await settle(id)).toBe("completed");
  });
});

describe("heartbeat", () => {
  it("is refreshed before every issue, so a slow page cannot make a live run look stale and be resumed a second time", async () => {
    let id = 0;
    let ageAtLastIssue: number | null = null;
    // Deterministic: page 2 holds ONE issue. Age the heartbeat inside the page-2 search, then read it from that issue's changelog fetch.
    // The only thing that can freshen it in between is the check made before that issue starts.
    jira.search.mockImplementation(async (_c: unknown, _q: string, o: { pageToken: string | null }) => {
      if (o.pageToken === "p2") await prisma.$executeRaw`update jira_history_backfill_runs set heartbeat_at = now() - interval '10 minutes' where id = ${id}`;
      const p = PAGES[o.pageToken ?? ""];
      return { issues: p.issues, nextPageToken: p.next };
    });
    jira.fetch.mockImplementation(async (_c: unknown, path: string) => {
      if (path.includes("BFX-3")) {
        const [r] = await prisma.$queryRaw<{ age: number }[]>`select extract(epoch from now() - heartbeat_at)::float age from jira_history_backfill_runs where id = ${id}`;
        ageAtLastIssue = r.age;
      }
      return changelog(Number(/BFX-(\d+)/.exec(path)![1]));
    });
    id = (await bf.startRun(1, { mode: "execute", scope: SCOPE })).id;
    expect(await settle(id)).toBe("completed");
    expect(ageAtLastIssue).not.toBeNull();
    expect(ageAtLastIssue as unknown as number).toBeLessThan(60); // refreshed, not still ten minutes old
  });
});

describe("dry run", () => {
  it("makes one count request, stores only the run row, and starts no work", async () => {
    const out = await bf.startRun(1, { mode: "dry_run", scope: SCOPE });
    expect(out.status).toBe("dry_run_done");
    expect(out.counters).toMatchObject({ estimatedIssues: 3, searchRequests: 1 });
    expect(jira.search).not.toHaveBeenCalled();
    expect(jira.fetch).not.toHaveBeenCalled();
    expect(await n("jira_issue_sprint_events")).toBe(0);
    expect(await n("jira_history_backfill_runs")).toBe(1);
  });
  it("does not occupy the running slot", async () => {
    await bf.startRun(1, { mode: "dry_run", scope: SCOPE });
    const { id } = await bf.startRun(1, { mode: "execute", scope: SCOPE });
    expect(await settle(id)).toBe("completed");
  });
});

describe("scope is validated before anything is written", () => {
  it("rejects an invalid scope without creating a run", async () => {
    await expect(bf.startRun(1, { mode: "execute", scope: { projectKeys: ["x) OR 1=1"] } })).rejects.toThrow();
    expect(await n("jira_history_backfill_runs")).toBe(0);
  });
});
