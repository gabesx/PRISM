/**
 * People trendline: pure helpers shared by the API route and the browser (no server imports).
 *
 * WHAT IT COUNTS. The same issues as the Completed columns of Team breakdown: non-excluded issues in the Team scope (created in the
 * date range, see `inDateScope`), credited to a person as assignee (plus tester for QA), each issue key once, classified done by
 * `classifyStatus`. Each is placed in the week (or month) it was completed (resolution date, else last-updated date). So the buckets
 * of a person, plus the "outside range" and "undated" remainders, add up exactly to the table's Completed tasks / points.
 *
 * WHAT IT IS NOT. Completed volume depends on estimates, assignments, leave and the kind of work. It is not a productivity or
 * performance rating and must not be presented as one.
 *
 * PERIOD STATES. Every bucket is one of:
 *  - missing: it starts after the last Jira sync, so nothing could have been recorded yet. Drawn as a gap, never as 0.
 *  - partial: it is not entirely inside [start, min(end, today, last sync)]. Drawn hollow; never used for the trend label.
 *  - warm-up: one of the first buckets of the range. The table counts only issues CREATED in the range, so work created before the
 *    range start and finished inside it is not counted and the first buckets read structurally low. Drawn shaded; not used for the
 *    trend label.
 *  - complete: everything else. A complete bucket with 0 is a genuine zero.
 *
 * TREND LABEL (`classifyTrend`). Over complete, non-warm-up buckets only:
 *   recent   = mean of the last RECENT buckets
 *   baseline = mean of up to BASELINE_MAX buckets just before those
 *   N/A when fewer than BASELINE_MIN baseline buckets exist (not enough history).
 *   change   = recent - baseline. It is meaningful when |change| >= max(absFloor, 25% of baseline).
 *   Rising / Falling when meaningful (sign of change), otherwise Steady. A zero baseline is handled by the absolute floor, so going
 *   from 0 to 1 point is Steady, and 0 to 5 points is Rising. 0 and 0 is Steady (no completed work in either window).
 * Weeks: warm-up 3, recent 2, baseline up to 4 (at least 2). Months: warm-up 1, recent 1, baseline up to 3 (at least 2).
 * Floors: 2 for point metrics, 1 for every count metric (tasks, defects, bugs, pages, PRs); see TREND_METRICS.
 */

export type TrendlineGranularity = "week" | "month";
export type TrendlineSource = "jira" | "confluence" | "github";

/**
 * The weekly series the trendline can show. Each reconciles with one column of Team breakdown: the sum of a person's buckets plus the
 * "outside range" remainder equals the table figure. Ratios of the whole period (Carry-over, Avg SP, Score, Utilisation) and current
 * snapshots (To do, In progress) are not weekly events, so they have no trendline.
 */
export const TREND_METRICS = {
  completed_points: { label: "Completed points", unit: "pts", group: "Work", source: "jira", column: "Completed · Points", floor: 2 },
  completed_tasks: { label: "Completed tasks", unit: "tasks", group: "Work", source: "jira", column: "Completed · Tasks", floor: 1 },
  assigned_points: { label: "Total points (created)", unit: "pts", group: "Work", source: "jira", column: "Total · Points", floor: 2 },
  assigned_tasks: { label: "Total tasks (created)", unit: "tasks", group: "Work", source: "jira", column: "Total · Tasks", floor: 1 },
  defects: { label: "Defects", unit: "defects", group: "Quality", source: "jira", column: "Quality · Def", floor: 1 },
  bugs: { label: "Bugs", unit: "bugs", group: "Quality", source: "jira", column: "Quality · Bug", floor: 1 },
  confluence_created: { label: "Confluence pages created", unit: "pages", group: "Confluence", source: "confluence", column: "Confluence · Created", floor: 1 },
  confluence_updated: { label: "Confluence pages updated", unit: "pages", group: "Confluence", source: "confluence", column: "Confluence · Updated", floor: 1 },
  github_prs: { label: "GitHub PRs merged", unit: "PRs", group: "GitHub", source: "github", column: "GitHub PR total", floor: 1 },
} as const satisfies Record<string, { label: string; unit: string; group: string; source: TrendlineSource; column: string; floor: number }>;

export type TrendlineMetric = keyof typeof TREND_METRICS;
export const TREND_METRIC_KEYS = Object.keys(TREND_METRICS) as TrendlineMetric[];

/** Roles that may see the People trendline: the same as the leaderboard (admin and manager; supervisors do not). */
export function canViewPeopleTrendline(role: string): boolean {
  return role === "admin" || role === "manager";
}

const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const utc = (s: string): Date => new Date(`${s}T00:00:00Z`);

/** Start key of the week (Monday) or month containing a YYYY-MM-DD date, in UTC. */
export function bucketKey(date: string, unit: TrendlineGranularity): string {
  const d = utc(date);
  if (unit === "month") d.setUTCDate(1);
  else d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return ymd(d);
}

