import {
  enumerateInclusiveYmd,
  isValidDateStr,
  MAX_LEAVE_RANGE_DAYS,
} from "@/lib/performance/dates";

export const LEAVE_REASONS = ["annual", "sick", "maternity", "other"] as const;
export type LeaveReason = (typeof LEAVE_REASONS)[number];

export const MAX_LEAVE_NOTE = 80;

export const LEAVE_REASON_LABELS: Record<LeaveReason, string> = {
  annual: "Annual leave",
  sick: "Sick leave",
  maternity: "Maternity",
  other: "Other",
};

export type LeaveDayRow = {
  id: number;
  jiraUserId: number;
  onDate: string;
  name: string;
  reason: string;
  otherNote: string;
};

export type LeaveRange = {
  jiraUserId: number;
  name: string;
  startDate: string;
  endDate: string;
  reason: LeaveReason;
  otherNote: string;
  dayIds: number[];
  calendarDays: number;
};

export function parseLeaveReason(raw: unknown): LeaveReason | null {
  if (typeof raw !== "string") return null;
  return (LEAVE_REASONS as readonly string[]).includes(raw) ? (raw as LeaveReason) : null;
}

export function normalizeLeaveFields(
  reason: LeaveReason,
  otherNote: unknown
): { otherNote: string; error?: string } {
  const note = typeof otherNote === "string" ? otherNote.trim() : "";
  if (note.length > MAX_LEAVE_NOTE) {
    return { otherNote: "", error: `Note is at most ${MAX_LEAVE_NOTE} characters.` };
  }
  if (reason === "other") {
    if (!note) return { otherNote: "", error: "`otherNote` is required when reason is other." };
    return { otherNote: note };
  }
  return { otherNote: note };
}

function addOneDay(ymd: string): string {
  const t = Date.parse(`${ymd}T00:00:00.000Z`) + 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

export function groupLeaveRanges(days: LeaveDayRow[]): LeaveRange[] {
  const sorted = [...days].sort((a, b) => {
    if (a.jiraUserId !== b.jiraUserId) return a.jiraUserId - b.jiraUserId;
    return a.onDate.localeCompare(b.onDate);
  });
  const ranges: LeaveRange[] = [];
  for (const row of sorted) {
    const reason = parseLeaveReason(row.reason) ?? "annual";
    const otherNote = row.otherNote ?? "";
    const last = ranges[ranges.length - 1];
    if (
      last &&
      last.jiraUserId === row.jiraUserId &&
      last.reason === reason &&
      last.otherNote === otherNote &&
      addOneDay(last.endDate) === row.onDate
    ) {
      last.endDate = row.onDate;
      last.dayIds.push(row.id);
      last.calendarDays += 1;
      continue;
    }
    ranges.push({
      jiraUserId: row.jiraUserId,
      name: row.name,
      startDate: row.onDate,
      endDate: row.onDate,
      reason,
      otherNote,
      dayIds: [row.id],
      calendarDays: 1,
    });
  }
  return ranges;
}

export function rangeKey(r: Pick<LeaveRange, "jiraUserId" | "startDate" | "endDate">): string {
  return `${r.jiraUserId}:${r.startDate}:${r.endDate}`;
}

export type LeaveRangeRef = { jiraUserId: number; startDate: string; endDate: string };

export function parseLeaveRangeRefs(raw: unknown): LeaveRangeRef[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: LeaveRangeRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") return null;
    const rec = item as { jiraUserId?: unknown; startDate?: unknown; endDate?: unknown };
    const jiraUserId = Number(rec.jiraUserId);
    const startDate = rec.startDate;
    const endDate = rec.endDate;
    if (
      !Number.isInteger(jiraUserId) ||
      jiraUserId <= 0 ||
      typeof startDate !== "string" ||
      typeof endDate !== "string" ||
      !isValidDateStr(startDate) ||
      !isValidDateStr(endDate) ||
      endDate < startDate
    ) {
      return null;
    }
    const span = enumerateInclusiveYmd(startDate, endDate);
    if (span.length > MAX_LEAVE_RANGE_DAYS) return null;
    out.push({ jiraUserId, startDate, endDate });
  }
  return out;
}

export type LeaveRangeFilter = {
  /** Case-insensitive match on the person's name. */
  query?: string;
  /** One reason, or "all". */
  reason?: LeaveReason | "all";
  /** Keep ranges that overlap [from, to] (YYYY-MM-DD, either end may be empty). */
  from?: string;
  to?: string;
};

export const hasLeaveFilter = (f: LeaveRangeFilter): boolean =>
  Boolean(f.query?.trim()) || (f.reason !== undefined && f.reason !== "all") || Boolean(f.from) || Boolean(f.to);

/** The list the Team Roster "On leave" tab shows: filtered, then latest first (start date, then end date, then name). */
export function filterAndSortLeaveRanges(ranges: LeaveRange[], f: LeaveRangeFilter): LeaveRange[] {
  const q = f.query?.trim().toLowerCase() ?? "";
  const kept = ranges.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q)) return false;
    if (f.reason && f.reason !== "all" && r.reason !== f.reason) return false;
    if (f.from && r.endDate < f.from) return false;
    if (f.to && r.startDate > f.to) return false;
    return true;
  });
  return kept.sort((a, b) => b.startDate.localeCompare(a.startDate) || b.endDate.localeCompare(a.endDate) || a.name.localeCompare(b.name));
}
