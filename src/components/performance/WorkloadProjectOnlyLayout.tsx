"use client";

import { useState, type ReactNode } from "react";
import {
  ACK_ROLES,
  EXPECTED_LEAVE_DAYS_PER_YEAR,
  MEETING_HOURS_PER_DAY,
  SIGNATURE_COLUMNS,
  WORK_HOURS_PER_DAY,
  formatAckDate,
  leaveReasonText,
  ELAPSED_VIEW,
  projectRowHours,
  rowProgressHours,
  rowSide,
  sectionSubtotal,
  workHoursRows,
  workSummary,
  type AckRole,
  type Acks,
  type HoursRow,
  type LeaveSummary,
  type Profile,
  type ProfileTextField,
  type ProgressView,
  type ProjectEntries,
  type ProjectRow,
  type WorkHoursBasis,
} from "@/lib/performance/workloadAnalysis";
import type { SummaryRows } from "@/lib/performance/workloadProjects";

export const CARD = "rounded-2xl bg-white shadow-sm ring-1 ring-slate-100";
export const FIELD =
  "w-full rounded bg-transparent px-1 py-1 font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-400 disabled:cursor-not-allowed";
export const CELL_INPUT =
  "w-full rounded bg-transparent px-1 py-0.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-400 disabled:cursor-not-allowed";

export function Icon({ children }: { children: ReactNode }) {
  return (
    <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600">
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </span>
  );
}

export function CardHeader({ icon, title, note }: { icon: ReactNode; title: string; note?: string }) {
  return (
    <div className="flex items-center gap-3 border-b border-slate-100 px-5 py-4">
      <Icon>{icon}</Icon>
      <div>
        <h2 className="text-lg font-bold text-slate-900">{title}</h2>
        {note && <p className="text-xs text-slate-500">{note}</p>}
      </div>
    </div>
  );
}

const LIST_ICON = (
  <>
    <path d="M8 6h12M8 12h12M8 18h12" />
    <path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01" />
  </>
);

/**
 * What each row of the workload summary is worked out from, shown on hover. For a squad every figure is the sum of each
 * member's own, so each text starts with that.
 */
export function summaryHints(o: { scope: "person" | "squad"; workBasis: WorkHoursBasis; months?: number; planMonths?: number; leaveText?: string }): Record<string, string> {
  const m = o.months !== undefined ? ` (${o.months})` : "";
  const pm = o.planMonths !== undefined ? ` ${o.planMonths}` : " 12";
  const head = o.scope === "squad" ? "Sum over the members of each member's: " : "";
  // The work hours side of a squad is one person's calendar, the same for every member, so it is not summed.
  const cal = o.scope === "squad" ? "One person's calendar, not summed over the members: " : "";
  const hint: Record<string, string> = {
    manHours: `${head}real man hours per month = (the PROJECT BASIC hours + meetings + public holiday + leave) ÷ months running${m}. Hover a value for the plan. Click for the parts.`,
    availableChild: `${head}the hours on the PROJECT BASIC rows. Plan: working days × ${WORK_HOURS_PER_DAY - MEETING_HOURS_PER_DAY} h (8 h less 3 h of meetings).`,
    manTotal: `${head}the Work Hours Total, to set against the hours available for project works: ${o.workBasis === "excluded" ? "the real working days so far" : "the weekdays so far"} × ${WORK_HOURS_PER_DAY} h.`,
    meetings: `${head}real working days so far (weekdays less the public holidays that fell and the leave taken) × ${MEETING_HOURS_PER_DAY} h. Plan: working days × ${MEETING_HOURS_PER_DAY} h.`,
    manHoliday: `${head}the national public holidays on a weekday in the year (Settings). Fixed by the calendar, so the plan and the real value are the same.`,
    manLeave: `${head}the leave really recorded so far, any reason${o.leaveText ? ` (whole year: ${o.leaveText})` : ""}. Plan: ${EXPECTED_LEAVE_DAYS_PER_YEAR} days a year.`,
    workHours:
      o.workBasis === "excluded"
        ? `${cal}holiday and leave excluded. The plan: working days (weekdays less public holidays and leave) × ${WORK_HOURS_PER_DAY} h ÷${pm} months. Hover for what has happened so far. Click for the parts.`
        : `${cal}holiday and leave included. The plan: every weekday of the year × ${WORK_HOURS_PER_DAY} h ÷${pm} months (261 days = 2,088 h = 174 h a month). Hover for what has happened so far. Click for the parts.`,
    total:
      o.workBasis === "excluded"
        ? `${cal}holiday and leave excluded: the working days × ${WORK_HOURS_PER_DAY} h (weekdays less public holidays and leave).`
        : `${cal}holiday and leave included: every weekday × ${WORK_HOURS_PER_DAY} h.`,
    holiday: `${cal}Indonesian national public holidays (red calendar, Settings) on a weekday in the year. Cuti bersama is not a public holiday: it stays a working day and counts as leave when taken.`,
    leave: `${cal}plan: ${EXPECTED_LEAVE_DAYS_PER_YEAR} days a year (annual leave and cuti bersama; a share if employed for part of the year). Hover for the leave really recorded so far.`,
    manPower:
      o.scope === "squad"
        ? "The squad's real man hours per month ÷ ONE person's planned work hours per month: how many people the work needs. Plan: the number of members. Workload % is that ÷ the members; above 100% is overbooked."
        : "Real man hours per month ÷ planned work hours per month. 1.00 = the plan exactly met; above 1 is overbooked.",
  };
  return hint;
}

