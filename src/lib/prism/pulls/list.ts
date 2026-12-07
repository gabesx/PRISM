import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { resolveGithubIdentity, type GithubIdentity } from "../identity";
import { readableRepositories } from "../scope";
import { MAX_QUERY_LENGTH, parseQuery, type ParsedQuery, type SortKey } from "./search";

// The pull request list: ONE function every list, count, facet and personal view goes through. Authorization is not a step that can be forgotten
// here, it is the shape of the query: the repositories come from the person's active grants (readableRepositories: capability is checked by the
// caller's gate; grant, onboarded status and active installation are checked here, from the database, on every call), and EVERY query below is
// constrained to `repositoryId in <those ids>`, so nothing outside them can be listed, counted, searched, filtered or faceted.

export type ListView = "all" | "authored" | "assigned" | "review-requests";
const PER_PAGE_DEFAULT = 25;
const PER_PAGE_MAX = 50;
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
  identity: GithubIdentity | null;
  /** the search the list was filtered with, after parsing: unsupported parts are reported and were ignored */
  query: ParsedQuery;
  /** the search text as typed (at most 500 characters): what the search box shows and the links keep */
  queryText: string;
  freshness: Freshness;
};

const ORDER: Record<SortKey, Prisma.PrismPullRequestOrderByWithRelationInput[]> = {
  "updated-desc": [{ updatedAtSrc: "desc" }, { id: "desc" }],
  "updated-asc": [{ updatedAtSrc: "asc" }, { id: "asc" }],
  "created-desc": [{ createdAtSrc: "desc" }, { id: "desc" }],
  "created-asc": [{ createdAtSrc: "asc" }, { id: "asc" }],
  "comments-desc": [{ commentCount: { sort: "desc", nulls: "last" } }, { id: "desc" }],
  "comments-asc": [{ commentCount: { sort: "asc", nulls: "last" } }, { id: "asc" }],
};

const SELECT = {
  id: true, repositoryId: true, number: true, title: true, state: true, isDraft: true, authorLogin: true, authorType: true, reviewState: true, reviewDecision: true,
  checkState: true, checkTotal: true, checkPartial: true, commentCount: true, createdAtSrc: true, updatedAtSrc: true, closedAt: true, mergedAt: true, headRef: true, baseRef: true,
  repository: { select: { fullName: true } },
  labels: { select: { name: true, color: true }, orderBy: { name: "asc" as const } },
  people: { select: { role: true, login: true }, orderBy: { login: "asc" as const } },
  executor: { select: { person: { select: { name: true, user: { select: { name: true } } } } } },
} satisfies Prisma.PrismPullRequestSelect;

type Row = Prisma.PrismPullRequestGetPayload<{ select: typeof SELECT }>;

function toItem(r: Row): PrListItem {
  const who = (role: string) => r.people.filter((p) => p.role === role).map((p) => p.login);
  return {
    id: r.id, repositoryId: r.repositoryId, repository: r.repository.fullName, number: r.number, title: r.title, state: r.state as PrListItem["state"], isDraft: r.isDraft,
    authorLogin: r.authorLogin, authorType: r.authorType, reviewState: r.reviewState, reviewDecision: r.reviewDecision, checkState: r.checkState, checkTotal: r.checkTotal, checkPartial: r.checkPartial,
    commentCount: r.commentCount, labels: r.labels, assignees: who("assignee"), executorName: r.executor ? (r.executor.person.user?.name ?? r.executor.person.name) : null, requestedReviewers: who("requested_reviewer"), requestedTeams: who("requested_team"),
    createdAt: r.createdAtSrc.toISOString(), updatedAt: r.updatedAtSrc.toISOString(), closedAt: r.closedAt?.toISOString() ?? null, mergedAt: r.mergedAt?.toISOString() ?? null, headRef: r.headRef, baseRef: r.baseRef,
  };
}

/** A person token from the search (`octocat` or `@me`) as a condition on a login column and, for @me, the numeric GitHub id as well. */
function personTokens(tokens: string[], me: GithubIdentity | null): { keys: string[]; ids: bigint[]; meUnresolved: boolean } {
  const keys: string[] = [];
  const ids: bigint[] = [];
  let meUnresolved = false;
  for (const t of tokens) {
    if (t === "@me") {
      if (me?.status === "linked") {
        keys.push(me.loginKey);
        if (me.githubUserId) ids.push(me.githubUserId);
      } else meUnresolved = true;
    } else keys.push(t.toLowerCase());
  }
  return { keys, ids, meUnresolved };
}

