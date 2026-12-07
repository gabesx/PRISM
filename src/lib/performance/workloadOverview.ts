import {
  ACK_ROLES,
  computeAnalysis,
  isEmployedInYear,
  leaveAdjusted,
  monthsInFilter,
  projectRowsForPerson,
  standardItemsFor,
  type AckRole,
  type MonthsBasis,
  type Acks,
  type Profile,
  type ProjectEntries,
  type SectionRows,
  type TemplateConfig,
} from "./workloadAnalysis";

export { leaveAdjusted };

/** One line of the team overview: a person's totals for a year, from the same numbers their own form shows. */
export type OverviewRow = {
  id: number;
  name: string;
  role: string | null;
  departemen: string;
  firstJoin: string;
  resignDate: string;
  /** Employed for any part of the year (First Join .. Resign Date). */
  employed: boolean;
  totalManHours: number;
  manPower: number;
  /** Leave days recorded in the year (Settings -> Team roster -> On leave). */
  leaveDays: number;
  /** Working hours a month once average leave is taken off: workHoursPerMonth - leave hours per month counted. */
  availableHours: number;
  /** Man hours / available hours: man power against the time they were actually in. Equals manPower with no leave. */
  manPowerAfterLeave: number;
  /** Reasons the First Join / Resign Date may be missing or wrong, so Project hours are not averaged over the wrong months. */
  dateChecks: DateCheck[];
  /** Anything at all on the form: epics with hours, typed rows, saved details. */
  hasData: boolean;
  /** Per signatory: signed, waiting on their tick, or no name saved yet. */
  signoffs: Record<AckRole, "signed" | "pending" | "no_name">;
};

export type DateCheck = { code: "no_first_join" | "likely_mid_year" | "join_in_future" | "resolved_before_join"; detail?: string };

/** The date problems worth a person looking at. `today` is YYYY-MM-DD. */
export function dateChecksFor(args: { profile: Pick<Profile, "firstJoin" | "resignDate">; issues: { createdDate?: string | null; resolutionDate?: string | null }[]; year: number; today: string }): DateCheck[] {
  const { profile, issues, year, today } = args;
  const out: DateCheck[] = [];
  if (!profile.firstJoin) {
    out.push({ code: "no_first_join" });
    const first = issues.map((i) => i.createdDate).filter((d): d is string => !!d).sort()[0];
    // Their first ticket of the year came late: perhaps they joined then, and the missing date makes them look low.
    if (first && first >= `${year}-03-01`) out.push({ code: "likely_mid_year", detail: first });
    return out;
  }
  if (profile.firstJoin > today) out.push({ code: "join_in_future", detail: profile.firstJoin });
  const early = issues.map((i) => i.resolutionDate).filter((d): d is string => !!d && d < profile.firstJoin).sort()[0];
  if (early) out.push({ code: "resolved_before_join", detail: early });
  return out;
}

type IssueForRows = Parameters<typeof projectRowsForPerson>[0][number];

/** One pass over the year's issues, so each person is not found by scanning all of them. */
export function groupIssuesByAssignee<T extends { assigneeId: number | null }>(issues: T[]): Map<number, T[]> {
  const byAssignee = new Map<number, T[]>();
  for (const issue of issues) {
    if (issue.assigneeId == null) continue;
    const list = byAssignee.get(issue.assigneeId);
    if (list) list.push(issue);
    else byAssignee.set(issue.assigneeId, [issue]);
  }
  return byAssignee;
}

export function buildOverviewRow(args: {
  person: { id: number; name: string; role: string | null };
  profile: Profile;
  acks: Acks;
  sectionRows: SectionRows;
  projectEntries: ProjectEntries;
  /** This person's issues (anyone else's are ignored). */
  issues: IssueForRows[];
  template: TemplateConfig;
  year: number;
  basis?: MonthsBasis;
  today?: string;
  /** Leave days recorded in the year. */
  leaveDays?: number;
}): OverviewRow {
  const { person, profile, acks, sectionRows, projectEntries, issues, template, year, basis } = args;
  const leaveDays = args.leaveDays ?? 0;
  const projectRows = projectRowsForPerson(issues, person.id);
  const totals = computeAnalysis({
    template,
    sectionRows,
    projectRows,
    projectEntries,
    year,
    employment: profile,
    basis,
    standardItems: standardItemsFor(template, profile, year),
  });
  const typed = Object.values(sectionRows).some((rows) => rows.some((r) => r.text || r.hour !== null));
  const detailsSaved = [profile.departemen, profile.jabatan, profile.level, profile.remark, profile.creator, profile.verifier, profile.approver, profile.firstJoin, profile.resignDate].some(Boolean);
  return {
    id: person.id,
    name: person.name,
    role: person.role,
    departemen: profile.departemen || person.role || "",
    firstJoin: profile.firstJoin,
    resignDate: profile.resignDate,
    employed: isEmployedInYear(profile, year),
    dateChecks: dateChecksFor({ profile, issues, year, today: args.today ?? new Date().toISOString().slice(0, 10) }),
    totalManHours: totals.totalManHours,
    manPower: totals.manPower,
    leaveDays,
    ...leaveAdjusted({ totalManHours: totals.totalManHours, leaveDays, months: monthsInFilter(year, new Date(), basis, profile), workHoursPerMonth: template.workHoursPerMonth }),
    hasData: totals.totalManHours > 0 || projectRows.length > 0 || typed || detailsSaved || Object.keys(projectEntries).length > 0,
    signoffs: Object.fromEntries(
      ACK_ROLES.map((role) => [role, !profile[role].trim() ? "no_name" : acks[role] ? "signed" : "pending"])
    ) as OverviewRow["signoffs"],
  };
}

/** "2 of 3 signed" style summary; roles with no name are not counted. */
export function signoffSummary(signoffs: OverviewRow["signoffs"]): { signed: number; named: number } {
  const states = Object.values(signoffs);
  return { signed: states.filter((s) => s === "signed").length, named: states.filter((s) => s !== "no_name").length };
}

/** Whether a Resign Date (YYYY-MM-DD) has passed ("gone"), is still ahead ("leaving"), or is not set (null). */
export function resignStatus(resignDate: string, now: Date = new Date()): "gone" | "leaving" | null {
  if (!resignDate) return null;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  return resignDate <= today ? "gone" : "leaving";
}
