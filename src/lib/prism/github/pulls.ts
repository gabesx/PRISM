import { SYNC_PAGE_SIZE } from "../constants";
import { PrismGithubError } from "./errors";
import type { GraphqlError } from "./httpClient";
import type { PrismReader } from "./reader";

// GitHub reads for pull request synchronisation: GraphQL for the list (metadata, reviews, requested reviewers, check rollup in one request per
// page) and REST for the two comment streams. Nothing here writes. Field and endpoint shapes follow GitHub's documentation and have NOT yet been
// checked against a real installation (see docs/prism/phase-b.md).

type Actor = { login?: string | null; __typename?: string; databaseId?: number | null } | null;

export type GqlCheckContext =
  | { __typename: "CheckRun"; databaseId?: number | null; name?: string | null; status?: string | null; conclusion?: string | null; startedAt?: string | null; completedAt?: string | null; detailsUrl?: string | null }
  | { __typename: "StatusContext"; context?: string | null; state?: string | null; targetUrl?: string | null; createdAt?: string | null };

export type GqlReview = { databaseId?: number | null; state?: string | null; submittedAt?: string | null; body?: string | null; commit?: { oid?: string | null } | null; author?: Actor };

export type GqlPullRequest = {
  id?: string | null;
  databaseId?: number | null;
  number: number;
  title?: string | null;
  state?: string | null; // OPEN | CLOSED | MERGED
  isDraft?: boolean | null;
  url?: string | null;
  body?: string | null;
  author?: Actor;
  baseRefName?: string | null;
  headRefName?: string | null;
  headRefOid?: string | null;
  headRepository?: { nameWithOwner?: string | null } | null;
  additions?: number | null;
  deletions?: number | null;
  changedFiles?: number | null;
  createdAt?: string | null;
  updatedAt?: string | null;
  closedAt?: string | null;
  mergedAt?: string | null;
  mergedBy?: Actor;
  reviewDecision?: string | null;
  milestone?: { title?: string | null; number?: number | null } | null;
  labels?: { nodes?: ({ name?: string | null; color?: string | null } | null)[] | null } | null;
  assignees?: { nodes?: ({ login?: string | null; databaseId?: number | null } | null)[] | null } | null;
  reviewRequests?: { nodes?: ({ requestedReviewer?: { __typename?: string; login?: string | null; slug?: string | null; databaseId?: number | null } | null } | null)[] | null } | null;
  comments?: { totalCount?: number | null } | null;
  commits?: { totalCount?: number | null } | null;
  /** The newest 100 (they decide the review state) and the oldest 10 (the first response), which overlap on most pull requests. */
  reviews?: { totalCount?: number | null; nodes?: (GqlReview | null)[] | null } | null;
  firstReviews?: { nodes?: (GqlReview | null)[] | null } | null;
  headCommit?: { nodes?: ({ commit?: { oid?: string | null; statusCheckRollup?: { state?: string | null; contexts?: { totalCount?: number | null; nodes?: (GqlCheckContext | null)[] | null } | null } | null } | null } | null)[] | null } | null;
};

const PR_FIELDS = `
fragment PrFields on PullRequest {
  id databaseId number title state isDraft url body
  author { login __typename ... on User { databaseId } ... on Bot { databaseId } }
  baseRefName headRefName headRefOid
  headRepository { nameWithOwner }
  additions deletions changedFiles
  createdAt updatedAt closedAt mergedAt
  mergedBy { login }
  reviewDecision
  milestone { title number }
  labels(first: 50) { nodes { name color } }
  assignees(first: 20) { nodes { login databaseId } }
  reviewRequests(first: 30) { nodes { requestedReviewer { __typename ... on User { login databaseId } ... on Team { slug databaseId } } } }
  comments { totalCount }
  commits { totalCount }
  reviews(last: 100) { totalCount nodes { ...ReviewFields } }
  firstReviews: reviews(first: 10) { nodes { ...ReviewFields } }
  headCommit: commits(last: 1) { nodes { commit { oid statusCheckRollup { state contexts(first: 100) { totalCount nodes { __typename ... on CheckRun { databaseId name status conclusion startedAt completedAt detailsUrl } ... on StatusContext { context state targetUrl createdAt } } } } } } }
}
fragment ReviewFields on PullRequestReview { databaseId state submittedAt body commit { oid } author { login __typename ... on User { databaseId } ... on Bot { databaseId } } }`;