const personOnPeople = (role: "assignee" | "requested_reviewer", p: { keys: string[]; ids: bigint[] }): Prisma.PrismPullRequestWhereInput => ({
  people: { some: { role, OR: [...(p.keys.length ? [{ loginKey: { in: p.keys } }] : []), ...(p.ids.length ? [{ githubId: { in: p.ids } }] : [])] } },
});

/** Pull requests whose executor is this person: set explicitly, or (nobody set) the author when `authorIsMe` says the GitHub author is them. */
const executedBy = (userId: number, authorIsMe: Prisma.PrismPullRequestWhereInput | null): Prisma.PrismPullRequestWhereInput => ({
  OR: [{ executor: { is: { person: { userId } } } }, ...(authorIsMe ? [{ AND: [{ executor: { is: null } }, authorIsMe] }] : [])],
});

const stripWildcards = (s: string) => s.replace(/[%_\\]/g, " ").trim();

export async function listPullRequests(user: { id: number; email: string }, params: ListParams): Promise<ListResult> {
  const perPage = Math.min(Math.max(1, Math.trunc(params.perPage ?? PER_PAGE_DEFAULT)), PER_PAGE_MAX);
  const page = Math.max(1, Math.trunc(params.page ?? 1));
  const query = parseQuery(params.q ?? "");
  const grants = await readableRepositories(user.id);
  const empty = (partial: Partial<ListResult>): ListResult => ({ view: params.view, hasAccess: grants.length > 0, tab: params.tab ?? "open", counts: { open: 0, closed: 0 }, total: 0, page, perPage, items: [], teamRequested: [], identity: null, query, queryText: (params.q ?? "").slice(0, MAX_QUERY_LENGTH), freshness: { state: "none", oldestSuccessAt: null, repositories: [] }, ...partial });
  if (grants.length === 0) return empty({ hasAccess: false });

  const freshness = await freshnessFor(grants.map((g) => ({ id: g.id, fullName: g.fullName })));
  // Which of MY repositories does the repo: filter select? Only ever a subset of them.
  let repoIds = grants.map((g) => g.id);
  if (query.repos.length) {
    const wanted = new Set(query.repos);
    repoIds = grants.filter((g) => wanted.has(g.fullName.toLowerCase()) || wanted.has(g.fullName.toLowerCase().split("/")[1])).map((g) => g.id);
  }

  const needsMe = params.view !== "all" || [query.authors, query.assignees, query.reviewRequested].some((l) => l.includes("@me"));
  const identity = needsMe ? await resolveGithubIdentity(user) : null;
  const authors = personTokens(query.authors, identity);
  const assignees = personTokens(query.assignees, identity);
  const requested = personTokens(query.reviewRequested, identity);
  const mine = personTokens(["@me"], identity);
  // A personal view or an @me filter without a verified GitHub identity must NOT quietly return "nothing": it returns an explanation.
  // The Assigned view does not need a GitHub identity for explicit executor assignments, and `assignee:@me` also matches the executor mapping, so neither is cut short here.
  if (identity?.status === "unlinked" && ((params.view !== "all" && params.view !== "assigned") || authors.meUnresolved || requested.meUnresolved)) return empty({ identity, freshness });

  const and: Prisma.PrismPullRequestWhereInput[] = [];
  const author = (p: { keys: string[]; ids: bigint[] }): Prisma.PrismPullRequestWhereInput => ({ OR: [...(p.keys.length ? [{ authorKey: { in: p.keys } }] : []), ...(p.ids.length ? [{ authorGithubId: { in: p.ids } }] : [])] });
  if (params.view === "authored") and.push(author(mine));
  // Assigned to me = I am the EXECUTOR: the person set on the pull request in the dashboard or, when nobody was set, the author when that GitHub account is me.
  if (params.view === "assigned") and.push(executedBy(user.id, identity?.status === "linked" ? author(mine) : null));
  if (params.view === "review-requests") and.push(personOnPeople("requested_reviewer", mine));
  if (authors.keys.length || authors.ids.length) and.push(author(authors));
  if (assignees.keys.length || assignees.ids.length || query.assignees.includes("@me")) {
    // `assignee:` matches the GitHub assignee and the dashboard executor (by account name; `@me` also by my own account).
    const names = query.assignees.filter((t) => t !== "@me");
    const byExecutor: Prisma.PrismPullRequestWhereInput[] = [
      ...(query.assignees.includes("@me") ? [{ executor: { is: { person: { userId: user.id } } } }] : []),
      ...names.flatMap((n) => {
        const eq = { equals: n, mode: "insensitive" as const };
        return [{ executor: { is: { person: { OR: [{ name: eq }, { user: { name: eq } }] } } } }];
      }),
    ];
    and.push({ OR: [...(assignees.keys.length || assignees.ids.length ? [personOnPeople("assignee", assignees)] : []), ...byExecutor] });
  }
  if (query.executors.length) {
    // `done-by:` is the dashboard executor only: an account or free-text name (any case), `@me` (my own account), or `none` (nobody set).
    and.push({
      OR: query.executors.map((n): Prisma.PrismPullRequestWhereInput => {
        if (n === "@me") return { executor: { is: { person: { userId: user.id } } } };
        if (n === "none") return { executor: { is: null } };
        const eq = { equals: n, mode: "insensitive" as const };
        return { executor: { is: { person: { OR: [{ name: eq }, { user: { name: eq } }] } } } };
      }),
    });
  }
  if (requested.keys.length || requested.ids.length) and.push(personOnPeople("requested_reviewer", requested));
  if (query.labels.length) and.push({ OR: query.labels.map((name) => ({ labels: { some: { name: { equals: name, mode: "insensitive" as const } } } })) });
  if (query.review) and.push({ reviewState: query.review });
  if (query.draft !== null) and.push({ isDraft: query.draft });
  // A term made only of LIKE wildcards ("%", "_", "\\") means nothing literal: it matches nothing, rather than silently becoming "match everything".
  if (query.text.some((t) => t.trim() !== "" && stripWildcards(t) === "")) and.push({ id: -1 });
  for (const term of query.text.map(stripWildcards).filter(Boolean)) {
    const n = /^#?(\d{1,9})$/.exec(term);
    and.push({ OR: [{ title: { contains: term, mode: "insensitive" } }, ...(query.inTitleOnly ? [] : [{ authorLogin: { contains: term, mode: "insensitive" as const } }, { headRef: { contains: term, mode: "insensitive" as const } }]), ...(n ? [{ number: Number(n[1]) }] : [])] });
  }
  const base: Prisma.PrismPullRequestWhereInput = { repositoryId: { in: repoIds }, ...(and.length ? { AND: and } : {}) };

  const closedStates = ["closed", "merged"];
  const [openCount, closedCount] = await Promise.all([
    prisma.prismPullRequest.count({ where: { ...base, state: "open" } }),
    prisma.prismPullRequest.count({ where: { ...base, state: { in: closedStates } } }),
  ]);
  // The tab shown: an explicit state in the search wins over the tab parameter.
  const tab: "open" | "closed" = query.state ? (query.state === "open" ? "open" : "closed") : (params.tab ?? "open");
  const stateWhere: Prisma.PrismPullRequestWhereInput = query.state === "merged" ? { state: "merged" } : query.state === "closed" ? { state: "closed" } : tab === "open" ? { state: "open" } : { state: { in: closedStates } };
  const where = { ...base, ...stateWhere };
  const [rows, total] = await Promise.all([
    prisma.prismPullRequest.findMany({ where, select: SELECT, orderBy: ORDER[query.sort ?? "updated-desc"], skip: (page - 1) * perPage, take: perPage }),
    prisma.prismPullRequest.count({ where }),
  ]);

  let teamRequested: PrListItem[] = [];
  if (params.view === "review-requests") {
    const teams = await prisma.prismPullRequest.findMany({
      where: { repositoryId: { in: repoIds }, state: "open", people: { some: { role: "requested_team" } }, NOT: { people: { some: { role: "requested_reviewer", OR: [{ loginKey: { in: mine.keys } }, ...(mine.ids.length ? [{ githubId: { in: mine.ids } }] : [])] } } } },
      select: SELECT, orderBy: ORDER["updated-desc"], take: 25,
    });
    teamRequested = teams.map(toItem);
  }
  return { view: params.view, hasAccess: true, tab, counts: { open: openCount, closed: closedCount }, total, page, perPage, items: rows.map(toItem), teamRequested, identity, query, queryText: (params.q ?? "").slice(0, MAX_QUERY_LENGTH), freshness };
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
    prisma.prismExecutorPerson.findMany({ select: { name: true, user: { select: { name: true } }, _count: { select: { executors: { where: { pullRequest: { repositoryId: { in: ids } } } } } } }, take: 1000 }),
  ]);
  return {
    repositories: grants.map((g) => ({ id: g.id, fullName: g.fullName })),
    authors: authors.map((a) => ({ login: a.authorLogin as string, count: a._count._all })),
    labels: labels.map((l) => ({ name: l.name, color: l._max.color, count: l._count._all })),
    assignees: assignees.map((a) => ({ login: a.login, count: a._count._all })),
    executors: people.map((x) => ({ name: x.user?.name ?? x.name, count: x._count.executors })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