/** The PROJECT BASIC table card. `onProjectEntryChange` omitted makes it read-only (a squad). */
export function ProjectBasicCard(props: {
  year: number;
  projectRows: ProjectRow[];
  projectEntries: ProjectEntries;
  onProjectEntryChange?: (key: string, patch: { hour?: number | null; remark?: string }) => void;
  onProjectOpen?: (row: ProjectRow) => void;
  hoursPerStoryPoint: number;
  /** PROJECT - SUB TOTAL HOURS PER MONTH. */
  projectSubtotal: number;
  /** Frequency shown beside PROJECT BASIC (1). */
  frequency: number;
  /** Hover text for the sub total. */
  subtotalHint?: string;
  /** Months the sub total is averaged over; with it, the expanded Hour column also shows the sub total from In Progress time. */
  months?: number;
  /** How In Progress time is counted (elapsed by default). */
  progressView?: ProgressView;
  /** Controlled "hours expanded" state; when omitted the component keeps its own. */
  hoursOpen?: boolean;
  onHoursOpenChange?: (open: boolean) => void;
}) {
  const { year, projectRows, projectEntries, onProjectEntryChange, onProjectOpen, hoursPerStoryPoint } = props;
  const progressView = props.progressView ?? ELAPSED_VIEW;
  // Expands the Hour column into story-point hours and Jira in-progress hours (a comparison; the Hour value itself is unchanged).
  const [localHoursOpen, setLocalHoursOpen] = useState(false);
  const hoursOpen = props.hoursOpen ?? localHoursOpen;
  const setHoursOpen = props.onHoursOpenChange ?? setLocalHoursOpen;
  const working = progressView.mode !== "elapsed";
  const round1 = (n: number) => Math.round(n * 10) / 10;
  // The same sub total, with each project's hours taken from its Jira In Progress time instead of story points.
  const inProgressHours = Math.round(projectRows.reduce((sum, r) => sum + rowProgressHours(r, progressView), 0) * 100) / 100;
  const inProgressSubtotal = props.months === undefined ? null : sectionSubtotal({ id: "project", frequency: props.frequency }, inProgressHours, props.months);
  return (
    <section className={CARD}>
      <CardHeader icon={LIST_ICON} title="Analisa Beban Kerja" note="adalah berisi uraian tugas dan analisa beban kerja dari pemegang jabatan dalam melakukan aktivitas pekerjaannya" />
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] table-fixed border-collapse text-sm">
          <colgroup>
            <col className="w-12" />
            <col />
            <col className={hoursOpen ? "w-48" : "w-24"} />
            <col className="w-1/4" />
          </colgroup>
          <thead>
            <tr className="bg-slate-50 text-left text-xs font-bold text-slate-700">
              <th scope="col" className="px-3 py-2.5">NO</th>
              <th scope="col" className="px-3 py-2.5 italic">Detail Job Description</th>
              <th scope="col" className="px-3 py-2.5 text-center italic">
                Hour
                <button
                  type="button"
                  onClick={() => setHoursOpen(!hoursOpen)}
                  aria-expanded={hoursOpen}
                  aria-label={hoursOpen ? "Collapse hours breakdown" : "Expand hours into story point and in progress"}
                  title="Split the hours into story-point hours and Jira in-progress hours"
                  className="ml-1 rounded px-1 text-[10px] not-italic text-violet-700 hover:bg-violet-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 print:hidden"
                >
                  {hoursOpen ? "▾" : "▸"}
                </button>
              </th>
              <th scope="col" className="px-3 py-2.5 text-center italic">Remarks</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-t border-slate-100 bg-slate-50/60">
              <th colSpan={3} scope="colgroup" className="px-3 py-2.5 text-center text-xs font-bold italic text-slate-800">PROJECT BASIC</th>
              <td className="px-3 py-2.5 text-center text-xs font-bold">{props.frequency}</td>
            </tr>
            {projectRows.map((project, i) => (
              <tr key={project.key} className="border-t border-slate-100">
                <td className="px-3 py-2 text-center text-xs text-slate-500">{i + 1}</td>
                <td className="px-3 py-1.5 text-sm" title={`${project.issueCount} ${project.issueCount === 1 ? "issue" : "issues"} · ${project.storyPoints} story points`}>
                  {onProjectOpen ? (
                    <button
                      type="button"
                      onClick={() => onProjectOpen(project)}
                      aria-haspopup="dialog"
                      className="w-full rounded px-1 text-left hover:bg-violet-50 hover:text-violet-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
                    >
                      {project.summary}
                    </button>
                  ) : (
                    project.summary
                  )}
                </td>
                <td className="px-2 py-1.5">
                  <input
                    type="number"
                    min={0}
                    step="any"
                    aria-label={`Hours for ${project.summary}`}
                    value={projectRowHours(project, projectEntries, hoursPerStoryPoint)}
                    disabled={!onProjectEntryChange}
                    onChange={(e) => onProjectEntryChange?.(project.key, { hour: e.target.value === "" ? null : Number(e.target.value) })}
                    className={`${CELL_INPUT} text-center font-semibold`}
                  />
                  {hoursOpen && (
                    <div className="mt-0.5 flex justify-between gap-2 px-1 text-[10px] font-normal text-slate-500 print:hidden">
                      <span title={`${project.storyPoints} story points × ${hoursPerStoryPoint} h`}>SP {round1(project.storyPoints * hoursPerStoryPoint)}h</span>
                      <span title={working ? "Time the issues spent In Progress inside working hours only (see the selector above), from Jira / our database" : "Time the issues spent In Progress, from Jira / our database"}>In progress{working ? " (wk)" : ""} {round1(rowProgressHours(project, progressView))}h{(project.inProgressUnknown ?? 0) > 0 ? ` (+${project.inProgressUnknown} n/a)` : ""}</span>
                    </div>
                  )}
                  {project.inProgressNowCount !== undefined && (
                    <div className="mt-0.5 flex justify-between gap-2 px-1 text-[10px] font-normal text-slate-500 print:hidden">
                      <span title="Distinct issues whose status is In Progress today. A count of issues, not hours.">Now {project.inProgressNowCount}</span>
                      <span title={`Distinct issues that entered In Progress during ${year}, however many times. A count of issues, not hours.`}>Had time {project.inProgressHadCount ?? 0}</span>
                    </div>
                  )}
                </td>
                <td className="px-2 py-1.5">
                  <input
                    type="text"
                    aria-label={`Remarks for ${project.summary}`}
                    value={projectEntries[project.key]?.remark ?? ""}
                    disabled={!onProjectEntryChange}
                    maxLength={500}
                    title={projectEntries[project.key]?.remark || undefined}
                    onChange={(e) => onProjectEntryChange?.(project.key, { remark: e.target.value })}
                    className={`${CELL_INPUT} italic`}
                  />
                </td>
              </tr>
            ))}
            {projectRows.length === 0 && (
              <tr className="border-t border-slate-100">
                <td colSpan={4} className="px-3 py-6 text-center text-sm text-slate-500">No assigned Jira issues in {year}.</td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr className="border-t border-slate-200 bg-violet-50/40 font-bold" title={props.subtotalHint}>
              <td colSpan={2} className="px-3 py-3 text-right text-xs italic">PROJECT - SUB TOTAL HOURS PER MONTH</td>
              <td className="px-3 py-3 text-center tabular-nums">{props.projectSubtotal}</td>
              <td />
            </tr>
            {hoursOpen && inProgressSubtotal !== null && (
              <tr
                className="border-t border-slate-100 bg-violet-50/20 font-semibold print:hidden"
                title={`The projects' In Progress hours (${inProgressHours}, from Jira / our database) × ${props.frequency} ÷ months running (${props.months}). Compare with the sub total above, which comes from the Hour column.`}
              >
                <td colSpan={2} className="px-3 py-3 text-right text-xs italic">PROJECT - SUB TOTAL HOURS PER MONTH (from In Progress time)</td>
                <td className="px-3 py-3 text-center tabular-nums">{inProgressSubtotal}</td>
                <td />
              </tr>
            )}
          </tfoot>
        </table>
      </div>
    </section>
  );
}

/**
 * Workload Summary: the man hours and workload % cards, then the TOTAL MAN HOURS PER MONTH (real values) and TOTAL WORK HOURS PER
 * MONTH (plan) groups, and TOTAL MAN POWER NEEDED. One value per row; the hover text gives the other side and what it is worked
 * out from (`details` adds a line per row, e.g. the members a squad's figure is the sum of).
 */
export function SummaryPanel(props: {
  rows: SummaryRows;
  hints: Record<string, string>;
  details?: Record<string, string>;
  workBasis: WorkHoursBasis;
  onWorkBasisChange?: (next: WorkHoursBasis) => void;
  /** The Remark input; omit for none. */
  remark?: ReactNode;
  /** Workload % when it is not man power x 100 (a squad: the people needed / the members). */
  workloadPercent?: number;
}) {
  const { rows, hints, details = {}, workBasis } = props;
  const { manHours, manChildren, workHours, workChildren, manPower } = rows;
  const [manOpen, setManOpen] = useState(true);
  const [workOpen, setWorkOpen] = useState(true);

  const fmt = (r: HoursRow, side: "expected" | "taken") => {
    const days = side === "expected" ? r.expectedDays : r.takenDays;
    return `${r.id === "manPower" ? r[side].toFixed(2) : r[side]}${days !== null ? ` | ${days} ${days === 1 ? "day" : "days"}` : ""}`;
  };
  const value = (r: HoursRow) => fmt(r, rowSide(r.id));
  const other = (r: HoursRow) => `${rowSide(r.id) === "taken" ? "Plan" : "So far"}: ${fmt(r, rowSide(r.id) === "taken" ? "expected" : "taken")}`;
  const hover = (r: HoursRow) => [hints[r.id], details[r.id]].filter(Boolean).join("\n\n");
  const workloadPct = `${(props.workloadPercent ?? manPower.taken * 100).toFixed(1)}%`;

  const group = (r: HoursRow, open: boolean, toggle: () => void, controls: string) => (
    <div key={r.id} className="flex items-center justify-between gap-3 border-t border-slate-100 px-5 py-3">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={controls}
        title={hover(r)}
        className="flex items-center gap-2 rounded text-left text-sm font-bold uppercase tracking-wide text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
      >
        <svg aria-hidden viewBox="0 0 20 20" className={`h-4 w-4 text-violet-500 transition-transform print:hidden ${open ? "" : "-rotate-90"}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m5 8 5 5 5-5" />
        </svg>
        {r.label}
      </button>
      <span className="text-lg font-bold tabular-nums text-slate-900" title={other(r)}>{value(r)}</span>
    </div>
  );
  const child = (r: HoursRow, show: boolean, id?: string) => (
    <div key={r.id} id={id} className={`grid-cols-[minmax(0,1fr)_12rem] border-t border-slate-100 text-sm ${show ? "grid" : "hidden print:grid"}`}>
      <div className="px-5 py-2.5 text-right text-slate-600" title={hover(r)}>{r.label}</div>
      <div className="border-l border-slate-100 px-3 py-2.5 text-center font-semibold tabular-nums text-slate-900" title={other(r)}>{value(r)}</div>
    </div>
  );

  return (
    <>
      <div className="flex items-center gap-3">
        <Icon>{LIST_ICON}</Icon>
        <h2 className="text-xl font-bold text-slate-900">Workload Summary</h2>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div className={`${CARD} px-5 py-4`} title={hover(manHours)}>
          <div className="flex items-center gap-3">
            <Icon><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></Icon>
            <span className="text-3xl font-bold tabular-nums text-slate-900">{manHours.taken}</span>
          </div>
          <p className="mt-2 text-sm text-slate-500">Total Man Hours per Month</p>
        </div>
        <div className="rounded-2xl bg-violet-50 px-5 py-4 ring-1 ring-violet-100" title={hover(manPower)}>
          <div className="flex items-center gap-3">
            <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-violet-600 shadow-sm">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 13 9 5 9-5" />
              </svg>
            </span>
            <span className="text-3xl font-bold tabular-nums text-slate-900">{workloadPct}</span>
          </div>
          <p className="mt-2 text-sm font-semibold text-violet-700">Workload %</p>
        </div>
      </div>

      <section className={`${CARD} overflow-hidden`} aria-label="Work hours for the year">
        {group(manHours, manOpen, () => setManOpen((v) => !v), "wa-man-detail")}
        {manChildren.map((r, i) => child(r, manOpen, i === 0 ? "wa-man-detail" : undefined))}
        {group(workHours, workOpen, () => setWorkOpen((v) => !v), "wa-work-detail")}
        {workChildren.map((r, i) => child(r, workOpen, i === 0 ? "wa-work-detail" : undefined))}
        <div className="flex items-center justify-between border-t border-slate-100 px-5 py-4" title={hover(manPower)}>
          <span className="text-base font-bold text-slate-900">Total man power needed</span>
          <span className="text-2xl font-bold tabular-nums text-slate-900">{manPower.taken.toFixed(2)}</span>
        </div>
        {(props.remark || props.onWorkBasisChange) && (
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 px-5 py-3">
            {props.remark ? (
              <label className="flex min-w-[10rem] flex-1 items-center gap-3 text-sm text-slate-600">
                <span>Remark</span>
                {props.remark}
              </label>
            ) : (
              <span className="flex-1" />
            )}
            {props.onWorkBasisChange && (
              <fieldset className="print:hidden">
                <legend className="sr-only">Total work hours per month</legend>
                <div className="inline-flex rounded-full bg-slate-50 p-1 ring-1 ring-slate-200">
                  {(
                    [
                      ["included", "Holiday and leave included"],
                      ["excluded", "Holiday and leave excluded"],
                    ] as const
                  ).map(([v, label]) => (
                    <label
                      key={v}
                      title={
                        v === "included"
                          ? "Every weekday × 8 h: 261 days = 2,088 h = 174 h a month. The holiday and leave rows are part of it."
                          : "Weekdays less public holidays and leave × 8 h: e.g. 232 days = 1,856 h = 155 h a month. Public holidays differ each year."
                      }
                      className={`flex max-w-[9rem] cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-center text-xs font-semibold leading-tight focus-within:ring-2 focus-within:ring-violet-400 ${
                        workBasis === v ? "bg-violet-600 text-white shadow-sm" : "text-slate-700 hover:bg-white"
                      }`}
                    >
                      <input type="radio" name="work-hours-basis" value={v} checked={workBasis === v} onChange={() => props.onWorkBasisChange?.(v)} className="sr-only" />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
        )}
      </section>
    </>
  );
}

/**
 * The form as it looks with "Show only PROJECT BASIC" on: the person's details and PROJECT BASIC on the left, the
 * workload summary (man hours, work hours, man power) and the approval on the right.
 * TOTAL MAN HOURS PER MONTH shows the real values and TOTAL WORK HOURS PER MONTH the plan; see workHoursRows.
 */
type Props = {
  year: number;
  profile: Profile;
  /** Omit for a read-only form. */
  onProfileChange?: (next: Profile) => void;
  projectRows: ProjectRow[];
  projectEntries: ProjectEntries;
  onProjectOpen?: (row: ProjectRow) => void;
  hoursPerStoryPoint: number;
  /** PROJECT - SUB TOTAL HOURS PER MONTH, and the sum of the Hour column it comes from. */
  projectSubtotal: number;
  projectHours: number;
  /** Frequency shown beside PROJECT BASIC (1). */
  frequency: number;
  months: number;
  workBasis: WorkHoursBasis;
  onWorkBasisChange?: (next: WorkHoursBasis) => void;
  leave: LeaveSummary;
  holidays: string[];
  today?: string;
  acks: Acks;
  onAckChange?: (role: AckRole, acknowledged: boolean) => void;
  ackAllowed: Record<AckRole, boolean> | null;
  ackBusy: AckRole | null;
  /** How In Progress time is counted (elapsed by default). */
  progressView?: ProgressView;
  /** Controlled "hours expanded" state; when omitted the component keeps its own. */
  hoursOpen?: boolean;
  onHoursOpenChange?: (open: boolean) => void;
};

export default function WorkloadProjectOnlyLayout(props: Props) {
  const { year, profile, onProfileChange, months, workBasis, leave, acks } = props;
  const editable = onProfileChange != null;

  const summary = {
    ...workSummary({
      year,
      today: props.today ?? new Date().toLocaleDateString("en-CA"),
      firstJoin: profile.firstJoin,
      resignDate: profile.resignDate,
      holidays: props.holidays,
      leaveDates: leave.dates ?? [],
    }),
    hoursTaken: props.projectHours,
  };
  const rows = workHoursRows(summary, months, workBasis);

  const text = (key: ProfileTextField, label: string, className = FIELD) => (
    <input
      type="text"
      aria-label={label}
      value={profile[key]}
      disabled={!editable}
      maxLength={key === "remark" ? 500 : 200}
      onChange={(e) => onProfileChange?.({ ...profile, [key]: e.target.value })}
      className={className}
    />
  );
  const date = (key: "firstJoin" | "resignDate", label: string) => (
    <input
      type="date"
      aria-label={label}
      value={profile[key]}
      min={key === "resignDate" && profile.firstJoin ? profile.firstJoin : undefined}
      disabled={!editable}
      onChange={(e) => onProfileChange?.({ ...profile, [key]: e.target.value })}
      className={`${FIELD} max-w-[12rem]`}
    />
  );
  const hints = summaryHints({ scope: "person", workBasis, months, planMonths: summary.planMonths, leaveText: leaveReasonText(leave) });

  return (
    <div id="wa-print" className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] print:block print:space-y-4">
      {/* Left: the person's details and PROJECT BASIC */}
      <div className="space-y-6 print:space-y-4">
        <section className={CARD}>
          <CardHeader icon={<><circle cx="12" cy="8" r="3.5" /><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" /></>} title="Analisa Beban Kerja" />
          <dl className="divide-y divide-slate-100 text-sm">
            {(
              [
                ["1. Departemen", text("departemen", "Departemen")],
                ["2. Nama Jabatan", text("jabatan", "Nama Jabatan")],
                ["3. Level Jabatan", text("level", "Level Jabatan")],
                ["4. First Join", date("firstJoin", "First Join")],
                ["5. Resign Date", date("resignDate", "Resign Date")],
              ] as const
            ).map(([label, control]) => (
              <div key={label} className="grid grid-cols-[11rem_minmax(0,1fr)] items-center">
                <dt className="px-5 py-2.5 text-slate-700">{label}</dt>
                <dd className="border-l border-slate-100 px-4 py-1">{control}</dd>
              </div>
            ))}
          </dl>
        </section>

        <ProjectBasicCard
          year={year}
          projectRows={props.projectRows}
          projectEntries={props.projectEntries}
          // No onProjectEntryChange: "show only PROJECT BASIC" is a read-only view; hours and remarks are edited on the full form.
          onProjectOpen={props.onProjectOpen}
          hoursPerStoryPoint={props.hoursPerStoryPoint}
          projectSubtotal={props.projectSubtotal}
          frequency={props.frequency}
          months={months}
          progressView={props.progressView}
          hoursOpen={props.hoursOpen}
          onHoursOpenChange={props.onHoursOpenChange}
          subtotalHint={`The sum of the Hour column (${props.projectHours}) ÷ months running (${months}).`}
        />
      </div>

      {/* Right: the workload summary and the approval */}
      <div className="space-y-6 print:space-y-4">
        <SummaryPanel
          rows={rows}
          hints={hints}
          workBasis={workBasis}
          onWorkBasisChange={props.onWorkBasisChange}
          remark={text("remark", "Remark", `${CELL_INPUT} flex-1 border-b border-slate-200`)}
        />

        <section className={CARD}>
          <CardHeader icon={<><circle cx="9" cy="8" r="3" /><path d="M3 19c0-3 2.7-5 6-5s6 2 6 5" /><path d="M16 5.5a3 3 0 0 1 0 5.5M18 14.5c1.9.7 3 2.2 3 4.5" /></>} title="Approval" />
          <div className="grid grid-cols-3 divide-x divide-slate-100 text-center text-sm">
            {ACK_ROLES.map((role, i) => {
              const ack = acks[role];
              const named = profile[role].trim() !== "";
              const allowed = props.ackAllowed ? props.ackAllowed[role] : true;
              const usable = named && props.onAckChange && allowed;
              return (
                <div key={role} className="flex flex-col">
                  <div className="bg-slate-50 px-2 py-3 text-xs font-medium text-slate-600">{SIGNATURE_COLUMNS[i]}</div>
                  <div className="px-2 py-3">{text(role, `${SIGNATURE_COLUMNS[i]} name`, `${FIELD} text-center`)}</div>
                  <label className={`flex items-start justify-center gap-2 border-t border-slate-100 px-2 py-3 text-xs ${usable ? "cursor-pointer" : "cursor-not-allowed text-slate-400"}`}>
                    <input
                      type="checkbox"
                      checked={ack != null}
                      disabled={!props.onAckChange || props.ackBusy === role || !allowed || (!ack && !named)}
                      onChange={(e) => props.onAckChange?.(role, e.target.checked)}
                      aria-label={`${SIGNATURE_COLUMNS[i]} acknowledged`}
                      title={!allowed ? `Only ${profile[role] || "the signatory"} or an admin can change this` : !named && !ack ? "Save a name for this signatory first" : undefined}
                      className="mt-0.5 h-3.5 w-3.5 accent-violet-600"
                    />
                    <span className="text-left">
                      {ack ? (
                        <>
                          <span className="font-medium text-emerald-700">Acknowledged</span>
                          <span className="block text-[10px] text-slate-500">
                            {formatAckDate(ack.at)}
                            {ack.by ? ` · ${ack.by}` : ""}
                          </span>
                        </>
                      ) : (
                        "Not acknowledged"
                      )}
                    </span>
                  </label>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </div>
  );
}
