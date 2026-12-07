import { beforeEach, describe, expect, it, vi } from "vitest";

const jiraFetch = vi.fn();
vi.mock("./jira", () => ({ jiraFetch: (...a: unknown[]) => jiraFetch(...a) }));
const { fetchIssueChangelog, fetchChangelogBatch, MAX_PAGES_PER_ISSUE } = await import("./jiraChangelog");

const creds = { url: "https://x.atlassian.net", email: "a", token: "t" };
const page = (n: number, startId: number, total: number, isLast: boolean) => ({ ok: true, status: 200, json: async () => ({ total, isLast, values: Array.from({ length: n }, (_, i) => ({ id: String(startId + i), created: "2026-01-01T00:00:00.000Z", items: [] })) }) });
beforeEach(() => jiraFetch.mockReset());

describe("fetchIssueChangelog", () => {
  it("walks every page and reports complete when the count matches Jira's total", async () => {
    jiraFetch.mockResolvedValueOnce(page(100, 1, 150, false)).mockResolvedValueOnce(page(50, 101, 150, true));
    const r = await fetchIssueChangelog(creds, "A-1");
    expect(r).toMatchObject({ coverage: "complete", total: 150, requests: 2, error: null });
    expect(r.histories).toHaveLength(150);
    expect(jiraFetch.mock.calls[1][1]).toContain("startAt=100");
  });
  it("reports partial, with what it has, when a later page fails", async () => {
    jiraFetch.mockResolvedValueOnce(page(100, 1, 250, false)).mockResolvedValueOnce({ ok: false, status: 500 });
    const r = await fetchIssueChangelog(creds, "A-1");
    expect(r).toMatchObject({ coverage: "partial", error: "Jira answered 500" });
    expect(r.histories).toHaveLength(100);
  });
  it("reports unavailable for 404/403 and for a thrown first request", async () => {
    jiraFetch.mockResolvedValueOnce({ ok: false, status: 404 });
    expect((await fetchIssueChangelog(creds, "A-1")).coverage).toBe("unavailable");
    jiraFetch.mockRejectedValueOnce(new Error("boom"));
    expect(await fetchIssueChangelog(creds, "A-1")).toMatchObject({ coverage: "unavailable", histories: [] });
  });
  it("is partial, never complete, when the total is missing or larger than what was read", async () => {
    jiraFetch.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ isLast: true, values: [{ id: "1", created: "2026-01-01T00:00:00.000Z" }] }) });
    expect((await fetchIssueChangelog(creds, "A-1")).coverage).toBe("partial");
    jiraFetch.mockResolvedValueOnce(page(10, 1, 25, true));
    expect((await fetchIssueChangelog(creds, "A-1")).coverage).toBe("partial");
  });
  it("stops at the page cap and says partial", async () => {
    jiraFetch.mockImplementation(async () => page(100, 1, 999999, false));
    const r = await fetchIssueChangelog(creds, "A-1");
    expect(r.coverage).toBe("partial");
    expect(jiraFetch).toHaveBeenCalledTimes(MAX_PAGES_PER_ISSUE);
  });
});

describe("fetchChangelogBatch", () => {
  const items = Array.from({ length: 6 }, (_, i) => ({ jiraIssueId: String(i + 1), issueKey: `A-${i + 1}` }));
  it("never starts more issues than the request budget allows and returns the rest for later", async () => {
    jiraFetch.mockImplementation(async () => page(1, 1, 1, true));
    const r = await fetchChangelogBatch(creds, items, { concurrency: 1, requestBudget: 3, deadlineMs: 60_000 });
    expect(r.done).toHaveLength(3);
    expect(r.notStarted.map((i) => i.issueKey)).toEqual(["A-4", "A-5", "A-6"]);
    expect(r.stoppedBy).toBe("request_budget");
  });
  it("honours a stop flag and keeps concurrency bounded", async () => {
    let live = 0, peak = 0;
    jiraFetch.mockImplementation(async () => { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 5)); live--; return page(1, 1, 1, true); });
    await fetchChangelogBatch(creds, items, { concurrency: 3, requestBudget: 100, deadlineMs: 60_000 });
    expect(peak).toBeLessThanOrEqual(3);
    const stop = { aborted: true };
    const r = await fetchChangelogBatch(creds, items, { concurrency: 2, requestBudget: 100, deadlineMs: 60_000 }, stop);
    expect(r.done).toHaveLength(0);
    expect(r.stoppedBy).toBe("stop_flag");
  });
});
