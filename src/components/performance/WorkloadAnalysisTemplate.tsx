"use client";

import { useState } from "react";
import WorkloadProjectOnlyLayout from "@/components/performance/WorkloadProjectOnlyLayout";
import {
  MAX_ROWS_PER_SECTION,
  ACK_ROLES,
  SIGNATURE_COLUMNS,
  computeAnalysis,
  monthsInFilter,
  type MonthsBasis,
  defaultTemplate,
  emptyProfile,
  formatAckDate,
  hoursPerStoryPointFor,
  leaveAdjusted,
  sectionSubtotal,
  leaveReasonText,
  ELAPSED_VIEW,
  projectOnlyTemplate,
  projectRowHours,
  rowProgressHours,
  type LeaveSummary,
  type WorkHoursBasis,
  type AckRole,
  type Acks,
  type Profile,
  type ProfileTextField,
  type ProgressView,
  type ProjectEntries,
  type ProjectRow,
  type SectionRow,
  type StandardItem,
  type SectionRows,
  type TemplateConfig,
} from "@/lib/performance/workloadAnalysis";

const round1 = (n: number) => Math.round(n * 10) / 10;
const CELL = "border border-slate-800 px-2 py-1";
const INPUT =
  "w-full rounded bg-transparent px-1 py-0.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:cursor-not-allowed";

type Props = {
  projectRows?: ProjectRow[];
  /** Typed overrides (hour) and remarks per epic name. */
  projectEntries?: ProjectEntries;
  onProjectEntryChange?: (key: string, patch: { hour?: number | null; remark?: string }) => void;
  /** Open an epic's issue list; the epic name becomes a button. */
  onProjectOpen?: (row: ProjectRow) => void;
  /** Typed rows for the Daily … Year sections. */
  sectionRows?: SectionRows;
  onSectionRowChange?: (sectionId: string, index: number, patch: Partial<SectionRow>) => void;
  /** Add one blank row after the rows now shown (`visibleCount`) in a typed section. */
  onSectionRowAdd?: (sectionId: string, visibleCount: number) => void;
  /** Remove a typed row (not a standard one); rows below move up. */
  onSectionRowRemove?: (sectionId: string, index: number) => void;
  /** Standard recurring items that apply to this person this year; shown first, read-only. */
  standardItems?: StandardItem[];
  template?: TemplateConfig;
  /** The form's year; picks the story-point scale for PROJECT BASIC hours. */
  year?: number;
  /** Average the Quarter…Project sub totals over the months so far (default) or the full 12. */
  monthsBasis?: MonthsBasis;
  profile?: Profile;
  /** Omit for a read-only form. */
  onProfileChange?: (next: Profile) => void;
  /** Sign-off ticks under each signatory; ticking is its own action, not part of "Save details". */
  acks?: Acks;
  onAckChange?: (role: AckRole, acknowledged: boolean) => void;
  /** Which boxes the viewer may tick (their own name's box; every box for an admin). Omit to allow all. */
  ackAllowed?: Record<AckRole, boolean> | null;
  /** The role whose tick is being saved right now. */
  ackBusy?: AckRole | null;
  /** Show only PROJECT BASIC; the totals then count that section alone. */
  projectOnly?: boolean;
  /** How TOTAL WORK HOURS PER MONTH is worked out in the project-only table. */
  workBasis?: WorkHoursBasis;
  /** Show the holiday-and-leave included / excluded switch under the Remark. */
  onWorkBasisChange?: (next: WorkHoursBasis) => void;
  /** Leave taken in the year (Settings -> Team roster -> On leave); adds the on-leave lines under the totals. */
  leave?: LeaveSummary | null;
  /** Public holidays (YYYY-MM-DD) and today, for the project-only view's expected work hours. */
  holidays?: string[];
  today?: string;
  /** How In Progress time is counted (elapsed by default). */
  progressView?: ProgressView;
  /** Controlled "hours expanded" state; when omitted the component keeps its own. */
  hoursOpen?: boolean;
  onHoursOpenChange?: (open: boolean) => void;
};

