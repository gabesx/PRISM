import { prisma } from "@/lib/db";
import type { DigestSendLog } from "./digest";

// Per-send history for the two Google Chat digests — mirrors syncHistory.ts.
// Replaces the single overwritten performance.digest(.project).last_send
// Setting row: every attempt, not just the latest, is now recorded, so a
// scheduled failure leaves a diagnosable trace instead of getting silently
// clobbered by the next tick.

export type DigestKind = "kpi" | "project_status";
export type DigestRunStatus = "success" | "failed" | "skipped";

export type DigestSendHistoryRow = {
  id: number;
  status: DigestRunStatus;
  scope: string; // the period the send covered, e.g. "2026-W37" or "2026-09-13"
  mode: null;
  trigger: "cron" | "manual";
  startedAt: string;
  finishedAt: string | null;
  summaryLine: string | null;
  error: string | null;
};

const DEFAULT_LIMIT = 12;

function statusOf(log: DigestSendLog): DigestRunStatus {
  if (log.skipped) return "skipped";
  return log.ok ? "success" : "failed";
}

/** Record one digest send attempt. Returns `log` unchanged so callers' control flow is untouched. */
export async function recordDigestSend(
  kind: DigestKind,
  period: string | null,
  startedAt: Date,
  log: DigestSendLog
): Promise<DigestSendLog> {
  await prisma.digestSendRun.create({
    data: {
      digest: kind,
      trigger: log.trigger,
      status: statusOf(log),
      period,
      httpStatus: log.status ?? null,
      message: log.message.slice(0, 2_000),
      startedAt,
      finishedAt: new Date(),
    },
  });
  return log;
}

export async function loadRecentDigestHistory(
  limit = DEFAULT_LIMIT
): Promise<{ kpi: DigestSendHistoryRow[]; projectStatus: DigestSendHistoryRow[] }> {
  const take = Math.max(1, Math.min(50, limit));
  const [kpiRows, projectRows] = await Promise.all([
    prisma.digestSendRun.findMany({ where: { digest: "kpi" }, orderBy: { startedAt: "desc" }, take }),
    prisma.digestSendRun.findMany({
      where: { digest: "project_status" },
      orderBy: { startedAt: "desc" },
      take,
    }),
  ]);
  const toRow = (r: (typeof kpiRows)[number]): DigestSendHistoryRow => ({
    id: r.id,
    status: r.status as DigestRunStatus,
    scope: r.period ?? "(no period recorded)",
    mode: null,
    trigger: r.trigger === "cron" ? "cron" : "manual",
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt.toISOString(),
    summaryLine: r.status === "failed" ? null : r.message,
    error: r.status === "failed" ? r.message : null,
  });
  return { kpi: kpiRows.map(toRow), projectStatus: projectRows.map(toRow) };
}

export type DigestHealth = {
  /** Trailing failed cron-triggered sends, most recent first, stopping at the first success. */
  consecutiveCronFailures: number;
  lastCronSuccessAt: string | null;
  hoursSinceLastCronSuccess: number | null;
  /** True when the digest is enabled but no cron send has succeeded within `staleAfterHours`. */
  stale: boolean;
};

/** One bad send can be a transient blip; two in a row on the digest's own schedule is a real signal. */
export const DIGEST_ALERT_MIN_CONSECUTIVE_FAILURES = 2;
/** ~3 cadence periods with no successful scheduled send counts as stale. */
export const DIGEST_ALERT_STALE_CADENCE_MULTIPLIER = 3;

/**
 * Pure health evaluation over already-loaded history (ordered startedAt desc,
 * as `loadRecentDigestHistory` returns it). Manual and skipped sends never
 * break or extend the cron failure streak — only cron outcomes count, since
 * that's the schedule an admin actually depends on.
 */
export function evaluateDigestHealth(
  rows: DigestSendHistoryRow[],
  opts: { enabled: boolean; staleAfterHours: number; now?: Date }
): DigestHealth {
  const now = opts.now ?? new Date();
  const cronRows = rows.filter((r) => r.trigger === "cron");

  let consecutiveCronFailures = 0;
  for (const row of cronRows) {
    if (row.status === "failed") consecutiveCronFailures += 1;
    else if (row.status === "success") break;
    // "skipped" cron rows (weekend/holiday) are neither a failure nor a
    // success — they don't break or extend the streak.
  }

  const lastSuccess = cronRows.find((r) => r.status === "success");
  const lastCronSuccessAt = lastSuccess?.startedAt ?? null;
  const hoursSinceLastCronSuccess = lastCronSuccessAt
    ? (now.getTime() - new Date(lastCronSuccessAt).getTime()) / 3_600_000
    : null;
  // Require at least one recorded cron tick before calling it stale — a
  // digest enabled minutes ago, with no cron history yet, is not "broken".
  const stale =
    opts.enabled &&
    cronRows.length > 0 &&
    (hoursSinceLastCronSuccess === null || hoursSinceLastCronSuccess > opts.staleAfterHours);

  return { consecutiveCronFailures, lastCronSuccessAt, hoursSinceLastCronSuccess, stale };
}
