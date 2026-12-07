import {
  byProjectName,
  computeAnalysis,
  hoursPerStoryPointFor,
  isEmployedInYear,
  monthsInFilter,
  projectOnlyTemplate,
  projectRowHours,
  projectRowsForPerson,
  workHoursRows,
  workSummary,
  type HoursRow,
  type MonthsBasis,
  type Profile,
  type ProjectEntries,
  type ProjectRow,
  type TemplateConfig,
  type WorkHoursBasis,
} from "./workloadAnalysis";
import { groupIssuesByAssignee } from "./workloadOverview";
import { countInProgress, type InProgressCount } from "./inProgressCount";
import { periodBoundsMs } from "./workingHours";
import { APP_TIMEZONE } from "./dates";

type IssueForRows = Parameters<typeof projectRowsForPerson>[0][number];

export type GroupMember = { id: number; name: string; tribe?: string; squad?: string };

/** One member's own figures: what their Person form shows in "Show only PROJECT BASIC". */
export type MemberFigures = {
  id: number;
  name: string;
  /** Months running for this person (their First Join / Resign Date shorten it). */
  months: number;
  projectHours: number;
  /** PROJECT - SUB TOTAL HOURS PER MONTH. */
  projectSubtotal: number;
  manHoursPerMonth: number;
  workHoursPerMonth: number;
  manPower: number;
  /** Issues assigned to them in the year (0 = none: they still count as a member, at full headcount). */
  issues: number;
  /** Their Resign Date (YYYY-MM-DD, "" when none) and where it stands against today: already gone, or leaving still ahead. */
  resignDate: string;
  resignStatus: "resigned" | "resigning" | null;
  /** Inputs of the Workload Trend Analysis (monthly capacity and observed time are worked out per engineer from these). */
  tribe: string;
  squad: string;
  /** First Join (YYYY-MM-DD, "" when unknown) and the weekday leave dates of the year. */
  firstJoin: string;
  leaveDates: string[];
};

/** Resigned: the Resign Date is today or past. Resigning: it is still ahead. */
export const resignStatusOf = (resignDate: string, today: string): MemberFigures["resignStatus"] =>
  !resignDate ? null : resignDate <= today ? "resigned" : "resigning";

export type SummaryRows = {
  manHours: HoursRow;
  manChildren: HoursRow[];
  workHours: HoursRow;
  workChildren: HoursRow[];
  manPower: HoursRow;
};

/**
 * A squad's (or tribe's) PROJECT BASIC and workload summary.
 *   PROJECT - SUB TOTAL HOURS PER MONTH  the squad's PROJECT hours / the months running (12 for the full year; 11 in November)
 *   TOTAL MAN HOURS PER MONTH            the sum of each member's own real man hours per month (their own dates and leave)
 *   TOTAL WORK HOURS PER MONTH           ONE person's work hours per month for the year (e.g. 174 | 261 days), not summed over members
 *   TOTAL MAN POWER NEEDED               the man hours / that one person's work hours: how many people the work needs
 *                                        (expected: the members there are); Workload % is that / the members
 */
export type GroupForm = {
  members: MemberFigures[];
  projectRows: ProjectRow[];
  /** Per epic: the members' hours added up (as the typed override) and who they came from (as the remark). */
  projectEntries: ProjectEntries;
  /** The squad's PROJECT BASIC hours, and PROJECT - SUB TOTAL HOURS PER MONTH: those hours / the months running. */
  projectSubtotal: number;
  projectHours: number;
  /** The months running the sub total is divided by (the whole year's 12, or the months so far). */
  projectMonths: number;
  summary: SummaryRows;
  /**
   * Distinct issues in an In Progress status now, and that entered In Progress during the year (separate from the hours; unaffected by the
   * working-hours choice). A distinct issue key counts once however many members, rows or status stretches it has.
   */
  inProgressCount: InProgressCount;
};

