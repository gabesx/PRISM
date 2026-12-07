import type { PerfConfig } from "./config";
import { classifyStatus, effectiveSP, type NormIssue } from "./issues";
import { personIssues, qualityAttributionFor, qualityItems } from "./team";
import { round2 } from "./dates";
import {
  TREND_METRICS,
  bucketKey,
  classifyTrend,
  describeBuckets,
  pickGranularity,
  type TrendBucket,
  type TrendResult,
  type TrendlineGranularity,
  type TrendlineMetric,
  type TrendlineSource,
} from "./peopleTrendline";

export type PersonTrendInput = {
  user_id: number;
  name: string;
  role: string | null;
  tribe: string | null;
  squad: string | null;
  isQa: boolean;
  /** Jira account id (Confluence is keyed by it) and GitHub login (lower-cased), when the person has them. */
  jiraAccountId: string | null;
  githubLogin: string | null;
  /** The Team breakdown row's own figure for each metric, echoed so the chart can be reconciled with the table. */
  table: Partial<Record<TrendlineMetric, number>>;
};

export type Remainder = { before: number; after: number; undated: number };
type ByBucket = Map<string, number>;

/** Per-source inputs: `through` = the day the source was last synced (null = unknown); `null` data = the source is off or unreadable. */
export type TrendSources = {
  jira: { through: string | null };
  confluence: { through: string | null; byAccount: Map<string, { created: ByBucket; updated: ByBucket }> | null };
  /** `from` = the first day GitHub rows still exist when the read was row-capped (older weeks are unknown, not zero). */
  github: { through: string | null; from?: string | null; byLogin: Map<string, ByBucket> | null };
};

export type PersonTrendline = Omit<PersonTrendInput, "isQa" | "jiraAccountId" | "githubLogin" | "table"> & {
  /** Per metric: value per bucket; null = missing (the bucket is after that source's last sync), 0 = genuine zero. */
  series: Partial<Record<TrendlineMetric, (number | null)[]>>;
  /** The Team breakdown figure for the metric (what the buckets reconcile to). */
  table: Partial<Record<TrendlineMetric, number>>;
  /** Part of the table figure that falls outside the buckets (before the first, after the last, or undated). Jira metrics only. */
  outside: Partial<Record<TrendlineMetric, Remainder>>;
  trend: Partial<Record<TrendlineMetric, TrendResult>>;
  /** Squad / tribe view only: how many people the line adds up. */
  members?: number;
};

export type PeopleTrendline = {
  /** What each entry of `people` is: a person, or (squad / tribe view) a group of them. */
  group?: "people" | "squad" | "tribe";
  granularity: TrendlineGranularity;
  /** Bucket states per source, because each source syncs on its own schedule. All share the same keys. */
  buckets: Partial<Record<TrendlineSource, TrendBucket[]>>;
  /** The metrics that have data to show (a source that is off is left out). */
  metrics: TrendlineMetric[];
  people: PersonTrendline[];
};

const zero = (): Remainder => ({ before: 0, after: 0, undated: 0 });

/**
 * Weekly (or monthly) series per person for every Team breakdown column that is a count of events, over the same issues, credit rules,
 * Confluence snapshot and GitHub rows the table uses, so each bucket sum plus `outside` equals the table figure.
 *  - completed_*: done issues, by completion date (resolution, else updated).
 *  - assigned_*:  the table's Total, by creation date.
 *  - defects / bugs: the table's Quality columns (same `qualityItems` attribution), by the item's date (created, else updated).
 *  - confluence_*: pages by created / last-updated date. github_prs: merged PRs by merge date.
 */