export const LIST_QUERY = `query PrismPullRequests($owner: String!, $name: String!, $first: Int!, $after: String, $states: [PullRequestState!]) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: $first, after: $after, states: $states, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ...PrFields }
    }
  }
}${PR_FIELDS}`;

export const ONE_QUERY = `query PrismPullRequest($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { ...PrFields }
  }
}${PR_FIELDS}`;

const FULL_NAME = /^([\w.-]{1,100})\/([\w.-]{1,100})$/;
/** owner and name from a stored full name, or null when it is not a plain owner/name (it never should be, GitHub supplied it and it was validated). */
export function splitFullName(fullName: string): { owner: string; name: string } | null {
  const m = FULL_NAME.exec(fullName);
  return m ? { owner: m[1], name: m[2] } : null;
}

export type PullRequestPage = { nodes: GqlPullRequest[]; hasNextPage: boolean; endCursor: string | null };

/** Why a field came back null: GitHub says it does not exist (NOT_FOUND on exactly that field), or it could not be read this time. */
const saysNotFound = (errors: GraphqlError[], ...path: string[]) => errors.some((e) => e.type === "NOT_FOUND" && Array.isArray(e.path) && e.path.join(".") === path.join("."));
/** The repository came back null. Without an error, or with NOT_FOUND, it is not visible to the installation; any other error may pass. */
const repositoryMissing = (errors: GraphqlError[]) => new PrismGithubError(errors.length === 0 || saysNotFound(errors, "repository") ? "not_found" : "server", null);

type ListData = { repository?: { pullRequests?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: (GqlPullRequest | null)[] } | null } | null };

/** One page of a repository's pull requests, most recently updated first. `states`: OPEN, CLOSED, MERGED. */
export async function fetchPullRequestPage(reader: PrismReader, fullName: string, opts: { states: ("OPEN" | "CLOSED" | "MERGED")[]; after?: string | null; first?: number }): Promise<PullRequestPage> {
  const parts = splitFullName(fullName);
  if (!parts) throw new PrismGithubError("rejected", null);
  const errors: GraphqlError[] = [];
  const data = await reader.graphql<ListData>(LIST_QUERY, { ...parts, first: opts.first ?? SYNC_PAGE_SIZE, after: opts.after ?? null, states: opts.states }, errors);
  const conn = data.repository?.pullRequests;
  if (!conn) throw repositoryMissing(errors);
  return { nodes: (conn.nodes ?? []).filter((n): n is GqlPullRequest => !!n && Number.isSafeInteger(n.number)), hasNextPage: conn.pageInfo?.hasNextPage === true, endCursor: conn.pageInfo?.endCursor ?? null };
}

type OneData = { repository?: { pullRequest?: GqlPullRequest | null } | null };

/**
 * One pull request, or null when GitHub SAYS it has no such number. The caller deletes the local copy, and with it comments and executors that exist nowhere
 * else, so a null that came with any other error (or with none) is a failed read to try again, never proof that the pull request is gone.
 */
export async function fetchPullRequest(reader: PrismReader, fullName: string, number: number): Promise<GqlPullRequest | null> {
  const parts = splitFullName(fullName);
  if (!parts || !Number.isSafeInteger(number) || number <= 0) throw new PrismGithubError("rejected", null);
  const errors: GraphqlError[] = [];
  const data = await reader.graphql<OneData>(ONE_QUERY, { ...parts, number }, errors);
  if (!data.repository) throw repositoryMissing(errors);
  if (data.repository.pullRequest) return data.repository.pullRequest;
  if (saysNotFound(errors, "repository", "pullRequest")) return null;
  throw new PrismGithubError("server", null);
}

