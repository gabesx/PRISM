import { cache } from "react";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { TtlCache } from "../cache";
import { GITHUB_WEB_URL } from "../constants";
import { fetchPullRequestCommits, fetchPullRequestFiles } from "../github/pulls";
import { failureReason, readerForRepository, type OnDemandFailure } from "../github/onDemand";
import { readableRepositoryIds } from "../scope";
import { buildConversation, type Thread, type TimelineEvent } from "./conversation";
import { fileAnchor, normaliseStatus, type FileStatus } from "./diff";
import { summarizeChecks, safeHttpsUrl, type ChecksSummary } from "./checks";

// Everything a pull request page shows. EVERY loader here starts the same way: find the pull request among the repositories the person has an active
// grant on (readableRepositoryIds, read from the database right now); if it is not there, the answer is `null` (the page shows "not found", which is
// exactly what a pull request that does not exist looks like). Nothing is looked up, fetched or served from a cache before that check.

export type Reviewer = { login: string; state: string };
export type PrDetail = {
  id: number;
  repositoryId: number;
  repository: string;
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  isDraft: boolean;
  /** the pull request's page on GitHub, only if it really is an https address on github.com */
  url: string | null;
  body: string | null;
  authorLogin: string | null;
  authorIsBot: boolean;
  baseRef: string | null;
  headRef: string | null;
  headSha: string | null;
  headRepoFullName: string | null;
  isFork: boolean;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  commitCount: number | null;
  commentCount: number | null;
  reviewState: string;
  reviewDecision: string | null;
  milestone: { title: string; number: number | null } | null;
  mergedBy: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  syncedAt: string;
  conversationSyncedAt: string | null;
  labels: { name: string; color: string | null }[];
  assignees: string[];
  /** the executor person (an account or a free-text name) who actually did the work (dashboard-only mapping), or null: the author then counts as the executor */
  executor: { id: number; name: string } | null;
  requestedReviewers: string[];
  requestedTeams: string[];
  /** each reviewer's newest decisive review (approved / changes_requested / dismissed) */
  reviewers: Reviewer[];
  checks: ChecksSummary;
};

const githubUrl = (u: string | null): string | null => {
  const s = safeHttpsUrl(u);
  return s && new URL(s).hostname === "github.com" ? s : null;
};

async function authorised(userId: number, id: number): Promise<Prisma.PrismPullRequestWhereInput | null> {
  const repoIds = await readableRepositoryIds(userId);
  return repoIds.length ? { id, repositoryId: { in: repoIds } } : null;
}

/** The header, sidebar and summary data of one pull request, or null if the person may not open it (or it does not exist). */
export const loadPullRequest = cache(async (userId: number, id: number): Promise<PrDetail | null> => {
  const where = await authorised(userId, id);
  if (!where || !Number.isSafeInteger(id) || id <= 0) return null;
  const r = await prisma.prismPullRequest.findFirst({
    where,
    include: { repository: { select: { fullName: true } }, labels: { orderBy: { name: "asc" } }, people: { orderBy: { login: "asc" } }, executor: { select: { person: { select: { id: true, name: true, user: { select: { name: true } } } } } }, reviews: { select: { authorLogin: true, state: true, submittedAt: true } } },
  });
  if (!r) return null;
  const who = (role: string) => r.people.filter((p) => p.role === role).map((p) => p.login);
  const latest = new Map<string, { login: string; state: string; at: number }>();
  for (const v of r.reviews) {
    if (!v.authorLogin || (v.state !== "APPROVED" && v.state !== "CHANGES_REQUESTED" && v.state !== "DISMISSED")) continue;
    const k = v.authorLogin.toLowerCase();
    const at = v.submittedAt?.getTime() ?? 0;
    const prev = latest.get(k);
    if (!prev || at >= prev.at) latest.set(k, { login: v.authorLogin, state: v.state.toLowerCase(), at });
  }
  const checkRows = r.headSha ? await prisma.prismCheck.findMany({ where: { repositoryId: r.repositoryId, headSha: r.headSha } }) : [];
  return {
    id: r.id, repositoryId: r.repositoryId, repository: r.repository.fullName, number: r.number, title: r.title, state: r.state as PrDetail["state"], isDraft: r.isDraft, url: githubUrl(r.url), body: r.body,
    authorLogin: r.authorLogin, authorIsBot: r.authorType === "Bot", baseRef: r.baseRef, headRef: r.headRef, headSha: r.headSha, headRepoFullName: r.headRepoFullName,
    isFork: !!r.headRepoFullName && r.headRepoFullName.toLowerCase() !== r.repository.fullName.toLowerCase(), additions: r.additions, deletions: r.deletions, changedFiles: r.changedFiles, commitCount: r.commitCount, commentCount: r.commentCount,
    reviewState: r.reviewState, reviewDecision: r.reviewDecision, milestone: r.milestoneTitle ? { title: r.milestoneTitle, number: r.milestoneNumber } : null, mergedBy: r.mergedByLogin,
    createdAt: r.createdAtSrc.toISOString(), updatedAt: r.updatedAtSrc.toISOString(), closedAt: r.closedAt?.toISOString() ?? null, mergedAt: r.mergedAt?.toISOString() ?? null, syncedAt: r.syncedAt.toISOString(), conversationSyncedAt: r.conversationSyncedAt?.toISOString() ?? null,
    labels: r.labels.map((l) => ({ name: l.name, color: l.color })), assignees: who("assignee"), executor: r.executor ? { id: r.executor.person.id, name: r.executor.person.user?.name ?? r.executor.person.name } : null, requestedReviewers: who("requested_reviewer"), requestedTeams: who("requested_team"),
    reviewers: [...latest.values()].sort((a, b) => a.login.localeCompare(b.login)).map((v) => ({ login: v.login, state: v.state })),
    checks: summarizeChecks(checkRows, r.checkPartial),
  };
});

