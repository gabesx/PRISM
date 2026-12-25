import { describe, expect, it, vi } from "vitest";
import { fetchIssueComments, fetchPullRequest, fetchPullRequestCommits, fetchPullRequestPage, fetchReviewComments, LIST_QUERY, ONE_QUERY, splitFullName } from "./pulls";
import { PrismReader } from "./reader";

const noSleep = async () => undefined;
const reader = (f: unknown) => new PrismReader("tok", { fetch: f as never, sleep: noSleep });
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("splitFullName", () => {
  it("splits a plain owner/name and refuses anything else (nothing odd ever reaches a URL or a query variable)", () => {
    expect(splitFullName("allofresh/wms-backend")).toEqual({ owner: "allofresh", name: "wms-backend" });
    expect(splitFullName("a.b/c_d-e")).toEqual({ owner: "a.b", name: "c_d-e" });
    for (const bad of ["", "no-slash", "a/b/c", "../x/y", "a/b?x=1", "a b/c", "a/b#c", "/x", "x/", "a/b\n"]) expect(splitFullName(bad), bad).toBeNull();
  });
});

describe("the queries", () => {
  it("are queries over the pull request fields PRISM stores, and ask for no more than the approved read permissions allow", () => {
    for (const q of [LIST_QUERY, ONE_QUERY]) {
      expect(q).toMatch(/^query /);
      expect(q).toContain("statusCheckRollup");
      expect(q).toContain("reviewRequests");
      expect(q).toMatch(/\breviews\(last: 100\)/); // the newest decide the review state
      expect(q).toMatch(/firstReviews: reviews\(first: 10\)/); // the oldest give the first response
      expect(q).not.toMatch(/\b(mutation|subscription)\b/i);
    }
    expect(LIST_QUERY).toContain("orderBy: { field: UPDATED_AT, direction: DESC }");
  });
});

