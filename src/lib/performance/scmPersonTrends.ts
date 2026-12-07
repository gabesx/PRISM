import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";

export type Granularity = "week" | "month";

export type PersonMetric = {
  value: number; // total this period
  previous: number; // total previous period
  change_pct: number | null;
  spark: number[]; // per-bucket counts across the current period
};

export type PersonTrendRow = {
  login: string;
  name: string;
  division: string | null;
  mapped: boolean;
  prs_merged: PersonMetric;
  commits: PersonMetric;
  tasks_closed: PersonMetric;
  reviews: PersonMetric;
  comments: PersonMetric;
  total: number; // sum of current-period values, for ranking
};

type Roster = { login: string; name: string; division: string | null }[];

/** Bucket start (UTC) matching Postgres date_trunc: Monday for week, 1st for month. */
export function bucketStart(d: Date, unit: Granularity): string {
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  if (unit === "month") {
    x.setUTCDate(1);
  } else {
    const dow = x.getUTCDay(); // 0=Sun..6=Sat; Postgres week starts Monday
    const back = (dow + 6) % 7;
    x.setUTCDate(x.getUTCDate() - back);
  }
  return x.toISOString().slice(0, 10);
}

/** Ordered bucket-start keys spanning [start, end] inclusive. */
export function enumerateBuckets(start: Date, end: Date, unit: Granularity): string[] {
  const keys: string[] = [];
  const cursor = new Date(`${bucketStart(start, unit)}T00:00:00.000Z`);
  const endMs = end.getTime();
  let guard = 0;
  while (cursor.getTime() <= endMs && guard++ < 1000) {
    keys.push(cursor.toISOString().slice(0, 10));
    if (unit === "month") cursor.setUTCMonth(cursor.getUTCMonth() + 1);
    else cursor.setUTCDate(cursor.getUTCDate() + 7);
  }
  return keys;
}

function pctChange(cur: number, prev: number): number | null {
  if (prev === 0) return cur === 0 ? 0 : null;
  const pct = Math.round(((cur - prev) / prev) * 1000) / 10;
  return Math.max(-999, Math.min(999, pct));
}

/** Turn a bucketKey→count map into a metric: current spark + totals + delta. */
export function metricFromBuckets(
  byBucket: Map<string, number>,
  currentBuckets: string[],
  prevStartKey: string,
  startKey: string
): PersonMetric {
  const spark = currentBuckets.map((k) => byBucket.get(k) ?? 0);
  const value = spark.reduce((a, b) => a + b, 0);
  let previous = 0;
  for (const [k, n] of byBucket) if (k >= prevStartKey && k < startKey) previous += n;
  return { value, previous, change_pct: pctChange(value, previous), spark };
}

type ScmPersonMetricKey = "prs_merged" | "commits" | "tasks_closed" | "reviews" | "comments";
export type ScmPersonCounts = Map<string, Record<ScmPersonMetricKey, Map<string, number>>>;

/** JSON-safe form of `ScmPersonCounts` for round-tripping through `cached()`. */
export type SerializedScmPersonCounts = Array<[string, Record<ScmPersonMetricKey, [string, number][]>]>;

export function serializeScmPersonCounts(counts: ScmPersonCounts): SerializedScmPersonCounts {
  return [...counts.entries()].map(([login, rec]) => [
    login,
    {
      prs_merged: [...rec.prs_merged.entries()],
      commits: [...rec.commits.entries()],
      tasks_closed: [...rec.tasks_closed.entries()],
      reviews: [...rec.reviews.entries()],
      comments: [...rec.comments.entries()],
    },
  ]);
}

export function reviveScmPersonCounts(serialized: SerializedScmPersonCounts): ScmPersonCounts {
  return new Map(
    serialized.map(([login, rec]) => [
      login,
      {
        prs_merged: new Map(rec.prs_merged),
        commits: new Map(rec.commits),
        tasks_closed: new Map(rec.tasks_closed),
        reviews: new Map(rec.reviews),
        comments: new Map(rec.comments),
      },
    ])
  );
}

/**
 * Per-(login, bucket) SCM activity counts, every author in the window — no
 * visibility scope applied. This is the expensive part (a SQL scan plus a PR
 * table read for reviewer parsing), so it's the part worth caching; which
 * logins the caller may actually see is decided afterward, by
 * `buildScmPersonRowsFromCounts` (§5 — same pattern as the Team route).
 */
