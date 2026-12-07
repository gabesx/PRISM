import { isBotActor } from "@/lib/scm/firstReviewAt";
import type {
  AdapterRepo, CommitAdapter, DeploymentAdapter, DeploymentState, NormalizedCommit, NormalizedDeployment, NormalizedJob, NormalizedPipelineRun,
  NormalizedPrEvent, NormalizedPullRequest, PageResult, PipelineAdapter, Plan, ProviderCapabilities, PullRequestAdapter,
} from "./contracts";
import type { GithubClient } from "./githubClient";

// The LIVE adapter: GitHub (GraphQL for pull requests, REST for commits, Actions runs/jobs and Deployments). Pure parsing is exported and
// unit-tested against fixture JSON; the adapters only add the paging around it. Nothing here touches the database.
//
// Caps (so nothing is unbounded, and anything cut off is REPORTED in `incomplete`, never silently dropped):
//   PR page 25 PRs; timelineItems first 100 per PR; commits first 50 per PR; 100 PR pages; REST pages of 100, at most 50 pages for commits and
//   deployments, 10 for Actions runs (GitHub returns at most 1000 results per filtered query); jobs and statuses at most 3 pages each;
//   compare at most 250 commits.

export const PR_PAGE_SIZE = 25;
export const TIMELINE_CAP = 100;
export const PR_COMMITS_CAP = 50;
export const MAX_PR_PAGES = 100;
export const REST_PAGE = 100;
export const MAX_COMMIT_PAGES = 50;
export const MAX_DEPLOYMENT_PAGES = 50;
export const MAX_RUN_PAGES = 10;
export const MAX_SUB_PAGES = 3;
export const COMPARE_COMMIT_CAP = 250;

export const GITHUB_CAPABILITIES: ProviderCapabilities = {
  provider: "github",
  live: true,
  summary: "LIVE. GitHub pull requests, commits, Actions workflow runs and the GitHub Deployments API. Nothing else.",
  datasets: {
    pull_requests: {
      supplies: ["PR state, draft flag, base/head branch, head and merge commit sha, size", "created/merged/closed/updated times", "lifecycle events: ready_for_review, review_requested, review_submitted (with state), commented, merged, closed, reopened", "first 50 PR commits"],
      cannotSupply: ["inline review comments", "PR commits beyond the first 50 (reported as incomplete)", "timeline items beyond the first 100 (reported as incomplete)", "events that GitHub does not expose on the timeline"],
    },
    commits: { supplies: ["commits with sha, author/commit time, author login, subject, listed from the default branch"], cannotSupply: ["commits on non-default branches", "more than 5000 commits per run (reported as incomplete)"] },
    pipelines: {
      supplies: ["GitHub Actions workflow runs, every run attempt, and the jobs of each attempt", "created/started times, status, conclusion, event, branch, head sha"],
      cannotSupply: ["a true completed_at (GitHub exposes updated_at; it is used for completed runs)", "other CI systems (Jenkins, GitLab CI, ...)", "more than 1000 runs per window (GitHub's limit; reported as incomplete)"],
    },
    deployments: {
      supplies: ["GitHub Deployments API records (environment, sha, ref, created_at) and each deployment's status sequence", "the deployed sha (direct_sha) and, between two consecutive successful deployments of the same environment, the compare range (reconstructed)"],
      cannotSupply: ["deployments made by tools that do not report to the GitHub Deployments API", "service names", "rollback relations (never guessed)", "whether an environment is production (decided later from settings)"],
    },
    incidents: { supplies: [], cannotSupply: ["GitHub has no incident data; incidents are never inferred from CI or deployment failures"] },
  },
};

// ---------------------------------------------------------------------------------------------------------------- pull requests

