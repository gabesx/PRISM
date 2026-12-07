import { afterAll, beforeEach, describe, expect, it } from "vitest";

// Phase 5A-2 ingestion against a real, migrated PostgreSQL with GitHub mocked through an injected fetch (no network). Throwaway database only.
const url = process.env.DATABASE_URL ?? "";
const host = url.replace(/^[a-z]+:\/\/([^@/]*@)?([^:/?]+).*/, "$2");
if (!["localhost", "127.0.0.1", "postgres"].includes(host)) {
  throw new Error(`Refusing to run the delivery ingestion database tests against host '${host}': only localhost, 127.0.0.1 or the CI service 'postgres' are accepted.`);
}

const { prisma } = await import("@/lib/db");
const { setSetting } = await import("@/lib/settings");
const runs = await import("./runs");
const fx = await import("./fixtures");
const { fakeNetwork, res, CREDS } = fx;

const FROM = new Date("2026-01-01T00:00:00Z"), TO = new Date("2026-02-01T00:00:00Z");
const n = async (t: string) => Number((await prisma.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) n from ${t}`))[0].n);
const slept: number[] = [];
const base = () => ({ creds: CREDS, sleep: async (ms: number) => void slept.push(ms), random: () => 0, awaitCompletion: true });

type World = { prPages: Record<string, { nodes: unknown[]; next: string | null }>; deployments: unknown[]; statuses: Record<string, unknown[]>; compare: Record<string, unknown[]>; runs: unknown[]; attempts: Record<string, unknown>; jobs: Record<string, unknown[]>; commits: unknown[]; failJobsFor: Set<string> };
const emptyWorld = (): World => ({ prPages: { "": { nodes: [], next: null } }, deployments: [], statuses: {}, compare: {}, runs: [], attempts: {}, jobs: {}, commits: [], failJobsFor: new Set() });
function network(w: World) {
  return fakeNetwork([
    [/POST \/graphql/, (_u, init) => {
      const b = JSON.parse(String(init?.body));
      if (String(b.query).includes("DeliveryPrCount")) return res({ data: { repository: { pullRequests: { totalCount: 42 } } } });
      const p = w.prPages[b.variables.cursor ?? ""];
      return res(fx.prPage(p.nodes, p.next !== null, p.next));
    }],
    [/\/deployments\/(\d+)\/statuses/, (u) => res(w.statuses[/deployments\/(\d+)/.exec(u.pathname)![1]] ?? [])],
    [/\/deployments\?/, () => res(w.deployments)],
    [/\/compare\//, (u) => { const m = /compare\/(.+)\.\.\.(.+)$/.exec(decodeURIComponent(u.pathname))!; const cs = w.compare[`${m[1].slice(0, 2)}...${m[2].slice(0, 2)}`]; return cs ? res({ total_commits: cs.length, commits: cs }) : res({ message: "Not Found" }, 404); }],
    [/\/attempts\/(\d+)\/jobs/, (u) => { const m = /runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(u.pathname)!; if (w.failJobsFor.has(m[1])) return res({ message: "Not Found" }, 404); const j = w.jobs[`${m[1]}/${m[2]}`] ?? []; return res({ total_count: j.length, jobs: j }); }],
    [/\/attempts\/(\d+)$/, (u) => { const m = /runs\/(\d+)\/attempts\/(\d+)$/.exec(u.pathname)!; return res(w.attempts[`${m[1]}/${m[2]}`]); }],
    [/\/actions\/runs\?/, () => res({ total_count: w.runs.length, workflow_runs: w.runs })],
    [/\/commits\?/, () => res(w.commits)],
  ]);
}

let repoId = 0, gitlabId = 0, seq = 0;
async function clean() {
  await prisma.$executeRawUnsafe(`delete from delivery_sync_runs`);
  await prisma.$executeRawUnsafe(`delete from delivery_source_coverage`);
  await prisma.$executeRawUnsafe(`delete from audit_logs where category = 'delivery'`);
  await prisma.$executeRawUnsafe(`delete from scm_repositories where full_name like 'p5ing/%'`);
  await prisma.$executeRawUnsafe(`delete from jira_issue_identity where issue_key = 'ABC-1'`);
  await prisma.$executeRawUnsafe(`delete from settings where key = 'delivery.ingestion_enabled'`);
  const { invalidateSettingsSnapshot } = await import("@/lib/settings");
  invalidateSettingsSnapshot();
}
beforeEach(async () => {
  await clean();
  seq++;
  slept.length = 0;
  repoId = (await prisma.scmRepository.create({ data: { provider: "github", externalId: `p5ing-${seq}`, orgPath: "p5ing", fullName: "p5ing/web" } })).id;
  gitlabId = (await prisma.scmRepository.create({ data: { provider: "gitlab", externalId: `p5ing-gl-${seq}`, orgPath: "p5ing", fullName: "p5ing/gl" } })).id;
  await prisma.jiraIssueIdentity.create({ data: { jiraIssueId: BigInt(990000000 + seq), issueKey: "ABC-1", projectKey: "ABC" } });
  await setSetting("delivery.ingestion_enabled", true);
});
afterAll(async () => {
  await clean();
  await prisma.$disconnect();
});

// The fake repo path used by the adapters is the repository's fullName, so the route patterns above use "p5ing/web".
const start = (w: World, over: Partial<Parameters<typeof runs.startRun>[0]> = {}, deps: Record<string, unknown> = {}) => {
  const net = network(w);
  return { net, go: () => runs.startRun({ dataset: "pull_requests", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null, ...over }, { ...base(), fetch: net.fetch, ...deps }) };
};
const twoPagePrs = (): World => {
  const w = emptyWorld();
  w.prPages = { "": { nodes: [fx.PR_MERGED, fx.PR_DRAFT, fx.PR_FORCE_CLOSED], next: "C1" }, C1: { nodes: [fx.PR_REOPEN_V1], next: null } };
  return w;
};
const run = async (id: number) => (await runs.listRuns({}, 50)).find((r) => r.id === id)!;
const cov = (ds: string, rid = repoId) => prisma.deliverySourceCoverage.findUnique({ where: { scopeKey_dataset: { scopeKey: `repo:${rid}`, dataset: ds } } });
const waitNotRunning = async (id: number) => {
  for (let i = 0; i < 300; i++) {
    const r = await prisma.deliverySyncRun.findUnique({ where: { id }, select: { status: true } });
    if (r?.status !== "running") return r?.status;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("did not settle");
};

describe("pull requests", () => {
  it("ingests deterministically: PRs, lifecycle events, bot flag, commits, merge commit apart, Jira links, coverage complete", async () => {
    const { net, go } = start(twoPagePrs());
    const r = await go();
    expect(r.status).toBe("completed");
    expect(net.count(/POST \/graphql/)).toBe(2);
    const prs = await prisma.deliveryPullRequest.findMany({ where: { repositoryId: repoId }, orderBy: { number: "asc" } });
    expect(prs.map((p) => [p.number, p.state, p.isDraft])).toEqual([[1, "merged", false], [2, "open", true], [3, "closed", false], [4, "closed", false]]);
    const merged = prs[0];
    expect(merged.mergeCommitSha).toBe("m1".padEnd(40, "0"));
    expect(merged.createdAtSrc.toISOString()).toBe("2026-01-05T09:00:00.000Z"); // source time, not ingestion time
    expect(merged.ingestedAt.getTime()).toBeGreaterThan(merged.createdAtSrc.getTime());
    const ev = await prisma.deliveryPrEvent.findMany({ where: { pullRequestId: merged.id }, orderBy: [{ occurredAt: "asc" }, { externalId: "asc" }] });
    expect(ev.map((e) => e.kind)).toEqual(["opened", "review_requested", "review_submitted", "review_submitted", "commented", "merged"]);
    expect(ev.filter((e) => e.actorIsBot).map((e) => e.actorHandle)).toEqual(["dependabot[bot]"]);
    expect(ev.find((e) => e.externalId === "PRR2")?.reviewState).toBe("approved");
    // squash merge: the merge commit sha is stored on the PR and is not one of its commits
    const linked = await prisma.deliveryPrCommit.findMany({ where: { pullRequestId: merged.id }, include: { commit: true } });
    expect(linked.map((l) => l.commit.sha.slice(0, 2)).sort()).toEqual(["c1", "c2"]);
    expect(await prisma.deliveryCommit.count({ where: { sha: merged.mergeCommitSha! } })).toBe(0);
    const links = await prisma.deliveryIssueLink.findMany({ where: { pullRequestId: merged.id }, orderBy: { issueKey: "asc" } });
    expect(links.map((l) => [l.issueKey, l.evidence, l.jiraKnown])).toEqual([["ABC-1", "branch_name", true], ["XYZ-77", "commit_subject", false]]);
    expect((await cov("pull_requests"))).toMatchObject({ status: "complete", itemCount: 4 });
    expect((await cov("pull_requests"))!.coveredFrom?.toISOString()).toBe(FROM.toISOString());
    expect((await cov("pull_requests"))!.coveredTo?.toISOString()).toBe(TO.toISOString());
    expect((await cov("pull_requests"))!.lastSuccessAt).not.toBeNull();
  });

  it("replay is idempotent: same rows, same key fields; only ingested_at and last_run_id move", async () => {
    const snap = async () => ({
      prs: await prisma.$queryRaw`select id, repository_id, number, external_id, title, state, is_draft, merge_commit_sha, created_at_src, merged_at, closed_at, source_updated_at, evidence, first_ingested_at from delivery_pull_requests order by id`,
      ev: await prisma.$queryRaw`select * from delivery_pr_events order by id`,
      commits: await prisma.$queryRaw`select * from delivery_commits order by id`,
      links: await prisma.$queryRaw`select id, pull_request_id, issue_key, evidence, jira_known from delivery_issue_links order by id`,
      pc: await prisma.$queryRaw`select * from delivery_pr_commits order by pull_request_id, commit_id`,
    });
    const first = await start(twoPagePrs()).go();
    const a = await snap();
    const before = await prisma.deliveryPullRequest.findMany({ orderBy: { id: "asc" }, select: { ingestedAt: true } });
    await new Promise((r) => setTimeout(r, 15));
    const second = await start(twoPagePrs()).go();
    expect(second.status).toBe("completed");
    expect(await snap()).toEqual(a);
    const after = await prisma.deliveryPullRequest.findMany({ orderBy: { id: "asc" }, select: { ingestedAt: true, lastRunId: true } });
    expect(after.every((p, i) => p.ingestedAt > before[i].ingestedAt && p.lastRunId === second.id)).toBe(true);
    expect((await run(second.id)).counters).toMatchObject({ items: 4, itemsNew: 0, eventsNew: 0, commitsNew: 0, linksNew: 0 });
    expect(first.id).not.toBe(second.id);
  });

  it("a PR reopened after closure keeps its earlier closed event and gains a reopened event", async () => {
    await start(twoPagePrs()).go();
    const w = emptyWorld();
    w.prPages[""] = { nodes: [fx.PR_REOPEN_V2], next: null };
    await start(w).go();
    const pr = await prisma.deliveryPullRequest.findUniqueOrThrow({ where: { repositoryId_number: { repositoryId: repoId, number: 4 } } });
    expect(pr).toMatchObject({ state: "open", closedAt: null });
    const ev = await prisma.deliveryPrEvent.findMany({ where: { pullRequestId: pr.id }, orderBy: { occurredAt: "asc" } });
    expect(ev.map((e) => `${e.kind}:${e.externalId}:${e.occurredAt.toISOString()}`)).toEqual(["opened:opened:2026-01-13T09:00:00.000Z", "closed:CE4a:2026-01-14T09:00:00.000Z", "reopened:RO4:2026-01-15T09:00:00.000Z"]);
  });

  it("stale data never moves a PR backwards, and the newer event history is kept", async () => {
    const w = emptyWorld();
    w.prPages[""] = { nodes: [fx.PR_REOPEN_V2], next: null };
    await start(w).go();
    const old = emptyWorld();
    old.prPages[""] = { nodes: [fx.PR_REOPEN_V1], next: null };
    await start(old).go();
    const pr = await prisma.deliveryPullRequest.findUniqueOrThrow({ where: { repositoryId_number: { repositoryId: repoId, number: 4 } } });
    expect(pr.state).toBe("open");
    expect(await prisma.deliveryPrEvent.count({ where: { pullRequestId: pr.id } })).toBe(3);
  });

  it("truncated nested connections make coverage partial (never silently complete) and keep what was read", async () => {
    const w = emptyWorld();
    w.prPages[""] = { nodes: [fx.PR_TRUNCATED], next: null };
    const r = await start(w).go();
    expect(r.status).toBe("completed");
    expect((await run(r.id)).counters.truncated).toBe(2);
    expect(await cov("pull_requests")).toMatchObject({ status: "partial", itemCount: 1 });
    expect((await cov("pull_requests"))!.note).toMatch(/truncation/);
    expect(await prisma.deliveryPrEvent.count()).toBe(2);
  });
});

describe("commits", () => {
  it("stores commits once and a replay adds none", async () => {
    const w = emptyWorld();
    w.commits = [fx.restCommit("k1", "ABC-1 one"), fx.restCommit("k2", "two")];
    const a = await start(w, { dataset: "commits" }).go();
    expect(a.status).toBe("completed");
    expect(await prisma.deliveryCommit.count()).toBe(2);
    const b = await start(w, { dataset: "commits" }).go();
    expect((await run(b.id)).counters).toMatchObject({ items: 2, itemsNew: 0 });
    expect(await prisma.deliveryCommit.count()).toBe(2);
  });
});

describe("pipelines", () => {
  const world = () => {
    const w = emptyWorld();
    w.runs = [fx.run(500, 2), fx.run(501, 1, { status: "in_progress", conclusion: null })];
    w.attempts["500/1"] = fx.run(500, 1, { conclusion: "failure", run_attempt: 1 });
    w.jobs["500/1"] = [fx.job(1, "build", { conclusion: "failure" })];
    w.jobs["500/2"] = [fx.job(2, "build"), fx.job(3, "test")];
    w.jobs["501/1"] = [fx.job(4, "build", { status: "in_progress", conclusion: null, completed_at: null })];
    return w;
  };
  it("stores one row per run attempt with jobs, and replays without change", async () => {
    const a = await start(world(), { dataset: "pipelines" }).go();
    expect(a.status).toBe("completed");
    expect(await n("delivery_pipeline_runs")).toBe(3);
    expect(await n("delivery_pipeline_jobs")).toBe(4);
    const attempts = await prisma.deliveryPipelineRun.findMany({ where: { externalId: "500" }, orderBy: { runAttempt: "asc" } });
    expect(attempts.map((x) => [x.runAttempt, x.conclusion])).toEqual([[1, "failure"], [2, "success"]]);
    expect(attempts[1]).toMatchObject({ workflowName: "CI", event: "push", branch: "main" });
    const b = await start(world(), { dataset: "pipelines" }).go();
    expect(await n("delivery_pipeline_runs")).toBe(3);
    expect(await n("delivery_pipeline_jobs")).toBe(4);
    expect((await run(b.id)).counters).toMatchObject({ itemsNew: 0, jobsNew: 0 });
  });
  it("a completed run does not regress when an older in-progress snapshot is replayed", async () => {
    const w = world();
    w.runs = [fx.run(501, 1)];
    w.jobs["501/1"] = [fx.job(4, "build")];
    await start(w, { dataset: "pipelines" }).go();
    const w2 = world();
    w2.runs = [fx.run(501, 1, { status: "in_progress", conclusion: null })];
    await start(w2, { dataset: "pipelines" }).go();
    expect(await prisma.deliveryPipelineRun.findFirstOrThrow({ where: { externalId: "501" } })).toMatchObject({ status: "completed", conclusion: "success" });
  });
  it("one run failing records an error and the rest continues; coverage is partial", async () => {
    const w = world();
    w.failJobsFor.add("500");
    const r = await start(w, { dataset: "pipelines" }).go();
    expect(r.status).toBe("completed");
    const v = await run(r.id);
    expect(v.counters.itemErrors).toBe(1);
    expect(v.counters.notes[0]).toMatch(/pipelines 500/);
    expect(await prisma.deliveryPipelineRun.count({ where: { externalId: "501" } })).toBe(1);
    expect(await cov("pipelines")).toMatchObject({ status: "partial" });
  });
});

describe("deployments and the deployed-commit association", () => {
  const world = () => {
    const w = emptyWorld();
    w.deployments = [
      fx.dep(3, "production", "s3", "2026-01-20T10:00:00Z"),
      fx.dep(4, "production", "s4", "2026-01-15T10:00:00Z"),
      fx.dep(2, "production", "s2", "2026-01-10T10:00:00Z"),
      fx.dep(1, "staging", "s1", "2026-01-05T10:00:00Z"),
      fx.dep(0, "production", "s0", "2025-12-20T10:00:00Z"),
    ];
    w.statuses = {
      "3": [fx.depStatus(32, "success", "2026-01-20T10:05:00Z"), fx.depStatus(31, "in_progress", "2026-01-20T10:01:00Z"), fx.depStatus(30, "queued", "2026-01-20T10:00:10Z")],
      "4": [fx.depStatus(41, "failure", "2026-01-15T10:03:00Z")],
      "2": [fx.depStatus(23, "inactive", "2026-01-20T10:05:00Z"), fx.depStatus(22, "success", "2026-01-10T10:04:00Z"), fx.depStatus(21, "pending", "2026-01-10T10:00:10Z")],
      "1": [fx.depStatus(11, "success", "2026-01-05T10:05:00Z")],
      "0": [fx.depStatus(1, "success", "2025-12-20T10:05:00Z")],
    };
    w.compare = {
      "s2...s3": [fx.restCommit("x1", "ABC-1 a"), fx.restCommit("x2", "b"), fx.restCommit("x3", "c"), fx.restCommit("s3", "merge")],
    };
    return w;
  };
  const wide = { from: new Date("2026-01-01T00:00:00Z"), to: TO };
  it("stores deployments and ordered statuses; direct_sha always; compare_range only between two consecutive successful deployments of one environment", async () => {
    const w = world();
    const { net, go } = start(w, { dataset: "deployments", ...wide });
    const r = await go();
    expect(r.status).toBe("completed");
    expect(await prisma.deliveryDeployment.count()).toBe(4); // s0 is before the window
    const d3 = await prisma.deliveryDeployment.findFirstOrThrow({ where: { externalId: "3" }, include: { statuses: { orderBy: { occurredAt: "asc" } }, commits: true } });
    expect(d3.statuses.map((s) => s.state)).toEqual(["queued", "in_progress", "success"]);
    expect(d3.createdAtSrc.toISOString()).toBe("2026-01-20T10:00:00.000Z");
    expect(d3.environmentRaw).toBe("production");
    // s2 -> s3: s4 failed so it is not a successful deployment in between; x1..x3 plus the direct sha
    expect(d3.commits.map((c) => `${c.sha.slice(0, 2)}:${c.evidence}`).sort()).toEqual(["s3:direct_sha", "x1:compare_range", "x2:compare_range", "x3:compare_range"]);
    // d2's predecessor in production (s0) is outside the window and not stored: no pair, so direct_sha only; same for staging and the failed deployment
    for (const id of ["2", "1", "4"]) {
      const d = await prisma.deliveryDeployment.findFirstOrThrow({ where: { externalId: id }, include: { commits: true } });
      expect(d.commits.map((c) => c.evidence)).toEqual(["direct_sha"]);
    }
    expect(net.count(/\/compare\//)).toBe(1);
    expect(await cov("deployments")).toMatchObject({ status: "complete" });
    expect((await run(r.id)).counters.compareRanges).toBe(1);
  });
  it("with the earlier deployment also in the window both consecutive pairs are reconstructed; a replay stores nothing new and asks nothing", async () => {
    const w = world();
    w.compare["s0...s2"] = [fx.restCommit("y1", "one"), fx.restCommit("y2", "two")];
    const wider = { from: new Date("2025-12-01T00:00:00Z"), to: TO };
    await start(w, { dataset: "deployments", ...wider }).go();
    const before = await n("delivery_deployment_commits");
    expect(before).toBe(5 + 3 + 2); // 5 direct + 3 (x1..x3) + 2 (y1,y2); s3 stays direct
    const again = start(w, { dataset: "deployments", ...wider });
    await again.go();
    expect(await n("delivery_deployment_commits")).toBe(before);
    expect(again.net.count(/\/compare\//)).toBe(0);
  });
  it("a compare that GitHub cannot resolve is an error counter, not a failure of the run", async () => {
    const w = world();
    w.compare = {};
    const r = await start(w, { dataset: "deployments", ...wide }).go();
    expect(r.status).toBe("completed");
    expect((await run(r.id)).counters.compareErrors).toBe(1);
    expect(await cov("deployments")).toMatchObject({ status: "complete" });
  });
});

describe("retry, rate limit, budget, checkpoints", () => {
  it("retries transient failures with the injected sleep and still completes", async () => {
    const w = twoPagePrs();
    const inner = network(w);
    let k = 0;
    const flaky = async (u: string, i?: RequestInit) => (k++ < 2 ? res({}, 502) : inner.fetch(u, i));
    const r = await runs.startRun({ dataset: "pull_requests", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: flaky });
    expect(r.status).toBe("completed");
    expect(slept).toEqual([250, 500]);
    expect((await run(r.id)).counters.requests).toBe(4); // 2 failed + 2 pages
  });

  it("pauses with reason rate_limited when GitHub asks to wait longer than the bound, then a resume finishes", async () => {
    const w = twoPagePrs();
    const inner = network(w);
    let limited = true;
    const f = async (u: string, i?: RequestInit) => (limited ? res({}, 403, { "x-ratelimit-remaining": "0", "retry-after": "900" }) : inner.fetch(u, i));
    const r = await runs.startRun({ dataset: "pull_requests", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: f });
    expect(r.status).toBe("paused");
    const v = await run(r.id);
    expect(v).toMatchObject({ status: "paused", pauseReason: "rate_limited" });
    expect(v.retryAfter).not.toBeNull();
    expect(v.lastError).toMatch(/Rate limited/);
    expect(slept).toEqual([]); // paused, did not sleep for 15 minutes
    expect(await cov("pull_requests")).toMatchObject({ status: "partial" });
    limited = false;
    expect((await runs.resumeRun(null, r.id, {}, { ...base(), fetch: f })).ok).toBe(true);
    expect((await run(r.id)).status).toBe("completed");
    expect(await prisma.deliveryPullRequest.count()).toBe(4);
  });

  it("pauses when the request budget is exhausted, keeps the page checkpoint, and resumes without re-reading finished pages", async () => {
    const w = twoPagePrs();
    const { net, go } = start(w, { requestBudget: 1 });
    const r = await go();
    expect(r.status).toBe("paused");
    let v = await run(r.id);
    expect(v.pauseReason).toBe("request_budget");
    expect(v.counters).toMatchObject({ pages: 1, items: 3, requests: 1 });
    const cp = (await prisma.deliverySyncRun.findUniqueOrThrow({ where: { id: r.id } })).checkpoint as { cursor: string };
    expect(cp.cursor).toBe("C1");
    expect(await cov("pull_requests")).toMatchObject({ status: "partial" });
    expect((await runs.resumeRun(null, r.id, { requestBudget: 50 }, { ...base(), fetch: net.fetch })).ok).toBe(true);
    v = await run(r.id);
    expect(v.status).toBe("completed");
    expect(net.calls.filter((c) => c.startsWith("POST")).length).toBe(2); // page 1 once, page 2 once
    expect(await prisma.deliveryPullRequest.count()).toBe(4);
    expect(await cov("pull_requests")).toMatchObject({ status: "complete" });
  });

  it("a failed page pauses the run with the error (and the error never contains the token)", async () => {
    const f = async () => { throw new Error(`socket closed while sending ${CREDS.token}`); };
    const r = await runs.startRun({ dataset: "pull_requests", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: f });
    expect(r.status).toBe("paused");
    const v = await run(r.id);
    expect(v.pauseReason).toBe("error");
    expect(v.lastError).toContain("[redacted]");
    expect(v.lastError).not.toContain(CREDS.token);
  });

  it("a fatal error (bad credentials) fails the run and the coverage, keeping an earlier covered range", async () => {
    await start(twoPagePrs()).go();
    const earlier = await cov("pull_requests");
    expect(earlier!.status).toBe("complete");
    const r = await runs.startRun({ dataset: "pull_requests", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: async () => res({ message: "Bad credentials" }, 401) });
    expect(r.status).toBe("failed");
    const c = await cov("pull_requests");
    expect(c).toMatchObject({ status: "failed" });
    expect(c!.coveredFrom?.toISOString()).toBe(FROM.toISOString());
    expect(c!.lastSuccessAt?.toISOString()).toBe(earlier!.lastSuccessAt?.toISOString());
  });

  it("a paused re-run never downgrades earlier complete coverage that spans the window", async () => {
    await start(twoPagePrs()).go();
    const r = await start(twoPagePrs(), { requestBudget: 1 }).go();
    expect(r.status).toBe("paused");
    expect(await cov("pull_requests")).toMatchObject({ status: "complete" });
  });
});

describe("pause, stop, resume, ownership", () => {
  it("pause takes effect before the next item and is resumable; stop is final", async () => {
    const w = twoPagePrs();
    const inner = network(w);
    let id = 0;
    let armed: "pause" | "stop" | null = "pause";
    const f = async (u: string, i?: RequestInit) => {
      const r = await inner.fetch(u, i);
      if (armed && id) { const k = armed; armed = null; await runs.requestStop(null, id, k); }
      return r;
    };
    // The run row id is unknown until startRun inserts it, so look it up from inside the first request.
    const orig = f;
    const wrapped = async (u: string, i?: RequestInit) => { if (!id) id = (await prisma.deliverySyncRun.findFirstOrThrow({ orderBy: { id: "desc" } })).id; return orig(u, i); };
    const r = await runs.startRun({ dataset: "pull_requests", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: wrapped });
    expect(r.status).toBe("paused");
    expect(await run(r.id)).toMatchObject({ pauseReason: "requested", counters: expect.objectContaining({ items: 0 }) });
    armed = "stop";
    expect((await runs.resumeRun(null, r.id, {}, { ...base(), fetch: wrapped })).ok).toBe(true);
    const v = await run(r.id);
    expect(v).toMatchObject({ status: "failed", pauseReason: "stopped", lastError: "Stopped by an administrator." });
    expect((await runs.resumeRun(null, r.id, {}, { ...base(), fetch: wrapped })).ok).toBe(false);
    expect((await runs.requestStop(null, r.id, "pause"))).toBe(false);
  });

  it("only paused or stale-heartbeat runs resume; a fresh running run does not", async () => {
    const mk = (hb: string) => prisma.$queryRawUnsafe<{ id: number }[]>(`insert into delivery_sync_runs (dataset, repository_id, mode, status, window_from, window_to, request_budget, checkpoint, counters, heartbeat_at) values ('pull_requests', ${repoId}, 'execute', 'running', '${FROM.toISOString()}', '${TO.toISOString()}', 100, '{"owner":"dead","phase":"walk","cursor":null}'::jsonb, '{}'::jsonb, ${hb}) returning id`);
    const [fresh] = await mk("now()");
    const net = network(twoPagePrs());
    const deps = { ...base(), fetch: net.fetch };
    expect((await runs.resumeRun(null, fresh.id, {}, deps)).ok).toBe(false);
    await prisma.$executeRawUnsafe(`update delivery_sync_runs set status = 'completed' where id = ${fresh.id}`);
    expect((await runs.resumeRun(null, fresh.id, {}, deps)).ok).toBe(false);
  });

  it("a stale-heartbeat run resumes exactly once and the dead owner cannot double-run it", async () => {
    const [row] = await prisma.$queryRawUnsafe<{ id: number }[]>(`insert into delivery_sync_runs (dataset, repository_id, mode, status, window_from, window_to, request_budget, checkpoint, counters, heartbeat_at) values ('pull_requests', ${repoId}, 'execute', 'running', '${FROM.toISOString()}', '${TO.toISOString()}', 100, '{"owner":"dead","phase":"walk","cursor":null}'::jsonb, '{}'::jsonb, now() - interval '10 minutes') returning id`);
    const net = network(twoPagePrs());
    const deps = { ...base(), fetch: net.fetch, awaitCompletion: false };
    const [a, b] = await Promise.all([runs.resumeRun(null, row.id, {}, deps), runs.resumeRun(null, row.id, {}, deps)]);
    expect([a.ok, b.ok].sort()).toEqual([false, true]);
    expect(await waitNotRunning(row.id)).toBe("completed");
    const calls = net.calls.length;
    await runs.work(row.id, "dead", { ...base(), fetch: net.fetch }); // the old, supposedly dead worker wakes up
    expect(net.calls.length).toBe(calls);
    expect(await prisma.deliveryPullRequest.count()).toBe(4);
  });

  it("enforces one running run per dataset and repository with a friendly error", async () => {
    const hang = () => new Promise<Response>(() => undefined);
    const a = await runs.startRun({ dataset: "pull_requests", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: hang, awaitCompletion: false });
    expect(a.status).toBe("running");
    await expect(runs.startRun({ dataset: "pull_requests", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: hang })).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/already running/) });
    // another dataset on the same repository is a different scope
    const w = emptyWorld();
    const other = await runs.startRun({ dataset: "commits", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: network(w).fetch });
    expect(other.status).toBe("completed");
    await prisma.$executeRawUnsafe(`update delivery_sync_runs set status = 'failed', checkpoint = checkpoint || '{"owner":"gone"}'::jsonb where id = ${a.id}`);
  });
});

describe("dry run, limits and the switch", () => {
  it("a dry run costs at most one request and stores only the run row", async () => {
    const { net, go } = start(twoPagePrs(), { mode: "dry_run" });
    const r = await go();
    expect(r.status).toBe("dry_run_done");
    expect(net.calls).toHaveLength(1);
    expect(r.counters.plan).toMatchObject({ estimatedItems: 42, requests: 1 });
    for (const t of ["delivery_pull_requests", "delivery_pr_events", "delivery_commits", "delivery_pipeline_runs", "delivery_deployments", "delivery_source_coverage"]) expect(await n(t)).toBe(0);
    expect(await n("delivery_sync_runs")).toBe(1);
  });
  it("validates the window and clamps the budget", async () => {
    const net = network(emptyWorld());
    const bad = { dataset: "pull_requests", repositoryId: repoId, from: FROM, to: new Date("2027-03-01T00:00:00Z"), mode: "execute", userId: null };
    await expect(runs.startRun(bad, { ...base(), fetch: net.fetch })).rejects.toMatchObject({ status: 422 });
    await expect(runs.startRun({ ...bad, to: TO, dataset: "nope" }, { ...base(), fetch: net.fetch })).rejects.toMatchObject({ status: 422 });
    await expect(runs.startRun({ ...bad, to: TO, repositoryId: 987654321 }, { ...base(), fetch: net.fetch })).rejects.toMatchObject({ status: 404 });
    const a = await runs.startRun({ ...bad, to: TO }, { ...base(), fetch: net.fetch });
    const b = await runs.startRun({ ...bad, to: TO, requestBudget: 99999 }, { ...base(), fetch: net.fetch });
    const rows = await prisma.deliverySyncRun.findMany({ where: { id: { in: [a.id, b.id] } }, orderBy: { id: "asc" } });
    expect(rows.map((r) => r.requestBudget)).toEqual([200, 5000]);
    expect(runs.DEFAULT_REQUEST_BUDGET).toBe(200);
    expect(runs.MAX_REQUEST_BUDGET).toBe(5000);
  });
  it("refuses to start or resume while the ingestion switch is off, and fetches nothing", async () => {
    await setSetting("delivery.ingestion_enabled", false);
    const { net, go } = start(twoPagePrs());
    await expect(go()).rejects.toMatchObject({ status: 404 });
    await expect(runs.resumeRun(null, 1, {}, { ...base(), fetch: net.fetch })).rejects.toMatchObject({ status: 404 });
    expect(net.calls).toHaveLength(0);
    expect(await n("delivery_sync_runs")).toBe(0);
    expect(await n("audit_logs where category = 'delivery'")).toBe(0);
  });
});

describe("contract-only providers", () => {
  it("a GitLab repository, and incidents on a GitHub repository, are recorded as unavailable and fetch nothing", async () => {
    const w = emptyWorld();
    const net = network(w);
    const a = await runs.startRun({ dataset: "pull_requests", repositoryId: gitlabId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: net.fetch });
    expect(a.unavailable).toMatch(/contract-only/);
    expect(await cov("pull_requests", gitlabId)).toMatchObject({ status: "unavailable", itemCount: 0, coveredFrom: null });
    expect((await cov("pull_requests", gitlabId))!.note).toMatch(/contract-only/);
    const b = await runs.startRun({ dataset: "incidents", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: net.fetch });
    expect(b.unavailable).toMatch(/No incident source/);
    expect(await cov("incidents")).toMatchObject({ status: "unavailable" });
    expect(net.calls).toHaveLength(0);
    expect(await n("delivery_incidents")).toBe(0);
    const v = await run(a.id);
    expect(v.status).toBe("failed");
    expect(v.lastError).toMatch(/^Unavailable:/);
    // a dry run reports the same but writes no coverage
    await prisma.deliverySourceCoverage.deleteMany();
    const d = await runs.startRun({ dataset: "deployments", repositoryId: gitlabId, from: FROM, to: TO, mode: "dry_run", userId: null }, { ...base(), fetch: net.fetch });
    expect(d.status).toBe("dry_run_done");
    expect(await n("delivery_source_coverage")).toBe(0);
  });
});

describe("audit", () => {
  it("writes started and finished rows with the scope and never a token", async () => {
    await start(twoPagePrs()).go();
    await runs.startRun({ dataset: "pull_requests", repositoryId: gitlabId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: network(emptyWorld()).fetch });
    await runs.startRun({ dataset: "pull_requests", repositoryId: repoId, from: FROM, to: TO, mode: "execute", userId: null }, { ...base(), fetch: async () => { throw new Error(`boom ${CREDS.token}`); } });
    const rows = await prisma.auditLog.findMany({ where: { category: "delivery" }, orderBy: { id: "asc" } });
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["delivery.ingest.started", "delivery.ingest.finished"]));
    expect(rows.every((r) => r.resourceType === "delivery_sync_run")).toBe(true);
    const started = JSON.parse(rows.find((r) => r.action === "delivery.ingest.started")!.details!);
    expect(started).toMatchObject({ dataset: "pull_requests", repositoryId: repoId, repository: "p5ing/web", mode: "execute", requestBudget: 200 });
    expect(JSON.stringify(rows)).not.toContain(CREDS.token);
    expect(JSON.stringify(rows)).not.toMatch(/ghp_|Bearer|token/i);
    expect(JSON.stringify(await prisma.deliverySyncRun.findMany())).not.toContain(CREDS.token);
  });
});
