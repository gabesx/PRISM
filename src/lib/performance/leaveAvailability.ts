import { parseLeaveReason, type LeaveDayRow, type LeaveRange, type LeaveReason } from "@/lib/performance/leaveRanges";

export type LeaveCode = "L" | "SL" | "ML" | "O";

export function monthYmds(year: number, month: number): string[] {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const out: string[] = [];
  for (let d = 1; d <= last; d++) {
    out.push(`${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`);
  }
  return out;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function weekdayShort(ymd: string): (typeof WEEKDAYS)[number] {
  const [y, m, d] = ymd.split("-").map(Number);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export function isWeekendYmd(ymd: string): boolean {
  const w = weekdayShort(ymd);
  return w === "Sat" || w === "Sun";
}

export function isNonWorkingColumn(ymd: string, holidays: ReadonlySet<string>): boolean {
  return isWeekendYmd(ymd) || holidays.has(ymd);
}

export function leaveCode(reason: string): LeaveCode {
  const parsed = parseLeaveReason(reason) ?? "annual";
  if (parsed === "sick") return "SL";
  if (parsed === "maternity") return "ML";
  if (parsed === "other") return "O";
  return "L";
}

function inMonth(ymd: string, year: number, month: number): boolean {
  return ymd.startsWith(`${year}-${String(month).padStart(2, "0")}-`);
}

export type ReasonCount = { people: number; days: number };

export type MonthSummary = {
  byReason: Record<LeaveReason, ReasonCount>;
  totalUnavailableDays: number;
  peopleWithLeave: number;
};

export function monthSummary(rows: LeaveDayRow[], year: number, month: number): MonthSummary {
  const slice = rows.filter((r) => inMonth(r.onDate, year, month));
  const empty = (): ReasonCount => ({ people: 0, days: 0 });
  const byReason: Record<LeaveReason, ReasonCount> = {
    annual: empty(),
    sick: empty(),
    maternity: empty(),
    other: empty(),
  };
  const peopleByReason: Record<LeaveReason, Set<number>> = {
    annual: new Set(),
    sick: new Set(),
    maternity: new Set(),
    other: new Set(),
  };
  const people = new Set<number>();
  for (const row of slice) {
    const reason = parseLeaveReason(row.reason) ?? "annual";
    byReason[reason].days += 1;
    peopleByReason[reason].add(row.jiraUserId);
    people.add(row.jiraUserId);
  }
  for (const key of Object.keys(byReason) as LeaveReason[]) {
    byReason[key].people = peopleByReason[key].size;
  }
  return {
    byReason,
    totalUnavailableDays: slice.length,
    peopleWithLeave: people.size,
  };
}

export function highestAbsenceDay(
  rows: LeaveDayRow[],
  year: number,
  month: number
): { ymd: string; people: number } | null {
  const counts = new Map<string, Set<number>>();
  for (const row of rows) {
    if (!inMonth(row.onDate, year, month)) continue;
    const set = counts.get(row.onDate) ?? new Set();
    set.add(row.jiraUserId);
    counts.set(row.onDate, set);
  }
  let best: { ymd: string; people: number } | null = null;
  for (const [ymd, set] of counts) {
    if (!best || set.size > best.people || (set.size === best.people && ymd < best.ymd)) {
      best = { ymd, people: set.size };
    }
  }
  return best;
}

export function dayLookup(rows: LeaveDayRow[]): Map<string, LeaveDayRow> {
  const map = new Map<string, LeaveDayRow>();
  for (const row of rows) {
    map.set(`${row.jiraUserId}:${row.onDate}`, row);
  }
  return map;
}

export function rangeCoveringDay(ranges: LeaveRange[], jiraUserId: number, ymd: string): LeaveRange | null {
  return (
    ranges.find(
      (r) => r.jiraUserId === jiraUserId && r.startDate <= ymd && ymd <= r.endDate
    ) ?? null
  );
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const d = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

export function formatMonthTitle(year: number, month: number): string {
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export function formatDayLabel(ymd: string): string {
  const day = Number(ymd.slice(8, 10));
  return `${day} ${weekdayShort(ymd)}`;
}
