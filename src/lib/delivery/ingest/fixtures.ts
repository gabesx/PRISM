import type { FetchLike } from "./githubClient";

// Test fixtures: GitHub-shaped JSON and a fake network. Used by the unit and database tests only; never imported by production code.

export const CREDS = { apiUrl: "https://api.github.test", org: "acme", token: "ghp_SECRET_TOKEN_VALUE" };

export const res = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export type Handler = (url: URL, init: RequestInit | undefined, callNo: number) => Response | Promise<Response>;
/** A fake fetch: first matching [pattern, handler] wins; `calls` records "METHOD path?query"; unmatched requests answer 404. */
export function fakeNetwork(routes: Array<[RegExp, Handler]>): { fetch: FetchLike; calls: string[]; count: (re: RegExp) => number } {
  const calls: string[] = [];
  const seen = new Map<RegExp, number>();
  const fetch: FetchLike = async (u, init) => {
    const url = new URL(u);
    const line = `${init?.method ?? "GET"} ${url.pathname}${url.search}`;
    calls.push(line);
    for (const [re, h] of routes) {
      if (re.test(line)) {
        const n = (seen.get(re) ?? 0) + 1;
        seen.set(re, n);
        return h(url, init, n);
      }
    }
    return res({ message: "Not Found" }, 404);
  };
  return { fetch, calls, count: (re) => calls.filter((c) => re.test(c)).length };
}

const actor = (login: string, bot = false) => ({ login, __typename: bot ? "Bot" : "User" });
export const prNode = (over: Record<string, unknown> = {}): any => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
  databaseId: 9001, number: 1, title: "Add login", state: "MERGED", isDraft: false, baseRefName: "main", headRefName: "feature/ABC-1-login", headRefOid: "h1".padEnd(40, "0"),
  mergeCommit: { oid: "m1".padEnd(40, "0") }, additions: 10, deletions: 2, changedFiles: 3,
  createdAt: "2026-01-05T09:00:00Z", mergedAt: "2026-01-06T09:00:00Z", closedAt: "2026-01-06T09:00:00Z", updatedAt: "2026-01-06T09:00:00Z", author: actor("alice"),
  timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] as unknown[] },
  commits: { pageInfo: { hasNextPage: false }, nodes: [] as unknown[] },
  ...over,
});
export const commitNode = (sha: string, subject: string, at = "2026-01-05T10:00:00Z") => ({ commit: { oid: sha.padEnd(40, "0"), committedDate: at, authoredDate: at, messageHeadline: subject, author: { user: { login: "alice" } } } });
export const prPage = (nodes: unknown[], hasNextPage = false, endCursor: string | null = null) => ({ data: { repository: { pullRequests: { pageInfo: { hasNextPage, endCursor }, nodes } } } });

