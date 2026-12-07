import type { PerfConfig } from "./config";
import { isInProgressStatus } from "./jira";

type Transition = { at: string; from: string | null; to: string };

export type InProgressSpan = {
  /** The first moment the issue was in an In Progress status (ISO instant); null if it never was. */
  enteredAt: string | null;
  /** The last moment it left In Progress (ISO instant); null if it never was, or it is In Progress right now. */
  leftAt: string | null;
};

/**
 * When an issue first moved INTO In Progress and when it last moved OUT of it, from its status changes.
 * Same notion of "In Progress" as the hours figure (`isInProgressStatus`), so the two always agree:
 *  - a move between two In Progress statuses is neither an entry nor an exit;
 *  - an issue that bounced in and out has the FIRST entry and the LAST exit;
 *  - an issue back in progress after an exit has no exit (it is still open);
 *  - an issue created straight into In Progress entered at `createdIso`. Without it the entry is unknown, so the caller must only
 *    ask for a span when the history is complete (see resolveInProgress, which refuses that case).
 */
export function inProgressSpan(
  transitions: Transition[],
  createdIso: string | null,
  initialStatus: string | null,
  cfg: PerfConfig
): InProgressSpan {
  const sorted = [...transitions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const inProgress = (s: string | null) => isInProgressStatus(s, cfg);

  let status = sorted[0] ? sorted[0].from : initialStatus;
  let enteredAt: string | null = inProgress(status) ? createdIso : null;
  let leftAt: string | null = null;
  for (const t of sorted) {
    const was = inProgress(status);
    const now = inProgress(t.to);
    if (!was && now) {
      enteredAt ??= t.at;
      leftAt = null;
    } else if (was && !now) {
      leftAt = t.at;
    }
    status = t.to;
  }
  return { enteredAt, leftAt };
}

/**
 * Every stretch the issue spent In Progress, as [start, end] epoch milliseconds, with the same walk as `inProgressFromTransitions`
 * (so the lengths add up to the same hours): the time before the first change counts from creation, a move between two In Progress
 * statuses continues the stretch, and a stretch still open runs to `now`. Used to count working hours only.
 */
export function inProgressIntervals(
  transitions: Transition[],
  createdIso: string | null,
  initialStatus: string | null,
  cfg: PerfConfig,
  now: number
): Array<[number, number]> {
  const sorted = [...transitions].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const inProgress = (s: string | null) => isInProgressStatus(s, cfg);
  const out: Array<[number, number]> = [];
  const prevAt = createdIso ? Date.parse(createdIso) : null;
  let prevStatus = sorted[0] ? sorted[0].from : initialStatus;
  let open: number | null = null; // start of the stretch in progress right now
  const close = (end: number) => {
    if (open != null && end > open) out.push([open, end]);
    open = null;
  };
  if (inProgress(prevStatus) && prevAt != null) open = prevAt;
  for (const t of sorted) {
    const at = Date.parse(t.at);
    const was = inProgress(prevStatus);
    const isNow = inProgress(t.to);
    if (!was && isNow) open = at;
    else if (was && !isNow) close(at);
    prevStatus = t.to;
  }
  if (open != null) close(now);
  return out;
}
