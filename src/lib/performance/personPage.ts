import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import type { ActorContext } from "./actor";
import type { PerfConfig } from "./config";
import {
  getAtlassianSiteCreds,
  isConfluenceEnabled,
  loadConfluencePersonPageList,
} from "./confluence";
import { expectedPoints, workingDays } from "./dates";
import { loadLeaveDatesByUserId } from "./leave";
import {
  classifyStatus,
  inDateScope,
  isQaUser,
  issueMatchesUser,
  loadIssuesCached,
  type JiraUserLite,
  type NormIssue,
} from "./issues";
import { CHANGELOG_ISSUE_CAP, getJiraCreds, resolveChangelogDurations } from "./jira";
import { buildJiraPersonThroughput } from "./jiraPersonTrends";
import { loadScmDashboard } from "./scmDashboardQuery";
import {
  bucketStart,
  buildScmPersonTrends,
  enumerateBuckets,
  metricFromBuckets,
  type Granularity,
  type PersonMetric,
} from "./scmPersonTrends";
import { buildTeamRows, qualityAttributionFor, qualityItems, type BugDefectAttribution, type QualityItem } from "./team";
import { applyInProgressResolutions, buildUserDetail } from "./userDetail";
import { parseScmMeta } from "./scmMeta";

/**
 * Everything the People page (`/performance/people/[id]`) renders, built in one
 * pass.
 *
 * The page used to fan out to seven endpoints, four of which each ran a full
 * `loadIssues` over the same window, and two of which computed the *whole
 * team's* trends so the browser could `.find` a single row. Here the issue set
 * is loaded once over the widest window anyone needs and narrowed with
 * `inDateScope` — the same filter `loadIssues` applies internally, so each
 * consumer sees exactly the rows its old endpoint saw.
 *
 * Filtering the trends to this person server-side also fixes a latent bug: both
 * trend builders cut off at the top 100 rows, so anyone below that line got no
 * rhythm cards at all.
 */

const DAY_MS = 86_400_000;

type DaySeries = Record<string, number>;

export type PersonPageIssue = {
  issue_key: string;
  summary: string | null;
  status: string;
  workflow: "done" | "in_progress" | "backlog";
  /** Days sitting in the status it is in now, from the last changelog
   *  transition. Null when the changelog was unavailable or capped out. */
  days_in_status: number | null;
};

/** Work in progress ranked by how long it has sat where it is. An
 *  in-progress *count* says how much is open; this says what is stuck. */
export type PersonStuckWip = {
  threshold_days: number;
  /** In-progress issues at or over the threshold, oldest first. */
  items: { issue_key: string; summary: string | null; status: string; days: number }[];
  /** In-progress issues whose age could not be resolved (changelog cap/failure). */
  unknown_age: number;
};

/**
 * Days spent in the current status, derived from the last status transition in
 * the changelog. The log is ordered oldest-first, so its final entry is the
 * move into today's status.
 */
export function daysInCurrentStatus(
  statusLog: readonly { at?: unknown }[] | null | undefined,
  now: Date = new Date()
): number | null {
  if (!statusLog || statusLog.length === 0) return null;
  const last = statusLog[statusLog.length - 1];
  const at = typeof last?.at === "string" ? Date.parse(last.at) : NaN;
  if (Number.isNaN(at)) return null;
  const days = (now.getTime() - at) / DAY_MS;
  return days < 0 ? 0 : Math.round(days * 10) / 10;
}

/** In-progress issues at or past the threshold, oldest first. */
export function stuckWip(
  issues: readonly PersonPageIssue[],
  thresholdDays: number
): PersonStuckWip {
  const wip = issues.filter((i) => i.workflow === "in_progress");
  return {
    threshold_days: thresholdDays,
    items: wip
      .filter((i) => i.days_in_status != null && i.days_in_status >= thresholdDays)
      .map((i) => ({
        issue_key: i.issue_key,
        summary: i.summary,
        status: i.status,
        days: i.days_in_status as number,
      }))
      .sort((a, b) => b.days - a.days || a.issue_key.localeCompare(b.issue_key)),
    unknown_age: wip.filter((i) => i.days_in_status == null).length,
  };
}

export type PersonCycleTime = {
  value_days: number | null;
  previous_days: number | null;
  change_pct: number | null;
  count: number;
};

/** Backward status moves read off the Jira changelog (§6.11 priority 2). */
export type PersonRework = { reopened: number; rework: number };

