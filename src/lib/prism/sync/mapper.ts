import { MAX_TEXT } from "../constants";
import type { GqlCheckContext, GqlPullRequest, RestComment, RestUser } from "../github/pulls";

// Pure mapping from GitHub's shapes to PRISM's rows. No database, no network. Every string is clamped to its column size and every enum is
// reduced to PRISM's vocabulary, so a surprising value from GitHub can neither fail an insert nor smuggle in something unexpected.

const clamp = (v: unknown, max: number): string | null => (typeof v === "string" && v !== "" ? v.slice(0, max) : null);
const date = (v: unknown): Date | null => {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const int = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 2_147_483_647 ? v : null);
const big = (v: unknown): bigint | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? BigInt(v) : null);

const ACTOR_TYPES = new Set(["User", "Bot", "Mannequin", "Organization", "EnterpriseUserAccount"]);
export type Person = { login: string | null; key: string | null; githubId: bigint | null; type: string | null };

export function mapActor(a: { login?: string | null; __typename?: string; databaseId?: number | null } | null | undefined): Person {
  const login = clamp(a?.login, 100);
  return { login, key: login ? login.toLowerCase() : null, githubId: big(a?.databaseId), type: a?.__typename && ACTOR_TYPES.has(a.__typename) ? a.__typename : null };
}

function mapRestUser(u: RestUser | undefined): Person {
  const login = clamp(u?.login, 100);
  return { login, key: login ? login.toLowerCase() : null, githubId: big(u?.id), type: u?.type && ACTOR_TYPES.has(u.type) ? u.type : null };
}

export type PrRow = {
  number: number; githubId: bigint; nodeId: string | null; title: string; state: "open" | "closed" | "merged"; isDraft: boolean; url: string | null; body: string | null;
  authorLogin: string | null; authorKey: string | null; authorGithubId: bigint | null; authorType: string | null;
  baseRef: string | null; headRef: string | null; headSha: string | null; headRepoFullName: string | null;
  additions: number | null; deletions: number | null; changedFiles: number | null; commitCount: number | null; commentCount: number | null;
  reviewDecision: string | null; milestoneTitle: string | null; milestoneNumber: number | null; mergedByLogin: string | null;
  checkState: string; checkTotal: number | null; checkPartial: boolean;
  createdAtSrc: Date; updatedAtSrc: Date; closedAt: Date | null; mergedAt: Date | null;
};
export type LabelRow = { name: string; color: string | null };
export type PersonRow = { role: "assignee" | "requested_reviewer" | "requested_team"; login: string; loginKey: string; githubId: bigint | null };
export type ReviewRow = { githubId: bigint; authorLogin: string | null; authorGithubId: bigint | null; authorType: string | null; state: string; body: string | null; commitSha: string | null; submittedAt: Date | null };
export type CheckRow = { kind: "check_run" | "status"; externalId: string; name: string; status: string; conclusion: string | null; detailsUrl: string | null; startedAt: Date | null; completedAt: Date | null };
export type CommentRow = {
  kind: "issue" | "review"; githubId: bigint; reviewGithubId: bigint | null; inReplyToGithubId: bigint | null; path: string | null; line: number | null; originalLine: number | null; startLine: number | null;
  side: string | null; commitSha: string | null; originalCommitSha: string | null; diffHunk: string | null; outdated: boolean; body: string | null;
  authorLogin: string | null; authorGithubId: bigint | null; authorType: string | null; createdAtSrc: Date; updatedAtSrc: Date;
};
export type MappedPullRequest = { pr: PrRow; labels: LabelRow[]; people: PersonRow[]; reviews: ReviewRow[]; checks: CheckRow[] };

