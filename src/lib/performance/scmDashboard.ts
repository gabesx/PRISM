import { authorInScope, normalizeGithubLogin as normalizeLogin } from "./scmScope";
import { syncAgeLabel } from "./dates";
import { parseScmMeta, type ScmCompactMeta } from "./scmMeta";

export type ScmDashboardRow = {
  kind: string;
  state: string | null;
  title: string | null;
  url: string | null;
  provider: string;
  authorEmail: string | null;
  authorName: string | null;
  authorHandle: string | null;
  occurredAt: Date;
  metadata: string | ScmCompactMeta | null;
  repository: { fullName: string | null } | null;
};

export type RosterFilterMember = {
  id: number;
  name: string;
  division: string;
  githubLogin: string | null;
};

export type MetricCard = {
  key: string;
  label: string;
  value: number;
  previous: number;
  change_pct: number | null;
  sparkline: number[];
  /** lower is better (e.g. cycle time) */
  invert_delta?: boolean;
};

export type ReviewHealth = {
  merged: number; // merged PRs in the current period
  reviewed: number; // of those, with a recorded first review before merge
  unreviewed: number;
  coverage_pct: number | null; // reviewed / merged (%), null when no merges
  unreviewed_pct: number | null;
  prev_coverage_pct: number | null;
  coverage_pts_change: number | null; // current − prior coverage, in points
  unreviewed_items: ReviewLoadItem[]; // merged-without-review PRs, for drill-down
};

export type ReviewLoadItem = {
  title: string;
  url: string | null;
  repo: string | null;
};

export type ReviewLoadEntry = {
  login: string;
  name: string; // roster name when the login is mapped, else "@login"
  division: string | null;
  reviews: number; // distinct PRs reviewed in the period
  mapped: boolean;
  items: ReviewLoadItem[]; // the PRs this person reviewed (for drill-down)
};

/** [repository full name, work-item count] for every repo active in the period. */
export type RepoDistributionEntry = [string, number];

/** A single work item (PR/issue) referenced from a drill-down list. */
export type WorkItem = {
  title: string;
  url: string | null;
  repo: string | null;
  status: "done" | "in progress";
};

/** A recurring word in work-item titles, with the items that mention it. */
export type TopicEntry = {
  topic: string;
  count: number;
  items: WorkItem[];
};

export type ContributorEntry = {
  name: string;
  done: number; // merged PRs + closed issues authored in the period
  inProgress: number; // open PRs + issues currently in flight
  total: number;
  items: WorkItem[]; // the PRs/issues this person authored (for drill-down)
};

/** An open PR that has been sitting open long enough to warrant a follow-up. */
export type StalePr = {
  title: string;
  url: string | null;
  repo: string | null;
  author: string; // display name, falling back to handle
  authorHandle: string | null;
  ageDays: number; // whole days open (now − created_at)
  reviewed: boolean; // has a first review on record (waiting on author vs reviewer)
};

/** PRs open at least this many days are surfaced for follow-up. */
export const STALE_PR_DAYS = 3;

export type ScmDashboardPayload = {
  period: { start_date: string; end_date: string };
  previous_period: { start_date: string; end_date: string };
  sync: { at: string | null; label: string };
  filters: {
    divisions: string[];
    people: Array<{ id: number; name: string; division: string; githubLogin: string | null }>;
    division: string | null;
    person_id: number | null;
  };
  cards: MetricCard[];
  pr_cycle_time: {
    open_to_first_review_hours: number | null;
    open_to_first_review_previous: number | null;
    open_to_first_review_change_pct: number | null;
    first_review_to_merge_hours: number | null;
    first_review_to_merge_previous: number | null;
    first_review_to_merge_change_pct: number | null;
    sample_current: number;
    sample_previous: number;
  };
  tasks_done: Array<{
    id: string;
    title: string;
    status: string;
    assignee: string;
    source: string;
    updated_at: string;
    url: string | null;
  }>;
  tasks_in_progress: Array<{
    id: string;
    title: string;
    status: string;
    assignee: string;
    source: string;
    updated_at: string;
    url: string | null;
  }>;
  unmapped_authors: number;
  review_health: ReviewHealth;
  review_load: ReviewLoadEntry[];
  /** Every repo with work items in the period (full list, not a sample). */
  repo_distribution: RepoDistributionEntry[];
  /** Every contributor with work items in the period (full list, not a sample). */
  contributors: ContributorEntry[];
  /** Recurring words in work-item titles across the full period. */
  topics: TopicEntry[];
  /** Currently-open PRs sitting open ≥ STALE_PR_DAYS, oldest first (as of last sync). */
  stale_prs: StalePr[];
  /** Age threshold (days) used to flag a PR as stale. */
  stale_pr_threshold_days: number;
};

