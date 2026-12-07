import { jiraFetch, type JiraCreds } from "./jira";
import type { ChangelogHistory } from "./sprintHistory";

// Stage 3B-2: read one issue's COMPLETE changelog from the per-issue endpoint (the search `expand` truncates long histories).
// Bounded in pages, requests, time and concurrency; every outcome reports how much was actually read, so coverage is never assumed.

export const CHANGELOG_PAGE_SIZE = 100;
export const MAX_PAGES_PER_ISSUE = 30; // 3,000 histories; an issue with more is reported partial, not silently cut

export type Coverage = "complete" | "partial" | "unavailable";
export type IssueChangelog = { histories: ChangelogHistory[]; total: number | null; coverage: Coverage; requests: number; error: string | null };

export async function fetchIssueChangelog(creds: JiraCreds, issueKey: string, signal?: { aborted: boolean }): Promise<IssueChangelog> {
  const histories: ChangelogHistory[] = [];
  let total: number | null = null;
  let requests = 0;
  let startAt = 0;
  for (let page = 0; page < MAX_PAGES_PER_ISSUE; page++) {
    if (signal?.aborted) return { histories, total, coverage: histories.length ? "partial" : "unavailable", requests, error: "stopped before this issue finished" };
    let res: Response;
    try {
      requests++;
      res = await jiraFetch(creds, `/rest/api/3/issue/${encodeURIComponent(issueKey)}/changelog?startAt=${startAt}&maxResults=${CHANGELOG_PAGE_SIZE}`);
    } catch (e) {
      return { histories, total, coverage: histories.length ? "partial" : "unavailable", requests, error: `request failed: ${(e as Error).message}`.slice(0, 200) };
    }
    if (!res.ok) {
      const gone = res.status === 404 || res.status === 403 || res.status === 401;
      return { histories, total, coverage: histories.length && !gone ? "partial" : "unavailable", requests, error: `Jira answered ${res.status}` };
    }
    let data: { values?: ChangelogHistory[]; total?: number; isLast?: boolean };
    try {
      data = await res.json();
    } catch {
      return { histories, total, coverage: histories.length ? "partial" : "unavailable", requests, error: "unreadable response" };
    }
    const values = data.values ?? [];
    histories.push(...values);
    if (typeof data.total === "number") total = data.total;
    startAt += values.length;
    if (data.isLast || values.length === 0) break;
    if (page === MAX_PAGES_PER_ISSUE - 1) return { histories, total, coverage: "partial", requests, error: `more than ${MAX_PAGES_PER_ISSUE * CHANGELOG_PAGE_SIZE} histories` };
  }
  // Complete only when what we hold matches what Jira says exists. A missing total is not proof, so it stays partial.
  const complete = total !== null && histories.length >= total;
  return { histories, total, coverage: complete ? "complete" : "partial", requests, error: complete ? null : "history count does not match Jira's total" };
}

export type BatchOptions = { concurrency: number; requestBudget: number; deadlineMs: number; /** Asked before each issue starts; true stops the batch. For a pause/stop flag held outside this process's memory. */ shouldStop?: () => Promise<boolean> };
export type BatchItem = { jiraIssueId: string; issueKey: string };
export type BatchResult = { done: Array<BatchItem & IssueChangelog>; notStarted: BatchItem[]; requests: number; stoppedBy: "none" | "request_budget" | "deadline" | "stop_flag" };

/** Bounded fan-out. Never starts an issue once the budget or deadline is reached; those issues come back in `notStarted` to resume later. */
export async function fetchChangelogBatch(creds: JiraCreds, items: BatchItem[], opts: BatchOptions, stop?: { aborted: boolean }): Promise<BatchResult> {
  const queue = [...items];
  const done: BatchResult["done"] = [];
  let requests = 0;
  let stoppedBy: BatchResult["stoppedBy"] = "none";
  const started = Date.now();
  const worker = async () => {
    for (;;) {
      if (stop?.aborted || (opts.shouldStop && (await opts.shouldStop()))) { stoppedBy = stoppedBy === "none" ? "stop_flag" : stoppedBy; return; }
      if (requests >= opts.requestBudget) { stoppedBy = stoppedBy === "none" ? "request_budget" : stoppedBy; return; }
      if (Date.now() - started >= opts.deadlineMs) { stoppedBy = stoppedBy === "none" ? "deadline" : stoppedBy; return; }
      const next = queue.shift();
      if (!next) return;
      const r = await fetchIssueChangelog(creds, next.issueKey, stop);
      requests += r.requests;
      done.push({ ...next, ...r });
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, 8)) }, worker));
  return { done, notStarted: queue, requests, stoppedBy };
}