const REVIEW_STATES = new Set(["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED", "PENDING"]);
const DECISIONS = new Set(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"]);
const ROLLUP: Record<string, string> = { SUCCESS: "success", FAILURE: "failure", PENDING: "pending", ERROR: "error", EXPECTED: "expected" };

export function prState(state: string | null | undefined, mergedAt: Date | null): "open" | "closed" | "merged" | null {
  const s = (state ?? "").toUpperCase();
  if (s === "MERGED" || (s === "CLOSED" && mergedAt)) return "merged";
  if (s === "CLOSED") return "closed";
  if (s === "OPEN") return "open";
  return null;
}

function checkStatus(s: string | null | undefined): string {
  switch ((s ?? "").toUpperCase()) {
    case "COMPLETED": return "completed";
    case "IN_PROGRESS": return "in_progress";
    default: return "queued"; // QUEUED, WAITING, REQUESTED, PENDING
  }
}

export function mapCheckContext(c: GqlCheckContext | null | undefined): CheckRow | null {
  if (!c) return null;
  if (c.__typename === "CheckRun") {
    const id = c.databaseId;
    const name = clamp(c.name, 255);
    if (typeof id !== "number" || !name) return null;
    return { kind: "check_run", externalId: String(id), name, status: checkStatus(c.status), conclusion: clamp(c.conclusion?.toLowerCase(), 20), detailsUrl: clamp(c.detailsUrl, 500), startedAt: date(c.startedAt), completedAt: date(c.completedAt) };
  }
  if (c.__typename === "StatusContext") {
    const ctx = clamp(c.context, 120);
    if (!ctx) return null;
    const state = (c.state ?? "").toUpperCase();
    const pending = state === "PENDING" || state === "EXPECTED";
    return { kind: "status", externalId: ctx, name: ctx, status: pending ? "pending" : "completed", conclusion: pending ? null : state === "SUCCESS" ? "success" : state === "FAILURE" ? "failure" : "error", detailsUrl: clamp(c.targetUrl, 500), startedAt: date(c.createdAt), completedAt: pending ? null : date(c.createdAt) };
  }
  return null;
}

/** GitHub's list/detail node -> PRISM rows. Null when the node lacks something a row cannot exist without (number, id, title, a known state, dates). */
export function mapPullRequest(n: GqlPullRequest): MappedPullRequest | null {
  const githubId = big(n.databaseId);
  const created = date(n.createdAt);
  const updated = date(n.updatedAt);
  const mergedAt = date(n.mergedAt);
  const state = prState(n.state, mergedAt);
  const title = typeof n.title === "string" ? n.title.slice(0, 500) : null;
  if (!githubId || !created || !updated || !state || title === null || !Number.isSafeInteger(n.number) || n.number <= 0) return null;

  const author = mapActor(n.author);
  const headNode = n.headCommit?.nodes?.[0]?.commit ?? null;
  const rollup = headNode?.statusCheckRollup ?? null;
  const contexts = rollup?.contexts?.nodes ?? [];
  const checks = contexts.map(mapCheckContext).filter((c): c is CheckRow => c !== null);
  const total = int(rollup?.contexts?.totalCount);
  const headSha = clamp(n.headRefOid, 64);
  const reviewDecision = n.reviewDecision && DECISIONS.has(n.reviewDecision) ? n.reviewDecision : null;

  const labels: LabelRow[] = [];
  for (const l of n.labels?.nodes ?? []) {
    const name = clamp(l?.name, 100);
    if (name && !labels.some((x) => x.name === name)) labels.push({ name, color: clamp(l?.color, 8) });
  }
  const people: PersonRow[] = [];
  const addPerson = (role: PersonRow["role"], login: string | null, githubId: bigint | null) => {
    if (!login) return;
    const loginKey = login.toLowerCase();
    if (!people.some((p) => p.role === role && p.loginKey === loginKey)) people.push({ role, login, loginKey, githubId });
  };
  for (const a of n.assignees?.nodes ?? []) addPerson("assignee", clamp(a?.login, 100), big(a?.databaseId));
  for (const r of n.reviewRequests?.nodes ?? []) {
    const who = r?.requestedReviewer;
    if (who?.__typename === "User") addPerson("requested_reviewer", clamp(who.login, 100), big(who.databaseId));
    else if (who?.__typename === "Team") addPerson("requested_team", clamp(who.slug, 100), big(who.databaseId));
  }
  const reviews: ReviewRow[] = [];
  for (const r of [...(n.firstReviews?.nodes ?? []), ...(n.reviews?.nodes ?? [])]) {
    const id = big(r?.databaseId);
    const st = (r?.state ?? "").toUpperCase();
    if (!id || !REVIEW_STATES.has(st) || reviews.some((x) => x.githubId === id)) continue;
    const a = mapActor(r?.author);
    reviews.push({ githubId: id, authorLogin: a.login, authorGithubId: a.githubId, authorType: a.type, state: st, body: typeof r?.body === "string" && r.body ? r.body.slice(0, MAX_TEXT) : null, commitSha: clamp(r?.commit?.oid, 64), submittedAt: date(r?.submittedAt) });
  }

  return {
    pr: {
      number: n.number, githubId, nodeId: clamp(n.id, 64), title, state, isDraft: n.isDraft === true, url: clamp(n.url, 300),
      body: typeof n.body === "string" && n.body ? n.body.slice(0, MAX_TEXT) : null,
      authorLogin: author.login, authorKey: author.key, authorGithubId: author.githubId, authorType: author.type,
      baseRef: clamp(n.baseRefName, 255), headRef: clamp(n.headRefName, 255), headSha, headRepoFullName: clamp(n.headRepository?.nameWithOwner, 200),
      additions: int(n.additions), deletions: int(n.deletions), changedFiles: int(n.changedFiles), commitCount: int(n.commits?.totalCount), commentCount: int(n.comments?.totalCount),
      reviewDecision, milestoneTitle: clamp(n.milestone?.title, 255), milestoneNumber: int(n.milestone?.number), mergedByLogin: clamp(n.mergedBy?.login, 100),
      // The rollup describes the head commit. If GitHub reports a rollup for a different commit than the PR head, it is not trusted.
      checkState: rollup && headNode?.oid === headSha ? (ROLLUP[(rollup.state ?? "").toUpperCase()] ?? "none") : "none",
      checkTotal: rollup && headNode?.oid === headSha ? total : null,
      checkPartial: rollup != null && total !== null && total > contexts.length,
      createdAtSrc: created, updatedAtSrc: updated, closedAt: date(n.closedAt), mergedAt,
    },
    labels, people, reviews,
    checks: headNode?.oid === headSha ? checks : [],
  };
}

export function mapComment(kind: "issue" | "review", c: RestComment): CommentRow | null {
  const id = big(c.id);
  const created = date(c.created_at);
  const updated = date(c.updated_at) ?? created;
  if (!id || !created || !updated) return null;
  const a = mapRestUser(c.user);
  const review = kind === "review";
  return {
    kind, githubId: id, reviewGithubId: review ? big(c.pull_request_review_id) : null, inReplyToGithubId: review ? big(c.in_reply_to_id) : null,
    path: review ? clamp(c.path, 1000) : null, line: review ? int(c.line) : null, originalLine: review ? int(c.original_line) : null, startLine: review ? int(c.start_line) : null,
    side: review && (c.side === "LEFT" || c.side === "RIGHT") ? c.side : null,
    commitSha: review ? clamp(c.commit_id, 64) : null, originalCommitSha: review ? clamp(c.original_commit_id, 64) : null,
    diffHunk: review && typeof c.diff_hunk === "string" ? c.diff_hunk.slice(0, MAX_TEXT) : null,
    // A review comment is outdated when GitHub no longer gives it a `line` on the current diff (it keeps `original_line`). Observed on real data: such comments
    // can still carry a `position`, so `position` is NOT the signal; `line` is the field the placement rule needs anyway.
    outdated: review && (c.line === null || c.line === undefined),
    body: typeof c.body === "string" ? c.body.slice(0, MAX_TEXT) : null,
    authorLogin: a.login, authorGithubId: a.githubId, authorType: a.type, createdAtSrc: created, updatedAtSrc: updated,
  };
}

/**
 * What the reviewers did: for each reviewer, their newest DECISIVE review (approved, changes requested, or dismissed, which clears it); a pull request
 * with any outstanding "changes requested" is `changes_requested`, else any approval makes it `approved`, else any review comment is `commented`.
 * This reads the reviews we hold. It is not GitHub's review decision (which also depends on branch rules, kept separately as review_decision).
 */
export function deriveReviewState(reviews: { authorLogin: string | null; state: string; submittedAt: Date | null }[]): "approved" | "changes_requested" | "commented" | "none" {
  const latest = new Map<string, { state: string; at: number }>();
  let commented = false;
  for (const r of reviews) {
    if (r.state === "COMMENTED") commented = true;
    if (r.state !== "APPROVED" && r.state !== "CHANGES_REQUESTED" && r.state !== "DISMISSED") continue;
    const who = (r.authorLogin ?? "").toLowerCase() || "?";
    const at = r.submittedAt?.getTime() ?? 0;
    const prev = latest.get(who);
    if (!prev || at >= prev.at) latest.set(who, { state: r.state, at });
  }
  const states = [...latest.values()].map((v) => v.state);
  if (states.includes("CHANGES_REQUESTED")) return "changes_requested";
  if (states.includes("APPROVED")) return "approved";
  return commented ? "commented" : "none";
}