export type ConversationData = { events: TimelineEvent[]; synced: boolean; commentCount: number | null };

/** The conversation, from the synchronised rows. `synced` is false until the conversation of this pull request has been read from GitHub at least once. */
export async function loadConversation(userId: number, id: number): Promise<ConversationData | null> {
  const where = await authorised(userId, id);
  if (!where || !Number.isSafeInteger(id) || id <= 0) return null;
  const r = await prisma.prismPullRequest.findFirst({ where, include: { reviews: true, comments: true } });
  if (!r) return null;
  return {
    events: buildConversation({ createdAt: r.createdAtSrc, authorLogin: r.authorLogin, authorType: r.authorType, body: r.body }, r.reviews, r.comments),
    synced: r.conversationSyncedAt !== null,
    commentCount: r.commentCount,
  };
}

export type CommitItem = { sha: string; shortSha: string; subject: string; body: string; authorName: string | null; authorLogin: string | null; date: string | null; url: string };
export type CommitList = { items: CommitItem[]; complete: boolean };
export type CommitsResult = { ok: true; commits: CommitList; cached: boolean } | { ok: false; reason: OnDemandFailure };

const commitCache = new TtlCache<CommitList>({ ttlMs: 5 * 60_000, max: 100 });
/** Test hook. */
export const clearCommitCache = () => commitCache.clear();

/**
 * The commits of a pull request, read from GitHub when the page is opened (not stored). Authorisation comes first; only then is the cache consulted
 * (keyed by repository, pull request and head commit, so a force push is never answered with the old list).
 */
export async function loadCommits(userId: number, id: number, deps: Parameters<typeof readerForRepository>[1] = {}): Promise<CommitsResult | null> {
  const where = await authorised(userId, id);
  if (!where || !Number.isSafeInteger(id) || id <= 0) return null;
  const r = await prisma.prismPullRequest.findFirst({ where, select: { repositoryId: true, number: true, headSha: true } });
  if (!r) return null;
  const key = `${r.repositoryId}:${r.number}:${r.headSha ?? ""}`;
  const hit = commitCache.get(key);
  if (hit) return { ok: true, commits: hit, cached: true };
  const got = await readerForRepository(r.repositoryId, deps);
  if (!got.ok) return { ok: false, reason: got.reason };
  try {
    const raw = await fetchPullRequestCommits(got.reader, got.fullName, r.number);
    const items: CommitItem[] = [];
    for (const c of raw.items) {
      if (typeof c.sha !== "string" || !/^[0-9a-f]{40,64}$/i.test(c.sha)) continue;
      const message = typeof c.commit?.message === "string" ? c.commit.message : "";
      const [subject, ...rest] = message.split("\n");
      items.push({
        sha: c.sha, shortSha: c.sha.slice(0, 7), subject: subject.slice(0, 300), body: rest.join("\n").trim().slice(0, 5000), authorName: c.commit?.author?.name?.slice(0, 100) ?? null,
        authorLogin: c.author?.login?.slice(0, 100) ?? null, date: typeof c.commit?.author?.date === "string" && !Number.isNaN(Date.parse(c.commit.author.date)) ? new Date(c.commit.author.date).toISOString() : null,
        url: `${GITHUB_WEB_URL}/${got.fullName}/commit/${c.sha}`,
      });
    }
    const list: CommitList = { items, complete: raw.complete };
    commitCache.set(key, list);
    return { ok: true, commits: list, cached: false };
  } catch (e) {
    return { ok: false, reason: failureReason(e) };
  }
}

