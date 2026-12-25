import type { Prisma } from "@prisma/client";
import type { GithubIdentity } from "../identity";
import type { ListView } from "./list";
import type { CheckFilter, ParsedQuery, Terms } from "./search";

// The search and the view as one database condition. PURE (no database): the caller supplies the repositories the person may read, and every condition
// built here is limited to them.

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

export const personOnPeople = (role: "assignee" | "requested_reviewer", p: { keys: string[]; ids: bigint[] }): Prisma.PrismPullRequestWhereInput => ({
  people: { some: { role, OR: [...(p.keys.length ? [{ loginKey: { in: p.keys } }] : []), ...(p.ids.length ? [{ githubId: { in: p.ids } }] : [])] } },
});

/** Pull requests whose executor is this person: set explicitly, or (nobody set) the author when `authorIsMe` says the GitHub author is them. */
const executedBy = (userId: number, authorIsMe: Prisma.PrismPullRequestWhereInput | null): Prisma.PrismPullRequestWhereInput => ({
  OR: [{ executor: { is: { person: { userId } } } }, ...(authorIsMe ? [{ AND: [{ executor: { is: null } }, authorIsMe] }] : [])],
});

/**
 * LIKE's own characters, escaped, so they are searched for literally ("fix_login" is not "fixXlogin", "%" is not "everything"). Prisma does not do this, and it
 * uses ILIKE for a case-insensitive `equals` as well as for `contains`, so both need it. Plain `in` and `equals` do not.
 */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, "\\$&");

type Where = Prisma.PrismPullRequestWhereInput;
const DATE_COLUMN = { created: "createdAtSrc", updated: "updatedAtSrc", closed: "closedAt", merged: "mergedAt" } as const;
const CHECK_STATES: Record<CheckFilter, string[]> = { success: ["success"], failure: ["failure", "error"], pending: ["pending", "expected"], none: ["none"] };

/** A dashboard thread that is still open: its first comment is not resolved, and something of it is still there to read. */
export const OPEN_THREAD: Prisma.PrismPrNoteWhereInput = { parentId: null, resolvedAt: null, OR: [{ deletedAt: null }, { replies: { some: { deletedAt: null } } }] };

const insensitive = (v: string) => ({ equals: escapeLike(v), mode: "insensitive" as const });
/** A branch name, or with an ending `*` everything that starts with the rest. */
const branch = (v: string) => (v.endsWith("*") ? { startsWith: escapeLike(v.slice(0, -1)), mode: "insensitive" as const } : insensitive(v));

/**
 * The repeatable operators as conditions: `any` (one of the values matches) and `none` (not one of them does). In SQL, NOT over an empty column is neither
 * true nor false, so an exclusion on a column that can be empty says explicitly that empty passes: a pull request without an author is not by octocat.
 */