export type PersonTrendRow = {
  key: string;
  name: string;
  metrics: Record<string, PersonMetric>;
};

/** Only the slices of the SCM dashboard the People page actually renders. */
export type PersonDashboard = {
  tasks_done: Awaited<ReturnType<typeof loadScmDashboard>>["tasks_done"];
  review_load: Awaited<ReturnType<typeof loadScmDashboard>>["review_load"];
  stale_prs: Awaited<ReturnType<typeof loadScmDashboard>>["stale_prs"];
  stale_pr_threshold_days: number;
};

/** One Confluence page, for the Created/Updated cards (plan.md C). */
export type PersonConfluencePage = { id: string; title: string; url: string | null; date: string | null };

// Cards show the most recent handful; the heatmap above already covers volume.
const CONFLUENCE_CARD_CAP = 5;

export type PersonConfluence = {
  enabled: boolean;
  /** True counts in the window — `created`/`updated` below are capped to the
   *  most recent `CONFLUENCE_CARD_CAP`, so the card's "(N)" label needs these
   *  rather than `.length`. */
  created_count: number;
  updated_count: number;
  created: PersonConfluencePage[];
  updated: PersonConfluencePage[];
};

/** This person's value next to their squad's median for the same metric,
 *  over rows the viewer may see. Both null when nobody in scope has any. */
export type PeerMetric = { mine: number | null; squad_median: number | null };

/** Squad peer context (plan.md C, "optional"): omitted entirely — not just
 *  empty — when the person has no squad or no in-scope squadmates, since a
 *  median of nobody is not a comparison. */
export type PersonPeerContext = {
  squad: string;
  member_count: number; // squadmates compared against, excluding this person
  completion_rate: PeerMetric;
  completed_point: PeerMetric;
};

export type PersonPagePayload = {
  period: { start_date: string; end_date: string };
  issues: PersonPageIssue[];
  stuck_wip: PersonStuckWip;
  cycle_time: PersonCycleTime;
  rework: PersonRework;
  reported: {
    items: Array<QualityItem & { kind: "defect" | "bug" }>;
    ac_labels: string[];
    non_ac_labels: string[];
    attribution: BugDefectAttribution;
  };
  activity: {
    series: { github: DaySeries; jira: DaySeries; confluence: DaySeries };
    confluence_warning: string | null;
  };
  confluence: PersonConfluence;
  peer: PersonPeerContext | null;
  trends: { github: PersonTrendRow | null; jira: PersonTrendRow | null };
  dashboard: PersonDashboard | null;
};

