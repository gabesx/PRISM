import { prisma } from "@/lib/db";
import { readableRepositories } from "../scope";
import { insightCoverage } from "../sync/status";
import { EXECUTOR_NAME_SELECT, executorName } from "./executorName";
import { listHref } from "./http";
import { resolveSearch } from "./list";
import { stateOf } from "./listWhere";
import { parseQuery, withOperator } from "./search";

// The figures of the Insights page. Every one is DEFINED by a search: it counts what that search lists, through the list's own conditions, and links to it, so
// the number and the list behind it cannot disagree and nothing outside the person's repositories can be counted. Days are UTC days, as in the search.

const DAY_MS = 86_400_000;
export const WEEK_CHOICES = [4, 12, 24] as const; // 24 weeks stay inside the 180 days of closed pull requests the first synchronisation reads
export type Weeks = (typeof WEEK_CHOICES)[number];
export const MAX_MERGED = 10_000;

/** `href` is null only when no search can describe the figure. */
export type Figure = { label: string; count: number; href: string | null };
export type Spread = { median: number; slowTenth: number; count: number };
export type Insights = {
  weeks: Weeks;
  repo: string | null;
  repositories: string[];
  /** the first day the period covers, as YYYY-MM-DD */
  since: string;
  coverage: { fullName: string; state: "complete" | "partial" | "unfinished"; from: string | null; lastSuccessAt: string | null }[];
  now: { open: Figure; waiting: Figure; changes: Figure; approved: Figure; failing: Figure };
  ages: Figure[];
  merged: Figure;
  unreviewed: Figure;
  /** more were merged than are read: the times and the lists per week, repository and person cover the newest ones only */
  capped: boolean;
  /** milliseconds from creation; null when there is nothing to measure */
  toFirstReview: Spread | null;
  toMerge: Spread | null;
  perWeek: Figure[];
  perRepository: Figure[];
  perPerson: Figure[];
};

const dayText = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** The start of the UTC day after `now`: periods end here, so today counts as a whole day. */
const endOfToday = (now: number) => (Math.floor(now / DAY_MS) + 1) * DAY_MS;

export function spread(values: number[]): Spread | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return { median: s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2, slowTenth: s[Math.ceil(s.length * 0.9) - 1], count: s.length };
}

type Review = { authorLogin: string | null; authorGithubId: bigint | null; authorType: string | null; submittedAt: Date | null };
/** The first review by another person: the author's own comments and automatic reviews are not somebody looking at it. */
export function firstReviewAt(pr: { authorKey: string | null; authorGithubId: bigint | null }, reviews: Review[]): Date | null {
  let first: Date | null = null;
  for (const r of reviews) {
    if (!r.submittedAt || r.authorType === "Bot") continue;
    if (r.authorGithubId !== null && r.authorGithubId === pr.authorGithubId) continue;
    if (r.authorLogin !== null && r.authorLogin.toLowerCase() === pr.authorKey) continue;
    if (!first || r.submittedAt < first) first = r.submittedAt;
  }
  return first;
}