const ACTOR = "{ login __typename }";
export const PR_QUERY = `
query DeliveryPrs($owner:String!, $name:String!, $cursor:String, $first:Int!) {
  repository(owner:$owner, name:$name) {
    pullRequests(first:$first, after:$cursor, orderBy:{field:UPDATED_AT, direction:DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        databaseId number title state isDraft baseRefName headRefName headRefOid
        mergeCommit { oid }
        additions deletions changedFiles
        createdAt mergedAt closedAt updatedAt
        author ${ACTOR}
        timelineItems(first:${TIMELINE_CAP}, itemTypes:[READY_FOR_REVIEW_EVENT, REVIEW_REQUESTED_EVENT, PULL_REQUEST_REVIEW, ISSUE_COMMENT, MERGED_EVENT, CLOSED_EVENT, REOPENED_EVENT]) {
          pageInfo { hasNextPage }
          nodes {
            __typename
            ... on ReadyForReviewEvent { id createdAt actor ${ACTOR} }
            ... on ReviewRequestedEvent { id createdAt actor ${ACTOR} }
            ... on PullRequestReview { id state submittedAt author ${ACTOR} }
            ... on IssueComment { id createdAt author ${ACTOR} }
            ... on MergedEvent { id createdAt actor ${ACTOR} }
            ... on ClosedEvent { id createdAt actor ${ACTOR} }
            ... on ReopenedEvent { id createdAt actor ${ACTOR} }
          }
        }
        commits(first:${PR_COMMITS_CAP}) {
          pageInfo { hasNextPage }
          nodes { commit { oid committedDate authoredDate messageHeadline author { user { login } } } }
        }
      }
    }
  }
}`;
const PR_COUNT_QUERY = `query DeliveryPrCount($owner:String!, $name:String!) { repository(owner:$owner, name:$name) { pullRequests { totalCount } } }`;

type Actor = { login?: string | null; __typename?: string | null } | null | undefined;
export type GqlTimelineNode = { __typename?: string; id?: string; createdAt?: string; submittedAt?: string | null; state?: string; actor?: Actor; author?: Actor };
export type GqlPrNode = {
  databaseId?: number | null; number?: number; title?: string | null; state?: string; isDraft?: boolean | null; baseRefName?: string | null; headRefName?: string | null; headRefOid?: string | null;
  mergeCommit?: { oid?: string | null } | null; additions?: number | null; deletions?: number | null; changedFiles?: number | null;
  createdAt?: string; mergedAt?: string | null; closedAt?: string | null; updatedAt?: string; author?: Actor;
  timelineItems?: { pageInfo?: { hasNextPage?: boolean }; nodes?: Array<GqlTimelineNode | null> };
  commits?: { pageInfo?: { hasNextPage?: boolean }; nodes?: Array<{ commit?: { oid?: string; committedDate?: string; authoredDate?: string | null; messageHeadline?: string | null; author?: { user?: { login?: string | null } | null } | null } } | null> };
};

