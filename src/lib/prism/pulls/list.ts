import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { resolveGithubIdentity, type GithubIdentity } from "../identity";
import { readableRepositories } from "../scope";
import { EXECUTOR_NAME_SELECT, executorName } from "./executorName";
import { buildWhere, personOnPeople, stateOf, type BuiltWhere } from "./listWhere";
import { MAX_QUERY_LENGTH, parseQuery, type ParsedQuery, type SortKey } from "./search";

// The pull request list: ONE function every list, count, facet and personal view goes through. Authorization is not a step that can be forgotten
// here, it is the shape of the query: the repositories come from the person's active grants (readableRepositories: capability is checked by the
// caller's gate; grant, onboarded status and active installation are checked here, from the database, on every call), and EVERY query below is
// constrained to `repositoryId in <those ids>`, so nothing outside them can be listed, counted, searched, filtered or faceted.

export type ListView = "all" | "authored" | "assigned" | "review-requests";
const PER_PAGE_DEFAULT = 25;
const PER_PAGE_MAX = 50;
const TEAM_LIMIT = 25;
const STALE_MS = 3 * 3_600_000;

export type ListParams = { view: ListView; q: string; tab?: "open" | "closed"; page?: number; perPage?: number };

export type PrListItem = {
  id: number;
  repositoryId: number;
  repository: string;
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  isDraft: boolean;
  authorLogin: string | null;
  authorType: string | null;
  reviewState: string;
  reviewDecision: string | null;
  checkState: string | null;
  checkTotal: number | null;
  checkPartial: boolean;
  commentCount: number | null;
  labels: { name: string; color: string | null }[];
  assignees: string[];
  /** the Performance user who actually did the work (dashboard-only mapping); null = not set, the author is shown as the executor */
  executorName: string | null;
  requestedReviewers: string[];
  requestedTeams: string[];
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  mergedAt: string | null;
  headRef: string | null;
  baseRef: string | null;
  /** changed since this person last opened it; false when they never did */
  unseen: boolean;
};

export type Freshness = {
  state: "fresh" | "stale" | "partial" | "never" | "none";
  oldestSuccessAt: string | null;
  repositories: { repositoryId: number; fullName: string; lastSuccessAt: string | null; backfillComplete: boolean; status: string; pausedUntil: string | null; lastErrorCode: string | null }[];
};

export type ListResult = {
  view: ListView;
  /** false when the person holds no usable repository grant: nothing is listed and the page says why. */
  hasAccess: boolean;
  tab: "open" | "closed";
  counts: { open: number; closed: number };
  total: number;
  page: number;
  perPage: number;
  items: PrListItem[];
  /** Review Request only: open pull requests asking a TEAM for review. Membership of a team cannot be established with the approved permissions, so these are listed apart. */
  teamRequested: PrListItem[];
  /** true when more than the listed ones ask a team */
  teamRequestedMore: boolean;
  identity: GithubIdentity | null;
  /** the search the list was filtered with, after parsing: unsupported parts are reported and were ignored */
  query: ParsedQuery;
  /** the search text as typed (at most 500 characters): what the search box shows and the links keep */
  queryText: string;
  freshness: Freshness;
};

export const ORDER: Record<SortKey, Prisma.PrismPullRequestOrderByWithRelationInput[]> = {
  "updated-desc": [{ updatedAtSrc: "desc" }, { id: "desc" }],
  "updated-asc": [{ updatedAtSrc: "asc" }, { id: "asc" }],
  "created-desc": [{ createdAtSrc: "desc" }, { id: "desc" }],
  "created-asc": [{ createdAtSrc: "asc" }, { id: "asc" }],
  "comments-desc": [{ commentCount: { sort: "desc", nulls: "last" } }, { id: "desc" }],
  "comments-asc": [{ commentCount: { sort: "asc", nulls: "last" } }, { id: "asc" }],
};

export const select = (userId: number) => ({
  id: true, repositoryId: true, number: true, title: true, state: true, isDraft: true, authorLogin: true, authorType: true, reviewState: true, reviewDecision: true,
  checkState: true, checkTotal: true, checkPartial: true, commentCount: true, createdAtSrc: true, updatedAtSrc: true, closedAt: true, mergedAt: true, headRef: true, baseRef: true,
  repository: { select: { fullName: true } },
  labels: { select: { name: true, color: true }, orderBy: { name: "asc" as const } },
  people: { select: { role: true, login: true }, orderBy: { login: "asc" as const } },
  executor: { select: { person: { select: EXECUTOR_NAME_SELECT } } },
  seen: { where: { userId }, select: { seenUpdatedAtSrc: true } }, // this person's own mark, never anyone else's
}) satisfies Prisma.PrismPullRequestSelect;

type Row = Prisma.PrismPullRequestGetPayload<{ select: ReturnType<typeof select> }>;

