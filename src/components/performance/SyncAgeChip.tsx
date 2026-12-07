"use client";

import { syncAgeHours, syncAgeLabel } from "@/lib/performance/dates";

// Jira syncs once a day, so anything past a day and a half means a tick was
// missed — not "recent data with a stale-looking clock".
const STALE_AFTER_HOURS = 36;
const VERY_STALE_AFTER_HOURS = 72;

/**
 * Freshness of the underlying Jira sync, for page headers.
 *
 * The point is not decoration: a semester chart renders identically whether it
 * was synced an hour ago or last week, so leadership can read a stale number
 * as current. Amber past a missed daily tick, red past three days.
 */
export default function SyncAgeChip({
  at,
  label,
  loading,
  className = "",
}: {
  /** ISO instant of the last sync, or null when it has never run. */
  at: string | null;
  /** Server-rendered label; recomputed client-side so it ages with the tab. */
  label?: string;
  loading?: boolean;
  className?: string;
}) {
  const hours = syncAgeHours(at);
  const text = loading ? "Updating…" : at ? syncAgeLabel(at) : (label ?? "No sync yet");
  const never = !loading && !at;
  const veryStale = hours != null && hours >= VERY_STALE_AFTER_HOURS;
  const stale = hours != null && hours >= STALE_AFTER_HOURS;

  const tone =
    loading
      ? "border-slate-200 bg-slate-50 text-slate-500"
      : never || veryStale
        ? "border-red-200 bg-red-50 text-red-700"
        : stale
          ? "border-amber-200 bg-amber-50 text-amber-700"
          : "border-slate-200 bg-slate-50 text-slate-500";

  const title = at
    ? `Jira data last synced ${new Date(at).toLocaleString()}${
        stale ? " — the daily sync looks overdue, so these numbers may be behind." : ""
      }`
    : "No Jira sync has been recorded yet — these numbers may be incomplete.";

  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${tone} ${className}`}
    >
      {(stale || never) && !loading && <span aria-hidden>⚠️</span>}
      <span>
        Jira synced <span className="font-medium">{text}</span>
      </span>
    </span>
  );
}
