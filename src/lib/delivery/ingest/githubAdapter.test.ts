import { describe, expect, it } from "vitest";
import { githubDeployments, githubPipelines, githubPullRequests, parsePullRequestNode, PR_COMMITS_CAP, TIMELINE_CAP } from "./githubAdapter";
import { BudgetExhausted, GithubClient, GithubHttpError, RateLimitPause } from "./githubClient";
import { CREDS, dep, depStatus, fakeNetwork, job, PR_DRAFT, PR_FORCE_CLOSED, PR_MERGED, PR_REOPEN_V2, PR_TRUNCATED, prNode, prPage, res, restCommit, run, commitNode } from "./fixtures";

const repo = { id: 1, fullName: "acme/web", provider: "github" };
const win = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-02-01T00:00:00Z") };
const client = (net: { fetch: never }, extra: Record<string, unknown> = {}) => new GithubClient({ creds: CREDS, fetch: net.fetch, sleep: async () => undefined, random: () => 0, ...extra });

describe("parsePullRequestNode", () => {
  it("normalizes a merged PR: lifecycle events, review states, bot flag, pending review dropped, merge commit kept apart from PR commits", () => {
    const pr = parsePullRequestNode(PR_MERGED);
    expect(pr).toMatchObject({ number: 1, externalId: "9001", state: "merged", isDraft: false, baseBranch: "main", mergeCommitSha: "m1".padEnd(40, "0"), evidence: "observed", truncated: [] });
    expect(pr.createdAt.toISOString()).toBe("2026-01-05T09:00:00.000Z");
    expect(pr.events.map((e) => `${e.kind}:${e.externalId}`)).toEqual(["opened:opened", "review_requested:RRE1", "review_submitted:PRR1", "review_submitted:PRR2", "commented:IC1", "merged:merged"]);
    const bot = pr.events.find((e) => e.externalId === "PRR1")!;
    expect(bot).toMatchObject({ actorHandle: "dependabot[bot]", actorIsBot: true, reviewState: "commented" });
    expect(pr.events.find((e) => e.externalId === "PRR2")).toMatchObject({ actorIsBot: false, reviewState: "approved" });
    expect(pr.commits.map((c) => c.sha.slice(0, 2))).toEqual(["c1", "c2"]);
  });

  it("never lists the merge commit among the PR's own commits", () => {
    const pr = parsePullRequestNode({ ...PR_MERGED, commits: { pageInfo: { hasNextPage: false }, nodes: [commitNode("c1", "x"), commitNode("m1", "Squash merge")] } });
    expect(pr.commits.map((c) => c.sha.slice(0, 2))).toEqual(["c1"]);
  });

  it("draft PR", () => {
    expect(parsePullRequestNode(PR_DRAFT)).toMatchObject({ state: "open", isDraft: true, mergedAt: null, closedAt: null, mergeCommitSha: null });
  });

  it("force-closed PR keeps its closed event and has no merge", () => {
    const pr = parsePullRequestNode(PR_FORCE_CLOSED);
    expect(pr.state).toBe("closed");
    expect(pr.events.map((e) => e.kind)).toEqual(["opened", "closed"]);
    expect(pr.evidence).toBe("observed");
  });

  it("a PR reopened after closure reports both events and is open", () => {
    const pr = parsePullRequestNode(PR_REOPEN_V2);
    expect(pr.state).toBe("open");
    expect(pr.events.map((e) => `${e.kind}:${e.externalId}`)).toEqual(["opened:opened", "closed:CE4a", "reopened:RO4"]);
  });

  it("reports truncated nested connections instead of silently dropping them, and keeps what was read", () => {
    const pr = parsePullRequestNode(PR_TRUNCATED);
    expect(pr.truncated).toEqual([`timeline of #5 has more than ${TIMELINE_CAP} items`, `commits of #5 beyond the first ${PR_COMMITS_CAP}`]);
    expect(pr.events.map((e) => e.kind)).toEqual(["opened", "commented"]);
    expect(pr.commits).toHaveLength(1);
  });

  it("rebuilds a missing merged event from mergedAt (reconstructed) but never a closed event from a truncated timeline", () => {
    const merged = parsePullRequestNode({ ...PR_MERGED, timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] } });
    expect(merged.events.map((e) => e.kind)).toEqual(["opened", "merged"]);
    expect(merged.evidence).toBe("reconstructed");
    const cut = parsePullRequestNode({ ...PR_FORCE_CLOSED, timelineItems: { pageInfo: { hasNextPage: true }, nodes: [] } });
    expect(cut.events.map((e) => e.kind)).toEqual(["opened"]);
    const rebuilt = parsePullRequestNode({ ...PR_FORCE_CLOSED, timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] } });
    expect(rebuilt.events.map((e) => e.kind)).toEqual(["opened", "closed"]);
    expect(rebuilt.evidence).toBe("reconstructed");
  });

  it("rejects a node without the mandatory fields", () => {
    expect(() => parsePullRequestNode({ number: 1 })).toThrow(/createdAt/);
    expect(() => parsePullRequestNode({ createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" })).toThrow(/number/);
  });
});

describe("githubPullRequests.fetchPage", () => {
  it("filters to PRs whose activity intersects the window and stops after the first page that reaches older PRs", async () => {
    const old = prNode({ databaseId: 1, number: 90, createdAt: "2025-10-01T00:00:00Z", updatedAt: "2025-10-02T00:00:00Z" });
    const future = prNode({ databaseId: 2, number: 91, createdAt: "2026-03-01T00:00:00Z", updatedAt: "2026-03-02T00:00:00Z" });
    const net = fakeNetwork([[/graphql/, () => res(prPage([future, PR_MERGED, old], true, "CUR"))]]);
    const page = await githubPullRequests.fetchPage(client(net as never), repo, win, null);
    expect(page).toMatchObject({ nextCursor: null });
    expect((page as { items: { number: number }[] }).items.map((p) => p.number)).toEqual([1]);
  });
  it("continues while pages are still inside the window and skips unparseable nodes with a note", async () => {
    const net = fakeNetwork([[/graphql/, () => res(prPage([PR_MERGED, { number: 77 }], true, "CUR"))]]);
    const page = (await githubPullRequests.fetchPage(client(net as never), repo, win, null)) as { nextCursor: string | null; incomplete: string[] };
    expect(page.nextCursor).toBe("CUR");
    expect(page.incomplete[0]).toMatch(/PR #77 skipped/);
  });
});

describe("pipelines", () => {
  it("lists runs, then expands every attempt with its jobs", async () => {
    const net = fakeNetwork([
      [/actions\/runs\?/, () => res({ total_count: 1, workflow_runs: [run(500, 2)] })],
      [/runs\/500\/attempts\/1$/, () => res(run(500, 1, { conclusion: "failure", run_attempt: 1 }))],
      [/runs\/500\/attempts\/1\/jobs/, () => res({ total_count: 1, jobs: [job(1, "build", { conclusion: "failure" })] })],
      [/runs\/500\/attempts\/2\/jobs/, () => res({ total_count: 2, jobs: [job(2, "build"), job(3, "test")] })],
    ]);
    const c = client(net as never);
    const page = (await githubPipelines.fetchPage(c, repo, win, null)) as { items: Parameters<NonNullable<typeof githubPipelines.expand>>[2][] };
    expect(page.items[0]).toMatchObject({ externalId: "500", runAttempt: 2, status: "completed", conclusion: "success", workflowName: "CI", event: "push", branch: "main" });
    expect(page.items[0].startedAt?.toISOString()).toBe("2026-01-20T08:01:00.000Z");
    expect(page.items[0].completedAt?.toISOString()).toBe("2026-01-20T08:10:00.000Z");
    const ex = (await githubPipelines.expand!(c, repo, page.items[0])) as { items: { runAttempt: number; conclusion: string | null; jobs: unknown[] }[] };
    expect(ex.items.map((r) => [r.runAttempt, r.conclusion, r.jobs.length])).toEqual([[1, "failure", 1], [2, "success", 2]]);
  });
  it("reports GitHub's 1000-run cap as incomplete", async () => {
    const net = fakeNetwork([[/actions\/runs\?/, () => res({ total_count: 1500, workflow_runs: [run(1, 1)] })]]);
    const page = (await githubPipelines.fetchPage(client(net as never), repo, win, null)) as { incomplete: string[] };
    expect(page.incomplete[0]).toMatch(/1500 runs/);
  });
  it("in-progress runs have no completion or conclusion", async () => {
    const net = fakeNetwork([[/actions\/runs\?/, () => res({ total_count: 1, workflow_runs: [run(2, 1, { status: "in_progress", conclusion: null, updated_at: "2026-01-20T08:03:00Z" })] })]]);
    const page = (await githubPipelines.fetchPage(client(net as never), repo, win, null)) as { items: { status: string; conclusion: unknown; completedAt: unknown }[] };
    expect(page.items[0]).toMatchObject({ status: "in_progress", conclusion: null, completedAt: null });
  });
});

describe("deployments", () => {
  it("keeps deployments in the window, walks on until one is older, and expands the status sequence", async () => {
    const net = fakeNetwork([
      [/\/deployments\?/, () => res([dep(3, "production", "s3", "2026-01-20T10:00:00Z"), dep(1, "production", "s0", "2025-12-01T10:00:00Z")])],
      [/deployments\/3\/statuses/, () => res([depStatus(32, "success", "2026-01-20T10:05:00Z"), depStatus(31, "in_progress", "2026-01-20T10:01:00Z"), depStatus(30, "queued", "2026-01-20T10:00:10Z"), depStatus(33, "weird", "2026-01-20T10:06:00Z")])],
    ]);
    const c = client(net as never);
    const page = (await githubDeployments.fetchPage(c, repo, win, null)) as { items: { externalId: string }[]; nextCursor: string | null };
    expect(page.items.map((d) => d.externalId)).toEqual(["3"]);
    expect(page.nextCursor).toBeNull();
    const ex = (await githubDeployments.expand!(c, repo, page.items[0] as never)) as { items: { statuses: { state: string }[]; environmentRaw: string }[]; incomplete: string[] };
    expect(ex.items[0].statuses.map((s) => s.state)).toEqual(["success", "in_progress", "queued"]);
    expect(ex.items[0].environmentRaw).toBe("production");
    expect(ex.incomplete[0]).toMatch(/status 33 .* skipped/);
  });
  it("compare returns the commits between two shas and flags truncation", async () => {
    const net = fakeNetwork([[/compare\//, () => res({ total_commits: 400, commits: [restCommit("x1", "one"), restCommit("x2", "two")] })]]);
    const r = (await githubDeployments.compare(client(net as never), repo, "a", "b")) as { commits: { subject: string }[]; truncated: boolean };
    expect(r.commits.map((c) => c.subject)).toEqual(["one", "two"]);
    expect(r.truncated).toBe(true);
  });
});

describe("GithubClient retry, rate limit and budget", () => {
  it("retries a 502 with backoff using the injected sleep, then succeeds", async () => {
    const slept: number[] = [];
    const net = fakeNetwork([[/x/, (_u, _i, n) => (n < 3 ? res({}, 502) : res({ ok: 1 }))]]);
    const c = new GithubClient({ creds: CREDS, fetch: net.fetch, sleep: async (ms) => void slept.push(ms), random: () => 0 });
    expect((await c.rest("/x")).json).toEqual({ ok: 1 });
    expect(c.requests).toBe(3);
    expect(slept).toEqual([250, 500]); // base 500ms halved with zero jitter, doubling per attempt
  });
  it("honours a short Retry-After by sleeping that long", async () => {
    const slept: number[] = [];
    const net = fakeNetwork([[/x/, (_u, _i, n) => (n === 1 ? res({}, 429, { "retry-after": "2" }) : res({}))]]);
    await new GithubClient({ creds: CREDS, fetch: net.fetch, sleep: async (ms) => void slept.push(ms) }).rest("/x");
    expect(slept).toEqual([2000]);
  });
  it("pauses (RateLimitPause) instead of sleeping when the wait exceeds the bound", async () => {
    const slept: number[] = [];
    const net = fakeNetwork([[/x/, () => res({}, 403, { "x-ratelimit-remaining": "0", "retry-after": "600" })]]);
    const c = new GithubClient({ creds: CREDS, fetch: net.fetch, sleep: async (ms) => void slept.push(ms), maxWaitMs: 60_000 });
    await expect(c.rest("/x")).rejects.toMatchObject({ waitMs: 600_000 });
    await expect(c.rest("/x")).rejects.toBeInstanceOf(RateLimitPause);
    expect(slept).toEqual([]);
  });
  it("uses x-ratelimit-reset against the injected clock", async () => {
    const slept: number[] = [];
    const net = fakeNetwork([[/x/, (_u, _i, n) => (n === 1 ? res({}, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1030" }) : res({}))]]);
    await new GithubClient({ creds: CREDS, fetch: net.fetch, sleep: async (ms) => void slept.push(ms), now: () => 1_000_000 }).rest("/x");
    expect(slept).toEqual([30_000]);
  });
  it("does not retry a plain permission 403 and marks it fatal", async () => {
    const net = fakeNetwork([[/x/, () => res({}, 403)]]);
    const c = new GithubClient({ creds: CREDS, fetch: net.fetch, sleep: async () => undefined });
    const e = await c.rest("/x").catch((x) => x);
    expect(e).toBeInstanceOf(GithubHttpError);
    expect(e.fatal).toBe(true);
    expect(c.requests).toBe(1);
  });
  it("stops at the request limit, counting retries", async () => {
    const net = fakeNetwork([[/x/, () => res({})]]);
    const c = new GithubClient({ creds: CREDS, fetch: net.fetch, requestLimit: 2 });
    await c.rest("/x");
    await c.rest("/x");
    await expect(c.rest("/x")).rejects.toBeInstanceOf(BudgetExhausted);
    expect(net.calls).toHaveLength(2);
  });
  it("a graphql RATE_LIMITED error pauses", async () => {
    const net = fakeNetwork([[/graphql/, () => res({ errors: [{ type: "RATE_LIMITED", message: "slow down" }] })]]);
    await expect(new GithubClient({ creds: CREDS, fetch: net.fetch }).graphql("q", {})).rejects.toBeInstanceOf(RateLimitPause);
  });
  it("never puts the token in an error message", async () => {
    const net = fakeNetwork([[/x/, () => res({}, 500)]]);
    const e = await new GithubClient({ creds: CREDS, fetch: net.fetch, sleep: async () => undefined }).rest("/x?token=1").catch((x) => x);
    expect(String(e.message)).not.toContain(CREDS.token);
  });
});
