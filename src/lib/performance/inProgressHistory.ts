import { prisma } from "@/lib/db";
import type { PerfConfig } from "./config";
import { inProgressFromTransitions, isInProgressStatus } from "./jira";
import { inProgressIntervals, inProgressSpan } from "./inProgressSpan";
import type { InProgressQuality } from "./inProgressQuality";

type Transition = { at: string; from: string | null; to: string };

const CHUNK = 2000;

export type { InProgressQuality };

export type InProgressResult = {
  /** null when quality is `incomplete`: no reliable figure exists */
  seconds: number | null;
  quality: InProgressQuality;
  /** First time the issue moved into In Progress (ISO). Only set by loadInProgressByKey, and only when it did enter. */
  enteredAt?: string;
  /** Last time it moved out of In Progress (ISO). Absent while it is still In Progress, or when it never entered. */
  leftAt?: string;
  /** Every stretch In Progress as [start, end] epoch ms (the open one ends at `now`). Same condition as enteredAt. */
  intervals?: Array<[number, number]>;
};

type CoverageStatus = "complete" | "partial" | "unavailable";

/**
 * Pure rule behind every figure. `coverage` is what jira_issue_history_coverage says about the issue (null = never captured).
 * Only a COMPLETE capture may produce a number; without one the answer is "incomplete", never zero.
 *
 * `createdAt` is the issue's exact creation instant (ISO), or null when unknown. It matters only for the time BEFORE the first recorded
 * status change, and only when the issue started life in an In Progress status (rare: created straight into it). If that is the case
 * and the creation instant is unknown, that first period cannot be bounded, so the answer is "incomplete" rather than a guess.
 */
export function resolveInProgress(
  coverage: CoverageStatus | null,
  transitions: Transition[],
  createdAt: string | null,
  currentStatus: string | null,
  cfg: PerfConfig,
  now: number = Date.now(),
  /** The stored history is older than the issue's last change (see {@link historyIsStale}): its figure would be a guess. */
  stale: boolean = false
): InProgressResult {
  if (coverage !== "complete" || stale) return { seconds: null, quality: "incomplete" };
  if (startsInProgress(transitions, currentStatus, cfg) && !createdAt) return { seconds: null, quality: "incomplete" };
  const { inProgressSeconds, active } = inProgressFromTransitions(transitions, createdAt, cfg, now, currentStatus);
  if (active) return { seconds: inProgressSeconds ?? 0, quality: "active" };
  if (inProgressSeconds != null && inProgressSeconds > 0) return { seconds: inProgressSeconds, quality: "calculated" };
  return { seconds: 0, quality: "verified_zero" };
}

/**
 * A "complete" capture is only a snapshot: the issue may have moved since. Its figure is provably INFLATED, so the history cannot give one, when
 *  - its last recorded change put the issue In Progress, but the issue is not In Progress now: the open stretch the walk runs to "now"
 *    really ended at some unrecorded moment (a stretch of days or weeks credited to an issue that was Done), or
 *  - it records no status change at all, the issue is In Progress now, and it was updated after the capture: it was still in its first
 *    status at capture time and moved since, so counting from creation would credit all the time it spent in To Do.
 * A history that merely missed a later move is a lower bound, not an inflation; it keeps its figure (see docs/evidence/pr-244).
 * With no known current status nothing can be compared, so the history is taken as it is.
 */