/** Standard PR fixtures. */
export const PR_MERGED = prNode({
  timelineItems: {
    pageInfo: { hasNextPage: false },
    nodes: [
      { __typename: "ReviewRequestedEvent", id: "RRE1", createdAt: "2026-01-05T09:30:00Z", actor: actor("alice") },
      { __typename: "PullRequestReview", id: "PRR1", state: "COMMENTED", submittedAt: "2026-01-05T10:00:00Z", author: actor("dependabot[bot]", true) },
      { __typename: "PullRequestReview", id: "PRR2", state: "APPROVED", submittedAt: "2026-01-05T15:00:00Z", author: actor("bob") },
      { __typename: "PullRequestReview", id: "PRR3", state: "PENDING", submittedAt: null, author: actor("carol") },
      { __typename: "IssueComment", id: "IC1", createdAt: "2026-01-05T16:00:00Z", author: actor("alice") },
      { __typename: "MergedEvent", id: "ME1", createdAt: "2026-01-06T09:00:00Z", actor: actor("alice") },
    ],
  },
  commits: { pageInfo: { hasNextPage: false }, nodes: [commitNode("c1", "ABC-1 first step"), commitNode("c2", "polish login XYZ-77", "2026-01-05T12:00:00Z")] },
});
export const PR_DRAFT = prNode({ databaseId: 9002, number: 2, title: "WIP thing", state: "OPEN", isDraft: true, mergeCommit: null, mergedAt: null, closedAt: null, createdAt: "2026-01-10T09:00:00Z", updatedAt: "2026-01-10T10:00:00Z", headRefName: "wip", timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] }, commits: { pageInfo: { hasNextPage: false }, nodes: [] } });
export const PR_FORCE_CLOSED = prNode({
  databaseId: 9003, number: 3, title: "Abandoned", state: "CLOSED", mergeCommit: null, mergedAt: null, closedAt: "2026-01-12T09:00:00Z", createdAt: "2026-01-11T09:00:00Z", updatedAt: "2026-01-12T09:00:00Z",
  timelineItems: { pageInfo: { hasNextPage: false }, nodes: [{ __typename: "ClosedEvent", id: "CE3", createdAt: "2026-01-12T09:00:00Z", actor: actor("alice") }] },
});
/** PR #4 as first seen (closed) and later (reopened and open again). */
export const PR_REOPEN_V1 = prNode({
  databaseId: 9004, number: 4, title: "Flaky", state: "CLOSED", mergeCommit: null, mergedAt: null, closedAt: "2026-01-14T09:00:00Z", createdAt: "2026-01-13T09:00:00Z", updatedAt: "2026-01-14T09:00:00Z",
  timelineItems: { pageInfo: { hasNextPage: false }, nodes: [{ __typename: "ClosedEvent", id: "CE4a", createdAt: "2026-01-14T09:00:00Z", actor: actor("alice") }] },
});
export const PR_REOPEN_V2 = prNode({
  databaseId: 9004, number: 4, title: "Flaky", state: "OPEN", mergeCommit: null, mergedAt: null, closedAt: null, createdAt: "2026-01-13T09:00:00Z", updatedAt: "2026-01-15T09:00:00Z",
  timelineItems: { pageInfo: { hasNextPage: false }, nodes: [
    { __typename: "ClosedEvent", id: "CE4a", createdAt: "2026-01-14T09:00:00Z", actor: actor("alice") },
    { __typename: "ReopenedEvent", id: "RO4", createdAt: "2026-01-15T09:00:00Z", actor: actor("alice") },
  ] },
});
export const PR_TRUNCATED = prNode({
  databaseId: 9005, number: 5, title: "Huge", state: "OPEN", mergeCommit: null, mergedAt: null, closedAt: null, createdAt: "2026-01-16T09:00:00Z", updatedAt: "2026-01-17T09:00:00Z",
  timelineItems: { pageInfo: { hasNextPage: true }, nodes: [{ __typename: "IssueComment", id: "IC5", createdAt: "2026-01-16T10:00:00Z", author: actor("bob") }] },
  commits: { pageInfo: { hasNextPage: true }, nodes: [commitNode("c5", "part one")] },
});

// REST fixtures
export const dep = (id: number, env: string, sha: string, at: string, ref = "main") => ({ id, environment: env, sha: sha.padEnd(40, "0"), ref, created_at: at });
export const depStatus = (id: number, state: string, at: string) => ({ id, state, created_at: at });
export const restCommit = (sha: string, subject: string, at = "2026-01-18T10:00:00Z") => ({ sha: sha.padEnd(40, "0"), commit: { author: { date: at }, committer: { date: at }, message: `${subject}\n\nbody` }, author: { login: "alice" } });
export const run = (id: number, attempt: number, over: Record<string, unknown> = {}) => ({
  id, name: "CI", event: "push", head_branch: "main", head_sha: "a".repeat(40), status: "completed", conclusion: "success", run_attempt: attempt,
  created_at: "2026-01-20T08:00:00Z", run_started_at: "2026-01-20T08:01:00Z", updated_at: "2026-01-20T08:10:00Z", ...over,
});
export const job = (id: number, name: string, over: Record<string, unknown> = {}) => ({ id, name, status: "completed", conclusion: "success", created_at: "2026-01-20T08:00:30Z", started_at: "2026-01-20T08:01:00Z", completed_at: "2026-01-20T08:05:00Z", ...over });