export function buildPeopleTrendline(args: {
  cfg: PerfConfig;
  issues: NormIssue[];
  people: PersonTrendInput[];
  start: string;
  end: string;
  today: string;
  sources: TrendSources;
}): PeopleTrendline {
  const { cfg, issues, people, start, end, today, sources } = args;
  const unit = pickGranularity(start, end);
  const bucketsFor = (through: string | null, dataFrom: string | null = null) => describeBuckets({ start, end, unit, today, syncedThrough: through, dataFrom });

  const buckets: Partial<Record<TrendlineSource, TrendBucket[]>> = { jira: bucketsFor(sources.jira.through) };
  if (sources.confluence.byAccount) buckets.confluence = bucketsFor(sources.confluence.through);
  if (sources.github.byLogin) buckets.github = bucketsFor(sources.github.through, sources.github.from ?? null);

  const metrics = (Object.keys(TREND_METRICS) as TrendlineMetric[]).filter((m) => buckets[TREND_METRICS[m].source]);
  const jiraBuckets = buckets.jira!;
  const index = new Map(jiraBuckets.map((b, i) => [b.key, i]));
  const firstKey = jiraBuckets[0]?.key ?? "";
  const throughput = issues.filter((i) => !i.excluded);

  const out: PersonTrendline[] = people.map((p) => {
    const raw: Partial<Record<TrendlineMetric, number[]>> = {};
    const outside: Partial<Record<TrendlineMetric, Remainder>> = {};
    const blank = () => jiraBuckets.map(() => 0);
    const put = (metric: TrendlineMetric, date: string | null, amount: number) => {
      const arr = (raw[metric] ??= blank());
      const rem = (outside[metric] ??= zero());
      if (!date) {
        rem.undated += amount;
        return;
      }
      const key = bucketKey(date.slice(0, 10), unit);
      const i = index.get(key);
      if (i === undefined) rem[key < firstKey ? "before" : "after"] += amount;
      else arr[i] += amount;
    };
    for (const m of ["completed_points", "completed_tasks", "assigned_points", "assigned_tasks", "defects", "bugs"] as const) {
      raw[m] = blank();
      outside[m] = zero();
    }

    for (const issue of personIssues(throughput, p.user_id, p.isQa)) {
      const sp = effectiveSP(issue);
      const created = issue.createdDate ?? issue.updatedDate ?? issue.resolutionDate;
      put("assigned_points", created, sp);
      put("assigned_tasks", created, 1);
      if (classifyStatus(issue, cfg) !== "done") continue;
      const completed = issue.resolutionDate ?? issue.updatedDate;
      put("completed_points", completed, sp);
      put("completed_tasks", completed, 1);
    }
    const quality = { attribution: qualityAttributionFor(p.isQa), userId: p.user_id };
    for (const it of qualityItems(p.name, issues, cfg.defectIssueTypeNames, quality)) put("defects", it.date, 1);
    for (const it of qualityItems(p.name, issues, cfg.bugIssueTypeNames, quality)) put("bugs", it.date, 1);

    const fromMap = (metric: TrendlineMetric, byBucket: ByBucket | undefined) => {
      const arr = blank();
      for (const [key, n] of byBucket ?? []) {
        const i = index.get(key);
        if (i !== undefined) arr[i] += n;
      }
      raw[metric] = arr;
    };
    if (sources.confluence.byAccount) {
      const rec = p.jiraAccountId ? sources.confluence.byAccount.get(p.jiraAccountId) : undefined;
      fromMap("confluence_created", rec?.created);
      fromMap("confluence_updated", rec?.updated);
    }
    if (sources.github.byLogin) fromMap("github_prs", p.githubLogin ? sources.github.byLogin.get(p.githubLogin) : undefined);

    const series: PersonTrendline["series"] = {};
    const trend: PersonTrendline["trend"] = {};
    for (const m of metrics) {
      const src = buckets[TREND_METRICS[m].source]!;
      const values = (raw[m] ?? blank()).map((v, i) => (src[i].missing ? null : round2(v)));
      series[m] = values;
      trend[m] = classifyTrend(values, src, unit, m);
    }
    const rounded: PersonTrendline["outside"] = {};
    for (const [m, r] of Object.entries(outside) as [TrendlineMetric, Remainder][]) {
      if (metrics.includes(m)) rounded[m] = { before: round2(r.before), after: round2(r.after), undated: round2(r.undated) };
    }
    return {
      user_id: p.user_id,
      name: p.name,
      role: p.role,
      tribe: p.tribe,
      squad: p.squad,
      series,
      table: Object.fromEntries(Object.entries(p.table).filter(([m]) => metrics.includes(m as TrendlineMetric))) as PersonTrendline["table"],
      outside: rounded,
      trend,
    };
  });
  return { granularity: unit, buckets, metrics, people: out };
}

/**
 * The squad or tribe view: one entry per group, each the sum of its members' series, grouped exactly like the table's rollups
 * (`rollupBy`: people with no squad / tribe are "Unassigned"), so a group's figure equals the rollup row and its buckets add up to it.
 * A bucket is unknown (null) for a group when it is unknown for its members (a source gap is the same for everyone). The trend label is
 * computed again on the group's own series with the same rule as for a person.
 */
export function aggregateTrendline(t: PeopleTrendline, dimension: "squad" | "tribe"): PeopleTrendline {
  const groups = new Map<string, PersonTrendline[]>();
  for (const p of t.people) {
    const key = (p[dimension] ?? "").trim() || "Unassigned";
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const people: PersonTrendline[] = [...groups].map(([key, members], i) => {
    const series: PersonTrendline["series"] = {};
    const table: PersonTrendline["table"] = {};
    const outside: PersonTrendline["outside"] = {};
    const trend: PersonTrendline["trend"] = {};
    for (const m of t.metrics) {
      const src = t.buckets[TREND_METRICS[m].source]!;
      const values = src.map((_, b) => {
        let total = 0;
        for (const p of members) {
          const v = p.series[m]?.[b];
          if (v === null || v === undefined) return null;
          total += v;
        }
        return round2(total);
      });
      series[m] = values;
      table[m] = round2(members.reduce((s, p) => s + (p.table[m] ?? 0), 0));
      const rem = { before: 0, after: 0, undated: 0 };
      for (const p of members) {
        const r = p.outside[m];
        if (r) { rem.before += r.before; rem.after += r.after; rem.undated += r.undated; }
      }
      if (members.some((p) => p.outside[m])) outside[m] = { before: round2(rem.before), after: round2(rem.after), undated: round2(rem.undated) };
      trend[m] = classifyTrend(values, src, t.granularity, m);
    }
    return { user_id: i + 1, name: key, role: null, tribe: null, squad: null, series, table, outside, trend, members: members.length };
  });
  people.sort((a, b) => (b.table.completed_points ?? 0) - (a.table.completed_points ?? 0) || a.name.localeCompare(b.name));
  return { ...t, group: dimension, people };
}