/** Previous equally-sized window immediately before [start, end]. */
export function prevWindow(start: string, end: string): { start: string; end: string } {
  const s = Date.parse(`${start}T00:00:00Z`);
  const e = Date.parse(`${end}T00:00:00Z`);
  const span = e - s;
  return {
    start: new Date(s - DAY_MS - span).toISOString().slice(0, 10),
    end: new Date(s - DAY_MS).toISOString().slice(0, 10),
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * This person vs their squad's median, over the same (already date-scoped)
 * issue set the rest of the page uses — same `buildTeamRows` math the Team
 * dashboard and leaderboard use, so no extra Jira/DB read. Squadmates outside
 * `visibleIds` are excluded from the median: an aggregate must never leak
 * signal about someone the viewer isn't allowed to see individually, same
 * rule the Team dashboard's rollups already follow. Returns null — not an
 * empty object — when there's no squad or no in-scope squadmate to compare
 * against, since a median of nobody is not a comparison (plan.md C: "optional").
 */
export async function computeSquadPeerContext(args: {
  cfg: PerfConfig;
  target: JiraUserLite;
  scoped: NormIssue[];
  jiraUsers: JiraUserLite[];
  visibleIds: number[] | null;
  divisionOf: Map<number, string>;
  startDate: string;
  endDate: string | null;
}): Promise<PersonPeerContext | null> {
  const { cfg, target, scoped, jiraUsers, visibleIds, divisionOf, startDate, endDate } = args;
  if (!target.squad) return null;

  const inScope = (id: number) => visibleIds === null || visibleIds.includes(id);
  const squadUsers = jiraUsers.filter((u) => u.squad === target.squad && inScope(u.id));
  const withTarget = squadUsers.some((u) => u.id === target.id) ? squadUsers : [...squadUsers, target];
  const leaveDatesByUserId = await loadLeaveDatesByUserId(withTarget.map((u) => u.id));
  const squadRows = buildTeamRows({
    cfg,
    allIssues: scoped,
    jiraUsers: withTarget,
    startDate,
    endDate,
    leaveDatesByUserId,
    divisionOf,
  });
  const mine = squadRows.find((r) => r.user_id === target.id) ?? null;
  const peers = squadRows.filter((r) => r.user_id !== target.id);
  if (peers.length === 0) return null;

  return {
    squad: target.squad,
    member_count: peers.length,
    completion_rate: {
      mine: mine?.completion_rate ?? null,
      squad_median: median(peers.map((r) => r.completion_rate)),
    },
    completed_point: {
      mine: mine?.completed_point ?? null,
      squad_median: median(peers.map((r) => r.completed_point)),
    },
  };
}

// Coarse workflow stage from a status name — used to detect backward moves in
// the status log (rework / reopened). Keyword heuristic; higher = later stage.
function stageRank(name: string | null): number {
  const s = (name ?? "").toLowerCase();
  if (/accept|closed|done|resolved|complete|shipped|merged|released/.test(s)) return 3;
  if (/review|qa|test|verif|uat|staging/.test(s)) return 2;
  if (/progress|doing|develop|in dev/.test(s)) return 1;
  return 0; // to do / backlog / open / reopened
}

function countRework(statusLogs: unknown[][]): PersonRework {
  let reopened = 0; // tasks that moved from a terminal stage back to active/backlog
  let rework = 0; // total backward transitions (back-and-forth rounds)
  for (const log of statusLogs) {
    let wasReopened = false;
    for (const raw of log) {
      const t = raw as { from?: string | null; to?: string | null };
      const from = stageRank(t.from ?? null);
      const to = stageRank(t.to ?? null);
      if (to < from) rework += 1;
      if (from === 3 && to <= 1) wasReopened = true;
    }
    if (wasReopened) reopened += 1;
  }
  return { reopened, rework };
}

/**
 * Median time-to-close in days, pooling Jira closed tasks (created → resolved)
 * and GitHub merged PRs (created → merged), for [start, end] and the equally
 * sized prior window. `wideIssues` must span [prev.start, end].
 */
function cycleTime(args: {
  wideIssues: NormIssue[];
  cfg: ActorContext["cfg"];
  targetId: number;
  isQa: boolean;
  startDate: string;
  endDate: string;
  prev: { start: string; end: string };
  ghLogin: string;
  prs: Array<{ authorHandle: string | null; occurredAt: Date; metadata: string | import("./scmMeta").ScmCompactMeta | null }>;
}): PersonCycleTime {
  const { wideIssues, cfg, targetId, isQa, startDate, endDate, prev, ghLogin, prs } = args;
  const inWindow = (iso: string, lo: string, hi: string) => {
    const d = iso.slice(0, 10);
    return d >= lo && d <= hi;
  };
  const cur: number[] = [];
  const prv: number[] = [];

  // --- Jira: closed tasks, created → resolved (days) ---
  for (const issue of wideIssues) {
    if (issue.excluded || !issueMatchesUser(issue, targetId, isQa)) continue;
    if (classifyStatus(issue, cfg) !== "done") continue;
    const resolved = issue.resolutionDate ?? issue.updatedDate;
    const created = issue.createdDate;
    if (!resolved || !created) continue;
    const days = (Date.parse(resolved) - Date.parse(created)) / DAY_MS;
    if (days < 0) continue;
    if (inWindow(resolved, startDate, endDate)) cur.push(days);
    else if (inWindow(resolved, prev.start, prev.end)) prv.push(days);
  }

  // --- GitHub: merged PRs, created → merged (days) ---
  if (ghLogin) {
    for (const pr of prs) {
      if ((pr.authorHandle ?? "").trim().toLowerCase() !== ghLogin) continue;
      let created: number | null = null;
      let merged = pr.occurredAt.getTime();
      try {
        const meta = parseScmMeta(pr.metadata);
        if (typeof meta.created_at === "string") created = Date.parse(meta.created_at);
        if (typeof meta.merged_at === "string") merged = Date.parse(meta.merged_at);
      } catch {
        /* keep occurredAt as merged, no created → skip below */
      }
      if (created == null || Number.isNaN(created) || Number.isNaN(merged)) continue;
      const days = (merged - created) / DAY_MS;
      if (days < 0) continue;
      const mergedIso = new Date(merged).toISOString();
      if (inWindow(mergedIso, startDate, endDate)) cur.push(days);
      else if (inWindow(mergedIso, prev.start, prev.end)) prv.push(days);
    }
  }

  const round1 = (n: number) => Math.round(n * 10) / 10;
  const value = median(cur);
  const previous = median(prv);
  return {
    value_days: value != null ? round1(value) : null,
    previous_days: previous != null ? round1(previous) : null,
    change_pct:
      value != null && previous != null && previous > 0
        ? Math.round(((value - previous) / previous) * 1000) / 10
        : null,
    count: cur.length,
  };
}

/** Per-day GitHub event counts for one login, aggregated in SQL. */
async function githubDaily(login: string, start: Date, end: Date): Promise<DaySeries> {
  const rows = await prisma.$queryRaw<Array<{ day: Date; n: number }>>(Prisma.sql`
    SELECT date_trunc('day', occurred_at) AS day, count(*)::int AS n
    FROM scm_activities
    WHERE lower(author_handle) = ${login}
      AND occurred_at >= ${start} AND occurred_at <= ${end}
    GROUP BY 1
  `);
  const out: DaySeries = {};
  for (const r of rows) out[new Date(r.day).toISOString().slice(0, 10)] = Number(r.n);
  return out;
}

/**
 * Pages created/updated by this person, read from the persisted snapshot
 * (confluence_page_activity) instead of a live scan. One read feeds both the
 * activity heatmap (day counts) and the dedicated Confluence cards (plan.md
 * C) — `loadConfluencePersonPageList` already returns full page items, so the
 * cards cost nothing extra.
 */
async function confluenceDaily(
  accountId: string | null,
  startStr: string,
  endStr: string
): Promise<{ series: DaySeries; warning: string | null; confluence: PersonConfluence }> {
  const series: DaySeries = {};
  const noPages: PersonConfluence = { enabled: false, created_count: 0, updated_count: 0, created: [], updated: [] };
  if (!accountId || !(await isConfluenceEnabled())) return { series, warning: null, confluence: noPages };
  // Still needed for `jira.url` — turns the stored relative `webui` into a
  // full link; the read itself no longer calls the Confluence API.
  const creds = await getAtlassianSiteCreds();
  if (!creds) return { series, warning: null, confluence: noPages };
  const toCard = (p: { id: string; title: string; webui: string | null; date: string | null }): PersonConfluencePage => ({
    id: p.id,
    title: p.title,
    url: p.webui,
    date: p.date,
  });
  try {
    const lists = await loadConfluencePersonPageList(startStr, endStr, accountId, creds.url);
    for (const p of [...lists.created, ...lists.updated]) {
      const day = p.date?.slice(0, 10);
      if (day && day >= startStr && day <= endStr) series[day] = (series[day] ?? 0) + 1;
    }
    return {
      series,
      warning: null,
      confluence: {
        enabled: true,
        created_count: lists.created.length,
        updated_count: lists.updated.length,
        created: lists.created.slice(0, CONFLUENCE_CARD_CAP).map(toCard),
        updated: lists.updated.slice(0, CONFLUENCE_CARD_CAP).map(toCard),
      },
    };
  } catch (e) {
    return {
      series,
      warning: `Confluence unavailable: ${(e as Error).message}`,
      confluence: { enabled: true, created_count: 0, updated_count: 0, created: [], updated: [] },
    };
  }
}

export async function buildPersonPage(args: {
  ctx: ActorContext;
  target: JiraUserLite;
  startDate: string;
  endDate: string;
  granularity?: Granularity;
  refresh?: boolean;
}): Promise<PersonPagePayload> {
  const { ctx, target, startDate, endDate, refresh = false } = args;
  const { cfg, roster } = ctx;
  const granularity: Granularity = args.granularity ?? "week";

  const isQa = isQaUser(roster.divisionOf.get(target.id) ?? target.role, target.role, cfg);
  const prev = prevWindow(startDate, endDate);
  // Trends and the GitHub dashboard are engineering surfaces, gated by the
  // *viewer's* role — but that must not be baked into this build, since the
  // cache entry is now shared across every actor who may view this target
  // (no actor id in the cache key). The route strips these three fields for
  // non-eng viewers after the cache read instead, mirroring the Team route's
  // ADMIN_ONLY_ROW_KEYS pattern.
  const windowStart = new Date(`${startDate}T00:00:00.000Z`);
  const windowEnd = new Date(`${endDate}T23:59:59.999Z`);

  // The SCM side only needs the roster row, so it runs alongside the issue load
  // rather than behind it — the seven fetches were at least concurrent, and one
  // request should not be slower in wall-clock for doing a fifth of the work.
  const scmWork = prisma.squadRosterMember
    .findFirst({
      where: target.jiraAccountId ? { jiraAccountId: target.jiraAccountId } : { name: target.name },
      select: { id: true, name: true, division: true, githubLogin: true },
    })
    .then(async (member) => {
      const login = (member?.githubLogin ?? "").trim().toLowerCase();
      const [prs, ghActivity, trendRows, dashboard] = await Promise.all([
        login
          ? prisma.scmActivity.findMany({
              where: {
                kind: { in: ["pr", "mr"] },
                state: "merged",
                authorHandle: { equals: login, mode: "insensitive" },
                occurredAt: {
                  gte: new Date(`${prev.start}T00:00:00.000Z`),
                  lte: new Date(`${endDate}T23:59:59.999Z`),
                },
              },
              select: { authorHandle: true, occurredAt: true, metadata: true },
            })
          : Promise.resolve([]),
        login ? githubDaily(login, windowStart, windowEnd) : Promise.resolve({} as DaySeries),
        login && member
          ? buildScmPersonTrends({
              start: windowStart,
              end: windowEnd,
              granularity,
              roster: [{ login, name: member.name, division: member.division }],
              // One login instead of the whole team: same numbers, one row back.
              visibleLogins: new Set([login]),
            })
          : Promise.resolve([]),
        member
          ? loadScmDashboard({
              actor: ctx,
              start: windowStart,
              end: windowEnd,
              startYmd: startDate,
              endYmd: endDate,
              personId: member.id,
            })
          : Promise.resolve(null),
      ]);
      return { login, prs, ghActivity, trendRows, dashboard };
    });

  // Rhythm and cycle time both frame against the prior window, so one load over
  // [prev.start, endDate] covers every consumer; `scoped` is what a
  // `loadIssues(cfg, startDate, endDate)` would have returned.
  const [{ value: { issues: wideIssues, mode } }, scm, confluence] = await Promise.all([
    loadIssuesCached(cfg, prev.start, endDate, refresh),
    scmWork,
    confluenceDaily(target.jiraAccountId, startDate, endDate),
  ]);
  const { login, prs, ghActivity, trendRows: ghTrendRows, dashboard } = scm;
  const scoped = wideIssues.filter((i) => inDateScope(i, startDate, endDate));
  const leave = (await loadLeaveDatesByUserId([target.id])).get(target.id);
  const periodExpectedPoints = expectedPoints(startDate, endDate, cfg, leave);

  // --- Assigned Jira issues (was /api/users/{id}/performance) ---
  const detail = buildUserDetail({
    cfg,
    jiraUser: target,
    allIssues: scoped,
    workingDays: workingDays(startDate, endDate, cfg, leave),
    expectedPoints: periodExpectedPoints,
    leaveDates: leave ?? [],
    division: roster.divisionOf.get(target.id) ?? null,
    mode,
    startDate,
    endDate,
  });
  // §6.11 priority 2 — the changelog walk is the only source of status_log, and
  // status_log is the only source of reopened/rework. Counted here so the
  // logs themselves never cross the wire.
  let rework: PersonRework = { reopened: 0, rework: 0 };
  if (detail && cfg.useJiraChangelogInProgress) {
    const creds = await getJiraCreds();
    if (creds) {
      const items = detail.issues.slice(0, CHANGELOG_ISSUE_CAP).map((i) => ({
        issueKey: i.issue_key,
        createdIso: i.created_date ? `${i.created_date}T00:00:00Z` : null,
        fallbackSeconds: i.in_progress_duration_seconds,
      }));
      const resolved = await resolveChangelogDurations(creds, items, cfg);
      applyInProgressResolutions(detail, resolved);
      rework = countRework(detail.issues.map((i) => i.status_log));
    }
  }
  const issues: PersonPageIssue[] = (detail?.issues ?? []).map((i) => ({
    issue_key: i.issue_key,
    summary: i.summary,
    status: i.status,
    workflow: i.workflow,
    // status_log only exists when the changelog walk above ran and reached this
    // issue (CHANGELOG_ISSUE_CAP bounds the fan-out), so age is best-effort.
    days_in_status: daysInCurrentStatus(i.status_log as { at?: unknown }[]),
  }));
  // Same threshold the project-status digest uses for "stuck", so the Chat card
  // and this page can never disagree about who is sitting on something.
  const staleDays = Number(await getSetting("performance.digest.project.stale_in_progress_days")) || 5;

  // --- Squad peer context (plan.md C, "optional") ---
  const peer = await computeSquadPeerContext({
    cfg,
    target,
    scoped,
    jiraUsers: ctx.jiraUsers,
    visibleIds: ctx.visibleIds,
    divisionOf: roster.divisionOf,
    startDate,
    endDate,
  });

  // --- Bugs & defects reported/owned by this person (was quality-items) ---
  // QA/TE: name on reporter or owner. Everyone else: assignee or owner.
  const attribution = qualityAttributionFor(isQa);
  const tagged = (kind: "defect" | "bug") =>
    qualityItems(
      target.name,
      scoped,
      kind === "bug" ? cfg.bugIssueTypeNames : cfg.defectIssueTypeNames,
      { attribution, userId: target.id }
    ).map((it) => ({ ...it, kind }));
  const reportedItems = [...tagged("defect"), ...tagged("bug")].sort((a, b) =>
    (a.date ?? "") < (b.date ?? "") ? 1 : (a.date ?? "") > (b.date ?? "") ? -1 : 0
  );

  // --- Work activity heatmap (was person-activity) ---
  const jiraDaily: DaySeries = {};
  const inRange = (iso: string | null) =>
    Boolean(iso) && iso!.slice(0, 10) >= startDate && iso!.slice(0, 10) <= endDate;
  for (const issue of scoped) {
    if (issue.excluded || !issueMatchesUser(issue, target.id, isQa)) continue;
    if (inRange(issue.createdDate)) {
      const d = issue.createdDate!.slice(0, 10);
      jiraDaily[d] = (jiraDaily[d] ?? 0) + 1;
    }
    const resolved =
      issue.resolutionDate ?? (classifyStatus(issue, cfg) === "done" ? issue.updatedDate : null);
    if (inRange(resolved)) {
      const d = resolved!.slice(0, 10);
      jiraDaily[d] = (jiraDaily[d] ?? 0) + 1;
    }
  }

  // --- Rhythm rows (were trends/github + trends/jira, whole-team) ---
  const ghTrend = ghTrendRows.find((r) => r.login === login) ?? null;
  const githubRow: PersonTrendRow | null = ghTrend
    ? {
        key: ghTrend.login,
        name: ghTrend.name,
        metrics: {
          prs_merged: ghTrend.prs_merged,
          commits: ghTrend.commits,
          tasks_closed: ghTrend.tasks_closed,
          reviews: ghTrend.reviews,
          comments: ghTrend.comments,
        },
      }
    : null;

  let jiraRow: PersonTrendRow | null = null;
  {
    const startKey = bucketStart(windowStart, granularity);
    const prevStartKey = bucketStart(new Date(`${prev.start}T00:00:00Z`), granularity);
    const currentBuckets = enumerateBuckets(
      windowStart,
      new Date(`${endDate}T00:00:00Z`),
      granularity
    );
    const rec = buildJiraPersonThroughput({
      cfg,
      issues: wideIssues,
      granularity,
      visibleIds: new Set([target.id]),
    }).get(target.id);
    if (rec) {
      jiraRow = {
        key: String(target.id),
        name: target.name,
        metrics: {
          points: metricFromBuckets(rec.points, currentBuckets, prevStartKey, startKey),
          tasks: metricFromBuckets(rec.tasks, currentBuckets, prevStartKey, startKey),
        },
      };
    }
  }

  return {
    period: { start_date: startDate, end_date: endDate },
    issues,
    stuck_wip: stuckWip(issues, staleDays),
    cycle_time: cycleTime({
      wideIssues,
      cfg,
      targetId: target.id,
      isQa,
      startDate,
      endDate,
      prev,
      ghLogin: login,
      prs,
    }),
    rework,
    reported: {
      items: reportedItems,
      ac_labels: cfg.acRelatedLabels,
      non_ac_labels: cfg.nonAcRelatedLabels,
      attribution,
    },
    activity: {
      series: { github: ghActivity, jira: jiraDaily, confluence: confluence.series },
      confluence_warning: confluence.warning,
    },
    confluence: confluence.confluence,
    peer,
    trends: { github: githubRow, jira: jiraRow },
    dashboard: dashboard
      ? {
          tasks_done: dashboard.tasks_done,
          review_load: dashboard.review_load,
          stale_prs: dashboard.stale_prs,
          stale_pr_threshold_days: dashboard.stale_pr_threshold_days,
        }
      : null,
  };
}
