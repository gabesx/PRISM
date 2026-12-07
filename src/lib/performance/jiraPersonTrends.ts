import type { PerfConfig } from "./config";
import { classifyStatus, effectiveSP, type NormIssue } from "./issues";
import {
  bucketStart,
  enumerateBuckets,
  metricFromBuckets,
  type Granularity,
  type PersonMetric,
} from "./scmPersonTrends";

export type JiraPersonBuckets = Map<
  number,
  { points: Map<string, number>; tasks: Map<string, number> }
>;

export type SerializedJiraPersonBuckets = Array<{
  id: number;
  points: [string, number][];
  tasks: [string, number][];
}>;

export type JiraPersonTrendRow = {
  key: string;
  name: string;
  sub: string | null;
  mapped: true;
  metrics: { points: PersonMetric; tasks: PersonMetric };
  total: number;
};

export function serializeJiraPersonBuckets(byPerson: JiraPersonBuckets): SerializedJiraPersonBuckets {
  return [...byPerson.entries()].map(([id, rec]) => ({
    id,
    points: [...rec.points.entries()],
    tasks: [...rec.tasks.entries()],
  }));
}

/**
 * Completed points & tasks per (assignee, time bucket) over [start, end].
 * Mirrors buildTrends' velocity rule (distinct done issues, bucketed by
 * resolution date with an updated-date fallback) but attributes to the assignee
 * for a per-person view. `visibleIds` = null means unrestricted.
 */
export function buildJiraPersonThroughput(args: {
  cfg: PerfConfig;
  issues: NormIssue[];
  granularity: Granularity;
  visibleIds: Set<number> | null;
}): JiraPersonBuckets {
  const { cfg, issues, granularity, visibleIds } = args;
  const byPerson: JiraPersonBuckets = new Map();
  const ensure = (id: number) => {
    let rec = byPerson.get(id);
    if (!rec) {
      rec = { points: new Map(), tasks: new Map() };
      byPerson.set(id, rec);
    }
    return rec;
  };

  const counted = new Set<string>();
  for (const issue of issues) {
    if (issue.excluded) continue;
    if (issue.assigneeId == null) continue;
    if (visibleIds && !visibleIds.has(issue.assigneeId)) continue;
    if (classifyStatus(issue, cfg) !== "done") continue;
    const completion = issue.resolutionDate ?? issue.updatedDate;
    if (!completion) continue;
    if (counted.has(issue.issueKey)) continue;
    counted.add(issue.issueKey);
    const key = bucketStart(new Date(`${completion.slice(0, 10)}T00:00:00Z`), granularity);
    const rec = ensure(issue.assigneeId);
    rec.points.set(key, (rec.points.get(key) ?? 0) + effectiveSP(issue));
    rec.tasks.set(key, (rec.tasks.get(key) ?? 0) + 1);
  }
  return byPerson;
}

export function rankJiraPersonTrendRows(args: {
  serialized: SerializedJiraPersonBuckets;
  nameOf: Map<number, string>;
  divisionOf: Map<number, string>;
  visibleSet: Set<number> | null;
  startDate: string;
  endDate: string;
  prevStart: string;
  granularity: Granularity;
}): JiraPersonTrendRow[] {
  const { serialized, nameOf, divisionOf, visibleSet, startDate, endDate, prevStart, granularity } = args;
  const startKey = bucketStart(new Date(`${startDate}T00:00:00Z`), granularity);
  const prevStartKey = bucketStart(new Date(`${prevStart}T00:00:00Z`), granularity);
  const currentBuckets = enumerateBuckets(
    new Date(`${startDate}T00:00:00Z`),
    new Date(`${endDate}T00:00:00Z`),
    granularity
  );
  return serialized
    .filter((r) => visibleSet === null || visibleSet.has(r.id))
    .map((r) => {
      const points = metricFromBuckets(new Map(r.points), currentBuckets, prevStartKey, startKey);
      const tasks = metricFromBuckets(new Map(r.tasks), currentBuckets, prevStartKey, startKey);
      return {
        key: String(r.id),
        name: nameOf.get(r.id) ?? `#${r.id}`,
        sub: divisionOf.get(r.id) ?? null,
        mapped: true as const,
        metrics: { points, tasks },
        total: points.value + tasks.value,
      };
    })
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, 100);
}