function termConditions({ identity, userId, author }: { identity: GithubIdentity | null; userId: number; author: (p: { keys: string[]; ids: bigint[] }) => Where }) {
  const has = (p: { keys: string[]; ids: bigint[] }) => p.keys.length + p.ids.length > 0;
  const named = (n: string): Where => ({ executor: { is: { person: { OR: [{ name: insensitive(n) }, { user: { name: insensitive(n) } }] } } } });
  const byMe: Where = { executor: { is: { person: { userId } } } };
  const notNamed = (n: string): Where => ({ OR: [{ executor: { is: null } }, { executor: { is: { person: { AND: [{ NOT: { name: insensitive(n) } }, { OR: [{ user: { is: null } }, { user: { is: { NOT: { name: insensitive(n) } } } }] }] } } } }] });
  const notByMe: Where = { OR: [{ executor: { is: null } }, { executor: { is: { person: { OR: [{ userId: null }, { userId: { not: userId } }] } } } }] };
  const reviewedBy = (tokens: string[]): Where | null => {
    const p = personTokens(tokens, identity);
    return has(p) ? { reviews: { some: { OR: [...p.keys.map((k) => ({ authorLogin: insensitive(k) })), ...(p.ids.length ? [{ authorGithubId: { in: p.ids } }] : [])] } } } : null;
  };
  const labelled = (names: string[]): Where => ({ labels: { some: { OR: names.map((name) => ({ name: insensitive(name) })) } } });
  const checkIn = (c: CheckFilter[]) => c.flatMap((x) => CHECK_STATES[x]);

  const any = (t: Terms): Where[] => {
    const out: Where[] = [];
    const authors = personTokens(t.authors, identity);
    const assignees = personTokens(t.assignees, identity);
    const requested = personTokens(t.reviewRequested, identity);
    if (has(authors)) out.push(author(authors));
    // `assignee:` matches the GitHub assignee and the dashboard executor (by account name; `@me` also by my own account).
    if (t.assignees.length) out.push({ OR: [...(has(assignees) ? [personOnPeople("assignee", assignees)] : []), ...t.assignees.map((n) => (n === "@me" ? byMe : named(n)))] });
    // `done-by:` is the dashboard executor only: an account or free-text name (any case), `@me` (my own account), or `none` (nobody set).
    if (t.executors.length) out.push({ OR: t.executors.map((n) => (n === "@me" ? byMe : n === "none" ? { executor: { is: null } } : named(n))) });
    if (has(requested)) out.push(personOnPeople("requested_reviewer", requested));
    const reviewed = reviewedBy(t.reviewedBy);
    if (reviewed) out.push(reviewed);
    if (t.labels.length) out.push(labelled(t.labels));
    if (t.bases.length) out.push({ OR: t.bases.map((v) => ({ baseRef: branch(v) })) });
    if (t.heads.length) out.push({ OR: t.heads.map((v) => ({ headRef: branch(v) })) });
    if (t.milestones.length) out.push({ OR: t.milestones.map((v) => ({ milestoneTitle: v.toLowerCase() === "none" ? null : insensitive(v) })) });
    if (t.checks.length) out.push({ OR: [{ checkState: { in: checkIn(t.checks) } }, ...(t.checks.includes("none") ? [{ checkState: null }] : [])] });
    return out;
  };

  const none = (t: Terms): Where[] => {
    const out: Where[] = [];
    const authors = personTokens(t.authors, identity);
    const assignees = personTokens(t.assignees, identity);
    const requested = personTokens(t.reviewRequested, identity);
    if (authors.keys.length) out.push({ OR: [{ authorKey: null }, { authorKey: { notIn: authors.keys } }] });
    if (authors.ids.length) out.push({ OR: [{ authorGithubId: null }, { authorGithubId: { notIn: authors.ids } }] });
    if (has(assignees)) out.push({ NOT: personOnPeople("assignee", assignees) });
    out.push(...t.assignees.map((n) => (n === "@me" ? notByMe : notNamed(n))));
    out.push(...t.executors.map((n) => (n === "@me" ? notByMe : n === "none" ? { executor: { isNot: null } } : notNamed(n))));
    if (has(requested)) out.push({ NOT: personOnPeople("requested_reviewer", requested) });
    const reviewed = reviewedBy(t.reviewedBy);
    if (reviewed) out.push({ NOT: reviewed });
    if (t.labels.length) out.push({ NOT: labelled(t.labels) });
    out.push(...t.bases.map((v) => ({ OR: [{ baseRef: null }, { NOT: { baseRef: branch(v) } }] })));
    out.push(...t.heads.map((v) => ({ OR: [{ headRef: null }, { NOT: { headRef: branch(v) } }] })));
    out.push(...t.milestones.map((v): Where => (v.toLowerCase() === "none" ? { milestoneTitle: { not: null } } : { OR: [{ milestoneTitle: null }, { NOT: { milestoneTitle: insensitive(v) } }] })));
    if (t.checks.length) {
      const states = { checkState: { notIn: checkIn(t.checks) } };
      out.push(t.checks.includes("none") ? states : { OR: [{ checkState: null }, states] }); // no state at all is "none"
    }
    return out;
  };
  return { any, none };
}

