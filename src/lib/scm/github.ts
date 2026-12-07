import { getSetting } from "@/lib/settings";
import { isBotActor, resolveReview } from "./firstReviewAt";
import type { NormalizedScmEvent, ProviderCollectionFlags } from "./types";

const REQUEST_TIMEOUT_MS = 60_000;

// Retry/backoff for transient failures — previously a single 429/403
// rate-limit or momentary 5xx silently truncated the repo/PR crawl (the
// caller just incremented a `failed` counter and moved on). Real
// permission/auth 403s (no rate-limit signal on the response) are not
// retried — retrying those would just waste attempts on a non-transient
// problem.
const MAX_FETCH_RETRIES = 4;
const RETRY_BASE_DELAY_MS = 500;
const RETRY_MAX_DELAY_MS = 8_000;

function isRetryableGithubResponse(res: Response): boolean {
  if (res.status === 429 || (res.status >= 500 && res.status <= 599)) return true;
  if (res.status === 403) {
    // Secondary rate limit / abuse detection sets Retry-After; primary
    // rate-limit exhaustion reports zero remaining either way.
    return Boolean(res.headers.get("retry-after")) || res.headers.get("x-ratelimit-remaining") === "0";
  }
  return false;
}

function githubRetryDelayMs(res: Response, attempt: number): number {
  const retryAfter = res.headers.get("retry-after");
  const retryAfterSeconds = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(retryAfterSeconds)) return Math.max(0, retryAfterSeconds * 1000);
  const reset = res.headers.get("x-ratelimit-reset");
  const resetMs = reset ? Number(reset) * 1000 : NaN;
  if (Number.isFinite(resetMs)) return Math.max(0, resetMs - Date.now());
  return backoffDelayMs(attempt);
}

function backoffDelayMs(attempt: number): number {
  const cap = Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** attempt);
  return cap / 2 + Math.random() * (cap / 2); // full jitter over the lower half
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Runs one HTTP call with retry/backoff on rate limits and transient 5xx. */
async function fetchWithRetry(run: () => Promise<Response>, label: string): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await run();
      if (attempt >= MAX_FETCH_RETRIES || !isRetryableGithubResponse(res)) return res;
      const delay = githubRetryDelayMs(res, attempt);
      console.warn(`[github] ${res.status} on ${label} — retrying in ${Math.round(delay)}ms (attempt ${attempt + 1})`);
      await sleep(delay);
    } catch (error) {
      if (attempt >= MAX_FETCH_RETRIES) throw error;
      const delay = backoffDelayMs(attempt);
      console.warn(`[github] request error on ${label} — retrying in ${Math.round(delay)}ms (attempt ${attempt + 1}):`, error);
      await sleep(delay);
    }
  }
}

export type GithubCreds = {
  apiUrl: string;
  org: string;
  token: string;
};

type GithubTokenSet = {
  patToken: string;
  oauthToken: string;
  authMode: string;
};

type GithubRepo = {
  id: number;
  full_name: string;
  html_url?: string;
  default_branch?: string;
  archived?: boolean;
  pushed_at?: string | null;
};

function trimSlash(v: string): string {
  return v.trim().replace(/\/+$/, "");
}

function uniqueNonEmpty(values: string[]): string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))];
}

function tokenOrder(mode: string, tokens: { oauthToken: string; patToken: string }): string[] {
  return mode === "oauth"
    ? uniqueNonEmpty([tokens.oauthToken, tokens.patToken])
    : uniqueNonEmpty([tokens.patToken, tokens.oauthToken]);
}

const REST_PAGE_SIZE = 100;
// Same rationale as the GraphQL PR loop's own page cap: bound the cost while
// still covering realistically-active repos, instead of silently truncating
// at page 1 like the commits/issues/comments REST calls used to (a repo with
// >100 in-window items dropped everything past the first page).
const MAX_REST_PAGES = 5;

/** Paginate a GitHub REST list endpoint, stopping once a page comes back
 * under REST_PAGE_SIZE (the last page) or MAX_REST_PAGES is hit. A failed
 * request just stops the walk — same as the old single-page code's silent
 * skip on a non-ok response. */
async function fetchAllRestPages<T>(creds: GithubCreds, basePath: string): Promise<T[]> {
  const out: T[] = [];
  const sep = basePath.includes("?") ? "&" : "?";
  for (let page = 1; page <= MAX_REST_PAGES; page++) {
    const res = await githubFetch(creds, `${basePath}${sep}page=${page}`);
    if (!res.ok) break;
    const rows = (await res.json()) as T[];
    out.push(...rows);
    if (rows.length < REST_PAGE_SIZE) break;
  }
  return out;
}