export function historyIsStale(
  transitions: Transition[],
  currentStatus: string | null,
  cfg: PerfConfig,
  capturedAt: number | null,
  updatedAt: number | null
): boolean {
  if (!currentStatus) return false;
  const last = [...transitions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
  if (last) return isInProgressStatus(last.to, cfg) && !isInProgressStatus(currentStatus, cfg);
  return isInProgressStatus(currentStatus, cfg) && capturedAt != null && updatedAt != null && updatedAt > capturedAt;
}

/** The issue's status before any recorded change: the first change's "from", or its current status if it never changed. */
function startsInProgress(transitions: Transition[], currentStatus: string | null, cfg: PerfConfig): boolean {
  const first = [...transitions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
  return isInProgressStatus(first ? first.from : currentStatus, cfg);
}

/**
 * In Progress per issue key, worked out from the status changes kept in jira_issue_field_events and the coverage of that history
 * (jira_issue_history_coverage). The same rule as the Jira changelog walk behind a person's performance page, but read from our own
 * database, so it makes no Jira calls. `statusByKey` is the issue's current status, used only when it never changed status.
 * The exact creation instant (jira_issues.created_date) is read, in one extra query, only for the rare issue that started in an
 * In Progress status; no other issue's figure depends on it.
 * Every requested key gets an entry; one whose history is not completely stored comes back `incomplete`.
 */
export async function loadInProgressByKey(
  keys: string[],
  cfg: PerfConfig,
  now: number = Date.now(),
  statusByKey: Map<string, string | null> = new Map()
): Promise<Map<string, InProgressResult>> {
  const out = new Map<string, InProgressResult>();
  const wanted = [...new Set(keys)];
  for (let i = 0; i < wanted.length; i += CHUNK) {
    const chunk = wanted.slice(i, i + CHUNK);
    // Two queries per chunk, however many issues: coverage first (it decides whether a number is allowed at all), then the events.
    const cov = await prisma.$queryRaw<{ issueKey: string; status: string; capturedAt: Date | null }[]>`
      SELECT ii.issue_key AS "issueKey", c.status AS status, c.captured_at AS "capturedAt"
      FROM jira_issue_identity ii
      JOIN jira_issue_history_coverage c ON c.jira_issue_id = ii.jira_issue_id
      WHERE ii.issue_key = ANY(${chunk})`;
    // An issue key can be moved and so map to two Jira ids; the best coverage wins, so a stale duplicate cannot hide a complete one.
    const rank: Record<string, number> = { complete: 2, partial: 1, unavailable: 0 };
    const coverage = new Map<string, CoverageStatus>();
    const capturedAt = new Map<string, number>();
    for (const r of cov) {
      const prev = coverage.get(r.issueKey);
      if (!prev || (rank[r.status] ?? 0) > rank[prev]) {
        coverage.set(r.issueKey, r.status as CoverageStatus);
        if (r.capturedAt) capturedAt.set(r.issueKey, r.capturedAt.getTime());
      }
    }
    const complete = chunk.filter((k) => coverage.get(k) === "complete");
    const byKey = new Map<string, Transition[]>();
    for (let j = 0; j < complete.length; j += CHUNK) {
      const rows = await prisma.$queryRaw<{ issueKey: string; eventAt: Date; fromValue: string | null; toValue: string | null }[]>`
        SELECT ii.issue_key AS "issueKey", e.event_at AS "eventAt", e.from_value AS "fromValue", e.to_value AS "toValue"
        FROM jira_issue_field_events e
        JOIN jira_issue_identity ii ON ii.jira_issue_id = e.jira_issue_id
        WHERE e.field_key = 'status' AND ii.issue_key = ANY(${complete.slice(j, j + CHUNK)})
        ORDER BY ii.issue_key, e.event_at, e.history_id, e.item_index`;
      for (const r of rows) {
        const list = byKey.get(r.issueKey) ?? [];
        list.push({ at: r.eventAt.toISOString(), from: r.fromValue, to: r.toValue ?? "Unknown Status" });
        byKey.set(r.issueKey, list);
      }
    }
    // Only an issue that began in an In Progress status needs its creation instant (the time before its first change). Almost always none.
    const needCreated = complete.filter((k) => startsInProgress(byKey.get(k) ?? [], statusByKey.get(k) ?? null, cfg));
    const createdAt = new Map<string, string>();
    const updatedAt = new Map<string, number>();
    if (needCreated.length > 0) {
      const rows = await prisma.$queryRaw<{ issueKey: string; createdAt: Date | null; updatedAt: Date | null }[]>`
        SELECT issue_key AS "issueKey", created_date AS "createdAt", updated_date AS "updatedAt" FROM jira_issues WHERE issue_key = ANY(${needCreated}) AND created_date IS NOT NULL`;
      for (const r of rows) {
        if (r.createdAt) createdAt.set(r.issueKey, r.createdAt.toISOString());
        if (r.updatedAt) updatedAt.set(r.issueKey, r.updatedAt.getTime());
      }
    }
    for (const key of chunk) {
      const stale = coverage.get(key) === "complete" && historyIsStale(byKey.get(key) ?? [], statusByKey.get(key) ?? null, cfg, capturedAt.get(key) ?? null, updatedAt.get(key) ?? null);
      const resolved = resolveInProgress(coverage.get(key) ?? null, byKey.get(key) ?? [], createdAt.get(key) ?? null, statusByKey.get(key) ?? null, cfg, now, stale);
      // The dates only exist where the hours do: an incomplete history says nothing about when the issue moved.
      const span = resolved.quality === "incomplete" ? null : inProgressSpan(byKey.get(key) ?? [], createdAt.get(key) ?? null, statusByKey.get(key) ?? null, cfg);
      out.set(
        key,
        span?.enteredAt
          ? {
              ...resolved,
              enteredAt: span.enteredAt,
              ...(span.leftAt ? { leftAt: span.leftAt } : {}),
              intervals: inProgressIntervals(byKey.get(key) ?? [], createdAt.get(key) ?? null, statusByKey.get(key) ?? null, cfg, now),
            }
          : resolved
      );
    }
  }
  return out;
}

/**
 * Back-compat view of {@link loadInProgressByKey}: seconds per key, only for issues that have a figure
 * (an `incomplete` issue is left out, as an issue with no stored history always was).
 */
export async function loadInProgressSecondsByKey(
  keys: string[],
  cfg: PerfConfig,
  now: number = Date.now()
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const [key, r] of await loadInProgressByKey(keys, cfg, now)) if (r.seconds != null) out.set(key, r.seconds);
  return out;
}

type WithProgress = {
  issueKey: string;
  assigneeId: number | null;
  statusName?: string | null;
  inProgressSeconds?: number | null;
  inProgressQuality?: InProgressQuality;
  inProgressEnteredAt?: string | null;
  inProgressLeftAt?: string | null;
  inProgressIntervals?: Array<[number, number]>;
};

/**
 * `issues` with the In Progress figure from the stored status history, and `inProgressQuality` saying how far to trust it.
 *  - complete history: inProgressSeconds is the calculated value (0 only when the history proves there was none);
 *  - incomplete history: inProgressSeconds is left as it was (the issue's own, almost empty, column) and quality is `incomplete`,
 *    so a consumer can show "no data" instead of a zero.
 * Only issues assigned to `assigneeIds` are looked up, so a squad doesn't read the whole year's history. Other issues are untouched.
 */
export async function withHistoryInProgress<T extends WithProgress>(issues: T[], assigneeIds: Set<number>, cfg: PerfConfig): Promise<T[]> {
  const mine = issues.filter((i) => i.assigneeId != null && assigneeIds.has(i.assigneeId));
  if (mine.length === 0) return issues;
  const results = await loadInProgressByKey(
    mine.map((i) => i.issueKey),
    cfg,
    Date.now(),
    new Map(mine.map((i) => [i.issueKey, i.statusName ?? null]))
  );
  const mineKeys = new Set(mine.map((i) => i.issueKey));
  return issues.map((i) => {
    const r = mineKeys.has(i.issueKey) ? results.get(i.issueKey) : undefined;
    if (!r) return i;
    if (r.seconds == null) return { ...i, inProgressQuality: r.quality };
    return {
      ...i,
      inProgressSeconds: r.seconds,
      inProgressQuality: r.quality,
      ...(r.enteredAt ? { inProgressEnteredAt: r.enteredAt } : {}),
      ...(r.leftAt ? { inProgressLeftAt: r.leftAt } : {}),
      ...(r.intervals ? { inProgressIntervals: r.intervals } : {}),
    };
  });
}