/** The state to list: an explicit one in the search wins over the tab. */
export function stateOf(query: ParsedQuery, tab: "open" | "closed"): { tab: "open" | "closed"; where: Where } {
  if (query.state) return { tab: query.state === "open" ? "open" : "closed", where: { state: query.state } };
  return { tab, where: tab === "open" ? { state: "open" } : { state: { in: ["closed", "merged"] } } };
}

export type WhereInput = { query: ParsedQuery; view: ListView; identity: GithubIdentity | null; userId: number; repoIds: number[]; /** ids of the pull requests changed since this person last opened them; needed only for `is:unseen` */ unseenIds?: number[] };
export type BuiltWhere = {
  /** the search and the view, in the given repositories (the state, open or closed, is added by the caller) */
  base: Prisma.PrismPullRequestWhereInput;
  /** the search alone, without the view's own condition */
  filters: Prisma.PrismPullRequestWhereInput;
  mine: { keys: string[]; ids: bigint[] };
  /** a personal view or an @me filter that cannot be answered without a linked GitHub account: explain it, never answer "nothing" */
  needsLink: boolean;
};

export function buildWhere({ query, view, identity, userId, repoIds, unseenIds = [] }: WhereInput): BuiltWhere {
  const mine = personTokens(["@me"], identity);
  // The Assigned view does not need a GitHub identity for explicit executor assignments, and `assignee:@me` also matches the executor mapping, so neither is cut short here.
  const asksForMe = [query, query.not].some((t) => [t.authors, t.reviewRequested, t.reviewedBy].some((l) => l.includes("@me")));
  const needsLink = identity?.status === "unlinked" && ((view !== "all" && view !== "assigned") || asksForMe);

  const author = (p: { keys: string[]; ids: bigint[] }): Prisma.PrismPullRequestWhereInput => ({ OR: [...(p.keys.length ? [{ authorKey: { in: p.keys } }] : []), ...(p.ids.length ? [{ authorGithubId: { in: p.ids } }] : [])] });
  const forView: Prisma.PrismPullRequestWhereInput[] = [];
  if (view === "authored") forView.push(author(mine));
  // Assigned to me = I am the EXECUTOR: the person set on the pull request in the dashboard or, when nobody was set, the author when that GitHub account is me.
  if (view === "assigned") forView.push(executedBy(userId, identity?.status === "linked" ? author(mine) : null));
  if (view === "review-requests") forView.push(personOnPeople("requested_reviewer", mine));

  const { any, none } = termConditions({ identity, userId, author });
  const and: Where[] = [...any(query), ...none(query.not)];
  if (query.review) and.push({ reviewState: query.review });
  if (query.notReviews.length) and.push({ reviewState: { notIn: query.notReviews } });
  if (query.draft !== null) and.push({ isDraft: query.draft });
  for (const d of query.dates) and.push({ [DATE_COLUMN[d.field]]: { ...(d.from ? { gte: d.from } : {}), ...(d.before ? { lt: d.before } : {}) } });
  if (query.unseen) and.push({ id: { in: unseenIds } });
  if (query.unresolved) and.push({ notes: { some: OPEN_THREAD } });
  for (const raw of query.text) {
    const term = raw.trim();
    if (term === "") continue;
    const n = /^#?(\d{1,9})$/.exec(term);
    const like = { contains: escapeLike(term), mode: "insensitive" as const };
    and.push({ OR: [{ title: like }, ...(query.inTitleOnly ? [] : [{ authorLogin: like }, { headRef: like }]), ...(n ? [{ number: Number(n[1]) }] : [])] });
  }
  const limited = (parts: Prisma.PrismPullRequestWhereInput[]): Prisma.PrismPullRequestWhereInput => ({ repositoryId: { in: repoIds }, ...(parts.length ? { AND: parts } : {}) });
  return { base: limited([...forView, ...and]), filters: limited(and), mine, needsLink };
}
