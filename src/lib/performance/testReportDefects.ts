import { countInclusiveYmd, enumerateInclusiveYmd } from "./dates";

// Defect trend for a Test Completion Report: cumulative bugs opened and closed per day for one Jira project,
// plus what was still open at the end. Pure; the route loads the bugs and passes them in with dates already
// converted to the application timezone (Y-m-d).

export const MAX_TREND_DAYS = 400;

export type BugRow = {
  created: string | null;
  resolved: string | null;
  severity: string | null;
  kind: "bug" | "defect";
  /** The epic this item belongs to: its own parent when that is an epic, else its parent's parent (a defect sub-task). */
  epicKey: string | null;
  epicLabel: string | null;
  /** The ticket itself, for the per-epic list that links to Jira. */
  key?: string;
  summary?: string | null;
  status?: string | null;
};
export type DefectPoint = { date: string; opened: number; closed: number; open: number };
export type DefectTrend = {
  points: DefectPoint[];
  totalOpened: number;
  totalClosed: number;
  stillOpen: number;
  maxOpen: { value: number; date: string };
  openBySeverity: { severity: string; count: number }[];
};

const UNSET = "No severity";

/**
 * Cumulative counts from `start` to `end` (inclusive). A bug counts as opened on the day it was created and as
 * closed on the day it was resolved; bugs created before `start` are the starting balance, so "open" is the real
 * number of open bugs on that day, not just those since `start`. A bug resolved before it was created (bad data) is
 * treated as closed on its creation day.
 */
export function buildDefectTrend(bugs: BugRow[], start: string, end: string): DefectTrend | null {
  const days = enumerateInclusiveYmd(start, end);
  if (days.length === 0 || days.length > MAX_TREND_DAYS) return null;

  const createdOn = new Map<string, number>();
  const resolvedOn = new Map<string, number>();
  let openedBefore = 0;
  let closedBefore = 0;
  const stillOpenBySeverity = new Map<string, number>();

  for (const bug of bugs) {
    if (!bug.created || bug.created > end) continue;
    const closedDay = bug.resolved ? (bug.resolved < bug.created ? bug.created : bug.resolved) : null;
    const closedByEnd = closedDay !== null && closedDay <= end;

    if (bug.created < start) openedBefore += 1;
    else createdOn.set(bug.created, (createdOn.get(bug.created) ?? 0) + 1);

    if (closedByEnd) {
      if (closedDay < start) closedBefore += 1;
      else resolvedOn.set(closedDay, (resolvedOn.get(closedDay) ?? 0) + 1);
    } else {
      const name = bug.severity?.trim() || UNSET;
      stillOpenBySeverity.set(name, (stillOpenBySeverity.get(name) ?? 0) + 1);
    }
  }

  const points: DefectPoint[] = [];
  let opened = openedBefore;
  let closed = closedBefore;
  let maxOpen = { value: -1, date: start };
  for (const date of days) {
    opened += createdOn.get(date) ?? 0;
    closed += resolvedOn.get(date) ?? 0;
    const open = opened - closed;
    points.push({ date, opened, closed, open });
    if (open > maxOpen.value) maxOpen = { value: open, date };
  }

  const last = points[points.length - 1];
  return {
    points,
    totalOpened: last.opened,
    totalClosed: last.closed,
    stillOpen: last.open,
    maxOpen,
    openBySeverity: [...stillOpenBySeverity.entries()]
      .map(([severity, count]) => ({ severity, count }))
      .sort((a, b) => b.count - a.count || a.severity.localeCompare(b.severity)),
  };
}

export const NO_EPIC_KEY = "__no_epic__";

export type EpicRow = {
  key: string;
  label: string;
  bugs: number;
  defects: number;
  total: number;
  closed: number;
  open: number;
  /** Share closed, 0 to 100, one decimal; null when the epic has no items. */
  closedPct: number | null;
  noEpic: boolean;
};

/**
 * One row per epic over everything created up to `end`: how many bugs and defects, how many are closed by then and how
 * many are still open. Totals agree with the trend's cumulative "opened" on its last day. Items with no epic go in one
 * "No epic" row, listed last; the rest are sorted by still-open, then total.
 */
