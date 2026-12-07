import { parseScmMeta, type ScmCompactMeta } from "./scmMeta";

// Events page — pure GitHub-activity aggregation.
//
// Everything is author-attributed via the GitHub roster (author_handle → roster
// login). Per the product decisions:
//   • MR Approved  = the author's own PRs that received a review (first_review_at).
//   • Total Pushes = commit count (the sync stores commits, not push events).
//   • LoC Updated  = Σ min(additions, deletions) per PR (lines rewritten).
// Line-of-code figures come from PR metadata (additions/deletions); commits do
// not carry line stats. Commit dates are person-level (commits are not linked to
// individual PRs in the data model).

export type EventsActivityRow = {
  kind: string;
  state: string | null;
  title: string | null;
  url: string | null;
  authorHandle: string | null;
  occurredAt: Date;
  metadata: string | ScmCompactMeta | null;
  repositoryId: number | null;
  repositoryFullName: string | null;
};

/** Per-(login) commit aggregate, pre-computed in SQL to avoid pulling commit rows. */
export type CommitAggregate = {
  login: string;
  repositoryId: number | null;
  count: number;
  lastAt: Date | null;
};

export type EventsRosterMember = {
  id: number;
  name: string;
  division: string;
  githubLogin: string | null;
};

export type EventsPerson = {
  login: string;
  name: string; // roster name when mapped, else "@login"
  userId: number | null;
  division: string | null;
  mapped: boolean;
  mrCreated: number;
  mrApproved: number;
  totalRepos: number;
  totalPushes: number;
  totalEvents: number;
  locAdded: number;
  locRemoved: number;
  locUpdated: number;
  comments: number;
};

export type EventsMrDetail = {
  id: string;
  number: number | null;
  title: string;
  url: string | null;
  repo: string | null;
  state: string | null;
  reviewed: boolean;
  locAdded: number;
  locRemoved: number;
  locUpdated: number;
  createdDate: string | null; // Y-m-d
  closeDate: string | null; // merged_at, Y-m-d
  ageDays: number | null; // (merged ?? end) − created, whole days
};

export type EventsUserDetail = {
  login: string;
  timing: {
    first_mr_created: string | null;
    last_commit_date: string | null;
    last_mr_close: string | null;
    avg_age_days: number | null; // over merged MRs
  };
  mrs: EventsMrDetail[];
};

const norm = (v: string | null | undefined): string | null => {
  const t = (v ?? "").trim().toLowerCase();
  return t || null;
};

function parseMeta(metadata: EventsActivityRow["metadata"]): Record<string, unknown> {
  return parseScmMeta(metadata);
}