const hourValue = (v: number | null | undefined) => (v ?? "");
const toHour = (raw: string) => (raw === "" ? null : Number(raw));

/**
 * "Analisa Beban Kerja". Layout mirrors the paper sheet. PROJECT BASIC rows
 * come from Jira (story points × hours per point, overridable); the other
 * sections are typed rows until Calendar data feeds them. Sub totals follow
 * the sheet's formulas (see sectionSubtotal).
 */
export default function WorkloadAnalysisTemplate({
  projectRows = [],
  projectEntries = {},
  onProjectEntryChange,
  onProjectOpen,
  sectionRows = {},
  onSectionRowChange,
  onSectionRowAdd,
  onSectionRowRemove,
  standardItems = [],
  template: fullTemplate = defaultTemplate(),
  year,
  monthsBasis,
  profile = emptyProfile(),
  onProfileChange,
  acks = {},
  onAckChange,
  ackAllowed = null,
  ackBusy = null,
  projectOnly = false,
  workBasis = "included",
  onWorkBasisChange,
  leave = null,
  holidays = [],
  today,
  progressView = ELAPSED_VIEW,
  hoursOpen: hoursOpenProp,
  onHoursOpenChange,
}: Props) {
  const template = projectOnly ? projectOnlyTemplate(fullTemplate) : fullTemplate;
  const editable = onProfileChange != null;
  const field = (key: ProfileTextField, label: string) => (
    <input
      type="text"
      aria-label={label}
      value={profile[key]}
      disabled={!editable}
      maxLength={key === "remark" ? 500 : 200}
      onChange={(e) => onProfileChange?.({ ...profile, [key]: e.target.value })}
      className={INPUT}
    />
  );

  const dateField = (key: "firstJoin" | "resignDate", label: string) => (
    <input
      type="date"
      aria-label={label}
      value={profile[key]}
      min={key === "resignDate" && profile.firstJoin ? profile.firstJoin : undefined}
      disabled={!editable}
      onChange={(e) => onProfileChange?.({ ...profile, [key]: e.target.value })}
      className={`${INPUT} max-w-[11rem]`}
    />
  );

  const [localHoursOpen, setLocalHoursOpen] = useState(false);
  const hoursOpen = hoursOpenProp ?? localHoursOpen;
  const setHoursOpen = onHoursOpenChange ?? setLocalHoursOpen;
  const working = progressView.mode !== "elapsed";
  const hoursPerSp = hoursPerStoryPointFor(template, year);
  const totals = computeAnalysis({ template, sectionRows, projectRows, projectEntries, year, standardItems, basis: monthsBasis, employment: profile });
  const months = monthsInFilter(year, new Date(), monthsBasis, profile);
  const leaveInfo = leave && !projectOnly ? { ...leaveAdjusted({ totalManHours: totals.totalManHours, leaveDays: leave.days, months, workHoursPerMonth: template.workHoursPerMonth }), text: leaveReasonText(leave) } : null;
  const subtotalOf = (id: string) => totals.sections.find((s) => s.id === id)?.subtotal ?? 0;

  // "Show only PROJECT BASIC" with a person chosen: the two-column layout with the workload summary.
  if (projectOnly && leave) {
    return (
      <WorkloadProjectOnlyLayout
        year={year ?? new Date().getFullYear()}
        profile={profile}
        onProfileChange={onProfileChange}
        projectRows={projectRows}
        projectEntries={projectEntries}
        onProjectOpen={onProjectOpen}
        hoursPerStoryPoint={hoursPerSp}
        projectSubtotal={subtotalOf("project")}
        projectHours={totals.sections.find((x) => x.id === "project")?.hoursSum ?? 0}
        frequency={template.sections.find((x) => x.id === "project")?.frequency ?? 1}
        months={months}
        progressView={progressView}
        hoursOpen={hoursOpen}
        onHoursOpenChange={setHoursOpen}
        workBasis={workBasis}
        onWorkBasisChange={onWorkBasisChange}
        leave={leave}
        holidays={holidays}
        today={today}
        acks={acks}
        onAckChange={onAckChange}
        ackAllowed={ackAllowed}
        ackBusy={ackBusy}
      />
    );
  }

  return (
    <div id="wa-print" className="rounded-xl bg-white p-4 shadow-sm sm:p-6">
      <div className="wa-scroll overflow-x-auto">
        <div className="wa-min min-w-[720px] space-y-5 text-sm text-slate-900">
          <h2 className="border border-slate-800 py-3 text-center text-lg font-bold tracking-wide">
            ANALISA BEBAN KERJA
          </h2>

          <table className="w-full border-collapse">
            <tbody>
              {(
                [
                  ["1. Departemen", "departemen"],
                  ["2. Nama Jabatan", "jabatan"],
                  ["3. Level Jabatan", "level"],
                ] as const
              ).map(([label, key]) => (
                <tr key={label}>
                  <th scope="row" className={`${CELL} w-44 text-left font-normal`}>
                    {label}
                  </th>
                  <td className={CELL}>{field(key, label.slice(3))}</td>
                </tr>
              ))}
              {(
                [
                  ["4. First Join", "firstJoin"],
                  ["5. Resign Date", "resignDate"],
                ] as const
              ).map(([label, key]) => (
                <tr key={label}>
                  <th scope="row" className={`${CELL} w-44 text-left font-normal`}>
                    {label}
                  </th>
                  <td className={CELL}>{dateField(key, label.slice(3))}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <div>
            {!projectOnly && <div role="note" className="mb-3 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs leading-relaxed text-sky-900 print:hidden">
              <p className="font-semibold">How “SUB TOTAL HOURS PER MONTH” is worked out</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                <li>
                  <b>Standing duties (Daily, Weekly, Monthly, Quarter, Semester, Year)</b> are a rate, so they don’t change
                  with the date or when someone joined: Daily, Weekly and Monthly = sum of the Hour column × the section’s
                  frequency (
                  {template.sections
                    .filter((x) => ["daily", "weekly", "monthly"].includes(x.id))
                    .map((x) => `${x.title.split(" ")[0].toLowerCase()} ×${x.frequency}`)
                    .join(", ")}
                  ); Quarter, Semester and Year = (sum × the section’s frequency) ÷ 12.
                </li>
                <li>
                  <b>Project</b> is measured work from Jira, so it is the sum of the Hour column ÷ the months counted (
                  {months}):{" "}
                  {monthsBasis === "year"
                    ? "12, because “Full year” is selected."
                    : months === 12
                      ? `12, a full year (${year} is over or not begun, and they were there all year).`
                      : `the months this person was there in ${year}, from ${profile.firstJoin && profile.firstJoin > `${year}-01-01` ? `their First Join (${profile.firstJoin})` : "January"} to ${profile.resignDate && profile.resignDate < `${year}-12-31` ? `their Resign Date (${profile.resignDate})` : year === new Date().getFullYear() ? "the end of this month" : "December"}. A part month counts by days.`}
                </li>
                <li>
                  <b>Total man hours</b> = the sum of the sub totals; <b>man power</b> = total man hours ÷{" "}
                  {template.workHoursPerMonth} work hours per month.
                </li>
              </ul>
            </div>}
            <div className="border border-b-0 border-slate-800 px-2 py-1">
              <p className="font-bold">Analisa Beban Kerja</p>
              <p className="text-xs">
                adalah berisi uraian tugas dan analisa beban kerja dari pemegang jabatan dalam melakukan
                aktivitas pekerjaannya
              </p>
            </div>
            <table className="w-full table-fixed border-collapse">
              <colgroup>
                <col className="w-12" />
                <col />
                <col className={hoursOpen ? "w-48" : "w-24"} />
                <col className="w-1/4" />
              </colgroup>
              <thead>
                <tr className="text-center text-xs font-bold">
                  <th scope="col" className={CELL}>NO</th>
                  <th scope="col" className={`${CELL} italic`}>Detail Job Description</th>
                  <th scope="col" className={`${CELL} italic`}>
                    Hour
                    <button
                      type="button"
                      onClick={() => setHoursOpen(!hoursOpen)}
                      aria-expanded={hoursOpen}
                      aria-label={hoursOpen ? "Collapse hours breakdown" : "Expand hours into story point and in progress"}
                      title="Split PROJECT BASIC hours into story-point hours and Jira in-progress hours"
                      className="ml-1 rounded px-1 text-[10px] not-italic text-indigo-700 hover:bg-indigo-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 print:hidden"
                    >
                      {hoursOpen ? "▾" : "▸"}
                    </button>
                  </th>
                  <th scope="col" className={`${CELL} italic`}>Remarks</th>
                </tr>
              </thead>
              {template.sections.map((section) => {
                const isProject = section.id === "project";
                const typed = sectionRows[section.id] ?? [];
                const standard = isProject ? [] : standardItems.filter((s) => s.sectionId === section.id);
                const rowCount = Math.max(section.rows, isProject ? projectRows.length : typed.length);
                return (
                  <tbody key={section.id} aria-label={section.title}>
                    <tr>
                      <th colSpan={3} scope="colgroup" className={`${CELL} bg-slate-200 text-center text-xs font-bold italic`}>
                        {section.title}
                      </th>
                      <td className={`${CELL} text-center text-xs font-bold`}>{section.frequency}</td>
                    </tr>
                    {standard.map((item, i) => (
                      <tr key={item.id} className="h-6 bg-slate-50">
                        <td data-no className={`${CELL} text-center text-xs`}>{i + 1}</td>
                        <td className={`${CELL} text-xs`}>
                          {item.text}
                          <span className="ml-2 rounded-full bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">Standard</span>
                        </td>
                        <td className={`${CELL} text-center text-xs tabular-nums`}>{item.hour}</td>
                        <td className={`${CELL} text-xs italic`}>{item.remark}</td>
                      </tr>
                    ))}
                    {Array.from({ length: rowCount }, (_, i) => {
                      if (isProject) {
                        const project = projectRows[i];
                        return (
                          <tr key={i} className="h-6" data-empty-row={project ? undefined : "true"}>
                            <td data-no className={`${CELL} text-center text-xs`}>{i + 1}</td>
                            <td
                              className={`${CELL} text-xs`}
                              title={project ? `${project.issueCount} ${project.issueCount === 1 ? "issue" : "issues"} · ${project.storyPoints} story points` : undefined}
                            >
                              {project && onProjectOpen ? (
                                <button
                                  type="button"
                                  onClick={() => onProjectOpen(project)}
                                  aria-haspopup="dialog"
                                  className="w-full rounded px-1 text-left hover:bg-indigo-50 hover:text-indigo-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                                >
                                  {project.summary}
                                </button>
                              ) : (
                                project?.summary
                              )}
                            </td>
                            <td className={CELL}>
                              {project && (
                                <input
                                  type="number"
                                  min={0}
                                  step="any"
                                  aria-label={`Hours for ${project.summary}`}
                                  value={projectRowHours(project, projectEntries, hoursPerSp)}
                                  disabled={!onProjectEntryChange}
                                  onChange={(e) => onProjectEntryChange?.(project.key, { hour: toHour(e.target.value) })}
                                  className={`${INPUT} text-center text-xs`}
                                />
                              )}
                              {project && hoursOpen && (
                                <div className="mt-0.5 flex justify-between gap-2 px-1 text-[10px] font-normal text-slate-500 print:hidden">
                                  <span title={`${project.storyPoints} story points × ${hoursPerSp} h`}>SP {round1(project.storyPoints * hoursPerSp)}h</span>
                                  <span title={working ? "Time the issues spent In Progress inside working hours only (see the selector above), from Jira / our database" : "Time the issues spent In Progress, from Jira / our database"}>In progress{working ? " (wk)" : ""} {round1(rowProgressHours(project, progressView))}h{(project.inProgressUnknown ?? 0) > 0 ? ` (+${project.inProgressUnknown} n/a)` : ""}</span>
                                </div>
                              )}
                            </td>
                            <td className={CELL}>
                              {project && (
                                <input
                                  type="text"
                                  aria-label={`Remarks for ${project.summary}`}
                                  value={projectEntries[project.key]?.remark ?? ""}
                                  disabled={!onProjectEntryChange}
                                  maxLength={200}
                                  onChange={(e) => onProjectEntryChange?.(project.key, { remark: e.target.value })}
                                  className={`${INPUT} text-xs italic`}
                                />
                              )}
                            </td>
                          </tr>
                        );
                      }
                      const row = typed[i];
                      const blank = !row?.text && (row?.hour ?? null) === null && !row?.remark;
                      return (
                        <tr key={i} className="h-6" data-empty-row={blank ? "true" : undefined}>
                          <td data-no className={`${CELL} text-center text-xs`}>{standard.length + i + 1}</td>
                          <td className={CELL}>
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                aria-label={`${section.title} ${i + 1} description`}
                                value={row?.text ?? ""}
                                disabled={!onSectionRowChange}
                                maxLength={200}
                                onChange={(e) => onSectionRowChange?.(section.id, i, { text: e.target.value })}
                                className={`${INPUT} text-xs`}
                              />
                              {row && !blank && onSectionRowRemove && (
                                <button
                                  type="button"
                                  onClick={() => onSectionRowRemove(section.id, i)}
                                  aria-label={`Remove ${section.title} row ${standard.length + i + 1}`}
                                  title="Remove this row"
                                  className="shrink-0 rounded px-1.5 text-sm leading-none text-slate-400 hover:bg-red-50 hover:text-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-400 print:hidden"
                                >
                                  ×
                                </button>
                              )}
                            </div>
                          </td>
                          <td className={CELL}>
                            <input
                              type="number"
                              min={0}
                              step="any"
                              aria-label={`${section.title} ${i + 1} hours`}
                              value={hourValue(row?.hour)}
                              disabled={!onSectionRowChange}
                              onChange={(e) => onSectionRowChange?.(section.id, i, { hour: toHour(e.target.value) })}
                              className={`${INPUT} text-center text-xs`}
                            />
                          </td>
                          <td className={CELL}>
                            <input
                              type="text"
                              aria-label={`${section.title} ${i + 1} remarks`}
                              value={row?.remark ?? ""}
                              disabled={!onSectionRowChange}
                              maxLength={200}
                              onChange={(e) => onSectionRowChange?.(section.id, i, { remark: e.target.value })}
                              className={`${INPUT} text-xs italic`}
                            />
                          </td>
                        </tr>
                      );
                    })}
                    {!isProject && onSectionRowAdd && (
                      <tr className="print:hidden">
                        <td colSpan={4} className="border border-dashed border-slate-300 px-2 py-1">
                          <button
                            type="button"
                            onClick={() => onSectionRowAdd(section.id, rowCount)}
                            disabled={rowCount >= MAX_ROWS_PER_SECTION}
                            aria-label={`Add a row to ${section.title}`}
                            className="rounded px-2 py-0.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent"
                          >
                            + Add row
                          </button>
                          {rowCount >= MAX_ROWS_PER_SECTION && (
                            <span className="ml-2 text-xs text-slate-500">Row limit reached ({MAX_ROWS_PER_SECTION}).</span>
                          )}
                        </td>
                      </tr>
                    )}
                    <tr>
                      <td colSpan={2} className={`${CELL} text-center text-xs font-bold italic`}>
                        {section.subtotalLabel}
                      </td>
                      <td className={`${CELL} text-center text-xs font-bold`}>{subtotalOf(section.id)}</td>
                      <td className={CELL} />
                    </tr>
                    {isProject && hoursOpen && (
                      <tr className="print:hidden" title="The projects' In Progress hours (Jira / our database) summed the same way as the sub total above">
                        <td colSpan={2} className={`${CELL} text-center text-xs font-bold italic`}>
                          {section.subtotalLabel} (from In Progress time)
                        </td>
                        <td className={`${CELL} text-center text-xs font-bold`}>
                          {sectionSubtotal(section, Math.round(projectRows.reduce((sum, r) => sum + rowProgressHours(r, progressView), 0) * 100) / 100, months)}
                        </td>
                        <td className={CELL} />
                      </tr>
                    )}
                    <tr aria-hidden>
                      <td colSpan={4} className="h-4" />
                    </tr>
                  </tbody>
                );
              })}
            </table>
          </div>

          <table className="w-full table-fixed border-collapse">
            <colgroup>
              <col />
              <col className="w-24" />
              <col className="w-1/2" />
            </colgroup>
            <tbody>
              <tr>
                <th scope="row" className={`${CELL} text-center text-xs font-bold`}>TOTAL MAN HOURS PER MONTH</th>
                <td className={`${CELL} text-center text-xs`}>{totals.totalManHours}</td>
                <td rowSpan={leaveInfo ? 6 : 3} className={`${CELL} text-xs`}>
                  {field("remark", "Remark")}
                </td>
              </tr>
              <tr>
                <th scope="row" className={`${CELL} text-center text-xs font-bold`}>TOTAL WORK HOURS PER MONTH</th>
                <td className={`${CELL} text-center text-xs`}>{template.workHoursPerMonth}</td>
              </tr>
              <tr>
                <th scope="row" className={`${CELL} text-center text-xs font-bold`}>TOTAL MAN POWER NEEDED</th>
                <td className="border border-slate-800 bg-black px-2 py-1 text-center text-xs font-bold text-white">
                  {totals.manPower.toFixed(2)}
                </td>
              </tr>
              {leaveInfo && leave && (
                <>
                  <tr>
                    <th scope="row" className={`${CELL} text-center text-xs font-bold`} title="Weekday leave days recorded in Settings → Squad → Leave">
                      ON LEAVE IN {year} (DAYS)
                    </th>
                    <td className={`${CELL} text-center text-xs`} title={leaveInfo.text || undefined}>{leave.days}</td>
                  </tr>
                  <tr>
                    <th scope="row" className={`${CELL} text-center text-xs font-bold`} title="Work hours per month minus the average leave hours per month">
                      AVAILABLE WORK HOURS PER MONTH
                    </th>
                    <td className={`${CELL} text-center text-xs`}>{leaveInfo.availableHours}</td>
                  </tr>
                  <tr>
                    <th scope="row" className={`${CELL} text-center text-xs font-bold`}>MAN POWER AFTER LEAVE</th>
                    <td className={`${CELL} text-center text-xs font-bold`}>{leaveInfo.manPowerAfterLeave.toFixed(2)}</td>
                  </tr>
                </>
              )}
            </tbody>
          </table>

          <div>
            <p className="mb-1 text-xs">Jakarta.</p>
            <table className="w-full max-w-xl table-fixed border-collapse text-xs">
              <thead>
                <tr>
                  {SIGNATURE_COLUMNS.map((label) => (
                    <th key={label} scope="col" className={`${CELL} text-center font-normal`}>
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr className="h-7">
                  {(
                    [
                      ["creator", 0],
                      ["verifier", 1],
                      ["approver", 2],
                    ] as const
                  ).map(([key, i]) => (
                    <td key={key} className={CELL}>
                      {field(key, `${SIGNATURE_COLUMNS[i]} name`)}
                    </td>
                  ))}
                </tr>
                <tr className="h-8">
                  {ACK_ROLES.map((role, i) => {
                    const ack = acks[role];
                    const named = profile[role].trim() !== "";
                    const allowed = ackAllowed ? ackAllowed[role] : true;
                    return (
                      <td key={role} className={CELL}>
                        <label className={`flex items-start gap-2 ${named && onAckChange && allowed ? "cursor-pointer" : "cursor-not-allowed text-slate-400"}`}>
                          <input
                            type="checkbox"
                            checked={ack != null}
                            disabled={!onAckChange || ackBusy === role || !allowed || (!ack && !named)}
                            onChange={(e) => onAckChange?.(role, e.target.checked)}
                            aria-label={`${SIGNATURE_COLUMNS[i]} acknowledged`}
                            title={!allowed ? `Only ${profile[role] || "the signatory"} or an admin can change this` : !named && !ack ? "Save a name for this signatory first" : undefined}
                            className="mt-0.5 h-3.5 w-3.5 accent-emerald-600"
                          />
                          <span>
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
                      </td>
                    );
                  })}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