async function githubFetch(creds: GithubCreds, path: string): Promise<Response> {
  return fetchWithRetry(
    () =>
      fetch(`${creds.apiUrl}${path}`, {
        headers: {
          Authorization: `Bearer ${creds.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    path
  );
}

export type RepoBase = Pick<
  NormalizedScmEvent,
  | "provider"
  | "repositoryExternalId"
  | "repositoryFullName"
  | "repositoryWebUrl"
  | "repositoryDefaultBranch"
  | "repositoryArchived"
>;

// `changedFiles` used to ride along per PR (up to 2000 integers per sync,
// 50/page × 40 pages) with nothing downstream ever reading it — dropped.
const PR_GRAPHQL_QUERY = `
query RepoPrs($owner:String!, $name:String!, $cursor:String) {
  repository(owner:$owner, name:$name) {
    pullRequests(first:50, after:$cursor, orderBy:{field:UPDATED_AT, direction:DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        databaseId number title url state createdAt mergedAt updatedAt
        additions deletions
        author { login }
        reviews(first:50) { nodes { author { login } submittedAt } }
        comments(first:50) { nodes { author { login } createdAt } }
      }
    }
  }
}`;

// Fetch a repo's PRs (with reviews, comments, and size inline) for a window via
// GraphQL — one paginated query instead of ~3 REST calls per PR. Ordered by
// updatedAt desc, so we stop once a page is entirely older than the window.
export async function fetchRepoPullRequestsGraphql(
  creds: GithubCreds,
  owner: string,
  name: string,
  base: RepoBase,
  startMs: number,
  endMs: number
): Promise<{ events: NormalizedScmEvent[]; failed: number }> {
  const events: NormalizedScmEvent[] = [];
  let cursor: string | null = null;
  let failed = 0;

  for (let page = 0; page < 40; page++) {
    let json: {
      errors?: unknown;
      data?: { repository?: { pullRequests?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string }; nodes?: PrNode[] } } };
    };
    try {
      const res = await githubGraphqlFetch(creds, PR_GRAPHQL_QUERY, { owner, name, cursor });
      json = await res.json();
    } catch {
      failed++;
      break;
    }
    const conn = json.data?.repository?.pullRequests;
    if (json.errors || !conn) {
      failed++;
      break;
    }

    let pageOldest = Infinity;
    for (const pr of conn.nodes ?? []) {
      const updMs = new Date(pr.updatedAt).getTime();
      if (Number.isFinite(updMs)) pageOldest = Math.min(pageOldest, updMs);
      const occurred = pr.mergedAt ?? pr.updatedAt;
      const occurredMs = new Date(occurred).getTime();
      if (!Number.isFinite(occurredMs) || occurredMs < startMs || occurredMs > endMs) continue;

      const authorLogin = pr.author?.login ?? null;
      const touches = [
        ...(pr.reviews?.nodes ?? []).map((r) => ({ login: r.author?.login, at: r.submittedAt })),
        ...(pr.comments?.nodes ?? []).map((c) => ({ login: c.author?.login, at: c.createdAt })),
      ].filter((t) => t.login && !isBotActor({ login: t.login }));
      const review = resolveReview(authorLogin, touches);

      events.push({
        ...base,
        externalId: pr.databaseId != null ? String(pr.databaseId) : `${owner}/${name}#${pr.number}`,
        kind: "pr",
        state: pr.mergedAt ? "merged" : (pr.state ?? "").toLowerCase() || null,
        title: pr.title ?? `PR #${pr.number}`,
        url: pr.url ?? null,
        authorEmail: null,
        authorName: authorLogin,
        authorHandle: authorLogin,
        occurredAt: occurred,
        metadata: {
          number: pr.number,
          created_at: pr.createdAt ?? null,
          merged_at: pr.mergedAt ?? null,
          first_review_at: review.at,
          reviewers: review.reviewers,
          additions: pr.additions ?? null,
          deletions: pr.deletions ?? null,
        },
      });
    }

    if (pageOldest < startMs) break; // ordered updated-desc: rest of history is older
    if (!conn.pageInfo?.hasNextPage) break;
    cursor = conn.pageInfo.endCursor ?? null;
  }

  return { events, failed };
}

type PrNode = {
  databaseId: number | null;
  number: number;
  title?: string;
  url?: string;
  state?: string;
  createdAt?: string;
  mergedAt?: string | null;
  updatedAt: string;
  additions?: number;
  deletions?: number;
  author?: { login?: string } | null;
  reviews?: { nodes?: Array<{ author?: { login?: string } | null; submittedAt?: string }> };
  comments?: { nodes?: Array<{ author?: { login?: string } | null; createdAt?: string }> };
};