export function buildEpicRows(bugs: BugRow[], end: string): EpicRow[] {
  const rows = new Map<string, EpicRow>();
  for (const bug of bugs) {
    if (!bug.created || bug.created > end) continue;
    const key = bug.epicKey?.trim() || NO_EPIC_KEY;
    let row = rows.get(key);
    if (!row) {
      const named = bug.epicLabel?.trim();
      row = {
        key,
        label: key === NO_EPIC_KEY ? "No epic" : named ? `${named} (${key})` : key,
        bugs: 0,
        defects: 0,
        total: 0,
        closed: 0,
        open: 0,
        closedPct: null,
        noEpic: key === NO_EPIC_KEY,
      };
      rows.set(key, row);
    }
    if (bug.kind === "bug") row.bugs += 1;
    else row.defects += 1;
    row.total += 1;
    if (bug.resolved && bug.resolved <= end) row.closed += 1;
  }
  for (const row of rows.values()) {
    row.open = row.total - row.closed;
    row.closedPct = row.total === 0 ? null : Math.round((row.closed / row.total) * 1000) / 10;
  }
  return [...rows.values()].sort((a, b) => {
    if (a.noEpic !== b.noEpic) return a.noEpic ? 1 : -1;
    return b.open - a.open || b.total - a.total || a.label.localeCompare(b.label);
  });
}

/**
 * The range to chart. A blank end is today; a blank start is the earliest creation date in scope, but never more than
 * MAX_TREND_DAYS back (`clamped` says so), and 30 days back when nothing is in scope. Null when the range is reversed
 * or a given start is further back than the limit.
 */
export function resolveRange(
  bugs: BugRow[],
  start: string,
  end: string,
  today: string
): { start: string; end: string; clamped: boolean } | null {
  const to = end || today;
  const shift = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  if (start) return start > to || countInclusiveYmd(start, to) > MAX_TREND_DAYS ? null : { start, end: to, clamped: false };
  const earliest = bugs.reduce<string | null>((min, b) => (b.created && b.created <= to && (min === null || b.created < min) ? b.created : min), null);
  const floor = shift(to, -(MAX_TREND_DAYS - 1));
  if (earliest === null) return { start: shift(to, -29), end: to, clamped: false };
  return earliest < floor ? { start: floor, end: to, clamped: true } : { start: earliest, end: to, clamped: false };
}

export const TICKETS_PER_EPIC = 50;
export const TICKETS_TOTAL = 1000;

export type Ticket = {
  key: string;
  summary: string;
  kind: "bug" | "defect";
  status: string;
  severity: string;
  closed: boolean;
  epicKey: string | null;
};

/**
 * The tickets behind the per-epic table, for the expandable rows. Per epic, still-open items come first, then the
 * newest; each epic shows at most TICKETS_PER_EPIC and the whole list at most TICKETS_TOTAL (the table's own counts
 * still cover everything). Uses the same "created by the end" rule as the counts.
 */
export function pickTickets(bugs: BugRow[], epics: EpicRow[], end: string): Ticket[] {
  const byEpic = new Map<string, (Ticket & { created: string })[]>();
  for (const bug of bugs) {
    if (!bug.key || !bug.created || bug.created > end) continue;
    const epic = bug.epicKey?.trim() || NO_EPIC_KEY;
    const list = byEpic.get(epic) ?? [];
    list.push({
      key: bug.key,
      summary: bug.summary?.trim() ?? "",
      kind: bug.kind,
      status: bug.status?.trim() || "",
      severity: bug.severity?.trim() || "",
      closed: Boolean(bug.resolved && bug.resolved <= end),
      epicKey: bug.epicKey?.trim() || null,
      created: bug.created,
    });
    byEpic.set(epic, list);
  }
  const out: Ticket[] = [];
  for (const epic of epics) {
    const list = (byEpic.get(epic.key) ?? []).sort((a, b) => Number(a.closed) - Number(b.closed) || b.created.localeCompare(a.created) || a.key.localeCompare(b.key));
    for (const item of list.slice(0, TICKETS_PER_EPIC)) {
      if (out.length >= TICKETS_TOTAL) return out;
      out.push({ key: item.key, summary: item.summary, kind: item.kind, status: item.status, severity: item.severity, closed: item.closed, epicKey: item.epicKey });
    }
  }
  return out;
}