export type RestUser = { login?: string | null; id?: number | null; type?: string | null } | null;
export type RestComment = {
  id?: number;
  pull_request_review_id?: number | null;
  in_reply_to_id?: number | null;
  path?: string | null;
  line?: number | null;
  original_line?: number | null;
  start_line?: number | null;
  side?: string | null;
  position?: number | null;
  commit_id?: string | null;
  original_commit_id?: string | null;
  diff_hunk?: string | null;
  body?: string | null;
  user?: RestUser;
  created_at?: string | null;
  updated_at?: string | null;
};

const MAX_COMMENT_PAGES = 30; // 3,000 comments: more than that is reported as truncated, never silently dropped

async function allPages<T>(reader: PrismReader, base: string): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = [];
  for (let page = 1; page <= MAX_COMMENT_PAGES; page++) {
    const batch = await reader.rest<T[]>(`${base}?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new PrismGithubError("rejected", 200);
    items.push(...batch);
    if (batch.length < 100) return { items, complete: true };
  }
  return { items, complete: false };
}

/** Conversation comments of a pull request (GitHub treats them as issue comments). */
export function fetchIssueComments(reader: PrismReader, fullName: string, number: number) {
  const p = splitFullName(fullName);
  if (!p || !Number.isSafeInteger(number) || number <= 0) throw new PrismGithubError("rejected", null);
  return allPages<RestComment>(reader, `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.name)}/issues/${number}/comments`);
}

/** Inline review comments of a pull request (with their reply links and diff positions). */
export function fetchReviewComments(reader: PrismReader, fullName: string, number: number) {
  const p = splitFullName(fullName);
  if (!p || !Number.isSafeInteger(number) || number <= 0) throw new PrismGithubError("rejected", null);
  return allPages<RestComment>(reader, `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.name)}/pulls/${number}/comments`);
}

export type RestCommit = {
  sha?: string;
  commit?: { message?: string | null; author?: { name?: string | null; date?: string | null } | null; committer?: { date?: string | null } | null };
  author?: { login?: string | null } | null;
};

const MAX_COMMITS = 250; // GitHub lists at most this many commits of a pull request
const MAX_COMMIT_PAGES = 3;

/** The commits of a pull request, oldest first as GitHub lists them. `complete` is false when GitHub's own 250-commit cap was reached. */
export async function fetchPullRequestCommits(reader: PrismReader, fullName: string, number: number): Promise<{ items: RestCommit[]; complete: boolean }> {
  const p = splitFullName(fullName);
  if (!p || !Number.isSafeInteger(number) || number <= 0) throw new PrismGithubError("rejected", null);
  const base = `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.name)}/pulls/${number}/commits`;
  const items: RestCommit[] = [];
  for (let page = 1; page <= MAX_COMMIT_PAGES; page++) {
    const batch = await reader.rest<RestCommit[]>(`${base}?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new PrismGithubError("rejected", 200);
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return { items, complete: items.length < MAX_COMMITS };
}


export type RestFile = {
  filename?: string;
  previous_filename?: string | null;
  status?: string;
  additions?: number;
  deletions?: number;
  changes?: number;
  patch?: string | null;
};

const MAX_FILE_PAGES = 10; // 100 per page; the on-demand reader allows a dozen requests, so at most 1000 files are read

/** The changed files of a pull request with their unified-diff text (GitHub omits the text for binary files and very large diffs). Needs Pull requests: read only. */
export async function fetchPullRequestFiles(reader: PrismReader, fullName: string, number: number): Promise<{ items: RestFile[]; complete: boolean }> {
  const p = splitFullName(fullName);
  if (!p || !Number.isSafeInteger(number) || number <= 0) throw new PrismGithubError("rejected", null);
  const base = `/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.name)}/pulls/${number}/files`;
  const items: RestFile[] = [];
  for (let page = 1; page <= MAX_FILE_PAGES; page++) {
    const batch = await reader.rest<RestFile[]>(`${base}?per_page=100&page=${page}`);
    if (!Array.isArray(batch)) throw new PrismGithubError("rejected", 200);
    items.push(...batch);
    if (batch.length < 100) return { items, complete: true };
  }
  return { items, complete: false };
}