export async function githubGraphqlFetch(
  creds: GithubCreds,
  query: string,
  variables: Record<string, unknown>
): Promise<Response> {
  const endpoint = `${new URL(creds.apiUrl).origin}/graphql`;
  return fetchWithRetry(
    () =>
      fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${creds.token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      }),
    "graphql"
  );
}

function inRange(iso: string | undefined, startMs: number, endMs: number): boolean {
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) && t >= startMs && t <= endMs;
}

export async function getGithubCreds(): Promise<GithubCreds | null> {
  const enabled = await getSetting<boolean>("github.enabled");
  const apiUrl = trimSlash(String((await getSetting<string>("github.api_url")) ?? ""));
  const org = String((await getSetting<string>("github.org")) ?? "").trim();
  const authMode = String((await getSetting<string>("github.auth_mode")) ?? "pat").trim().toLowerCase();
  const oauthToken = String((await getSetting<string>("github.oauth_access_token")) ?? "").trim();
  const patToken = String((await getSetting<string>("github.api_token")) ?? "").trim();
  const ordered = tokenOrder(authMode, { oauthToken, patToken });
  if (!enabled || !apiUrl || !org || ordered.length === 0) return null;
  return { apiUrl, org, token: ordered[0] };
}


export async function getSavedGithubTokens(): Promise<GithubTokenSet> {
  const authMode = String((await getSetting<string>("github.auth_mode")) ?? "pat").trim().toLowerCase();
  const oauthToken = String((await getSetting<string>("github.oauth_access_token")) ?? "").trim();
  const patToken = String((await getSetting<string>("github.api_token")) ?? "").trim();
  return { authMode, oauthToken, patToken };
}

export function buildGithubTokenCandidates(
  mode: string,
  input: { patToken?: string; oauthToken?: string },
  saved?: { patToken: string; oauthToken: string }
): string[] {
  const inline = {
    oauthToken: String(input.oauthToken ?? "").trim(),
    patToken: String(input.patToken ?? "").trim(),
  };
  const persisted = {
    oauthToken: String(saved?.oauthToken ?? "").trim(),
    patToken: String(saved?.patToken ?? "").trim(),
  };
  return mode === "oauth"
    ? uniqueNonEmpty([inline.oauthToken, persisted.oauthToken, inline.patToken, persisted.patToken])
    : uniqueNonEmpty([inline.patToken, persisted.patToken, inline.oauthToken, persisted.oauthToken]);
}

export function isGithubUnauthorized(error: unknown): boolean {
  return /\b401\b/.test(String((error as Error)?.message ?? ""));
}

export async function testGithubConnection(creds: GithubCreds): Promise<string> {
  const res = await githubFetch(creds, `/orgs/${encodeURIComponent(creds.org)}`);
  if (!res.ok) throw new Error(`GitHub responded ${res.status}`);
  const org = await res.json();
  return org.login ?? creds.org;
}

async function listOrgRepos(creds: GithubCreds): Promise<GithubRepo[]> {
  const repos: GithubRepo[] = [];
  for (let page = 1; page <= 30; page++) {
    const res = await githubFetch(
      creds,
      `/orgs/${encodeURIComponent(creds.org)}/repos?type=all&sort=pushed&direction=desc&per_page=100&page=${page}`
    );
    if (!res.ok) throw new Error(`GitHub repos failed (${res.status})`);
    const data = (await res.json()) as GithubRepo[];
    repos.push(...data);
    if (data.length < 100) break;
  }
  return repos;
}

export type GithubActivitySummary = {
  repos: number;
  prs: number;
  commits: number;
  issues: number;
  comments: number;
};

export type GithubActivityResult = {
  events: NormalizedScmEvent[];
  /** PRs whose first-review lookup returned nothing usable because every source errored. */
  enrichmentFailures: number;
};

export function summarizeGithubEvents(events: NormalizedScmEvent[]): GithubActivitySummary {
  return {
    repos: new Set(events.map((e) => e.repositoryExternalId)).size,
    prs: events.filter((e) => e.kind === "pr").length,
    commits: events.filter((e) => e.kind === "commit").length,
    issues: events.filter((e) => e.kind === "issue").length,
    comments: events.filter((e) => e.kind === "comment").length,
  };
}