export type SeverityRow = {
  severity: string;
  open: number;
  closed: number;
  total: number;
  /** Share of all items, 0 to 100, one decimal. */
  pct: number;
};

const SEVERITY_ORDER = ["blocker", "critical", "highest", "high", "major", "moderate", "medium", "normal", "minor", "low", "lowest", "trivial"];
const rank = (name: string) => {
  const i = SEVERITY_ORDER.indexOf(name.trim().toLowerCase());
  return i === -1 ? SEVERITY_ORDER.length : i;
};

/**
 * Open and closed counts per severity over everything created up to `end`, most severe first by the usual names (Critical,
 * Major, Minor, Trivial and so on; names that are not in that list follow, A to Z, and "No severity" is last). Uses the same
 * rule as the trend and the epic table: created by the end, closed if resolved by the end.
 */
export function buildSeverityRows(bugs: BugRow[], end: string): SeverityRow[] {
  const rows = new Map<string, { open: number; closed: number }>();
  let all = 0;
  for (const bug of bugs) {
    if (!bug.created || bug.created > end) continue;
    const name = bug.severity?.trim() || UNSET;
    const row = rows.get(name) ?? { open: 0, closed: 0 };
    if (bug.resolved && bug.resolved <= end) row.closed += 1;
    else row.open += 1;
    rows.set(name, row);
    all += 1;
  }
  return [...rows.entries()]
    .map(([severity, r]) => ({ severity, open: r.open, closed: r.closed, total: r.open + r.closed, pct: all === 0 ? 0 : Math.round(((r.open + r.closed) / all) * 1000) / 10 }))
    .sort((a, b) => {
      if ((a.severity === UNSET) !== (b.severity === UNSET)) return a.severity === UNSET ? 1 : -1;
      return rank(a.severity) - rank(b.severity) || a.severity.localeCompare(b.severity);
    });
}

export const ISSUE_METRICS = ["bugs", "defects", "total", "closed", "open"] as const;
export type IssueMetric = (typeof ISSUE_METRICS)[number];
export const ISSUE_LIST_CAP = 500;

/** The label shown for items with no severity (also used to ask for them). */
export const NO_SEVERITY = UNSET;

export type IssueItem = Ticket & { created: string; resolved: string | null; epicLabel: string | null };

export type IssueFilter = {
  metric: IssueMetric;
  /** An epic key, NO_EPIC_KEY for items with no epic, or undefined for every epic. */
  epicKey?: string;
  /** A severity name, NO_SEVERITY for items with none, or undefined for every severity. */
  severity?: string;
};

/**
 * The issues behind one number in the by-epic or by-severity table. It applies exactly the rule that produced the number: an
 * item counts if it was created by `end`, and it is closed if it was resolved by `end`. So the list always has as many rows as
 * the number you clicked. Still-open items come first, then the newest.
 */
export function selectIssues(bugs: BugRow[], end: string, filter: IssueFilter): IssueItem[] {
  const out: IssueItem[] = [];
  for (const bug of bugs) {
    if (!bug.key || !bug.created || bug.created > end) continue;
    const epicKey = bug.epicKey?.trim() || null;
    const severity = bug.severity?.trim() || UNSET;
    const closed = Boolean(bug.resolved && bug.resolved <= end);
    if (filter.epicKey !== undefined && (epicKey ?? NO_EPIC_KEY) !== filter.epicKey) continue;
    if (filter.severity !== undefined && severity !== filter.severity) continue;
    if (filter.metric === "bugs" && bug.kind !== "bug") continue;
    if (filter.metric === "defects" && bug.kind !== "defect") continue;
    if (filter.metric === "closed" && !closed) continue;
    if (filter.metric === "open" && closed) continue;
    out.push({
      key: bug.key,
      summary: bug.summary?.trim() ?? "",
      kind: bug.kind,
      status: bug.status?.trim() || "",
      severity: bug.severity?.trim() || "",
      closed,
      epicKey,
      epicLabel: bug.epicLabel?.trim() || null,
      created: bug.created,
      resolved: bug.resolved,
    });
  }
  return out.sort((a, b) => Number(a.closed) - Number(b.closed) || b.created.localeCompare(a.created) || a.key.localeCompare(b.key));
}