// ---- Files changed -----------------------------------------------------------------------------------------------------------------------------

export type ChangedFile = {
  path: string;
  anchor: string;
  previousPath: string | null;
  status: FileStatus;
  additions: number;
  deletions: number;
  /** the unified-diff text, or null when GitHub gave none (binary file, or too large for GitHub to show) */
  patch: string | null;
  /** true when the text was dropped by PRISM's own size limit */
  patchDropped: boolean;
};
export type FileList = { files: ChangedFile[]; complete: boolean };
export type FilesData = { list: FileList; threads: Thread[]; headSha: string | null; cached: boolean };
export type FilesResult = { ok: true; data: FilesData } | { ok: false; reason: OnDemandFailure };

export const MAX_PATCH_CHARS = 400_000; // per file
const MAX_TOTAL_PATCH_CHARS = 6_000_000; // per pull request

const fileCache = new TtlCache<FileList>({ ttlMs: 5 * 60_000, max: 20 });
/** Test hook. */
export const clearFileCache = () => fileCache.clear();

/**
 * The changed files with their diffs, read from GitHub when the tab is opened (not stored), plus the review threads from the database. Authorisation
 * comes first; the cache is keyed by repository, pull request and head commit. No Contents permission is used: the text is whatever the pull request
 * files endpoint returns.
 */
export async function loadFiles(userId: number, id: number, deps: Parameters<typeof readerForRepository>[1] = {}): Promise<FilesResult | null> {
  const where = await authorised(userId, id);
  if (!where || !Number.isSafeInteger(id) || id <= 0) return null;
  const r = await prisma.prismPullRequest.findFirst({ where, select: { id: true, repositoryId: true, number: true, headSha: true } });
  if (!r) return null;
  const comments = await prisma.prismPrComment.findMany({ where: { pullRequestId: r.id, kind: "review" } });
  const threads = buildConversation({ createdAt: new Date(0), authorLogin: null, authorType: null, body: null }, [], comments)
    .flatMap((e) => (e.type === "thread" ? [e.thread] : []))
    .filter((t) => t.comments.some((c) => !c.deleted));
  const key = `${r.repositoryId}:${r.number}:${r.headSha ?? ""}`;
  const hit = fileCache.get(key);
  if (hit) return { ok: true, data: { list: hit, threads, headSha: r.headSha, cached: true } };
  const got = await readerForRepository(r.repositoryId, deps);
  if (!got.ok) return { ok: false, reason: got.reason };
  try {
    const raw = await fetchPullRequestFiles(got.reader, got.fullName, r.number);
    let total = 0;
    const files: ChangedFile[] = [];
    for (const f of raw.items) {
      if (typeof f.filename !== "string" || !f.filename || f.filename.length > 1000) continue;
      let patch = typeof f.patch === "string" && f.patch.length > 0 ? f.patch : null;
      let dropped = false;
      if (patch && (patch.length > MAX_PATCH_CHARS || total + patch.length > MAX_TOTAL_PATCH_CHARS)) {
        patch = null;
        dropped = true;
      }
      if (patch) total += patch.length;
      const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
      files.push({ path: f.filename, anchor: fileAnchor(f.filename), previousPath: typeof f.previous_filename === "string" ? f.previous_filename.slice(0, 1000) : null, status: normaliseStatus(f.status), additions: n(f.additions), deletions: n(f.deletions), patch, patchDropped: dropped });
    }
    const list: FileList = { files, complete: raw.complete };
    fileCache.set(key, list);
    return { ok: true, data: { list, threads, headSha: r.headSha, cached: false } };
  } catch (e) {
    return { ok: false, reason: failureReason(e) };
  }
}