const date = (v: unknown): Date | null => {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const reqDate = (v: unknown, what: string): Date => {
  const d = date(v);
  if (!d) throw new Error(`missing or invalid ${what}`);
  return d;
};
const actorOf = (a: Actor) => ({ actorHandle: a?.login ?? null, actorIsBot: !!a && isBotActor({ login: a.login, type: a.__typename }) });
const REVIEW_STATES: Record<string, NormalizedPrEvent["reviewState"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", COMMENTED: "commented", DISMISSED: "dismissed" };

/**
 * One GraphQL PR node -> normalized PR with its lifecycle events.
 *  - `opened` (id "opened") is always the PR's createdAt; `merged` has the fixed id "merged".
 *  - ready_for_review / review_requested / commented / closed / reopened use GitHub's node id, so a PR closed twice keeps both `closed` events.
 *  - A PENDING review (no submittedAt) is not an event.
 *  - If GitHub says the PR was merged/closed but the matching timeline event is not in the (possibly truncated) first 100 items, the event is
 *    rebuilt from the PR's own fields and the PR is marked evidence=reconstructed. A `closed` event is rebuilt ONLY when the timeline was not
 *    truncated (otherwise the real event might just be cut off and a rebuilt one would later duplicate it).
 *  - Nested connections that report hasNextPage are listed in `truncated`; what was read is kept.
 */
export function parsePullRequestNode(n: GqlPrNode): NormalizedPullRequest {
  if (typeof n.number !== "number") throw new Error("missing PR number");
  const createdAt = reqDate(n.createdAt, "createdAt"), sourceUpdatedAt = reqDate(n.updatedAt, "updatedAt");
  const mergedAt = date(n.mergedAt), closedAt = date(n.closedAt);
  const state: NormalizedPullRequest["state"] = mergedAt || n.state === "MERGED" ? "merged" : n.state === "CLOSED" ? "closed" : "open";
  const truncated: string[] = [];
  const events: NormalizedPrEvent[] = [{ kind: "opened", externalId: "opened", ...actorOf(n.author), reviewState: null, occurredAt: createdAt }];
  let evidence: "observed" | "reconstructed" = "observed";
  const nodes = (n.timelineItems?.nodes ?? []).filter((x): x is GqlTimelineNode => !!x);
  const timelineTruncated = n.timelineItems?.pageInfo?.hasNextPage === true;
  if (timelineTruncated) truncated.push(`timeline of #${n.number} has more than ${TIMELINE_CAP} items`);
  let sawMerged = false, sawClosed = false;
  for (const t of nodes) {
    if (!t.id) continue;
    const at = date(t.createdAt);
    switch (t.__typename) {
      case "ReadyForReviewEvent": if (at) events.push({ kind: "ready_for_review", externalId: t.id, ...actorOf(t.actor), reviewState: null, occurredAt: at }); break;
      case "ReviewRequestedEvent": if (at) events.push({ kind: "review_requested", externalId: t.id, ...actorOf(t.actor), reviewState: null, occurredAt: at }); break;
      case "PullRequestReview": {
        const sub = date(t.submittedAt), rs = REVIEW_STATES[String(t.state)];
        if (sub && rs) events.push({ kind: "review_submitted", externalId: t.id, ...actorOf(t.author), reviewState: rs, occurredAt: sub });
        break;
      }
      case "IssueComment": if (at) events.push({ kind: "commented", externalId: t.id, ...actorOf(t.author), reviewState: null, occurredAt: at }); break;
      case "MergedEvent": if (at) { sawMerged = true; events.push({ kind: "merged", externalId: "merged", ...actorOf(t.actor), reviewState: null, occurredAt: at }); } break;
      case "ClosedEvent": if (at) { sawClosed = true; events.push({ kind: "closed", externalId: t.id, ...actorOf(t.actor), reviewState: null, occurredAt: at }); } break;
      case "ReopenedEvent": if (at) events.push({ kind: "reopened", externalId: t.id, ...actorOf(t.actor), reviewState: null, occurredAt: at }); break;
    }
  }
  if (state === "merged" && mergedAt && !sawMerged) {
    events.push({ kind: "merged", externalId: "merged", actorHandle: null, actorIsBot: false, reviewState: null, occurredAt: mergedAt });
    evidence = "reconstructed";
  }
  if (state === "closed" && closedAt && !sawClosed && !timelineTruncated) {
    events.push({ kind: "closed", externalId: `rebuilt:${closedAt.toISOString()}`, actorHandle: null, actorIsBot: false, reviewState: null, occurredAt: closedAt });
    evidence = "reconstructed";
  }
  const mergeCommitSha = n.mergeCommit?.oid ?? null;
  const commits: NormalizedCommit[] = [];
  for (const c of n.commits?.nodes ?? []) {
    const cm = c?.commit;
    const committedAt = date(cm?.committedDate);
    if (!cm?.oid || !committedAt || cm.oid === mergeCommitSha) continue; // a PR's own commits never include the commit that merged it
    commits.push({ sha: cm.oid, authoredAt: date(cm.authoredDate), committedAt, authorHandle: cm.author?.user?.login ?? null, subject: cm.messageHeadline ?? null });
  }
  if (n.commits?.pageInfo?.hasNextPage === true) truncated.push(`commits of #${n.number} beyond the first ${PR_COMMITS_CAP}`);
  return {
    number: n.number, externalId: n.databaseId != null ? String(n.databaseId) : `#${n.number}`, title: n.title ?? null, authorHandle: n.author?.login ?? null, state,
    isDraft: n.isDraft ?? null, baseBranch: n.baseRefName ?? null, headBranch: n.headRefName ?? null, headSha: n.headRefOid ?? null, mergeCommitSha,
    additions: n.additions ?? null, deletions: n.deletions ?? null, changedFiles: n.changedFiles ?? null, createdAt, mergedAt, closedAt, sourceUpdatedAt, evidence,
    events, commits, truncated,
  };
}

const splitRepo = (r: AdapterRepo) => {
  const i = r.fullName.indexOf("/");
  return { owner: r.fullName.slice(0, i), name: r.fullName.slice(i + 1) };
};

/**
 * PRs are listed newest-updated first. A PR is in the window when it was created before window.to and updated at or after window.from, i.e.
 * its activity can intersect the window. The walk ends after the first page that contains a PR updated before window.from.
 */
export const githubPullRequests: PullRequestAdapter<GithubClient> = {
  provider: "github", dataset: "pull_requests", live: true, capabilities: GITHUB_CAPABILITIES,
  async plan(client, repo): Promise<Plan> {
    const { owner, name } = splitRepo(repo);
    const d = await client.graphql<{ repository?: { pullRequests?: { totalCount?: number } } }>(PR_COUNT_QUERY, { owner, name });
    const n = d.repository?.pullRequests?.totalCount ?? null;
    return { estimatedItems: n, estimatedRequests: n === null ? null : Math.max(1, Math.ceil(n / PR_PAGE_SIZE)), note: "Upper bound: counts every PR in the repository, not only the window; the walk stops at the first page older than the window.", requests: 1 };
  },
  async fetchPage(client, repo, window, cursor): Promise<PageResult<NormalizedPullRequest>> {
    const { owner, name } = splitRepo(repo);
    const d = await client.graphql<{ repository?: { pullRequests?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: Array<GqlPrNode | null> } } | null }>(PR_QUERY, { owner, name, cursor, first: PR_PAGE_SIZE });
    const conn = d.repository?.pullRequests;
    if (!conn) throw new Error("repository not found in GraphQL response");
    const items: NormalizedPullRequest[] = [];
    const incomplete: string[] = [];
    let oldest: Date | null = null;
    for (const node of conn.nodes ?? []) {
      if (!node) continue;
      const upd = date(node.updatedAt);
      if (upd && (!oldest || upd < oldest)) oldest = upd;
      try {
        const pr = parsePullRequestNode(node);
        if (pr.sourceUpdatedAt < window.from || pr.createdAt >= window.to) continue;
        items.push(pr);
        incomplete.push(...pr.truncated);
      } catch (e) {
        incomplete.push(`PR #${node.number ?? "?"} skipped: ${(e as Error).message}`);
      }
    }
    const reachedOld = oldest !== null && oldest < window.from;
    return { items, oldestAt: oldest, incomplete, nextCursor: conn.pageInfo?.hasNextPage && !reachedOld ? (conn.pageInfo.endCursor ?? null) : null };
  },
};

// ---------------------------------------------------------------------------------------------------------------- REST helpers

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const lastPage = (h: Headers): number | null => {
  const m = /[?&]page=(\d+)[^>]*>;\s*rel="last"/.exec(h.get("link") ?? "");
  return m ? Number(m[1]) : null;
};
const pageNo = (cursor: string | null) => {
  const n = Number(cursor ?? "1");
  return Number.isInteger(n) && n >= 1 ? n : 1;
};
const firstLine = (m: unknown) => (typeof m === "string" ? m.split("\n")[0].slice(0, 300) : null);

type RestCommit = { sha?: string; commit?: { author?: { date?: string } | null; committer?: { date?: string } | null; message?: string }; author?: { login?: string } | null };
export function parseRestCommit(c: RestCommit): NormalizedCommit | null {
  const committedAt = date(c.commit?.committer?.date) ?? date(c.commit?.author?.date);
  if (!c.sha || !committedAt) return null;
  return { sha: c.sha, authoredAt: date(c.commit?.author?.date), committedAt, authorHandle: c.author?.login ?? null, subject: firstLine(c.commit?.message) };
}

export const githubCommits: CommitAdapter<GithubClient> = {
  provider: "github", dataset: "commits", live: true, capabilities: GITHUB_CAPABILITIES,
  async plan(client, repo, w): Promise<Plan> {
    const { json, headers } = await client.rest<unknown[]>(`/repos/${repo.fullName}/commits?per_page=1&since=${iso(w.from)}&until=${iso(w.to)}`);
    const n = lastPage(headers) ?? json.length;
    return { estimatedItems: n, estimatedRequests: Math.max(1, Math.ceil(n / REST_PAGE)), note: "Commits on the default branch in the window.", requests: 1 };
  },
  async fetchPage(client, repo, w, cursor): Promise<PageResult<NormalizedCommit>> {
    const p = pageNo(cursor);
    const { json } = await client.rest<RestCommit[]>(`/repos/${repo.fullName}/commits?per_page=${REST_PAGE}&page=${p}&since=${iso(w.from)}&until=${iso(new Date(w.to.getTime() - 1000))}`);
    const items = json.map(parseRestCommit).filter((c): c is NormalizedCommit => !!c);
    const incomplete: string[] = [];
    const more = json.length === REST_PAGE;
    if (more && p >= MAX_COMMIT_PAGES) incomplete.push(`commit list capped at ${MAX_COMMIT_PAGES * REST_PAGE}`);
    return { items, oldestAt: items.reduce<Date | null>((a, c) => (!a || c.committedAt < a ? c.committedAt : a), null), incomplete, nextCursor: more && p < MAX_COMMIT_PAGES ? String(p + 1) : null };
  },
};

// ---------------------------------------------------------------------------------------------------------------- Actions runs

type RestRun = { id?: number; name?: string | null; display_title?: string | null; event?: string | null; head_branch?: string | null; head_sha?: string | null; status?: string | null; conclusion?: string | null; run_attempt?: number; created_at?: string; run_started_at?: string | null; updated_at?: string | null };
type RestJob = { id?: number; name?: string; status?: string | null; conclusion?: string | null; created_at?: string | null; started_at?: string | null; completed_at?: string | null };

const runStatus = (s: unknown): NormalizedPipelineRun["status"] => (s === "completed" ? "completed" : s === "in_progress" ? "in_progress" : "queued");

/**
 * Workflow run -> one pipeline-run row for one ATTEMPT. GitHub has no completed_at on runs: for a completed run updated_at is used. If that
 * would precede started_at (clock skew) completedAt is dropped rather than stored impossible.
 */
export function parseRun(r: RestRun, attempt = r.run_attempt ?? 1): NormalizedPipelineRun {
  if (r.id == null) throw new Error("run without id");
  const status = runStatus(r.status);
  const startedAt = date(r.run_started_at);
  let completedAt = status === "completed" ? date(r.updated_at) : null;
  if (completedAt && startedAt && completedAt < startedAt) completedAt = null;
  return {
    externalId: String(r.id), runAttempt: Math.max(1, attempt), workflowName: r.name ?? null, event: r.event ?? null, branch: r.head_branch ?? null, headSha: r.head_sha ?? null,
    status, conclusion: status === "completed" && r.conclusion ? String(r.conclusion).slice(0, 24) : null, createdAt: reqDate(r.created_at, "created_at"), startedAt, completedAt, jobs: [],
  };
}
export function parseJob(j: RestJob): NormalizedJob | null {
  if (j.id == null || !j.name) return null;
  const status = runStatus(j.status);
  const startedAt = date(j.started_at);
  let completedAt = date(j.completed_at);
  if (completedAt && startedAt && completedAt < startedAt) completedAt = null;
  return { externalId: String(j.id), name: j.name.slice(0, 200), status, conclusion: j.conclusion ? String(j.conclusion).slice(0, 24) : null, createdAt: date(j.created_at), startedAt, completedAt };
}

export const githubPipelines: PipelineAdapter<GithubClient> = {
  provider: "github", dataset: "pipelines", live: true, capabilities: GITHUB_CAPABILITIES,
  async plan(client, repo, w): Promise<Plan> {
    const { json } = await client.rest<{ total_count?: number }>(`/repos/${repo.fullName}/actions/runs?per_page=1&created=${iso(w.from)}..${iso(new Date(w.to.getTime() - 1000))}`);
    const n = json.total_count ?? null;
    return { estimatedItems: n, estimatedRequests: n === null ? null : Math.ceil(n / REST_PAGE) + n, note: "Lower bound: one jobs request per run for its latest attempt, plus one run and one jobs request per earlier attempt.", requests: 1 };
  },
  async fetchPage(client, repo, w, cursor): Promise<PageResult<NormalizedPipelineRun>> {
    const p = pageNo(cursor);
    const { json } = await client.rest<{ total_count?: number; workflow_runs?: RestRun[] }>(`/repos/${repo.fullName}/actions/runs?per_page=${REST_PAGE}&page=${p}&created=${iso(w.from)}..${iso(new Date(w.to.getTime() - 1000))}`);
    const incomplete: string[] = [];
    const items: NormalizedPipelineRun[] = [];
    for (const r of json.workflow_runs ?? []) {
      try { items.push(parseRun(r)); } catch (e) { incomplete.push(`run ${r.id ?? "?"} skipped: ${(e as Error).message}`); }
    }
    const total = json.total_count ?? 0;
    if (total > MAX_RUN_PAGES * REST_PAGE) incomplete.push(`${total} runs in the window; GitHub returns at most ${MAX_RUN_PAGES * REST_PAGE} per query, narrow the window`);
    const more = (json.workflow_runs ?? []).length === REST_PAGE && p * REST_PAGE < total && p < MAX_RUN_PAGES;
    return { items, oldestAt: items.reduce<Date | null>((a, r) => (!a || r.createdAt < a ? r.createdAt : a), null), incomplete, nextCursor: more ? String(p + 1) : null };
  },
  /** A run -> one row per attempt, each with its jobs. The listing only returns the latest attempt, so earlier ones are read from /attempts/{n}. */
  async expand(client, repo, run) {
    const incomplete: string[] = [];
    const out: NormalizedPipelineRun[] = [];
    for (let n = 1; n <= run.runAttempt; n++) {
      const attempt = n === run.runAttempt ? { ...run } : parseRun((await client.rest<RestRun>(`/repos/${repo.fullName}/actions/runs/${run.externalId}/attempts/${n}`)).json, n);
      const jobs: NormalizedJob[] = [];
      for (let p = 1; p <= MAX_SUB_PAGES; p++) {
        const { json } = await client.rest<{ total_count?: number; jobs?: RestJob[] }>(`/repos/${repo.fullName}/actions/runs/${run.externalId}/attempts/${n}/jobs?per_page=${REST_PAGE}&page=${p}`);
        for (const j of json.jobs ?? []) { const pj = parseJob(j); if (pj) jobs.push(pj); }
        if ((json.jobs ?? []).length < REST_PAGE || jobs.length >= (json.total_count ?? 0)) break;
        if (p === MAX_SUB_PAGES) incomplete.push(`jobs of run ${run.externalId} attempt ${n} capped at ${MAX_SUB_PAGES * REST_PAGE}`);
      }
      out.push({ ...attempt, jobs });
    }
    return { items: out, incomplete };
  },
};

// ---------------------------------------------------------------------------------------------------------------- deployments

type RestDeployment = { id?: number; environment?: string | null; sha?: string; ref?: string | null; created_at?: string };
type RestStatus = { id?: number; state?: string; created_at?: string };
const DEPLOY_STATES = new Set<string>(["queued", "pending", "in_progress", "success", "failure", "error", "inactive"]);

export function parseDeployment(d: RestDeployment): NormalizedDeployment {
  if (d.id == null || !d.sha || !d.environment) throw new Error("deployment without id, sha or environment");
  return { provider: "github", externalId: String(d.id), environmentRaw: d.environment.slice(0, 120), sha: d.sha, ref: d.ref ? d.ref.slice(0, 200) : null, createdAt: reqDate(d.created_at, "created_at"), statuses: [] };
}

export const githubDeployments: DeploymentAdapter<GithubClient> = {
  provider: "github", dataset: "deployments", live: true, capabilities: GITHUB_CAPABILITIES,
  async plan(client, repo): Promise<Plan> {
    const { json, headers } = await client.rest<unknown[]>(`/repos/${repo.fullName}/deployments?per_page=1`);
    const n = lastPage(headers) ?? json.length;
    return { estimatedItems: n, estimatedRequests: Math.ceil(n / REST_PAGE) + n, note: "Upper bound: all deployments of the repository (the API cannot filter by date); one statuses request per deployment in the window, plus one compare request per consecutive successful pair.", requests: 1 };
  },
  async fetchPage(client, repo, w, cursor): Promise<PageResult<NormalizedDeployment>> {
    const p = pageNo(cursor);
    const { json } = await client.rest<RestDeployment[]>(`/repos/${repo.fullName}/deployments?per_page=${REST_PAGE}&page=${p}`);
    const incomplete: string[] = [];
    const all: NormalizedDeployment[] = [];
    for (const d of json) {
      try { all.push(parseDeployment(d)); } catch (e) { incomplete.push(`deployment ${d.id ?? "?"} skipped: ${(e as Error).message}`); }
    }
    const oldest = all.reduce<Date | null>((a, d) => (!a || d.createdAt < a ? d.createdAt : a), null);
    const items = all.filter((d) => d.createdAt >= w.from && d.createdAt < w.to);
    const more = json.length === REST_PAGE && !(oldest && oldest < w.from);
    if (more && p >= MAX_DEPLOYMENT_PAGES) incomplete.push(`deployment list capped at ${MAX_DEPLOYMENT_PAGES * REST_PAGE}`);
    return { items, oldestAt: oldest, incomplete, nextCursor: more && p < MAX_DEPLOYMENT_PAGES ? String(p + 1) : null };
  },
  /** Reads the deployment's status sequence (state + the status's own created_at). */
  async expand(client, repo, dep) {
    const incomplete: string[] = [];
    const statuses: NormalizedDeployment["statuses"] = [];
    for (let p = 1; p <= MAX_SUB_PAGES; p++) {
      const { json } = await client.rest<RestStatus[]>(`/repos/${repo.fullName}/deployments/${dep.externalId}/statuses?per_page=${REST_PAGE}&page=${p}`);
      for (const s of json) {
        const at = date(s.created_at);
        if (s.id == null || !at || !s.state || !DEPLOY_STATES.has(s.state)) { incomplete.push(`status ${s.id ?? "?"} of deployment ${dep.externalId} skipped (state ${s.state ?? "?"})`); continue; }
        statuses.push({ externalId: String(s.id), state: s.state as DeploymentState, occurredAt: at });
      }
      if (json.length < REST_PAGE) break;
      if (p === MAX_SUB_PAGES) incomplete.push(`statuses of deployment ${dep.externalId} capped at ${MAX_SUB_PAGES * REST_PAGE}`);
    }
    return { items: [{ ...dep, statuses }], incomplete };
  },
  async compare(client, repo, base, head) {
    const commits: NormalizedCommit[] = [];
    let total = 0;
    for (let p = 1; p <= MAX_SUB_PAGES && commits.length < COMPARE_COMMIT_CAP; p++) {
      const { json } = await client.rest<{ total_commits?: number; commits?: RestCommit[] }>(`/repos/${repo.fullName}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}?per_page=${REST_PAGE}&page=${p}`);
      total = json.total_commits ?? total;
      for (const c of json.commits ?? []) { const pc = parseRestCommit(c); if (pc) commits.push(pc); }
      if ((json.commits ?? []).length < REST_PAGE) break;
    }
    const capped = commits.slice(0, COMPARE_COMMIT_CAP);
    return { commits: capped, truncated: total > capped.length };
  },
};