/** Totals per key, largest first. */
function tally(rows: { key: string; label: string; q: string | null }[]): Figure[] {
  const m = new Map<string, Figure>();
  for (const r of rows) {
    const f = m.get(r.key) ?? { label: r.label, count: 0, href: r.q !== null && parseQuery(r.q).errors.length === 0 ? listHref("all", r.q, "closed") : null };
    f.count++;
    m.set(r.key, f);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** Null when the person has no repository to read. A repository that is not theirs is ignored, like one that does not exist. */
export async function loadInsights(user: { id: number; email: string }, input: { weeks?: string; repo?: string }, now: number): Promise<Insights | null> {
  const grants = await readableRepositories(user.id);
  if (grants.length === 0) return null;
  const weeks = WEEK_CHOICES.find((w) => String(w) === input.weeks) ?? 12;
  const chosen = grants.find((g) => g.fullName.toLowerCase() === input.repo?.toLowerCase()) ?? null;
  const scoped = (q: string) => (chosen ? withOperator(q, "repo", chosen.fullName.toLowerCase()) : q);
  const count = async (label: string, search: string): Promise<Figure> => {
    const q = scoped(search);
    const { query, base } = await resolveSearch(user, "all", q, { grants });
    const { tab, where } = stateOf(query, "open");
    return { label, count: await prisma.prismPullRequest.count({ where: { ...base, ...where } }), href: listHref("all", q, tab) };
  };
  const end = endOfToday(now);
  const start = end - weeks * 7 * DAY_MS;
  const since = dayText(start);
  const mergedQ = `is:merged merged:>=${since}`;
  const { base } = await resolveSearch(user, "all", scoped(mergedQ), { grants });
  const daysAgo = (n: number) => dayText(end - n * DAY_MS); // the first day of the last n days

  const [open, waiting, changes, approved, failing, merged, unreviewed, rows, coverage, ...ages] = await Promise.all([
    count("Open", "is:open"),
    count("Waiting for a first review", "is:open is:ready review:none sort:created-asc"),
    count("Changes requested", "is:open review:changes_requested"),
    count("Approved, not merged", "is:open review:approved"),
    count("Checks failed", "is:open checks:failure"),
    count("Merged", mergedQ),
    count("Merged without a review", `${mergedQ} review:none`),
    prisma.prismPullRequest.findMany({
      where: { ...base, state: "merged" },
      orderBy: [{ mergedAt: "desc" }, { id: "desc" }],
      take: MAX_MERGED,
      select: {
        repositoryId: true, authorLogin: true, authorKey: true, authorGithubId: true, createdAtSrc: true, mergedAt: true,
        executor: { select: { person: { select: EXECUTOR_NAME_SELECT } } },
        reviews: { select: { authorLogin: true, authorGithubId: true, authorType: true, submittedAt: true } },
      },
    }),
    insightCoverage(chosen ? [chosen.id] : grants.map((g) => g.id)),
    count("Up to 7 days", `is:open created:>=${daysAgo(7)}`),
    count("8 to 14 days", `is:open created:${daysAgo(14)}..${dayText(end - 8 * DAY_MS)}`),
    count("15 to 30 days", `is:open created:${daysAgo(30)}..${dayText(end - 15 * DAY_MS)}`),
    count("31 to 90 days", `is:open created:${daysAgo(90)}..${dayText(end - 31 * DAY_MS)}`),
    count("Over 90 days", `is:open created:<${daysAgo(90)}`),
  ]);

  const reviewTimes: number[] = [];
  const mergeTimes: number[] = [];
  const weekCounts = new Array<number>(weeks).fill(0);
  for (const r of rows) {
    if (!r.mergedAt) continue;
    mergeTimes.push(r.mergedAt.getTime() - r.createdAtSrc.getTime());
    const first = firstReviewAt(r, r.reviews);
    if (first) reviewTimes.push(Math.max(0, first.getTime() - r.createdAtSrc.getTime()));
    const w = Math.floor((r.mergedAt.getTime() - start) / (7 * DAY_MS));
    if (w >= 0 && w < weeks) weekCounts[w]++;
  }
  const nameOf = new Map(grants.map((g) => [g.id, g.fullName]));
  return {
    weeks, repo: chosen?.fullName ?? null, repositories: grants.map((g) => g.fullName).sort((a, b) => a.localeCompare(b)), since,
    coverage: coverage.map((c) => ({ fullName: c.fullName, state: c.completeFrom === null ? "unfinished" : Date.parse(c.completeFrom) > start ? "partial" : "complete", from: c.completeFrom, lastSuccessAt: c.lastSuccessAt })),
    now: { open, waiting, changes, approved, failing },
    ages,
    merged, unreviewed,
    capped: merged.count > rows.length,
    toFirstReview: spread(reviewTimes),
    toMerge: spread(mergeTimes),
    perWeek: weekCounts.map((n, i) => {
      const from = start + i * 7 * DAY_MS;
      return { label: dayText(from), count: n, href: listHref("all", scoped(`is:merged merged:${dayText(from)}..${dayText(from + 6 * DAY_MS)}`), "closed") };
    }),
    perRepository: tally(rows.map((r) => ({ key: String(r.repositoryId), label: nameOf.get(r.repositoryId) ?? "", q: withOperator(mergedQ, "repo", (nameOf.get(r.repositoryId) ?? "").toLowerCase()) }))),
    perPerson: tally(rows.map((r) => {
      if (r.executor) {
        const name = executorName(r.executor.person);
        return { key: `set:${name.toLowerCase()}`, label: name, q: withOperator(scoped(mergedQ), "done-by", name) };
      }
      return r.authorKey ? { key: `author:${r.authorKey}`, label: r.authorLogin ?? r.authorKey, q: scoped(`${mergedQ} done-by:none author:${r.authorKey}`) } : { key: "none", label: "Unknown (deleted account)", q: null };
    })),
  };
}

/** "3.2 days", "5 hours", "20 minutes". */
export function duration(ms: number): string {
  const unit = (n: number, one: string) => {
    const v = n >= 10 ? Math.round(n) : Math.round(n * 10) / 10;
    return `${v.toLocaleString("en-US")} ${one}${v === 1 ? "" : "s"}`;
  };
  if (ms < 3_600_000) return unit(Math.round(ms / 60_000), "minute");
  if (ms < 2 * DAY_MS) return unit(ms / 3_600_000, "hour");
  return unit(ms / DAY_MS, "day");
}