function toNum(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function toDate(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function hasReview(meta: Record<string, unknown>): boolean {
  const raw = meta.first_review_at;
  return typeof raw === "string" && !Number.isNaN(new Date(raw).getTime());
}

const isPr = (kind: string) => kind === "pr" || kind === "mr";
const ymd = (d: Date | null): string | null => (d ? d.toISOString().slice(0, 10) : null);

type Acc = {
  mrCreated: number;
  mrApproved: number;
  totalPushes: number;
  totalEvents: number;
  locAdded: number;
  locRemoved: number;
  locUpdated: number;
  comments: number;
  repos: Set<number | string>;
};

function emptyAcc(): Acc {
  return {
    mrCreated: 0,
    mrApproved: 0,
    totalPushes: 0,
    totalEvents: 0,
    locAdded: 0,
    locRemoved: 0,
    locUpdated: 0,
    comments: 0,
    repos: new Set(),
  };
}

function addRepo(acc: Acc, row: Pick<EventsActivityRow, "repositoryId" | "repositoryFullName">) {
  if (row.repositoryId != null) acc.repos.add(row.repositoryId);
  else if (row.repositoryFullName) acc.repos.add(row.repositoryFullName);
}

/**
 * Aggregate GitHub activity into one row per author (login). PR-derived metrics
 * count PRs whose `created_at` falls in [start, end]; commit counts come from the
 * pre-aggregated `commits`. Authors with no roster mapping still appear (as
 * "@login", mapped: false).
 */
export function buildEventsSummary(args: {
  rows: EventsActivityRow[]; // non-commit activity (pr/issue/comment) in range
  commits: CommitAggregate[];
  roster: EventsRosterMember[];
  start: Date;
  end: Date;
}): EventsPerson[] {
  const { rows, commits, roster, start, end } = args;
  const memberByLogin = new Map<string, EventsRosterMember>();
  for (const m of roster) {
    const l = norm(m.githubLogin);
    if (l) memberByLogin.set(l, m);
  }

  const acc = new Map<string, Acc>();
  const get = (login: string): Acc => {
    let a = acc.get(login);
    if (!a) {
      a = emptyAcc();
      acc.set(login, a);
    }
    return a;
  };

  const inRange = (d: Date | null) => d != null && d >= start && d <= end;

  for (const row of rows) {
    const login = norm(row.authorHandle);
    if (!login) continue;
    const a = get(login);
    a.totalEvents++;
    addRepo(a, row);

    if (isPr(row.kind)) {
      const meta = parseMeta(row.metadata);
      const created = toDate(meta.created_at);
      // "MR Created" is keyed on creation date; PRs merged in-window but created
      // earlier still contribute to events/repos, not to MR/LoC counts.
      if (created == null || inRange(created)) {
        a.mrCreated++;
        const add = toNum(meta.additions);
        const del = toNum(meta.deletions);
        a.locAdded += add;
        a.locRemoved += del;
        a.locUpdated += Math.min(add, del);
        if (hasReview(meta)) a.mrApproved++;
      }
    } else if (row.kind === "comment") {
      a.comments++;
    }
  }

  for (const c of commits) {
    if (!c.login) continue;
    const a = get(c.login);
    a.totalPushes += c.count;
    a.totalEvents += c.count;
    if (c.repositoryId != null) a.repos.add(c.repositoryId);
  }

  return [...acc.entries()]
    .map(([login, a]): EventsPerson => {
      const member = memberByLogin.get(login);
      return {
        login,
        name: member?.name ?? `@${login}`,
        userId: member?.id ?? null,
        division: member?.division ?? null,
        mapped: Boolean(member),
        mrCreated: a.mrCreated,
        mrApproved: a.mrApproved,
        totalRepos: a.repos.size,
        totalPushes: a.totalPushes,
        totalEvents: a.totalEvents,
        locAdded: a.locAdded,
        locRemoved: a.locRemoved,
        locUpdated: a.locUpdated,
        comments: a.comments,
      };
    })
    .sort((x, y) => y.totalEvents - x.totalEvents || x.name.localeCompare(y.name));
}

/** Per-MR drill-down for one author, plus person-level timing aggregates. */
export function buildUserDetail(args: {
  rows: EventsActivityRow[];
  commits: CommitAggregate[];
  login: string;
  end: Date;
}): EventsUserDetail {
  const { rows, commits, end } = args;
  const login = norm(args.login) ?? "";

  const mrs: EventsMrDetail[] = rows
    .filter((r) => isPr(r.kind) && norm(r.authorHandle) === login)
    .map((r) => {
      const meta = parseMeta(r.metadata);
      const created = toDate(meta.created_at);
      const merged = toDate(meta.merged_at);
      const add = toNum(meta.additions);
      const del = toNum(meta.deletions);
      const number = typeof meta.number === "number" ? meta.number : null;
      const ageDays =
        created == null
          ? null
          : Math.max(0, Math.round(((merged ?? end).getTime() - created.getTime()) / 86_400_000));
      return {
        id: number != null ? `#${number}` : r.url ?? r.title ?? "(unknown)",
        number,
        title: r.title ?? "(untitled)",
        url: r.url,
        repo: r.repositoryFullName,
        state: r.state,
        reviewed: hasReview(meta),
        locAdded: add,
        locRemoved: del,
        locUpdated: Math.min(add, del),
        createdDate: ymd(created),
        closeDate: ymd(merged),
        ageDays,
      };
    })
    .sort((a, b) => (b.createdDate ?? "").localeCompare(a.createdDate ?? ""));

  const createdDates = mrs.map((m) => m.createdDate).filter((d): d is string => d != null);
  const closeDates = mrs.map((m) => m.closeDate).filter((d): d is string => d != null);
  const ages = mrs.map((m) => (m.closeDate != null ? m.ageDays : null)).filter((n): n is number => n != null);
  const lastCommit = commits
    .filter((c) => c.login === login)
    .map((c) => c.lastAt)
    .filter((d): d is Date => d != null)
    .sort((a, b) => b.getTime() - a.getTime())[0];

  return {
    login,
    timing: {
      first_mr_created: createdDates.length ? createdDates.reduce((a, b) => (a < b ? a : b)) : null,
      last_commit_date: lastCommit ? ymd(lastCommit) : null,
      last_mr_close: closeDates.length ? closeDates.reduce((a, b) => (a > b ? a : b)) : null,
      avg_age_days: ages.length ? Math.round((ages.reduce((s, n) => s + n, 0) / ages.length) * 10) / 10 : null,
    },
    mrs,
  };
}