export function toItem(r: Row): PrListItem {
  const who = (role: string) => r.people.filter((p) => p.role === role).map((p) => p.login);
  return {
    id: r.id, repositoryId: r.repositoryId, repository: r.repository.fullName, number: r.number, title: r.title, state: r.state as PrListItem["state"], isDraft: r.isDraft,
    authorLogin: r.authorLogin, authorType: r.authorType, reviewState: r.reviewState, reviewDecision: r.reviewDecision, checkState: r.checkState, checkTotal: r.checkTotal, checkPartial: r.checkPartial,
    commentCount: r.commentCount, labels: r.labels, assignees: who("assignee"), executorName: r.executor ? executorName(r.executor.person) : null, requestedReviewers: who("requested_reviewer"), requestedTeams: who("requested_team"),
    createdAt: r.createdAtSrc.toISOString(), updatedAt: r.updatedAtSrc.toISOString(), closedAt: r.closedAt?.toISOString() ?? null, mergedAt: r.mergedAt?.toISOString() ?? null, headRef: r.headRef, baseRef: r.baseRef,
    unseen: r.seen.some((x) => r.updatedAtSrc > x.seenUpdatedAtSrc),
  };
}

type Reader = { id: number; email: string };
export type Search = BuiltWhere & { query: ParsedQuery; identity: GithubIdentity | null; grants: { id: number; fullName: string }[]; repoIds: number[] };

/** One search by one person as database conditions, limited to the repositories they may read. The list, its export and the figures of Insights all start here, so they cannot disagree. */
export async function resolveSearch(user: Reader, view: ListView, q: string, known: { grants?: { id: number; fullName: string }[] } = {}): Promise<Search> {
  const query = parseQuery(q);
  const grants = known.grants ?? (await readableRepositories(user.id));
  // Which of MY repositories do repo: and -repo: select? Only ever a subset of them.
  const named = (list: string[], fullName: string) => list.includes(fullName.toLowerCase()) || list.includes(fullName.toLowerCase().split("/")[1]);
  const repoIds = grants.filter((g) => (query.repos.length === 0 || named(query.repos, g.fullName)) && !named(query.not.repos, g.fullName)).map((g) => g.id);
  const needsMe = view !== "all" || [query, query.not].some((t) => [t.authors, t.assignees, t.reviewRequested, t.reviewedBy].some((l) => l.includes("@me")));
  const identity = needsMe ? await resolveGithubIdentity(user) : null;
  const unseenIds = query.unseen ? await unseenPullRequests(user.id, repoIds) : [];
  return { ...buildWhere({ query, view, identity, userId: user.id, repoIds, unseenIds }), query, identity, grants, repoIds };
}

const MAX_UNSEEN = 10_000;
/** Prisma cannot compare columns of two tables, so the ids are read first. Only pull requests this person has opened can be here. */
async function unseenPullRequests(userId: number, repoIds: number[]): Promise<number[]> {
  if (repoIds.length === 0) return [];
  const rows = await prisma.$queryRaw<{ id: number }[]>`
    select p.id from prism_pr_seen s join prism_pull_requests p on p.id = s.pull_request_id
    where s.user_id = ${userId} and p.repository_id = any(${repoIds}::int[]) and p.updated_at_src > s.seen_updated_at_src
    order by p.updated_at_src desc limit ${MAX_UNSEEN}`;
  return rows.map((r) => r.id);
}

export async function listPullRequests(user: Reader, params: ListParams): Promise<ListResult> {
  const perPage = Math.min(Math.max(1, Math.trunc(params.perPage ?? PER_PAGE_DEFAULT)), PER_PAGE_MAX);
  const page = Math.max(1, Math.trunc(params.page ?? 1));
  const { query, grants, identity, base, filters, mine, needsLink } = await resolveSearch(user, params.view, params.q ?? "");
  const empty = (partial: Partial<ListResult>): ListResult => ({ view: params.view, hasAccess: grants.length > 0, tab: params.tab ?? "open", counts: { open: 0, closed: 0 }, total: 0, page, perPage, items: [], teamRequested: [], teamRequestedMore: false, identity: null, query, queryText: (params.q ?? "").slice(0, MAX_QUERY_LENGTH), freshness: { state: "none", oldestSuccessAt: null, repositories: [] }, ...partial });
  if (grants.length === 0) return empty({ hasAccess: false });

  const freshness = await freshnessFor(grants.map((g) => ({ id: g.id, fullName: g.fullName })));
  if (needsLink) return empty({ identity, freshness });

  const closedStates = ["closed", "merged"];
  const [openCount, closedCount] = await Promise.all([
    prisma.prismPullRequest.count({ where: { ...base, state: "open" } }),
    prisma.prismPullRequest.count({ where: { ...base, state: { in: closedStates } } }),
  ]);
  const { tab, where: inState } = stateOf(query, params.tab ?? "open");
  const where = { ...base, ...inState };
  const [rows, total] = await Promise.all([
    prisma.prismPullRequest.findMany({ where, select: select(user.id), orderBy: ORDER[query.sort ?? "updated-desc"], skip: (page - 1) * perPage, take: perPage }),
    prisma.prismPullRequest.count({ where }),
  ]);

  let teamRequested: PrListItem[] = [];
  let teamRequestedMore = false;
  if (params.view === "review-requests" && (query.state === null || query.state === "open")) {
    const teams = await prisma.prismPullRequest.findMany({
      where: { ...filters, state: "open", people: { some: { role: "requested_team" } }, NOT: personOnPeople("requested_reviewer", mine) },
      select: select(user.id), orderBy: ORDER[query.sort ?? "updated-desc"], take: TEAM_LIMIT + 1,
    });
    teamRequested = teams.slice(0, TEAM_LIMIT).map(toItem);
    teamRequestedMore = teams.length > TEAM_LIMIT;
  }
  return { view: params.view, hasAccess: true, tab, counts: { open: openCount, closed: closedCount }, total, page, perPage, items: rows.map(toItem), teamRequested, teamRequestedMore, identity, query, queryText: (params.q ?? "").slice(0, MAX_QUERY_LENGTH), freshness };
}