export async function fetchScmPersonCounts(
  start: Date,
  end: Date,
  granularity: Granularity
): Promise<ScmPersonCounts> {
  const spanMs = end.getTime() - start.getTime();
  const prevStart = new Date(start.getTime() - spanMs - 1);

  // Count metrics per (login, bucket) in one grouped SQL pass over the full
  // current+previous span — avoids pulling every activity row into Node.
  const counts = await prisma.$queryRaw<
    Array<{ login: string; bucket: Date; prs_merged: number; commits: number; tasks_closed: number; comments: number }>
  >(Prisma.sql`
    SELECT lower(author_handle) AS login,
      date_trunc(${granularity}, occurred_at) AS bucket,
      count(*) FILTER (WHERE kind IN ('pr','mr') AND state = 'merged')::int AS prs_merged,
      count(*) FILTER (WHERE kind = 'commit')::int AS commits,
      count(*) FILTER (WHERE kind = 'issue' AND state = 'closed')::int AS tasks_closed,
      count(*) FILTER (WHERE kind = 'comment')::int AS comments
    FROM scm_activities
    WHERE occurred_at >= ${prevStart} AND occurred_at <= ${end} AND author_handle IS NOT NULL
    GROUP BY 1, 2
  `);

  // Reviews come from PR metadata.reviewers (JSON), so they can't be grouped in
  // SQL — parse the PR rows and bucket by the PR's occurredAt.
  const prRows = await prisma.scmActivity.findMany({
    where: { kind: { in: ["pr", "mr"] }, occurredAt: { gte: prevStart, lte: end } },
    select: { occurredAt: true, metadata: true },
  });

  const perLogin: ScmPersonCounts = new Map();
  const ensure = (login: string) => {
    let rec = perLogin.get(login);
    if (!rec) {
      rec = {
        prs_merged: new Map(),
        commits: new Map(),
        tasks_closed: new Map(),
        reviews: new Map(),
        comments: new Map(),
      };
      perLogin.set(login, rec);
    }
    return rec;
  };
  const bump = (m: Map<string, number>, key: string, n: number) => m.set(key, (m.get(key) ?? 0) + n);

  for (const r of counts) {
    if (!r.login) continue;
    const key = new Date(r.bucket).toISOString().slice(0, 10);
    const rec = ensure(r.login);
    if (r.prs_merged) bump(rec.prs_merged, key, r.prs_merged);
    if (r.commits) bump(rec.commits, key, r.commits);
    if (r.tasks_closed) bump(rec.tasks_closed, key, r.tasks_closed);
    if (r.comments) bump(rec.comments, key, r.comments);
  }

  for (const pr of prRows) {
    const key = bucketStart(pr.occurredAt, granularity);
    let reviewers: unknown;
    try {
      reviewers = pr.metadata ? (JSON.parse(pr.metadata) as { reviewers?: unknown }).reviewers : null;
    } catch {
      reviewers = null;
    }
    if (!Array.isArray(reviewers)) continue;
    const seen = new Set<string>();
    for (const raw of reviewers) {
      const login = typeof raw === "string" ? raw.trim().toLowerCase() : "";
      if (!login || seen.has(login)) continue;
      seen.add(login);
      bump(ensure(login).reviews, key, 1);
    }
  }

  return perLogin;
}

/** Bucket + scope `perLogin` counts into ranked rows for one actor's request. */
export function buildScmPersonRowsFromCounts(args: {
  perLogin: ScmPersonCounts;
  start: Date;
  end: Date;
  granularity: Granularity;
  roster: Roster;
  /** GitHub logins the actor may see; null = unrestricted. */
  visibleLogins: Set<string> | null;
}): PersonTrendRow[] {
  const { perLogin, start, end, granularity, roster, visibleLogins } = args;
  const spanMs = end.getTime() - start.getTime();
  const prevStart = new Date(start.getTime() - spanMs - 1);
  const startKey = bucketStart(start, granularity);
  const prevStartKey = bucketStart(prevStart, granularity);
  const currentBuckets = enumerateBuckets(start, end, granularity);
  const rosterByLogin = new Map(roster.map((m) => [m.login.trim().toLowerCase(), m]));

  const rows: PersonTrendRow[] = [];
  for (const [login, rec] of perLogin) {
    if (visibleLogins && !visibleLogins.has(login)) continue;
    const member = rosterByLogin.get(login);
    const prs_merged = metricFromBuckets(rec.prs_merged, currentBuckets, prevStartKey, startKey);
    const commits = metricFromBuckets(rec.commits, currentBuckets, prevStartKey, startKey);
    const tasks_closed = metricFromBuckets(rec.tasks_closed, currentBuckets, prevStartKey, startKey);
    const reviews = metricFromBuckets(rec.reviews, currentBuckets, prevStartKey, startKey);
    const comments = metricFromBuckets(rec.comments, currentBuckets, prevStartKey, startKey);
    const total =
      prs_merged.value + commits.value + tasks_closed.value + reviews.value + comments.value;
    if (total === 0) continue; // no current-period activity → skip
    rows.push({
      login,
      name: member?.name ?? `@${login}`,
      division: member?.division ?? null,
      mapped: Boolean(member),
      prs_merged,
      commits,
      tasks_closed,
      reviews,
      comments,
      total,
    });
  }

  rows.sort((a, b) => b.total - a.total);
  return rows.slice(0, 100);
}

export async function buildScmPersonTrends(args: {
  start: Date;
  end: Date;
  granularity: Granularity;
  roster: Roster;
  /** GitHub logins the actor may see; null = unrestricted. */
  visibleLogins: Set<string> | null;
}): Promise<PersonTrendRow[]> {
  const { start, end, granularity, roster, visibleLogins } = args;
  const perLogin = await fetchScmPersonCounts(start, end, granularity);
  return buildScmPersonRowsFromCounts({ perLogin, start, end, granularity, roster, visibleLogins });
}
