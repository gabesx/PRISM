"use client";

import { useMemo, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import {
  barPlacement,
  buildLinksIndex,
  clipSpan,
  updatedActivityPeople,
  excludeWorkflow,
  countPeopleTasks,
  countEpicGroupTasks,
  countGroupTasks,
  pivotPeopleToEpics,
  pivotPeopleToSquads,
  pivotPeopleToProjects,
  type ScheduleEpicPersonGroup,
  type ScheduleGroup,
  type ScheduleLeaveBar,
  type SchedulePayload,
  type SchedulePerson,
  type ScheduleTask,
  type ScheduleTaskLink,
} from "@/lib/performance/workloadSchedule";
import type { LeaveReason } from "@/lib/performance/leaveRanges";
import { GanttLinksLegend, GanttLinksProvider, useGanttBarRegister } from "./GanttLinksOverlay";
import Toggle from "@/components/Toggle";

type Props = {
  schedule: SchedulePayload;
  rangeStart: string;
  rangeEnd: string;
  loading: boolean;
  squadByUserId: Map<number, string>;
};
type AxisMode = "people_epic" | "epic_people" | "squad" | "project";

const ACTUAL_FILL = "#34d399";
const INFERRED_FILL = "#a7f3d0";
const HOLIDAY_FILL = "#fecdd3";
const LEAVE_FILL: Record<LeaveReason, string> = {
  annual: "#38bdf8",
  sick: "#f59e0b",
  maternity: "#818cf8",
  other: "#94a3b8",
};
const LEAVE_TITLE: Record<LeaveReason, string> = {
  annual: "On leave",
  sick: "Sick leave",
  maternity: "Maternity",
  other: "Other leave",
};
const WEEK_MIN = 92;
// Capped by viewport so a phone keeps room for the week columns (the label
// column is sticky, so a fixed 400px would fill the whole screen).
const LABEL_W = "min(400px, 45vw)";

function toggleKey(set: Set<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

function unionSpan(tasks: ScheduleTask[]): { start: string; end: string } | null {
  const starts = tasks.flatMap((t) => (t.start != null ? [t.start] : []));
  const ends = tasks.flatMap((t) => (t.end != null ? [t.end] : []));
  if (starts.length === 0 || ends.length === 0) return null;
  return {
    start: starts.reduce((min, s) => (s < min ? s : min)),
    end: ends.reduce((max, s) => (s > max ? s : max)),
  };
}

function unionInferred(tasks: ScheduleTask[]): boolean {
  const spanned = tasks.filter((t) => t.start != null && t.end != null);
  return spanned.length > 0 && spanned.every((t) => t.inferred);
}

function personTasks(person: SchedulePerson): ScheduleTask[] {
  return person.epics.flatMap((e) => e.tasks);
}

function trackPlacement(
  tasks: ScheduleTask[],
  weeks: { start: string; end: string }[]
): { leftPct: number; widthPct: number } | null {
  if (weeks.length === 0) return null;
  const union = unionSpan(tasks);
  if (union == null) return null;
  const rangeStart = weeks[0].start;
  const rangeEnd = weeks[weeks.length - 1].end;
  const clipped = clipSpan(union.start, union.end, rangeStart, rangeEnd);
  return barPlacement(clipped.start, clipped.end, weeks);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function weekHeading(start: string, end: string): string {
  const a = start.slice(0, 10);
  const b = end.slice(0, 10);
  const ad = Number(a.slice(8, 10));
  const bd = Number(b.slice(8, 10));
  const am = MONTHS[Number(a.slice(5, 7)) - 1] ?? a.slice(5, 7);
  const bm = MONTHS[Number(b.slice(5, 7)) - 1] ?? b.slice(5, 7);
  if (am === bm) return `${ad}–${bd} ${am}`;
  return `${ad} ${am}–${bd} ${bm}`;
}

function IssueKey({ issueKey, base }: { issueKey: string; base: string | null }) {
  const cls =
    "shrink-0 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-medium text-slate-700 tabular-nums whitespace-nowrap hover:bg-indigo-50 hover:text-indigo-700";
  if (base) {
    return (
      <a href={`${base}/browse/${issueKey}`} target="_blank" rel="noreferrer" className={cls}>
        {issueKey}
      </a>
    );
  }
  return <span className={cls}>{issueKey}</span>;
}

// Three visual weights for three nesting depths — "group" (Squad/Project,
// the outermost level in the grouped views) needs to read as clearly heavier
// than "person" (the next level down, e.g. Epic), which was otherwise
// styled identically to it and made the two levels hard to tell apart.
const TREE_TONE_CLASS: Record<"group" | "person" | "epic", string> = {
  group: "text-[15px] font-bold text-slate-900",
  person: "text-sm font-semibold text-slate-900",
  epic: "text-[13px] font-medium text-slate-600",
};

function TreeToggle({
  expanded,
  onToggle,
  tone,
  children,
}: {
  expanded: boolean;
  onToggle: () => void;
  tone: "group" | "person" | "epic";
  children: ReactNode;
}) {
  const Icon = expanded ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      className={`inline-flex min-w-0 items-center gap-1.5 text-left hover:text-indigo-700 ${TREE_TONE_CLASS[tone]}`}
    >
      <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
      <span className="whitespace-normal break-words">{children}</span>
    </button>
  );
}

function GanttBar({
  placement,
  inferred,
  lane,
  barRef,
}: {
  placement: { leftPct: number; widthPct: number } | null;
  inferred: boolean;
  lane: "center" | "work";
  barRef?: (node: HTMLDivElement | null) => void;
}) {
  if (placement == null) return null;
  const width = Math.max(placement.widthPct, 1.2);
  return (
    <div
      ref={barRef}
      title={inferred ? "Inferred from created date" : undefined}
      className={`absolute h-2.5 rounded-full ${
        lane === "work" ? "top-[26%]" : "top-1/2 -translate-y-1/2"
      }`}
      style={{
        left: `${placement.leftPct}%`,
        width: `${width}%`,
        background: inferred ? INFERRED_FILL : ACTUAL_FILL,
        boxShadow: inferred ? "inset 0 0 0 1px #6ee7b7" : undefined,
      }}
    />
  );
}

function HolidayBands({
  weeks,
  holidays,
}: {
  weeks: { start: string; end: string }[];
  holidays: string[];
}) {
  return (
    <>
      {holidays.map((ymd) => {
        const placement = barPlacement(ymd, ymd, weeks);
        if (placement == null) return null;
        return (
          <div
            key={ymd}
            title={`Holiday ${ymd}`}
            className="absolute inset-y-0"
            style={{
              left: `${placement.leftPct}%`,
              width: `${Math.max(placement.widthPct, 1.2)}%`,
              background: HOLIDAY_FILL,
            }}
          />
        );
      })}
    </>
  );
}

function LeaveBars({
  weeks,
  bars,
}: {
  weeks: { start: string; end: string }[];
  bars: ScheduleLeaveBar[];
}) {
  return (
    <>
      {bars.map((bar) => {
        const placement = barPlacement(bar.start, bar.end, weeks);
        if (placement == null) return null;
        return (
          <div
            key={`${bar.kind}:${bar.start}:${bar.end}`}
            title={`${LEAVE_TITLE[bar.kind]} ${bar.start} → ${bar.end}`}
            className="absolute top-[58%] h-2 rounded-full"
            style={{
              left: `${placement.leftPct}%`,
              width: `${Math.max(placement.widthPct, 1.2)}%`,
              background: LEAVE_FILL[bar.kind],
            }}
          />
        );
      })}
    </>
  );
}

function WeekTrack({
  weeks,
  holidays,
  placement,
  inferred,
  leaveBars,
  tall,
  barRef,
}: {
  weeks: { start: string; end: string }[];
  holidays: string[];
  placement: { leftPct: number; widthPct: number } | null;
  inferred: boolean;
  leaveBars?: ScheduleLeaveBar[];
  tall?: boolean;
  barRef?: (node: HTMLDivElement | null) => void;
}) {
  const hasLeave = (leaveBars?.length ?? 0) > 0;
  return (
    <div
      className={`relative flex-1 self-stretch ${tall ? "min-h-10" : "min-h-8"}`}
      style={{ minWidth: weeks.length * WEEK_MIN }}
    >
      <div
        className="absolute inset-0"
        style={{ display: "grid", gridTemplateColumns: `repeat(${weeks.length}, minmax(${WEEK_MIN}px, 1fr))` }}
      >
        {weeks.map((week, i) => (
          <div
            key={week.start}
            className={`border-l border-slate-100 ${i % 2 === 1 ? "bg-slate-50/80" : ""}`}
          />
        ))}
      </div>
      <HolidayBands weeks={weeks} holidays={holidays} />
      <GanttBar placement={placement} inferred={inferred} lane={hasLeave ? "work" : "center"} barRef={barRef} />
      {hasLeave ? <LeaveBars weeks={weeks} bars={leaveBars ?? []} /> : null}
    </div>
  );
}

const LABEL_COL = "sticky left-0 z-10 shrink-0 border-r border-slate-100";

function GanttRow({
  label,
  weeks,
  holidays,
  placement,
  inferred,
  leaveBars,
  padClass,
  tall,
  labelBg = "bg-white",
  barRef,
}: {
  label: ReactNode;
  weeks: { start: string; end: string }[];
  holidays: string[];
  placement: { leftPct: number; widthPct: number } | null;
  inferred: boolean;
  leaveBars?: ScheduleLeaveBar[];
  padClass: string;
  tall?: boolean;
  labelBg?: string;
  barRef?: (node: HTMLDivElement | null) => void;
}) {
  return (
    <div className="flex items-stretch">
      <div
        className={`${LABEL_COL} ${labelBg} flex items-start py-1.5 ${padClass}`}
        style={{ width: LABEL_W, minWidth: LABEL_W }}
      >
        {label}
      </div>
      <WeekTrack
        weeks={weeks}
        holidays={holidays}
        placement={placement}
        inferred={inferred}
        leaveBars={leaveBars}
        tall={tall}
        barRef={barRef}
      />
    </div>
  );
}

function WeekHeader({
  weeks,
  label,
}: {
  weeks: { start: string; end: string }[];
  label: string;
}) {
  return (
    <div className="sticky top-0 z-20 flex items-end border-b border-slate-200 bg-white">
      <div
        className="sticky left-0 z-30 shrink-0 border-r border-slate-100 bg-white px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400"
        style={{ width: LABEL_W, minWidth: LABEL_W }}
      >
        {label}
      </div>
      <div
        className="flex-1"
        style={{
          minWidth: weeks.length * WEEK_MIN,
          display: "grid",
          gridTemplateColumns: `repeat(${weeks.length}, minmax(${WEEK_MIN}px, 1fr))`,
        }}
      >
        {weeks.map((week, i) => (
          <div
            key={week.start}
            className={`px-1.5 py-2 text-center text-[11px] font-medium tabular-nums text-slate-500 ${
              i % 2 === 1 ? "bg-slate-50/80" : ""
            }`}
          >
            {weekHeading(week.start, week.end)}
          </div>
        ))}
      </div>
    </div>
  );
}

function TaskRows({
  tasks,
  weeks,
  holidays,
  jiraBase,
  showStatus,
  padClass = "pl-10 pr-2",
}: {
  tasks: ScheduleTask[];
  weeks: { start: string; end: string }[];
  holidays: string[];
  jiraBase: string | null;
  showStatus?: boolean;
  padClass?: string;
}) {
  const registerBar = useGanttBarRegister();
  return (
    <>
      {tasks.map((task) => (
        <GanttRow
          key={task.issueKey}
          padClass={padClass}
          weeks={weeks}
          holidays={holidays}
          placement={
            task.start != null && task.end != null ? trackPlacement([task], weeks) : null
          }
          inferred={task.inferred}
          barRef={(node) => registerBar?.(task.issueKey, node)}
          label={
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="flex flex-wrap items-center gap-1.5">
                <IssueKey issueKey={task.issueKey} base={jiraBase} />
                {showStatus ? (
                  <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">
                    {task.status}
                  </span>
                ) : null}
              </span>
              <span className="whitespace-normal break-words text-[13px] leading-snug text-slate-600">
                {task.summary ?? ""}
              </span>
            </span>
          }
        />
      ))}
    </>
  );
}

function PeopleEpicGantt({
  cardId,
  people,
  weeks,
  holidays,
  leaveByUser,
  jiraBase,
  expanded,
  onToggle,
  showStatus,
  showLinks,
  linksByIssueKey,
}: {
  cardId: string;
  people: SchedulePerson[];
  weeks: { start: string; end: string }[];
  holidays: string[];
  leaveByUser: Map<number, ScheduleLeaveBar[]>;
  jiraBase: string | null;
  expanded: Set<string>;
  onToggle: (key: string) => void;
  showStatus?: boolean;
  showLinks: boolean;
  linksByIssueKey: Map<string, ScheduleTaskLink[]>;
}) {
  return (
    <GanttLinksProvider enabled={showLinks} linksByIssueKey={linksByIssueKey} expanded={expanded}>
      <WeekHeader weeks={weeks} label="Person" />
      {people.map((person, pi) => {
        const personKey = `${cardId}:p:${person.userId}`;
        const personOpen = expanded.has(personKey);
        const tasks = personTasks(person);
        return (
          <div key={person.userId} className={pi > 0 ? "border-t border-slate-100" : ""}>
            <GanttRow
              padClass="pl-3 pr-2"
              tall
              weeks={weeks}
              holidays={holidays}
              leaveBars={leaveByUser.get(person.userId)}
              placement={trackPlacement(tasks, weeks)}
              inferred={unionInferred(tasks)}
              label={
                <span className="flex min-w-0 items-center gap-2">
                  <TreeToggle tone="person" expanded={personOpen} onToggle={() => onToggle(personKey)}>
                    {person.name}
                  </TreeToggle>
                  <span className="shrink-0 text-[11px] tabular-nums text-slate-400">{tasks.length}</span>
                </span>
              }
            />
            {personOpen
              ? person.epics.map((epic) => {
                  const epicKey = `${cardId}:e:${person.userId}:${epic.key}`;
                  const epicOpen = expanded.has(epicKey);
                  return (
                    <div key={epic.key}>
                      <GanttRow
                        padClass="pl-6 pr-2"
                        weeks={weeks}
                        holidays={holidays}
                        placement={trackPlacement(epic.tasks, weeks)}
                        inferred={unionInferred(epic.tasks)}
                        labelBg="bg-slate-50"
                        label={
                          <TreeToggle tone="epic" expanded={epicOpen} onToggle={() => onToggle(epicKey)}>
                            {epic.label}
                          </TreeToggle>
                        }
                      />
                      {epicOpen ? (
                        <TaskRows
                          tasks={epic.tasks}
                          weeks={weeks}
                          holidays={holidays}
                          jiraBase={jiraBase}
                          showStatus={showStatus}
                        />
                      ) : null}
                    </div>
                  );
                })
              : null}
          </div>
        );
      })}
    </GanttLinksProvider>
  );
}

/** Epic → person → task rows, keyed off `idPrefix` — shared by the plain
 *  "Epic × people" tree (default indent) and each squad/project group's
 *  nested epic list (indented one level deeper, via the pad-class props, so
 *  Group → Epic → Person → Task each read as a distinct step rather than
 *  Group and Epic sharing the same indent and weight). */
function EpicGroupRows({
  idPrefix,
  epics,
  weeks,
  holidays,
  leaveByUser,
  jiraBase,
  expanded,
  onToggle,
  showStatus,
  epicPadClass = "pl-3 pr-2",
  personPadClass = "pl-6 pr-2",
  taskPadClass = "pl-10 pr-2",
}: {
  idPrefix: string;
  epics: ScheduleEpicPersonGroup[];
  weeks: { start: string; end: string }[];
  holidays: string[];
  leaveByUser: Map<number, ScheduleLeaveBar[]>;
  jiraBase: string | null;
  expanded: Set<string>;
  onToggle: (key: string) => void;
  showStatus?: boolean;
  epicPadClass?: string;
  personPadClass?: string;
  taskPadClass?: string;
}) {
  return (
    <>
      {epics.map((epic, ei) => {
        const epicKey = `${idPrefix}:ex:${epic.key}`;
        const epicOpen = expanded.has(epicKey);
        const tasks = epic.people.flatMap((p) => p.tasks);
        return (
          <div key={epic.key} className={ei > 0 ? "border-t border-slate-100" : ""}>
            <GanttRow
              padClass={epicPadClass}
              tall
              weeks={weeks}
              holidays={holidays}
              placement={trackPlacement(tasks, weeks)}
              inferred={unionInferred(tasks)}
              label={
                <span className="flex min-w-0 items-center gap-2">
                  <TreeToggle tone="person" expanded={epicOpen} onToggle={() => onToggle(epicKey)}>
                    {epic.label}
                  </TreeToggle>
                  <span className="shrink-0 text-[11px] tabular-nums text-slate-400">
                    {epic.people.length} · {tasks.length}
                  </span>
                </span>
              }
            />
            {epicOpen
              ? epic.people.map((person) => {
                  const personKey = `${epicKey}:p:${person.userId}`;
                  const personOpen = expanded.has(personKey);
                  return (
                    <div key={person.userId}>
                      <GanttRow
                        padClass={personPadClass}
                        weeks={weeks}
                        holidays={holidays}
                        leaveBars={leaveByUser.get(person.userId)}
                        placement={trackPlacement(person.tasks, weeks)}
                        inferred={unionInferred(person.tasks)}
                        labelBg="bg-slate-50"
                        label={
                          <span className="flex min-w-0 items-center gap-2">
                            <TreeToggle
                              tone="epic"
                              expanded={personOpen}
                              onToggle={() => onToggle(personKey)}
                            >
                              {person.name}
                            </TreeToggle>
                            <span className="shrink-0 text-[11px] tabular-nums text-slate-400">
                              {person.tasks.length}
                            </span>
                          </span>
                        }
                      />
                      {personOpen ? (
                        <TaskRows
                          tasks={person.tasks}
                          weeks={weeks}
                          holidays={holidays}
                          jiraBase={jiraBase}
                          showStatus={showStatus}
                          padClass={taskPadClass}
                        />
                      ) : null}
                    </div>
                  );
                })
              : null}
          </div>
        );
      })}
    </>
  );
}

function EpicPeopleGantt({
  cardId,
  epics,
  weeks,
  holidays,
  leaveByUser,
  jiraBase,
  expanded,
  onToggle,
  showStatus,
  showLinks,
  linksByIssueKey,
}: {
  cardId: string;
  epics: ScheduleEpicPersonGroup[];
  weeks: { start: string; end: string }[];
  holidays: string[];
  leaveByUser: Map<number, ScheduleLeaveBar[]>;
  jiraBase: string | null;
  expanded: Set<string>;
  onToggle: (key: string) => void;
  showStatus?: boolean;
  showLinks: boolean;
  linksByIssueKey: Map<string, ScheduleTaskLink[]>;
}) {
  return (
    <GanttLinksProvider enabled={showLinks} linksByIssueKey={linksByIssueKey} expanded={expanded}>
      <WeekHeader weeks={weeks} label="Epic" />
      <EpicGroupRows
        idPrefix={cardId}
        epics={epics}
        weeks={weeks}
        holidays={holidays}
        leaveByUser={leaveByUser}
        jiraBase={jiraBase}
        expanded={expanded}
        onToggle={onToggle}
        showStatus={showStatus}
      />
    </GanttLinksProvider>
  );
}

function GroupGantt({
  cardId,
  headerLabel,
  groups,
  weeks,
  holidays,
  leaveByUser,
  jiraBase,
  expanded,
  onToggle,
  showStatus,
  showLinks,
  linksByIssueKey,
}: {
  cardId: string;
  headerLabel: string;
  groups: ScheduleGroup[];
  weeks: { start: string; end: string }[];
  holidays: string[];
  leaveByUser: Map<number, ScheduleLeaveBar[]>;
  jiraBase: string | null;
  expanded: Set<string>;
  onToggle: (key: string) => void;
  showStatus?: boolean;
  showLinks: boolean;
  linksByIssueKey: Map<string, ScheduleTaskLink[]>;
}) {
  return (
    <GanttLinksProvider enabled={showLinks} linksByIssueKey={linksByIssueKey} expanded={expanded}>
      <WeekHeader weeks={weeks} label={headerLabel} />
      {groups.map((group, gi) => {
        const groupKey = `${cardId}:g:${group.key}`;
        const groupOpen = expanded.has(groupKey);
        const tasks = group.epics.flatMap((e) => e.people.flatMap((p) => p.tasks));
        return (
          <div key={group.key} className={gi > 0 ? "border-t border-slate-100" : ""}>
            <GanttRow
              padClass="pl-3 pr-2"
              tall
              weeks={weeks}
              holidays={holidays}
              placement={trackPlacement(tasks, weeks)}
              inferred={unionInferred(tasks)}
              label={
                <span className="flex min-w-0 items-center gap-2">
                  <TreeToggle tone="group" expanded={groupOpen} onToggle={() => onToggle(groupKey)}>
                    {group.label}
                  </TreeToggle>
                  <span className="shrink-0 text-[11px] tabular-nums text-slate-400">
                    {countEpicGroupTasks(group.epics)}
                  </span>
                </span>
              }
            />
            {groupOpen ? (
              <EpicGroupRows
                idPrefix={groupKey}
                epics={group.epics}
                epicPadClass="pl-6 pr-2"
                personPadClass="pl-9 pr-2"
                taskPadClass="pl-12 pr-2"
                weeks={weeks}
                holidays={holidays}
                leaveByUser={leaveByUser}
                jiraBase={jiraBase}
                expanded={expanded}
                onToggle={onToggle}
                showStatus={showStatus}
              />
            ) : null}
          </div>
        );
      })}
    </GanttLinksProvider>
  );
}

function ScheduleGantt({
  axis,
  cardId,
  people,
  squadByUserId,
  weeks,
  holidays,
  leaveByUser,
  jiraBase,
  expanded,
  onToggle,
  showStatus,
  showLinks,
  linksByIssueKey,
}: {
  axis: AxisMode;
  cardId: string;
  people: SchedulePerson[];
  squadByUserId: Map<number, string>;
  weeks: { start: string; end: string }[];
  holidays: string[];
  leaveByUser: Map<number, ScheduleLeaveBar[]>;
  jiraBase: string | null;
  expanded: Set<string>;
  onToggle: (key: string) => void;
  showStatus?: boolean;
  showLinks: boolean;
  linksByIssueKey: Map<string, ScheduleTaskLink[]>;
}) {
  if (axis === "epic_people") {
    return (
      <EpicPeopleGantt
        cardId={cardId}
        epics={pivotPeopleToEpics(people)}
        weeks={weeks}
        holidays={holidays}
        leaveByUser={leaveByUser}
        jiraBase={jiraBase}
        expanded={expanded}
        onToggle={onToggle}
        showStatus={showStatus}
        showLinks={showLinks}
        linksByIssueKey={linksByIssueKey}
      />
    );
  }
  if (axis === "squad" || axis === "project") {
    return (
      <GroupGantt
        cardId={cardId}
        headerLabel={axis === "squad" ? "Squad" : "Project"}
        groups={axis === "squad" ? pivotPeopleToSquads(people, squadByUserId) : pivotPeopleToProjects(people)}
        weeks={weeks}
        holidays={holidays}
        leaveByUser={leaveByUser}
        jiraBase={jiraBase}
        expanded={expanded}
        onToggle={onToggle}
        showStatus={showStatus}
        showLinks={showLinks}
        linksByIssueKey={linksByIssueKey}
      />
    );
  }
  return (
    <PeopleEpicGantt
      cardId={cardId}
      people={people}
      weeks={weeks}
      holidays={holidays}
      leaveByUser={leaveByUser}
      jiraBase={jiraBase}
      expanded={expanded}
      onToggle={onToggle}
      showStatus={showStatus}
      showLinks={showLinks}
      linksByIssueKey={linksByIssueKey}
    />
  );
}

function EmptyLine({ children }: { children: string }) {
  return <p className="px-6 py-8 text-center text-sm text-slate-400">{children}</p>;
}

function StatusBlock({
  title,
  primaryCount,
  primaryLabel = { one: "person", many: "people" },
  taskCount,
  empty,
  children,
}: {
  title: string;
  primaryCount: number;
  primaryLabel?: { one: string; many: string };
  taskCount: number;
  empty: boolean;
  children: ReactNode;
}) {
  const primary = primaryCount === 1 ? primaryLabel.one : primaryLabel.many;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 border-b border-slate-100 bg-slate-50/70 px-6 py-2.5">
        <h3 className="text-sm font-semibold text-slate-800">{title}</h3>
        <p className="text-[11px] tabular-nums text-slate-500">
          {empty
            ? "None"
            : `${primaryCount} ${primary} · ${taskCount} ${taskCount === 1 ? "issue" : "issues"}`}
        </p>
      </div>
      {children}
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[11px] text-slate-500">
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-4 rounded-full" style={{ background: ACTUAL_FILL }} />
        Actual dates
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span
          className="h-2 w-4 rounded-full"
          style={{ background: INFERRED_FILL, boxShadow: "inset 0 0 0 1px #6ee7b7" }}
        />
        Inferred
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-4 rounded-full" style={{ background: LEAVE_FILL.annual }} />
        On leave
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-4 rounded-full" style={{ background: LEAVE_FILL.sick }} />
        Sick leave
      </span>
      <span className="inline-flex items-center gap-1.5">
        <span className="h-2 w-4 rounded-sm" style={{ background: HOLIDAY_FILL }} />
        Holiday
      </span>
    </div>
  );
}

export function WorkloadScheduleCards({ schedule, rangeStart, rangeEnd, loading, squadByUserId }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [mode, setMode] = useState<"status" | "updated">("status");
  const [axis, setAxis] = useState<AxisMode>("people_epic");
  const [excludeTodo, setExcludeTodo] = useState(false);
  const [showAbsence, setShowAbsence] = useState(true);
  // Off by default — incrementally-backfilled data means most issues show no
  // links for a while, and this view was recently density-polished.
  const [showLinks, setShowLinks] = useState(false);
  const onToggle = (key: string) => setExpanded((prev) => toggleKey(prev, key));
  const jiraBase = schedule.jira_browse_base;
  const linksByIssueKey = useMemo(() => buildLinksIndex(schedule.links ?? []), [schedule.links]);
  const updatedAll = updatedActivityPeople(schedule, rangeStart, rangeEnd);
  const updatedPeople = excludeTodo ? excludeWorkflow(updatedAll, "backlog") : updatedAll;
  const updatedCountAll = countPeopleTasks(updatedAll);
  const holidays = showAbsence ? (schedule.holidays ?? []) : [];
  const leaveByUser = useMemo(
    () => new Map((showAbsence ? (schedule.leave ?? []) : []).map((row) => [row.userId, row.bars])),
    [schedule.leave, showAbsence]
  );
  const primaryLabel =
    axis === "epic_people"
      ? { one: "epic", many: "epics" }
      : axis === "squad"
        ? { one: "squad", many: "squads" }
        : axis === "project"
          ? { one: "project", many: "projects" }
          : { one: "person", many: "people" };
  const statusMeta = (people: SchedulePerson[]) => {
    if (axis === "epic_people") {
      const epics = pivotPeopleToEpics(people);
      return { primaryCount: epics.length, taskCount: countEpicGroupTasks(epics) };
    }
    if (axis === "squad" || axis === "project") {
      const groups = axis === "squad" ? pivotPeopleToSquads(people, squadByUserId) : pivotPeopleToProjects(people);
      return { primaryCount: groups.length, taskCount: countGroupTasks(groups) };
    }
    return { primaryCount: people.length, taskCount: countPeopleTasks(people) };
  };

  const filterBtn = (pressed: boolean, onClick: () => void, label: string) => (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pressed}
      className={`rounded-full border px-3 py-1 text-xs font-medium ${
        pressed
          ? "border-indigo-500 bg-indigo-50 text-indigo-700"
          : "border-slate-200 text-slate-600 hover:bg-slate-50"
      }`}
    >
      {label}
    </button>
  );

  const pill = (id: "status" | "updated", label: string) => (
    <button
      type="button"
      onClick={() => setMode(id)}
      aria-pressed={mode === id}
      className={`rounded-full px-3 py-1 text-sm ${
        mode === id
          ? "bg-indigo-600 text-white font-medium"
          : "text-slate-600 hover:bg-white"
      }`}
    >
      {label}
    </button>
  );

  const axisPill = (id: AxisMode, label: string) => (
    <button
      type="button"
      onClick={() => {
        setAxis(id);
        setExpanded(new Set());
      }}
      aria-pressed={axis === id}
      className={`rounded-full px-3 py-1 text-xs font-medium ${
        axis === id
          ? "bg-slate-900 text-white"
          : "text-slate-600 hover:bg-white"
      }`}
    >
      {label}
    </button>
  );

  return (
    <section className="overflow-hidden rounded-xl bg-white shadow-sm">
      <header className="flex flex-wrap items-start justify-between gap-3 px-4 py-5 sm:px-6">
        <div>
          <h2 className="font-semibold text-slate-900">
            {axis === "people_epic"
              ? "People × epic"
              : axis === "epic_people"
                ? "Epic × people"
                : axis === "squad"
                  ? "Squad × epic × person"
                  : "Project × epic × person"}
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            {axis === "people_epic"
              ? "Expand a person for epics, then a ticket. Bars follow the same week columns as the range above."
              : axis === "epic_people"
                ? "Expand an epic for people, then a ticket. Bars follow the same week columns as the range above."
                : axis === "squad"
                  ? "Expand a squad for epics, then a person, then a ticket. Bars follow the same week columns as the range above."
                  : "Expand a project for epics, then a person, then a ticket. Bars follow the same week columns as the range above."}
          </p>
        </div>
        <div className="flex min-w-0 max-w-full flex-col items-start gap-2 sm:items-end">
          <div className="inline-flex max-w-full overflow-x-auto rounded-full border border-slate-200 bg-slate-50 p-0.5">
            {axisPill("people_epic", "People × epic")}
            {axisPill("epic_people", "Epic × people")}
            {axisPill("squad", "Squad")}
            {axisPill("project", "Project")}
          </div>
          <div className="inline-flex max-w-full overflow-x-auto rounded-full border border-slate-200 bg-slate-50 p-0.5">
            {pill("status", "By status")}
            {pill("updated", `Updated · ${updatedCountAll}`)}
          </div>
          <Legend />
        </div>
      </header>

      <div className={loading ? "opacity-50" : ""}>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 px-4 py-3 sm:px-6">
          {mode === "updated" ? (
            <p className="mr-auto text-xs text-slate-500">
              Jira updated date in {rangeStart} → {rangeEnd}
              {excludeTodo ? ", excluding To do" : ""}. Tickets created before this range are not
              loaded on Workload.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {mode === "updated"
              ? filterBtn(excludeTodo, () => setExcludeTodo((v) => !v), "Exclude to do")
              : null}
            {filterBtn(showAbsence, () => setShowAbsence((v) => !v), "On leave / sick / holiday")}
            <span className="inline-flex items-center gap-1.5 pl-1 text-xs font-medium text-slate-600">
              <Toggle checked={showLinks} onChange={setShowLinks} title="Show relation lines" />
              Relation lines
            </span>
          </div>
        </div>
        {showLinks ? (
          <div className="flex justify-end px-6 pb-2">
            <GanttLinksLegend />
          </div>
        ) : null}
        {mode === "updated" ? (
          <div>
            {updatedPeople.length === 0 ? (
              <EmptyLine>No issues updated in this period.</EmptyLine>
            ) : (
              <ScheduleGantt
                axis={axis}
                cardId="updated"
                people={updatedPeople}
                squadByUserId={squadByUserId}
                weeks={schedule.weeks}
                holidays={holidays}
                leaveByUser={leaveByUser}
                jiraBase={jiraBase}
                expanded={expanded}
                onToggle={onToggle}
                showStatus
                showLinks={showLinks}
                linksByIssueKey={linksByIssueKey}
              />
            )}
          </div>
        ) : (
          <div className="divide-y divide-slate-200 border-t border-slate-100">
            {([
              ["In progress", "ip", schedule.in_progress, "No in-progress work in this lock."],
              ["Done", "done", schedule.done, "No completed work in this lock."],
              ["To do", "todo", schedule.todo, "No to-do work in this lock."],
            ] as const).map(([title, cardId, people, emptyMsg]) => {
              const meta = statusMeta(people);
              return (
                <StatusBlock
                  key={cardId}
                  title={title}
                  primaryCount={meta.primaryCount}
                  primaryLabel={primaryLabel}
                  taskCount={meta.taskCount}
                  empty={people.length === 0}
                >
                  {people.length === 0 ? (
                    <EmptyLine>{emptyMsg}</EmptyLine>
                  ) : (
                    <ScheduleGantt
                      axis={axis}
                      cardId={cardId}
                      people={people}
                      squadByUserId={squadByUserId}
                      weeks={schedule.weeks}
                      holidays={holidays}
                      leaveByUser={leaveByUser}
                      jiraBase={jiraBase}
                      expanded={expanded}
                      onToggle={onToggle}
                      showLinks={showLinks}
                      linksByIssueKey={linksByIssueKey}
                    />
                  )}
                </StatusBlock>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
