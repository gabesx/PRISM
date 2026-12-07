import { CalendarClock, CircleCheck, CircleDashed, CircleX, Clock, Pencil, type LucideIcon } from "lucide-react";
import { formatYmd } from "@/lib/performance/formatDates";
import { RELEASE_STATE_LABELS, REVIEW_STATUSES, type ReleaseStateName, type ReviewStatus } from "@/lib/performance/testReportListParams";

export const STATUS_STYLE: Record<ReviewStatus, { pill: string; dot: string; Icon: LucideIcon }> = {
  Approved: { pill: "bg-emerald-50 text-emerald-700", dot: "bg-emerald-500", Icon: CircleCheck },
  "In Review": { pill: "bg-blue-50 text-blue-700", dot: "bg-blue-500", Icon: Clock },
  Draft: { pill: "bg-amber-50 text-amber-800", dot: "bg-amber-400", Icon: Pencil },
  Rejected: { pill: "bg-red-50 text-red-700", dot: "bg-red-500", Icon: CircleX },
};

/** The review status of a report, worked out from its sign-off rows. */
export function StatusPill({ status, large = false }: { status: string; large?: boolean }) {
  const known = (REVIEW_STATUSES as readonly string[]).includes(status);
  const style = STATUS_STYLE[(known ? status : "Draft") as ReviewStatus];
  return (
    <span
      title="Worked out from the sign-offs in section 12 of the report"
      className={`inline-flex items-center gap-1.5 rounded-full font-medium ${large ? "px-3.5 py-1.5 text-sm" : "px-2.5 py-1 text-xs"} ${style.pill}`}
    >
      <style.Icon aria-hidden className={large ? "h-[18px] w-[18px]" : "h-4 w-4"} />
      {known ? status : "Draft"}
    </span>
  );
}

export const RELEASE_STYLE: Record<ReleaseStateName, { pill: string; dot: string; Icon: LucideIcon }> = {
  released: { pill: "bg-emerald-50 text-emerald-700", dot: "bg-emerald-500", Icon: CircleCheck },
  scheduled: { pill: "bg-blue-50 text-blue-700", dot: "bg-blue-500", Icon: CalendarClock },
  not_released: { pill: "bg-slate-100 text-slate-600", dot: "bg-slate-300", Icon: CircleDashed },
};

/** "Oct 30", or "Sep 12, 2025" when the year is not the current one: short enough for a table cell, the full date is in the tooltip. */
function shortDate(ymd: string): string {
  const withYear = formatYmd(ymd);
  return ymd.slice(0, 4) === String(new Date().getFullYear()) ? withYear.replace(/, \d{4}$/, "") : withYear;
}

/**
 * Whether the release has shipped, with its date. Worked out from the report's release date (set on the report page), not from the
 * sign-offs. The tooltip has the full date and how far the release checklist is. `showProgress` adds the checklist count beside it
 * (used where there is room, like the grid view).
 */
export function ReleasePill({ state, date, done, total, showProgress = false }: { state: ReleaseStateName; date: string | null; done: number; total: number; showProgress?: boolean }) {
  const style = RELEASE_STYLE[state];
  const label = state === "not_released" || !date ? RELEASE_STATE_LABELS[state] : `${RELEASE_STATE_LABELS[state]} · ${shortDate(date)}`;
  const tip = [state === "not_released" || !date ? RELEASE_STATE_LABELS[state] : `${RELEASE_STATE_LABELS[state]} on ${formatYmd(date)}`, total > 0 ? `Checklist: ${done} of ${total} done` : null].filter(Boolean).join(". ");
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap" title={tip}>
      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${style.pill}`}>
        <style.Icon aria-hidden className="h-4 w-4" />
        {label}
      </span>
      {showProgress && total > 0 && (
        <span className="text-xs tabular-nums text-slate-500">
          {done}/{total}
        </span>
      )}
    </span>
  );
}