/** Last day (inclusive) of the bucket that starts at `key`. */
export function bucketEnd(key: string, unit: TrendlineGranularity): string {
  const d = utc(key);
  if (unit === "month") {
    d.setUTCMonth(d.getUTCMonth() + 1);
    d.setUTCDate(0);
  } else d.setUTCDate(d.getUTCDate() + 6);
  return ymd(d);
}

/** Bucket-start keys covering [start, end]. */
export function bucketKeys(start: string, end: string, unit: TrendlineGranularity): string[] {
  const keys: string[] = [];
  const last = bucketKey(end, unit);
  const d = utc(bucketKey(start, unit));
  while (ymd(d) <= last && keys.length < 400) {
    keys.push(ymd(d));
    if (unit === "month") d.setUTCMonth(d.getUTCMonth() + 1);
    else d.setUTCDate(d.getUTCDate() + 7);
  }
  return keys;
}

/** Weeks for ranges up to about six months, months beyond. */
export function pickGranularity(start: string, end: string): TrendlineGranularity {
  return (utc(end).getTime() - utc(start).getTime()) / 86_400_000 > 190 ? "month" : "week";
}

export type TrendBucket = {
  /** First day of the week / month (YYYY-MM-DD). */
  key: string;
  /** Last day of the week / month. */
  end: string;
  partial: boolean;
  missing: boolean;
  warmup: boolean;
};

export const TREND_RULE = {
  week: { warmup: 3, recent: 2, baselineMax: 4, baselineMin: 2 },
  month: { warmup: 1, recent: 1, baselineMax: 3, baselineMin: 2 },
  changeShare: 0.25,
} as const;

/**
 * Flags for every bucket of the range. `through` = the day the data is known to reach (min of end, today); `syncedThrough` = last sync day or null.
 * `dataFrom` = the first day the source still holds, when it was truncated (a row cap drops the oldest rows): a bucket wholly before it is
 * missing, one that straddles it is partial.
 */
export function describeBuckets(args: {
  start: string;
  end: string;
  unit: TrendlineGranularity;
  today: string;
  syncedThrough: string | null;
  dataFrom?: string | null;
}): TrendBucket[] {
  const { start, end, unit, today, syncedThrough, dataFrom = null } = args;
  let through = end < today ? end : today;
  if (syncedThrough && syncedThrough < through) through = syncedThrough;
  return bucketKeys(start, end, unit).map((key, i) => {
    const last = bucketEnd(key, unit);
    return {
      key,
      end: last,
      missing: (syncedThrough !== null && key > syncedThrough) || (dataFrom !== null && last < dataFrom),
      partial: key < start || last > through || (dataFrom !== null && key < dataFrom),
      warmup: i < TREND_RULE[unit].warmup,
    };
  });
}

export type TrendDirection = "rising" | "falling" | "steady" | "na";
export type TrendResult = { direction: TrendDirection; recent: number | null; baseline: number | null; reason: string | null };

/** The trend label of one series over the range's buckets (see the module comment for the rule). */
export function classifyTrend(values: ReadonlyArray<number | null>, buckets: ReadonlyArray<TrendBucket>, unit: TrendlineGranularity, metric: TrendlineMetric): TrendResult {
  const rule = TREND_RULE[unit];
  const usable: number[] = [];
  buckets.forEach((b, i) => {
    const v = values[i];
    if (!b.partial && !b.missing && !b.warmup && v !== null && v !== undefined) usable.push(v);
  });
  const recentVals = usable.slice(-rule.recent);
  const baseVals = usable.slice(0, usable.length - recentVals.length).slice(-rule.baselineMax);
  if (recentVals.length < rule.recent || baseVals.length < rule.baselineMin) {
    return { direction: "na", recent: null, baseline: null, reason: `Not enough history: needs ${rule.baselineMin + rule.recent} complete ${unit}s after the ramp-up ${unit}s, has ${usable.length}.` };
  }
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const recent = mean(recentVals);
  const baseline = mean(baseVals);
  const change = recent - baseline;
  const meaningful = Math.abs(change) >= Math.max(TREND_METRICS[metric].floor, TREND_RULE.changeShare * baseline);
  return { direction: !meaningful ? "steady" : change > 0 ? "rising" : "falling", recent: Math.round(recent * 100) / 100, baseline: Math.round(baseline * 100) / 100, reason: null };
}

/** Smallest "nice" axis maximum (1, 2, 2.5, 5 or 10 x a power of ten) at or above the largest value, so the ticks read 0, half, max. */
export function niceMax(v: number): number {
  if (!(v > 0)) return 1;
  const step = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 2.5, 5, 10].map((m) => m * step).find((c) => c >= v - 1e-9)) ?? 10 * step;
}