const round1 = (n: number): number => Math.round(n * 10) / 10;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Add rows from several members: hours and days add up; a side with no days for anyone stays without days. */
function sumRows(rows: HoursRow[]): HoursRow {
  const days = (pick: (r: HoursRow) => number | null) => (rows.some((r) => pick(r) !== null) ? rows.reduce((s, r) => s + (pick(r) ?? 0), 0) : null);
  return {
    id: rows[0].id,
    label: rows[0].label,
    expectedDays: days((r) => r.expectedDays),
    takenDays: days((r) => r.takenDays),
    expected: round2(rows.reduce((s, r) => s + r.expected, 0)),
    taken: round2(rows.reduce((s, r) => s + r.taken, 0)),
  };
}

/**
 * The forms of `members` for `year`, added up. Members not employed that year are left out. Each member goes through the same
 * functions their own form uses (PROJECT hours with their typed overrides, workSummary, workHoursRows), then the rows add up:
 *   TOTAL MAN HOURS PER MONTH   = the sum of each member's man hours per month (real)
 *   TOTAL WORK HOURS PER MONTH  = the sum of each member's work hours per month (plan)
 *   TOTAL MAN POWER NEEDED      = that man hours / that work hours
 */
export function buildGroupForm(args: {
  members: GroupMember[];
  profiles: Map<number, Profile>;
  entriesByPerson: Map<number, ProjectEntries>;
  issues: IssueForRows[];
  template: TemplateConfig;
  year: number;
  /** Today, YYYY-MM-DD. */
  today: string;
  /** National public holidays (red calendar, not cuti bersama). */
  holidays: string[];
  leaveDatesByPerson: Map<number, string[]>;
  basis?: MonthsBasis;
  workBasis?: WorkHoursBasis;
}): GroupForm {
  const { profiles, entriesByPerson, issues, template, year, today, holidays, leaveDatesByPerson, basis, workBasis = "included" } = args;
  const hoursPerSp = hoursPerStoryPointFor(template, year);
  const projectTemplate = projectOnlyTemplate(template);
  const byAssignee = groupIssuesByAssignee(issues);
  const empty = { firstJoin: "", resignDate: "" };
  const members = args.members.filter((m) => isEmployedInYear(profiles.get(m.id) ?? empty, year));

  const projects = new Map<string, ProjectRow>();
  const projectHoursBy = new Map<string, { hours: number; who: { name: string; hours: number }[] }>();
  const figures: MemberFigures[] = [];
  const perMember: ReturnType<typeof workHoursRows>[] = [];
  let projectHours = 0;

  for (const m of members) {
    const profile = profiles.get(m.id) ?? { ...empty };
    const entries = entriesByPerson.get(m.id) ?? {};
    const rows = projectRowsForPerson(byAssignee.get(m.id) ?? [], m.id);

    for (const row of rows) {
      const hours = projectRowHours(row, entries, hoursPerSp);
      const merged = projects.get(row.key);
      const issuesOf = row.issues.map((i) => ({ ...i, assignee: m.name, assigneeId: m.id }));
      if (merged) {
        merged.issueCount += row.issueCount;
        merged.storyPoints = round2(merged.storyPoints + row.storyPoints);
        merged.inProgressHours = round2((merged.inProgressHours ?? 0) + (row.inProgressHours ?? 0));
        merged.inProgressUnknown = (merged.inProgressUnknown ?? 0) + (row.inProgressUnknown ?? 0);
        merged.issues.push(...issuesOf);
      } else {
        projects.set(row.key, { ...row, issues: issuesOf });
      }
      const h = projectHoursBy.get(row.key) ?? { hours: 0, who: [] };
      h.hours = round2(h.hours + hours);
      h.who.push({ name: m.name, hours });
      projectHoursBy.set(row.key, h);
    }

    // This member's own figures, exactly as their form works them out.
    const project = computeAnalysis({ template: projectTemplate, sectionRows: {}, projectRows: rows, projectEntries: entries, year, basis, employment: profile }).sections.find((s) => s.id === "project");
    const months = monthsInFilter(year, new Date(), basis, profile);
    const summary = workSummary({ year, today, firstJoin: profile.firstJoin, resignDate: profile.resignDate, holidays, leaveDates: leaveDatesByPerson.get(m.id) ?? [] });
    const own = workHoursRows({ ...summary, hoursTaken: project?.hoursSum ?? 0 }, months, workBasis);
    perMember.push(own);
    projectHours += project?.hoursSum ?? 0;
    figures.push({
      id: m.id,
      name: m.name,
      months,
      projectHours: project?.hoursSum ?? 0,
      projectSubtotal: project?.subtotal ?? 0,
      manHoursPerMonth: own.manHours.taken,
      workHoursPerMonth: own.workHours.expected,
      manPower: own.manPower.taken,
      issues: rows.reduce((n, r) => n + r.issueCount, 0),
      resignDate: profile.resignDate,
      resignStatus: resignStatusOf(profile.resignDate, today),
      tribe: m.tribe ?? "",
      squad: m.squad ?? "",
      firstJoin: profile.firstJoin,
      leaveDates: [...(leaveDatesByPerson.get(m.id) ?? [])].sort(),
    });
  }

  // In Progress counts: per epic row and for the whole group, each over DISTINCT issue keys, for the year's calendar days.
  const yearBounds = periodBoundsMs(`${year}-01-01`, `${year}-12-31`, APP_TIMEZONE);
  for (const r of projects.values()) {
    const c = countInProgress(r.issues, yearBounds);
    r.inProgressNowCount = c.now;
    r.inProgressHadCount = c.hadTime;
  }
  const inProgressCount = countInProgress([...projects.values()].flatMap((r) => r.issues), yearBounds);

  for (const r of projects.values()) r.issues.sort((a, b) => b.storyPoints - a.storyPoints || a.key.localeCompare(b.key));
  const projectRows = [...projects.values()].sort(byProjectName);
  const projectEntries: ProjectEntries = {};
  for (const [key, h] of projectHoursBy) {
    projectEntries[key] = {
      hour: round2(h.hours),
      remark: h.who
        .sort((a, b) => b.hours - a.hours || a.name.localeCompare(b.name))
        .map((w) => `${w.name} ${w.hours}`)
        .join(", "),
    };
  }

  // Man hours add up member by member (each over their own months, dates and leave). The work hours are one person's, for the whole
  // calendar: weekdays x 8 over 12 months, with the public holidays and the 16 days of leave, and the days behind them.
  const zero = workHoursRows({ ...workSummary({ year, today, firstJoin: `${year + 1}-01-01` }), hoursTaken: 0 }, 1, workBasis); // not employed: all zeros
  const all = perMember.length > 0 ? perMember : [zero];
  const monthsRunning = monthsInFilter(year, new Date(), basis);
  const calendar = workHoursRows({ ...workSummary({ year, today, holidays }), hoursTaken: 0 }, monthsRunning, workBasis);
  const n = perMember.length;
  // Hours add up over the members; the days do not (783 "days" for 3 people means nothing). They are one person's: the year's
  // calendar days for the plan (261 weekdays), and the members' average for what has happened so far.
  const perPerson = (summed: HoursRow, cal: HoursRow): HoursRow => ({
    ...summed,
    expectedDays: cal.expectedDays,
    takenDays: summed.takenDays !== null && n > 0 ? round1(summed.takenDays / n) : summed.takenDays,
  });
  const manHours = perPerson(sumRows(all.map((r) => r.manHours)), calendar.manHours);
  const manChildren = all[0].manChildren.map((_, i) => perPerson(sumRows(all.map((r) => r.manChildren[i])), calendar.manChildren[i]));
  // The leave row's "so far" is the members' average (the calendar person has taken none).
  const leaveSum = manChildren.find((r) => r.id === "manLeave");
  const workChildren = calendar.workChildren.map((r) =>
    r.id === "leave" && leaveSum && n > 0 ? { ...r, taken: round1(leaveSum.taken / n), takenDays: leaveSum.takenDays } : r
  );
  const workHours = calendar.workHours;
  const manPower: HoursRow = {
    ...all[0].manPower,
    expected: n,
    taken: workHours.expected > 0 ? round2(manHours.taken / workHours.expected) : 0,
  };
  const projectMonths = monthsRunning;

  return {
    members: figures.sort((a, b) => a.name.localeCompare(b.name)),
    projectRows,
    projectEntries,
    projectSubtotal: round1(projectHours / Math.max(0.1, projectMonths)),
    projectHours: round2(projectHours),
    projectMonths,
    summary: { manHours, manChildren, workHours, workChildren, manPower },
    inProgressCount,
  };
}
