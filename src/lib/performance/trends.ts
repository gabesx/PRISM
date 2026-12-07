import type { PerfConfig } from "./config";
import { NormIssue, classifyStatus, effectiveSP } from "./issues";
import { round2 } from "./dates";

// Time-bucketed throughput/quality for the trends view. Velocity is
// resolved-in-period (distinct done issues bucketed by resolution_date) — a
// clean, non-overlapping series, deliberately different from the range-snapshot
// `summary`. Quality is defect/bug issues bucketed by their quality date.
export type Granularity = "week" | "month";

export type TrendBucket = {
  period: string; // "YYYY-MM" (month) or the Monday's "YYYY-MM-DD" (week)
  label: string;
  completed_point: number;
  completed_task: number;
  defect_count: number;
  bug_count: number;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const toUtc = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

function mondayOf(dateStr: string): string {
  const d = toUtc(dateStr);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // back to Monday
  return ymd(d);
}

function bucketKey(dateStr: string, gran: Granularity): string {
  return gran === "month" ? dateStr.slice(0, 7) : mondayOf(dateStr);
}

function labelFor(key: string, gran: Granularity): string {
  if (gran === "month") {
    const [y, m] = key.split("-");
    return `${MONTHS[Number(m) - 1]} ${y}`;
  }
  const d = toUtc(key);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

// Every bucket across [start, end], including empty ones, so the x-axis is continuous.
function enumerateBuckets(start: string, end: string, gran: Granularity): { period: string; label: string }[] {
  const out: { period: string; label: string }[] = [];
  const cur = gran === "month" ? toUtc(`${start.slice(0, 7)}-01`) : toUtc(mondayOf(start));
  const endD = toUtc(end);
  while (cur <= endD) {
    const key = gran === "month" ? ymd(cur).slice(0, 7) : ymd(cur);
    out.push({ period: key, label: labelFor(key, gran) });
    if (gran === "month") cur.setUTCMonth(cur.getUTCMonth() + 1);
    else cur.setUTCDate(cur.getUTCDate() + 7);
  }
  return out;
}

export type QualityBreakdown = {
  by_priority: Record<string, number>;
  by_severity: Record<string, number>;
  severity_available: boolean;
};

// A single defect/bug, for the drill-down list behind the info-bar totals.
export type QualityItem = {
  key: string;
  summary: string | null;
  kind: "defect" | "bug";
  reporter: string | null;
  priority: string | null;
  severity: string | null;
  date: string | null; // the report date it was bucketed by (Y-m-d)
};

// Keep the drill-down payload bounded — the modal is a scannable list, not an export.
const QUALITY_ITEMS_CAP = 500;

// A completed (done) issue, stripped to the fields trend attribution needs —
// the cacheable unit of work. Deliberately independent of any viewer's
// visibility scope: whether an issue *counts* for a given request is decided
// later, in `aggregateTrendEvents`, from `assigneeId`/`testerId` alone.
export type ThroughputEvent = {
  issueKey: string;
  assigneeId: number | null;
  testerId: number | null;
  completionDate: string; // resolution_date, falling back to updated_date
  points: number;
};

// A defect/bug issue, same idea — independent of any viewer's scope.
export type QualityEvent = {
  issueKey: string;
  kind: "defect" | "bug";
  reporterName: string | null;
  date: string; // created_date, falling back to updated_date
  summary: string | null;
  priority: string | null;
  severity: string | null;
};

export type TrendEvents = { throughput: ThroughputEvent[]; quality: QualityEvent[] };

/**
 * Walk the (already date-scoped) issue set once and emit the two event lists
 * trend aggregation needs, with every issue's own attribution but no viewer
 * scope applied. This is the part worth caching — bounded by "done issues
 * plus defect/bug issues in range", not by which actor is asking — so up to
 * 30 differently-scoped actors requesting the same date range now share one
 * cache entry instead of each re-running `loadIssues` (§5).
 */
export function extractTrendEvents(args: {
  cfg: PerfConfig;
  issues: NormIssue[];
  start: string;
  end: string;
}): TrendEvents {
  const { cfg, issues, start, end } = args;
  const inRange = (d: string | null) => d != null && d >= start && d <= end;

  // Velocity — distinct done issues, bucketed by completion date: resolution_date
  // when present, else updated_date. resolution_date is sparsely populated in the
  // raw history, so the fallback keeps completed work from silently vanishing and
  // aligns with the dashboard's activity-based completion.
  const throughput: ThroughputEvent[] = [];
  const counted = new Set<string>();
  for (const issue of issues) {
    if (issue.excluded) continue;
    if (classifyStatus(issue, cfg) !== "done") continue;
    const completionDate = issue.resolutionDate ?? issue.updatedDate;
    if (!inRange(completionDate)) continue;
    if (counted.has(issue.issueKey)) continue;
    counted.add(issue.issueKey);
    throughput.push({
      issueKey: issue.issueKey,
      assigneeId: issue.assigneeId,
      testerId: issue.testerId,
      completionDate: completionDate!,
      points: effectiveSP(issue),
    });
  }

  // Quality — defect/bug issues, bucketed by created (fallback updated).
  const defect = cfg.defectIssueTypeNames.map((t) => t.toLowerCase());
  const bug = cfg.bugIssueTypeNames.map((t) => t.toLowerCase());
  const quality: QualityEvent[] = [];
  const qCounted = new Set<string>();
  for (const issue of issues) {
    if (!issue.typeName) continue;
    const type = issue.typeName.toLowerCase();
    const isDefect = defect.includes(type);
    const isBug = bug.includes(type);
    if (!isDefect && !isBug) continue;
    const date = issue.createdDate ?? issue.updatedDate;
    if (!inRange(date)) continue;
    const dedupeKey = `${issue.issueKey}:${isDefect ? "d" : "b"}`;
    if (qCounted.has(dedupeKey)) continue;
    qCounted.add(dedupeKey);
    quality.push({
      issueKey: issue.issueKey,
      kind: isDefect ? "defect" : "bug",
      reporterName: issue.reporterName,
      date: date!.slice(0, 10),
      summary: issue.summary,
      priority: issue.priorityName?.trim() || null,
      severity: issue.severityName?.trim() || null,
    });
  }

  return { throughput, quality };
}

/**
 * Bucket a (cached, unscoped) event set for one viewer's request: their
 * visibility scope decides which events count via `creditsThroughput` /
 * `creditsQuality`, and `granularity` decides how they're bucketed — neither
 * of which changes what `extractTrendEvents` needed to read from Postgres.
 */
export function aggregateTrendEvents(args: {
  events: TrendEvents;
  start: string;
  end: string;
  granularity: Granularity;
  creditsThroughput: (event: ThroughputEvent) => boolean;
  creditsQuality: (event: QualityEvent) => boolean;
}): { buckets: TrendBucket[]; breakdown: QualityBreakdown; quality_items: QualityItem[] } {
  const { events, start, end, granularity, creditsThroughput, creditsQuality } = args;
  const map = new Map<string, TrendBucket>();
  for (const b of enumerateBuckets(start, end, granularity)) {
    map.set(b.period, { ...b, completed_point: 0, completed_task: 0, defect_count: 0, bug_count: 0 });
  }

  for (const event of events.throughput) {
    if (!creditsThroughput(event)) continue;
    const b = map.get(bucketKey(event.completionDate, granularity));
    if (b) {
      b.completed_point = round2(b.completed_point + event.points);
      b.completed_task += 1;
    }
  }

  const by_priority: Record<string, number> = {};
  const by_severity: Record<string, number> = {};
  let severity_available = false;
  const quality_items: QualityItem[] = [];
  for (const event of events.quality) {
    if (!creditsQuality(event)) continue;
    const b = map.get(bucketKey(event.date, granularity));
    if (!b) continue;
    if (event.kind === "defect") b.defect_count += 1;
    else b.bug_count += 1;
    // Severity/priority breakdown over the same quality items.
    const p = event.priority || "Unspecified";
    by_priority[p] = (by_priority[p] ?? 0) + 1;
    if (event.severity) {
      severity_available = true;
      by_severity[event.severity] = (by_severity[event.severity] ?? 0) + 1;
    }
    quality_items.push({
      key: event.issueKey,
      summary: event.summary,
      kind: event.kind,
      reporter: event.reporterName,
      priority: event.priority,
      severity: event.severity,
      date: event.date,
    });
  }

  // Most recent first; capped so the drill-down payload stays lean.
  quality_items.sort((a, b) => (a.date! < b.date! ? 1 : a.date! > b.date! ? -1 : 0));

  return {
    buckets: [...map.values()],
    breakdown: { by_priority, by_severity, severity_available },
    quality_items: quality_items.slice(0, QUALITY_ITEMS_CAP),
  };
}

export function buildTrends(args: {
  cfg: PerfConfig;
  issues: NormIssue[];
  start: string;
  end: string; // resolved (today when the request had no end_date)
  granularity: Granularity;
  creditsThroughput: (issue: NormIssue) => boolean; // assignee/tester in scope (or the target)
  creditsQuality: (issue: NormIssue) => boolean; // reporter in scope (or the target)
}): { buckets: TrendBucket[]; breakdown: QualityBreakdown; quality_items: QualityItem[] } {
  const { cfg, issues, start, end, granularity, creditsThroughput, creditsQuality } = args;
  const events = extractTrendEvents({ cfg, issues, start, end });
  const issueByKey = new Map(issues.map((i) => [i.issueKey, i]));
  return aggregateTrendEvents({
    events,
    start,
    end,
    granularity,
    creditsThroughput: (e) => creditsThroughput(issueByKey.get(e.issueKey)!),
    creditsQuality: (e) => creditsQuality(issueByKey.get(e.issueKey)!),
  });
}