describe("fetchPullRequestPage", () => {
  it("returns the valid nodes, the cursor and whether more exist; the owner and name travel as variables, never inside the query text", async () => {
    const f = vi.fn(async () => ok({ data: { repository: { pullRequests: { pageInfo: { hasNextPage: true, endCursor: "c1" }, nodes: [{ number: 1 }, null, { number: "x" }, { number: 3 }] } } } }));
    const page = await fetchPullRequestPage(reader(f), "allofresh/wms", { states: ["OPEN"], after: "c0" });
    expect(page.nodes.map((n) => n.number)).toEqual([1, 3]);
    expect(page).toMatchObject({ hasNextPage: true, endCursor: "c1" });
    const sent = JSON.parse(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(sent.variables).toMatchObject({ owner: "allofresh", name: "wms", after: "c0", states: ["OPEN"] });
    expect(sent.query).not.toContain("allofresh");
  });
  it("a repository that could not be read this time is a passing failure, not a missing repository", async () => {
    const f = async () => ok({ data: { repository: null }, errors: [{ type: "SERVICE_UNAVAILABLE", path: ["repository"] }] });
    await expect(fetchPullRequestPage(reader(f), "allofresh/wms", { states: ["OPEN"] })).rejects.toMatchObject({ kind: "server" });
  });
  it("says not_found when the repository is not visible to the installation, and refuses a bad name without a request", async () => {
    const f = vi.fn(async () => ok({ data: { repository: null } }));
    await expect(fetchPullRequestPage(reader(f), "allofresh/gone", { states: ["OPEN"] })).rejects.toMatchObject({ kind: "not_found" });
    const g = vi.fn();
    await expect(fetchPullRequestPage(reader(g), "a/b/c", { states: ["OPEN"] })).rejects.toMatchObject({ kind: "rejected" });
    expect(g).not.toHaveBeenCalled();
  });
});

describe("fetchPullRequest", () => {
  it("returns the node, or null for a number GitHub does not have", async () => {
    expect(await fetchPullRequest(reader(async () => ok({ data: { repository: { pullRequest: { number: 5 } } } })), "o/n", 5)).toMatchObject({ number: 5 });
    const gone = { data: { repository: { pullRequest: null } }, errors: [{ type: "NOT_FOUND", path: ["repository", "pullRequest"], message: "Could not resolve to a PullRequest" }] };
    expect(await fetchPullRequest(reader(async () => ok(gone)), "o/n", 6)).toBeNull();
  });
  it("never reads a null as 'gone' unless GitHub says NOT_FOUND about the pull request itself (the caller deletes the local copy)", async () => {
    const path = ["repository", "pullRequest"];
    for (const errors of [undefined, [], [{ message: "Something went wrong" }], [{ type: "SERVICE_UNAVAILABLE", path }], [{ type: "FORBIDDEN", path }], [{ type: "NOT_FOUND", path: [...path, "author"] }], [{ type: "NOT_FOUND" }]]) {
      await expect(fetchPullRequest(reader(async () => ok({ data: { repository: { pullRequest: null } }, errors })), "o/n", 6), JSON.stringify(errors)).rejects.toMatchObject({ kind: "server" });
    }
  });
  it("still returns a pull request when only a field inside it failed (a team reviewer the App may not see)", async () => {
    const f = async () => ok({ data: { repository: { pullRequest: { number: 5 } } }, errors: [{ type: "FORBIDDEN", path: ["repository", "pullRequest", "reviewRequests"] }] });
    expect(await fetchPullRequest(reader(f), "o/n", 5)).toMatchObject({ number: 5 });
  });
  it("refuses a non-positive or non-integer number before any request", async () => {
    const f = vi.fn();
    for (const n of [0, -1, 1.5, Number.NaN]) await expect(fetchPullRequest(reader(f), "o/n", n)).rejects.toMatchObject({ kind: "rejected" });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("fetchPullRequestCommits", () => {
  const commits = (total: number) => async (u: string) => {
    const page = Number(new URL(u).searchParams.get("page"));
    return ok(Array.from({ length: Math.max(0, Math.min(100, total - (page - 1) * 100)) }, (_, i) => ({ sha: `${page}-${i}` })));
  };
  it("is complete below GitHub's cap and says so when the 250 commits GitHub lists at most were reached", async () => {
    expect(await fetchPullRequestCommits(reader(commits(120)), "o/n", 1)).toMatchObject({ complete: true, items: { length: 120 } });
    expect(await fetchPullRequestCommits(reader(commits(249)), "o/n", 1)).toMatchObject({ complete: true });
    expect(await fetchPullRequestCommits(reader(commits(250)), "o/n", 1)).toMatchObject({ complete: false, items: { length: 250 } });
  });
});

describe("comment streams", () => {
  const comments = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ id: from + i }));
  it("reads every page and reports a complete list", async () => {
    const f = vi.fn(async (u: string) => ok(/page=1$/.test(u) ? comments(1, 100) : /page=2$/.test(u) ? comments(101, 20) : []));
    const r = await fetchIssueComments(reader(f), "o/n", 7);
    expect(r.items).toHaveLength(120);
    expect(r.complete).toBe(true);
    expect((f.mock.calls[0] as unknown as [string])[0]).toBe("https://api.github.com/repos/o/n/issues/7/comments?per_page=100&page=1");
  });
  it("reports an INCOMPLETE list when the page cap is reached (so the caller never treats a missing comment as deleted)", async () => {
    const f = vi.fn(async () => ok(comments(1, 100)));
    const r = await fetchReviewComments(reader(f), "o/n", 7);
    expect(f).toHaveBeenCalledTimes(30);
    expect(r.complete).toBe(false);
    expect((f.mock.calls[0] as unknown as [string])[0]).toContain("/repos/o/n/pulls/7/comments");
  });
  it("rejects a response that is not a list, and builds paths only from validated parts", async () => {
    await expect(fetchIssueComments(reader(async () => ok({ nope: 1 })), "o/n", 1)).rejects.toMatchObject({ kind: "rejected" });
    const f = vi.fn();
    expect(() => fetchIssueComments(reader(f), "o/../n", 1)).toThrow();
    expect(f).not.toHaveBeenCalled();
  });
});