function parseMeta(metadata: ScmDashboardRow["metadata"]): Record<string, unknown> {
  return parseScmMeta(metadata);
}

function createdAt(row: ScmDashboardRow): Date | null {
  const meta = parseMeta(row.metadata);
  const raw = meta.created_at;
  if (typeof raw !== "string") return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

function inRange(d: Date, start: Date, end: Date): boolean {
  const t = d.getTime();
  return t >= start.getTime() && t <= end.getTime();
}

// A merged PR counts as "reviewed" when the sync recorded a first review before
// merge (metadata.first_review_at). Absent = merged with no review on record.
function hasFirstReview(row: ScmDashboardRow): boolean {
  const raw = parseMeta(row.metadata).first_review_at;
  if (typeof raw !== "string") return false;
  return !Number.isNaN(new Date(raw).getTime());
}

// Distinct non-author reviewer logins captured on a PR (sync metadata.reviewers).
function parseReviewers(metadata: ScmDashboardRow["metadata"]): string[] {
  const raw = parseMeta(metadata).reviewers;
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

function dayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function percentChange(current: number, previous: number): number | null {
  if (previous === 0 || previous < 0.1) return current === 0 && previous === 0 ? 0 : null;
  const pct = Math.round(((current - previous) / previous) * 1000) / 10;
  if (pct > 999) return 999;
  if (pct < -999) return -999;
  return pct;
}

function stageHours(row: ScmDashboardRow): { openToReview: number; reviewToMerge: number } | null {
  const meta = parseMeta(row.metadata);
  const created = typeof meta.created_at === "string" ? new Date(meta.created_at) : null;
  const first = typeof meta.first_review_at === "string" ? new Date(meta.first_review_at) : null;
  const merged =
    typeof meta.merged_at === "string" ? new Date(meta.merged_at) : row.occurredAt;
  if (!created || !first || Number.isNaN(created.getTime()) || Number.isNaN(first.getTime())) return null;
  if (Number.isNaN(merged.getTime())) return null;
  const openToReview = (first.getTime() - created.getTime()) / (1000 * 60 * 60);
  const reviewToMerge = (merged.getTime() - first.getTime()) / (1000 * 60 * 60);
  if (openToReview < 0 || reviewToMerge < 0) return null;
  return { openToReview, reviewToMerge };
}

export function previousPeriod(start: Date, end: Date): { start: Date; end: Date } {
  const spanMs = end.getTime() - start.getTime();
  const prevEnd = new Date(start.getTime() - 1);
  const prevStart = new Date(prevEnd.getTime() - spanMs);
  return { start: prevStart, end: prevEnd };
}

function buildLoginMap(members: RosterFilterMember[]): Map<string, RosterFilterMember> {
  const map = new Map<string, RosterFilterMember>();
  for (const member of members) {
    const login = normalizeLogin(member.githubLogin);
    if (login) map.set(login, member);
  }
  return map;
}

export function rowMatchesRosterFilter(
  row: ScmDashboardRow,
  loginMap: Map<string, RosterFilterMember>,
  division: string | null,
  personId: number | null
): boolean {
  if (!division && !personId) return true;
  const login = normalizeLogin(row.authorHandle);
  const member = login ? loginMap.get(login) : undefined;
  if (!member) return false;
  if (division && member.division !== division) return false;
  if (personId && member.id !== personId) return false;
  return true;
}

type PeriodMetrics = {
  prs_merged: number;
  commits: number;
  tasks_closed: number;
  throughput: number;
  cycle_days: number;
  created: number;
  daily: {
    prs_merged: Map<string, number>;
    commits: Map<string, number>;
    tasks_closed: Map<string, number>;
    throughput: Map<string, number>;
    created: Map<string, number>;
  };
};

function bumpDaily(map: Map<string, number>, date: Date) {
  const key = dayKey(date);
  map.set(key, (map.get(key) ?? 0) + 1);
}

// `commitDaily` (day → count) is pre-aggregated in SQL, since commits are only
// ever a count + sparkline and pulling every commit row was ~half the payload.
function computePeriodMetrics(
  rows: ScmDashboardRow[],
  start: Date,
  end: Date,
  commitDaily: Map<string, number>
): PeriodMetrics {
  const daily = {
    prs_merged: new Map<string, number>(),
    commits: new Map<string, number>(),
    tasks_closed: new Map<string, number>(),
    throughput: new Map<string, number>(),
    created: new Map<string, number>(),
  };

  let prs_merged = 0;
  let commits = 0;
  let tasks_closed = 0;
  let created = 0;
  const cycleHours: number[] = [];

  // Commits: slice the SQL day-buckets down to this period.
  for (const cursor = new Date(start); cursor.getTime() <= end.getTime(); cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const key = dayKey(cursor);
    const n = commitDaily.get(key);
    if (n) {
      commits += n;
      daily.commits.set(key, n);
    }
  }

  for (const row of rows) {
    const isPr = row.kind === "pr" || row.kind === "mr";
    const isIssue = row.kind === "issue";

    if (isPr && row.state === "merged" && inRange(row.occurredAt, start, end)) {
      prs_merged++;
      bumpDaily(daily.prs_merged, row.occurredAt);
      bumpDaily(daily.throughput, row.occurredAt);

      const opened = createdAt(row);
      if (opened) {
        cycleHours.push((row.occurredAt.getTime() - opened.getTime()) / (1000 * 60 * 60));
      }
    }

    if (isIssue && row.state === "closed" && inRange(row.occurredAt, start, end)) {
      tasks_closed++;
      bumpDaily(daily.tasks_closed, row.occurredAt);
      bumpDaily(daily.throughput, row.occurredAt);
    }

    if ((isPr || isIssue) && inRange(row.occurredAt, start, end) && row.state !== "merged" && row.state !== "closed") {
      // open PR/issue touched in window — not counted as created unless we have created_at
    }

    const openedAt = createdAt(row);
    if ((isPr || isIssue) && openedAt && inRange(openedAt, start, end)) {
      created++;
      bumpDaily(daily.created, openedAt);
    }
  }

  return {
    prs_merged,
    commits,
    tasks_closed,
    throughput: prs_merged + tasks_closed,
    cycle_days: Math.round((median(cycleHours) / 24) * 10) / 10,
    created,
    daily,
  };
}

function sparklineFromDaily(map: Map<string, number>, start: Date, end: Date): number[] {
  const out: number[] = [];
  const cursor = new Date(start);
  while (cursor.getTime() <= end.getTime()) {
    out.push(map.get(dayKey(cursor)) ?? 0);
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

function buildCard(
  key: string,
  label: string,
  value: number,
  previous: number,
  sparkline: number[],
  invertDelta = false
): MetricCard {
  return {
    key,
    label,
    value,
    previous,
    change_pct: percentChange(value, previous),
    sparkline,
    invert_delta: invertDelta || undefined,
  };
}

export function buildScmDashboardPayload(args: {
  rows: ScmDashboardRow[];
  start: Date;
  end: Date;
  roster: RosterFilterMember[];
  division: string | null;
  personId: number | null;
  syncedAt: Date | null;
  /** Commit counts per UTC day (from SQL) across current + previous period. */
  commitDaily: Map<string, number>;
  /** All currently-open PRs (state="open"), independent of the date range. */
  openPrs: ScmDashboardRow[];
  /** Days-open threshold for the Stale PRs panel; defaults to STALE_PR_DAYS. */
  stalePrDays?: number;
  /**
   * PRD §2.4 — lowercased GitHub logins the actor may see, or null when
   * unrestricted. Applied before the user-chosen division/person filter and
   * independently of it: the filter is a view preference the actor sets, this
   * is the boundary they cannot widen.
   */
  visibleLogins?: Set<string> | null;
  /** Reference time for computing PR age; defaults to now. */
  now?: number;
}): ScmDashboardPayload {
  const loginMap = buildLoginMap(args.roster);
  // Scope first, filter second. Everything downstream — metrics, review load,
  // stale PRs, drill-downs — reads `rows`/`openPrs`, never `args.rows`, so a
  // row outside the actor's scope has no path into the payload.
  const visibleLogins = args.visibleLogins ?? null;
  const rows = args.rows.filter((row) => authorInScope(row.authorHandle, visibleLogins));
  const openPrs = args.openPrs.filter((row) => authorInScope(row.authorHandle, visibleLogins));
  const filtered = rows.filter((row) =>
    rowMatchesRosterFilter(row, loginMap, args.division, args.personId)
  );

  const unmappedAuthors = new Set<string>();
  if (args.division || args.personId) {
    for (const row of rows) {
      const login = normalizeLogin(row.authorHandle);
      if (!login || !loginMap.has(login)) {
        unmappedAuthors.add(row.authorHandle ?? row.authorName ?? "unknown");
      }
    }
  }

  const prev = previousPeriod(args.start, args.end);
  const current = computePeriodMetrics(filtered, args.start, args.end, args.commitDaily);
  const previous = computePeriodMetrics(filtered, prev.start, prev.end, args.commitDaily);

  const divisions = [...new Set(args.roster.map((m) => m.division))].sort((a, b) => a.localeCompare(b));
  const people = args.roster
    .filter((m) => !args.division || m.division === args.division)
    .map((m) => ({
      id: m.id,
      name: m.name,
      division: m.division,
      githubLogin: m.githubLogin,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const prs = filtered.filter((r) => r.kind === "pr" || r.kind === "mr");
  const issues = filtered.filter((r) => r.kind === "issue");
  const merged = prs.filter((r) => r.state === "merged");
  const closedIssues = issues.filter((r) => r.state === "closed");
  const currentStages = merged
    .filter((r) => inRange(r.occurredAt, args.start, args.end))
    .map(stageHours)
    .filter((stage): stage is NonNullable<typeof stage> => stage !== null);
  const previousStages = merged
    .filter((r) => inRange(r.occurredAt, prev.start, prev.end))
    .map(stageHours)
    .filter((stage): stage is NonNullable<typeof stage> => stage !== null);
  const curOpen = currentStages.map((s) => s.openToReview);
  const curReview = currentStages.map((s) => s.reviewToMerge);
  const prevOpen = previousStages.map((s) => s.openToReview);
  const prevReview = previousStages.map((s) => s.reviewToMerge);
  const openCurRaw = curOpen.length ? median(curOpen) : null;
  const openPrevRaw = prevOpen.length ? median(prevOpen) : null;
  const reviewCurRaw = curReview.length ? median(curReview) : null;
  const reviewPrevRaw = prevReview.length ? median(prevReview) : null;
  const openCur = openCurRaw == null ? null : round1(openCurRaw);
  const openPrev = openPrevRaw == null ? null : round1(openPrevRaw);
  const reviewCur = reviewCurRaw == null ? null : round1(reviewCurRaw);
  const reviewPrev = reviewPrevRaw == null ? null : round1(reviewPrevRaw);

  // Review health — share of merged PRs that had a review before merge.
  const mergedCur = merged.filter((r) => inRange(r.occurredAt, args.start, args.end));
  const mergedPrev = merged.filter((r) => inRange(r.occurredAt, prev.start, prev.end));
  const reviewedCur = mergedCur.filter(hasFirstReview).length;
  const reviewedPrev = mergedPrev.filter(hasFirstReview).length;
  const coverageCur = mergedCur.length ? (reviewedCur / mergedCur.length) * 100 : null;
  const coveragePrev = mergedPrev.length ? (reviewedPrev / mergedPrev.length) * 100 : null;
  const unreviewedItems: ReviewLoadItem[] = mergedCur
    .filter((r) => !hasFirstReview(r))
    .slice(0, 100)
    .map((r) => ({ title: r.title ?? "(untitled)", url: r.url, repo: r.repository?.fullName ?? null }));
  const review_health: ReviewHealth = {
    merged: mergedCur.length,
    reviewed: reviewedCur,
    unreviewed: mergedCur.length - reviewedCur,
    coverage_pct: coverageCur == null ? null : round1(coverageCur),
    unreviewed_pct: coverageCur == null ? null : round1(100 - coverageCur),
    prev_coverage_pct: coveragePrev == null ? null : round1(coveragePrev),
    coverage_pts_change:
      coverageCur == null || coveragePrev == null ? null : round1(coverageCur - coveragePrev),
    unreviewed_items: unreviewedItems,
  };

  // Review load — distinct PRs reviewed per reviewer in the current period.
  // Attributed to the reviewer (not the PR author); the division/person filter
  // therefore scopes to reviews GIVEN by that scope (unmapped reviewers drop out
  // under a filter, mirroring author attribution). Visibility still gates on the
  // PR's author, so a scoped actor sees reviews their people gave on PRs they
  // can already see — a review of an out-of-scope PR would leak its title.
  const REVIEW_ITEMS_CAP = 100; // enough to drill down; keeps payload bounded
  const reviewCounts = new Map<string, number>();
  const reviewItems = new Map<string, ReviewLoadItem[]>();
  for (const row of rows) {
    if (row.kind !== "pr" && row.kind !== "mr") continue;
    if (!inRange(row.occurredAt, args.start, args.end)) continue;
    const seen = new Set<string>();
    for (const login of parseReviewers(row.metadata)) {
      const l = normalizeLogin(login);
      if (!l || seen.has(l)) continue;
      seen.add(l);
      reviewCounts.set(l, (reviewCounts.get(l) ?? 0) + 1);
      const items = reviewItems.get(l) ?? [];
      if (items.length < REVIEW_ITEMS_CAP) {
        items.push({
          title: row.title ?? "(untitled)",
          url: row.url,
          repo: row.repository?.fullName ?? null,
        });
        reviewItems.set(l, items);
      }
    }
  }
  const review_load: ReviewLoadEntry[] = [...reviewCounts.entries()]
    .map(([login, reviews]) => {
      const member = loginMap.get(login);
      return {
        login,
        name: member?.name ?? `@${login}`,
        division: member?.division ?? null,
        reviews,
        mapped: Boolean(member),
        items: reviewItems.get(login) ?? [],
      };
    })
    .filter((r) => {
      if (args.personId) return loginMap.get(r.login)?.id === args.personId;
      if (args.division) return r.division === args.division;
      return true;
    })
    .sort((a, b) => b.reviews - a.reviews);
  // No cap — the panel scrolls; truncating hid most reviewers.

  // Repository distribution + top contributors, computed over the FULL filtered
  // dataset. These previously derived from the 20+20 capped recent-task lists
  // client-side, so they only ever showed a sliver of repos/people. The
  // "work item" universe here (completed + in-flight PRs/issues) is the same one
  // the recent-task tables sample from, so contributor totals, repo counts, and
  // the task tables all tie out.
  const doneRows = [...merged, ...closedIssues].filter((r) =>
    inRange(r.occurredAt, args.start, args.end)
  );
  const inProgressRows = [
    ...prs.filter((r) => r.state === "open"),
    ...issues.filter((r) => r.state === "opened"),
  ];

  const DRILLDOWN_CAP = 100; // enough to drill down; keeps the payload bounded

  // One tagged pass over the work-item universe feeds repos, contributors, and
  // topics — so their counts and drill-down lists all stay consistent.
  const workItems: Array<{ row: ScmDashboardRow; status: "done" | "in progress" }> = [
    ...doneRows.map((row) => ({ row, status: "done" as const })),
    ...inProgressRows.map((row) => ({ row, status: "in progress" as const })),
  ];
  const toWorkItem = (row: ScmDashboardRow, status: "done" | "in progress"): WorkItem => ({
    title: row.title ?? "(untitled)",
    url: row.url,
    repo: row.repository?.fullName ?? null,
    status,
  });
  const pushCapped = (map: Map<string, WorkItem[]>, key: string, item: WorkItem) => {
    const arr = map.get(key) ?? [];
    if (arr.length < DRILLDOWN_CAP) arr.push(item);
    map.set(key, arr);
  };

  const repoCounts = new Map<string, number>();
  for (const { row } of workItems) {
    const repo = row.repository?.fullName ?? row.provider;
    repoCounts.set(repo, (repoCounts.get(repo) ?? 0) + 1);
  }
  const repo_distribution: RepoDistributionEntry[] = [...repoCounts.entries()].sort(
    (a, b) => b[1] - a[1]
  );

  const contributorName = (r: ScmDashboardRow) =>
    r.authorName ?? r.authorHandle ?? r.authorEmail ?? "Unknown";
  const contributorCounts = new Map<string, { done: number; inProgress: number }>();
  const contributorItems = new Map<string, WorkItem[]>();
  for (const { row, status } of workItems) {
    const key = contributorName(row);
    const cur = contributorCounts.get(key) ?? { done: 0, inProgress: 0 };
    if (status === "done") cur.done += 1;
    else cur.inProgress += 1;
    contributorCounts.set(key, cur);
    pushCapped(contributorItems, key, toWorkItem(row, status));
  }
  const contributors: ContributorEntry[] = [...contributorCounts.entries()]
    .map(([name, v]) => ({
      name,
      done: v.done,
      inProgress: v.inProgress,
      total: v.done + v.inProgress,
      items: contributorItems.get(name) ?? [],
    }))
    .sort((a, b) => b.total - a.total);

  // Topic cloud — recurring words across all work-item titles in the period.
  // Each word counts distinct items (a title bumps a word at most once), so the
  // count matches the drill-down list length until it hits the cap.
  const topicStopWords = new Set([
    "the", "and", "for", "with", "from", "into", "this", "that", "task", "issue",
  ]);
  const topicCounts = new Map<string, number>();
  const topicItems = new Map<string, WorkItem[]>();
  for (const { row, status } of workItems) {
    const title = row.title ?? "";
    const seenWords = new Set<string>();
    for (const word of title.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
      if (word.length < 4 || topicStopWords.has(word) || seenWords.has(word)) continue;
      seenWords.add(word);
      topicCounts.set(word, (topicCounts.get(word) ?? 0) + 1);
      pushCapped(topicItems, word, toWorkItem(row, status));
    }
  }
  const topics: TopicEntry[] = [...topicCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([topic, count]) => ({ topic, count, items: topicItems.get(topic) ?? [] }));

  const tasks_done = [...merged, ...closedIssues]
    .filter((r) => inRange(r.occurredAt, args.start, args.end))
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
    .slice(0, 20)
    .map((r) => ({
      id: `${r.provider}:${r.kind}:${r.url ?? r.title ?? r.occurredAt.toISOString()}`,
      title: r.title ?? "(untitled)",
      status: r.state ?? "done",
      assignee: r.authorName ?? r.authorHandle ?? r.authorEmail ?? "Unknown",
      source: r.repository?.fullName ?? r.provider,
      updated_at: r.occurredAt.toISOString(),
      url: r.url,
    }));

  // Open PRs/issues *active in the selected window* (occurredAt = last-updated
  // time for open items). Without this filter the list ignored the date range
  // entirely and always showed every currently-open item.
  const tasks_in_progress = [
    ...prs.filter((r) => r.state === "open"),
    ...issues.filter((r) => r.state === "opened"),
  ]
    .filter((r) => inRange(r.occurredAt, args.start, args.end))
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
    .slice(0, 20)
    .map((r) => ({
      id: `${r.provider}:${r.kind}:${r.url ?? r.title ?? r.occurredAt.toISOString()}`,
      title: r.title ?? "(untitled)",
      status: r.state ?? "open",
      assignee: r.authorName ?? r.authorHandle ?? r.authorEmail ?? "Unknown",
      source: r.repository?.fullName ?? r.provider,
      updated_at: r.occurredAt.toISOString(),
      url: r.url,
    }));

  // Stale PRs — currently-open PRs sitting open ≥ STALE_PR_DAYS. This is a
  // "state as of now" view (not scoped to the date range), so it draws from the
  // dedicated open-PR fetch rather than the windowed rows. Still honors the
  // division/person filter so a team sees only its own follow-ups.
  const now = args.now ?? Date.now();
  const staleThreshold = args.stalePrDays ?? STALE_PR_DAYS;
  const stale_prs: StalePr[] = openPrs
    .filter(
      (r) =>
        (r.kind === "pr" || r.kind === "mr") &&
        r.state === "open" &&
        rowMatchesRosterFilter(r, loginMap, args.division, args.personId)
    )
    .map((r) => {
      const created = createdAt(r);
      if (!created) return null;
      const ageDays = Math.floor((now - created.getTime()) / (1000 * 60 * 60 * 24));
      return { r, ageDays };
    })
    .filter((x): x is { r: ScmDashboardRow; ageDays: number } => x !== null && x.ageDays >= staleThreshold)
    .sort((a, b) => b.ageDays - a.ageDays)
    // No cap — a follow-up list must not silently drop PRs; the UI buckets/scrolls.
    .map(({ r, ageDays }) => ({
      title: r.title ?? "(untitled)",
      url: r.url,
      repo: r.repository?.fullName ?? null,
      author: r.authorName ?? r.authorHandle ?? "Unknown",
      authorHandle: r.authorHandle,
      ageDays,
      reviewed: hasFirstReview(r),
    }));

  const syncLabel = syncAgeLabel(args.syncedAt);

  return {
    period: { start_date: args.start.toISOString(), end_date: args.end.toISOString() },
    previous_period: { start_date: prev.start.toISOString(), end_date: prev.end.toISOString() },
    sync: { at: args.syncedAt?.toISOString() ?? null, label: syncLabel },
    filters: {
      divisions,
      people,
      division: args.division,
      person_id: args.personId,
    },
    cards: [
      buildCard(
        "prs_merged",
        "PRs merged",
        current.prs_merged,
        previous.prs_merged,
        sparklineFromDaily(current.daily.prs_merged, args.start, args.end)
      ),
      buildCard(
        "commits",
        "Commits",
        current.commits,
        previous.commits,
        sparklineFromDaily(current.daily.commits, args.start, args.end)
      ),
      buildCard(
        "tasks_closed",
        "Tasks closed",
        current.tasks_closed,
        previous.tasks_closed,
        sparklineFromDaily(current.daily.tasks_closed, args.start, args.end)
      ),
      buildCard(
        "throughput",
        "Throughput",
        current.throughput,
        previous.throughput,
        sparklineFromDaily(current.daily.throughput, args.start, args.end)
      ),
      buildCard(
        "cycle_days",
        "Cycle time (d)",
        current.cycle_days,
        previous.cycle_days,
        sparklineFromDaily(current.daily.prs_merged, args.start, args.end),
        true
      ),
      buildCard(
        "created",
        "Created",
        current.created,
        previous.created,
        sparklineFromDaily(current.daily.created, args.start, args.end)
      ),
    ],
    pr_cycle_time: {
      open_to_first_review_hours: openCur,
      open_to_first_review_previous: openPrev,
      open_to_first_review_change_pct:
        openCurRaw == null || openPrevRaw == null ? null : percentChange(openCurRaw, openPrevRaw),
      first_review_to_merge_hours: reviewCur,
      first_review_to_merge_previous: reviewPrev,
      first_review_to_merge_change_pct:
        reviewCurRaw == null || reviewPrevRaw == null ? null : percentChange(reviewCurRaw, reviewPrevRaw),
      sample_current: currentStages.length,
      sample_previous: previousStages.length,
    },
    tasks_done,
    tasks_in_progress,
    unmapped_authors: unmappedAuthors.size,
    review_health,
    review_load,
    repo_distribution,
    contributors,
    topics,
    stale_prs,
    stale_pr_threshold_days: staleThreshold,
  };
}