export async function fetchGithubActivityEvents(
  creds: GithubCreds,
  startIso: string,
  endIso: string,
  collect: ProviderCollectionFlags = { prs: true, commits: true, issues: true, comments: true }
): Promise<GithubActivityResult> {
  const repos = await listOrgRepos(creds);
  const events: NormalizedScmEvent[] = [];
  const end = new Date(endIso).getTime();
  const start = new Date(startIso).getTime();
  let enrichmentFailures = 0;

  // Window-relative repo selection: any repo pushed on/after the window start can
  // hold in-range activity (skip archived). Replaces the old first-40 cap, which
  // silently dropped ~150 of ~190 repos and broke historical queries.
  const selectedRepos = repos.filter(
    (r) => !r.archived && r.pushed_at != null && new Date(r.pushed_at).getTime() >= start
  );

  for (const repo of selectedRepos) {
    const repoName = repo.full_name;
    const base = {
      provider: "github" as const,
      repositoryExternalId: String(repo.id),
      repositoryFullName: repo.full_name,
      repositoryWebUrl: repo.html_url ?? null,
      repositoryDefaultBranch: repo.default_branch ?? null,
      repositoryArchived: Boolean(repo.archived),
    };

    if (collect.prs) {
      // GraphQL: PRs + reviews + comments + size in one paginated query for the
      // whole repo (was ~3 REST calls per PR). Reviews/comments inline make
      // review coverage + reviewer identity accurate for every PR, not just merged.
      const [owner, name] = repoName.split("/");
      const { events: prEvents, failed } = await fetchRepoPullRequestsGraphql(
        creds,
        owner,
        name,
        base,
        start,
        end
      );
      events.push(...prEvents);
      enrichmentFailures += failed;
    }

    if (collect.commits) {
      const commitRows = await fetchAllRestPages<{
        sha: string;
        html_url?: string;
        commit?: {
          message?: string;
          author?: { name?: string; email?: string; date?: string };
        };
        author?: { login?: string };
      }>(
        creds,
        `/repos/${repoName}/commits?since=${encodeURIComponent(startIso)}&until=${encodeURIComponent(endIso)}&per_page=${REST_PAGE_SIZE}`
      );
      for (const c of commitRows) {
        const at = c.commit?.author?.date;
        if (!inRange(at, start, end)) continue;
        events.push({
          ...base,
          externalId: c.sha,
          kind: "commit",
          state: null,
          title: c.commit?.message?.split("\n")[0] ?? "Commit",
          url: c.html_url ?? null,
          authorEmail: c.commit?.author?.email ?? null,
          authorName: c.commit?.author?.name ?? null,
          authorHandle: c.author?.login ?? null,
          occurredAt: at!,
        });
      }
    }

    if (collect.issues) {
      const issueRows = await fetchAllRestPages<{
        id: number;
        number: number;
        title?: string;
        state?: string;
        created_at?: string;
        updated_at?: string;
        html_url?: string;
        user?: { login?: string };
        pull_request?: unknown;
      }>(creds, `/repos/${repoName}/issues?state=all&since=${encodeURIComponent(startIso)}&per_page=${REST_PAGE_SIZE}`);
      for (const i of issueRows) {
        if (i.pull_request) continue;
        if (!inRange(i.updated_at, start, end)) continue;
        events.push({
          ...base,
          externalId: String(i.id),
          kind: "issue",
          state: i.state ?? null,
          title: i.title ?? `Issue #${i.number}`,
          url: i.html_url ?? null,
          authorEmail: null,
          authorName: i.user?.login ?? null,
          authorHandle: i.user?.login ?? null,
          occurredAt: i.updated_at!,
          metadata: { number: i.number, created_at: i.created_at ?? null },
        });
      }
    }

    if (collect.comments) {
      const commentRows = await fetchAllRestPages<{
        id: number;
        updated_at?: string;
        html_url?: string;
        user?: { login?: string };
        body?: string;
      }>(creds, `/repos/${repoName}/issues/comments?since=${encodeURIComponent(startIso)}&per_page=${REST_PAGE_SIZE}`);
      for (const c of commentRows) {
        if (!inRange(c.updated_at, start, end)) continue;
        events.push({
          ...base,
          externalId: String(c.id),
          kind: "comment",
          state: null,
          title: c.body?.slice(0, 90) ?? "Comment",
          url: c.html_url ?? null,
          authorEmail: null,
          authorName: c.user?.login ?? null,
          authorHandle: c.user?.login ?? null,
          occurredAt: c.updated_at!,
        });
      }
    }
  }

  if (enrichmentFailures > 0) {
    console.warn(`[scm/github] first-review enrichment failed for ${enrichmentFailures} merged PR(s)`);
  }
  return { events, enrichmentFailures };
}