async function freshnessFor(repos: { id: number; fullName: string }[]): Promise<Freshness> {
  const states = await prisma.prismSyncState.findMany({ where: { repositoryId: { in: repos.map((r) => r.id) } } });
  const byRepo = new Map(states.map((s) => [s.repositoryId, s]));
  const now = Date.now();
  const rows = repos.map((r) => {
    const s = byRepo.get(r.id);
    return { repositoryId: r.id, fullName: r.fullName, lastSuccessAt: s?.lastSuccessAt?.toISOString() ?? null, backfillComplete: s?.backfillComplete ?? false, status: s?.status ?? "idle", pausedUntil: s?.pausedUntil && s.pausedUntil.getTime() > now ? s.pausedUntil.toISOString() : null, lastErrorCode: s?.lastErrorCode ?? null };
  });
  const successes = rows.map((r) => r.lastSuccessAt).filter((v): v is string => !!v).sort();
  let state: Freshness["state"];
  if (rows.every((r) => !r.lastSuccessAt && !r.backfillComplete)) state = "never";
  else if (rows.some((r) => !r.backfillComplete)) state = "partial";
  else if (rows.some((r) => !r.lastSuccessAt || now - Date.parse(r.lastSuccessAt) > STALE_MS || r.pausedUntil || r.lastErrorCode)) state = "stale";
  else state = "fresh";
  return { state, oldestSuccessAt: successes[0] ?? null, repositories: rows };
}

export type Facets = { repositories: { id: number; fullName: string }[]; authors: { login: string; count: number }[]; labels: { name: string; color: string | null; count: number }[]; assignees: { login: string; count: number }[]; executors: { name: string; count: number }[] };

/** Filter options, from the repositories the person may open and nowhere else. */
export async function listFacets(user: { id: number }): Promise<Facets> {
  const grants = await readableRepositories(user.id);
  const ids = grants.map((g) => g.id);
  if (ids.length === 0) return { repositories: [], authors: [], labels: [], assignees: [], executors: [] };
  const [authors, labels, assignees, people] = await Promise.all([
    prisma.prismPullRequest.groupBy({ by: ["authorLogin"], where: { repositoryId: { in: ids }, authorLogin: { not: null } }, _count: { _all: true }, orderBy: { _count: { authorLogin: "desc" } }, take: 100 }),
    prisma.prismPrLabel.groupBy({ by: ["name"], where: { pullRequest: { repositoryId: { in: ids } } }, _count: { _all: true }, _max: { color: true }, orderBy: { _count: { name: "desc" } }, take: 100 }),
    prisma.prismPrPerson.groupBy({ by: ["login"], where: { role: "assignee", pullRequest: { repositoryId: { in: ids } } }, _count: { _all: true }, orderBy: { _count: { login: "desc" } }, take: 100 }),
    prisma.prismExecutorPerson.findMany({ select: { ...EXECUTOR_NAME_SELECT, _count: { select: { executors: { where: { pullRequest: { repositoryId: { in: ids } } } } } } }, take: 1000 }),
  ]);
  return {
    repositories: grants.map((g) => ({ id: g.id, fullName: g.fullName })),
    authors: authors.map((a) => ({ login: a.authorLogin as string, count: a._count._all })),
    labels: labels.map((l) => ({ name: l.name, color: l._max.color, count: l._count._all })),
    assignees: assignees.map((a) => ({ login: a.login, count: a._count._all })),
    executors: people.map((x) => ({ name: executorName(x), count: x._count.executors })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** How many open pull requests the Assigned and Review Request lists hold for this person, counted with the lists' own conditions. `reviewRequests` is null without a linked GitHub account: that list cannot be answered. */
export async function countOpenForViews(user: Reader): Promise<{ assigned: number; reviewRequests: number | null }> {
  const grants = await readableRepositories(user.id);
  const count = async (view: ListView) => {
    const { base, needsLink } = await resolveSearch(user, view, "", { grants });
    return needsLink ? null : prisma.prismPullRequest.count({ where: { ...base, state: "open" } });
  };
  const [assigned, reviewRequests] = await Promise.all([count("assigned"), count("review-requests")]);
  return { assigned: assigned ?? 0, reviewRequests };
}
