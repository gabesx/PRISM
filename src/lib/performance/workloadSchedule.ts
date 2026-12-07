import type { WorkloadLock } from "./workload";
import { groupLeaveRanges, parseLeaveReason, type LeaveReason } from "./leaveRanges";
import type { ScheduleLink } from "./issueLinks";

export const NO_EPIC_KEY = "__no_epic__";
export const NO_EPIC_LABEL = "No epic";

const lockLabel = (raw: string | null | undefined): string => (raw ?? "").trim() || "Unassigned";

export type ScheduleWorkflow = "done" | "in_progress" | "backlog";

export type LeanScheduleIssue = {
  assigneeId: number;
  issueKey: string;
  summary: string | null;
  statusName: string;
  projectKey: string | null;
  parentKey: string | null;
  parentSummary: string | null;
  parentType: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  createdDate: string | null;
  resolutionDate: string | null;
  updatedDate: string | null;
  workflow: ScheduleWorkflow;
  points: number;
};

export type ScheduleTask = {
  issueKey: string;
  summary: string | null;
  status: string;
  workflow: ScheduleWorkflow;
  points: number;
  start: string | null;
  end: string | null;
  inferred: boolean;
  resolvedDate: string | null;
  updatedDate: string | null;
  projectKey: string | null;
};

export type ScheduleEpic = { key: string; label: string; tasks: ScheduleTask[] };
export type SchedulePerson = { userId: number; name: string; epics: ScheduleEpic[] };
export type ScheduleLeaveBar = { kind: LeaveReason; start: string; end: string };
export type SchedulePersonLeave = { userId: number; bars: ScheduleLeaveBar[] };
export type SchedulePayload = {
  weeks: { start: string; end: string }[];
  holidays: string[];
  leave: SchedulePersonLeave[];
  links: ScheduleLink[];
  jira_browse_base: string | null;
  in_progress: SchedulePerson[];
  done: SchedulePerson[];
  todo: SchedulePerson[];
};

// One task's link to another, from the perspective of `key`'s counterpart —
// "outward" means the task at `key` points at `key`'s owner via `label`
// (e.g. the owning task "blocks" `key`); "inward" is the reverse. Built
// client-side from the flat `links` array via `buildLinksIndex`, independent
// of the person/epic/squad/project tree shape.
export type ScheduleTaskLink = { key: string; type: string; label: string; direction: "outward" | "inward" };

/** Indexes the flat links array by issueKey, both directions, for O(1) lookup
 * while rendering the Gantt tree regardless of its current pivot/axis. */
export function buildLinksIndex(links: ScheduleLink[]): Map<string, ScheduleTaskLink[]> {
  const index = new Map<string, ScheduleTaskLink[]>();
  const push = (key: string, entry: ScheduleTaskLink) => {
    const list = index.get(key);
    if (list) list.push(entry);
    else index.set(key, [entry]);
  };
  for (const link of links) {
    push(link.from, { key: link.to, type: link.type, label: link.fromLabel, direction: "outward" });
    push(link.to, { key: link.from, type: link.type, label: link.toLabel, direction: "inward" });
  }
  return index;
}

const toUtc = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00Z`);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

function mondayOf(dateStr: string): string {
  const d = toUtc(dateStr);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return ymd(d);
}

function fridayOf(mondayStr: string): string {
  const d = toUtc(mondayStr);
  d.setUTCDate(d.getUTCDate() + 4);
  return ymd(d);
}

function weekdayOffset(dateStr: string): number {
  return (toUtc(dateStr).getUTCDay() + 6) % 7;
}

function parseYmd(raw: string | null): string | null {
  if (raw == null || raw.trim() === "") return null;
  const part = raw.slice(0, 10);
  const d = toUtc(part);
  if (Number.isNaN(d.getTime())) return null;
  return part;
}

export function ymdPart(raw: string | null): string | null {
  if (raw == null || raw.trim() === "") return null;
  return raw.slice(0, 10);
}

type IssueSpanInput = {
  workflow: ScheduleWorkflow;
  actualStart: string | null;
  actualEnd: string | null;
  createdDate: string | null;
  resolutionDate: string | null;
  updatedDate: string | null;
  rangeEnd: string;
};

export function issueSpan(input: IssueSpanInput): { start: string; end: string; inferred: boolean } | null {
  const actualStart = parseYmd(input.actualStart);
  const actualEnd = parseYmd(input.actualEnd);
  if (actualStart && actualEnd && actualEnd >= actualStart) {
    return { start: actualStart, end: actualEnd, inferred: false };
  }

  const created = parseYmd(input.createdDate);

  if (input.workflow === "done") {
    const end = parseYmd(input.resolutionDate) ?? parseYmd(input.updatedDate);
    if (!created || !end) return null;
    return { start: created, end, inferred: true };
  }

  if (input.workflow === "in_progress" || input.workflow === "backlog") {
    if (!created) return null;
    const end = parseYmd(input.rangeEnd) ?? input.rangeEnd;
    return { start: created, end, inferred: true };
  }

  return null;
}

export function spansOverlap(
  start: string,
  end: string,
  rangeStart: string,
  rangeEnd: string
): boolean {
  return start <= rangeEnd && end >= rangeStart;
}

export function clipSpan(
  start: string,
  end: string,
  rangeStart: string,
  rangeEnd: string
): { start: string; end: string } {
  return {
    start: start > rangeStart ? start : rangeStart,
    end: end < rangeEnd ? end : rangeEnd,
  };
}

export function enumerateScheduleWeeks(
  rangeStart: string,
  rangeEnd: string
): { start: string; end: string }[] {
  const out: { start: string; end: string }[] = [];
  let monday = mondayOf(rangeStart);
  while (monday <= rangeEnd) {
    out.push({ start: monday, end: fridayOf(monday) });
    const next = toUtc(monday);
    next.setUTCDate(next.getUTCDate() + 7);
    monday = ymd(next);
  }
  return out;
}

/** Public holidays that land on a Mon–Fri column of the week track. */
export function weekdayHolidaysOnTrack(
  holidays: readonly string[],
  weeks: { start: string; end: string }[]
): string[] {
  if (weeks.length === 0) return [];
  const start = weeks[0].start;
  const end = weeks[weeks.length - 1].end;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of holidays) {
    const d = raw.slice(0, 10);
    if (d < start || d > end) continue;
    if (weekdayOffset(d) > 4) continue;
    if (seen.has(d)) continue;
    seen.add(d);
    out.push(d);
  }
  out.sort();
  return out;
}

export function leaveBarsForGantt(
  days: { jiraUserId: number; onDate: string; reason: string }[],
  rangeStart: string,
  rangeEnd: string
): SchedulePersonLeave[] {
  const rows = days.map((d, i) => ({
    id: i,
    jiraUserId: d.jiraUserId,
    onDate: d.onDate.slice(0, 10),
    name: "",
    reason: parseLeaveReason(d.reason) ?? "annual",
    otherNote: "",
  }));
  const byUser = new Map<number, ScheduleLeaveBar[]>();
  for (const range of groupLeaveRanges(rows)) {
    if (!spansOverlap(range.startDate, range.endDate, rangeStart, rangeEnd)) continue;
    const clipped = clipSpan(range.startDate, range.endDate, rangeStart, rangeEnd);
    const bars = byUser.get(range.jiraUserId) ?? [];
    bars.push({ kind: range.reason, start: clipped.start, end: clipped.end });
    byUser.set(range.jiraUserId, bars);
  }
  return [...byUser.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([userId, bars]) => ({
      userId,
      bars: bars.sort((a, b) => a.start.localeCompare(b.start) || a.kind.localeCompare(b.kind)),
    }));
}

function weekIndexForDate(dateStr: string, weeks: { start: string; end: string }[]): number {
  const monday = mondayOf(dateStr);
  for (let i = 0; i < weeks.length; i++) {
    if (monday === weeks[i].start) return i;
  }
  return monday < weeks[0].start ? 0 : weeks.length - 1;
}

function clampWeekdayOffset(dateStr: string, forEnd: boolean): number {
  const offset = weekdayOffset(dateStr);
  if (offset <= 4) return offset;
  return forEnd ? 4 : 0;
}

function dayPosition(dateStr: string, weeks: { start: string; end: string }[], forEnd: boolean): number {
  const weekCount = weeks.length;
  const columnWidth = 100 / weekCount;
  const weekIdx = weekIndexForDate(dateStr, weeks);
  const dayOffset = clampWeekdayOffset(dateStr, forEnd);
  return (weekIdx * columnWidth) + ((forEnd ? dayOffset + 1 : dayOffset) / 5) * columnWidth;
}

function dayEndPosition(dateStr: string, weeks: { start: string; end: string }[]): number {
  return dayPosition(dateStr, weeks, true);
}

export function barPlacement(
  clipStart: string,
  clipEnd: string,
  weeks: { start: string; end: string }[]
): { leftPct: number; widthPct: number } | null {
  if (weeks.length === 0 || clipStart > clipEnd) return null;

  const leftPct = dayPosition(clipStart, weeks, false);
  const rightPct = dayEndPosition(clipEnd, weeks);
  const widthPct = rightPct - leftPct;

  return { leftPct, widthPct };
}

export function epicBucket(
  parentKey: string | null,
  parentSummary: string | null,
  parentType: string | null
): { key: string; label: string } {
  const key = (parentKey ?? "").trim();
  if ((parentType ?? "").trim().toLowerCase() !== "epic" || !key) {
    return { key: NO_EPIC_KEY, label: NO_EPIC_LABEL };
  }
  return { key, label: (parentSummary ?? "").trim() || key };
}

type ThroughputIssue = {
  assigneeId: number | null;
  issueKey: string;
  summary: string | null;
  statusName: string;
  projectKey: string | null;
  parentKey: string | null;
  parentSummary: string | null;
  parentType: string | null;
  actualStart: string | null;
  actualEnd: string | null;
  createdDate: string | null;
  resolutionDate: string | null;
  updatedDate: string | null;
  excluded?: boolean;
};

export function toLeanScheduleIssue(
  issue: ThroughputIssue,
  workflow: ScheduleWorkflow,
  points: number
): LeanScheduleIssue | null {
  if (issue.assigneeId == null) return null;
  return {
    assigneeId: issue.assigneeId,
    issueKey: issue.issueKey,
    summary: issue.summary,
    statusName: issue.statusName,
    projectKey: issue.projectKey,
    parentKey: issue.parentKey,
    parentSummary: issue.parentSummary,
    parentType: issue.parentType,
    actualStart: issue.actualStart,
    actualEnd: issue.actualEnd,
    createdDate: issue.createdDate,
    resolutionDate: issue.resolutionDate,
    updatedDate: issue.updatedDate,
    workflow,
    points,
  };
}

function matchesLock(
  issue: LeanScheduleIssue,
  squadByUserId: Map<number, string | null>,
  lock: WorkloadLock
): boolean {
  const squadOk = lock.squad === null || lock.squad.includes(lockLabel(squadByUserId.get(issue.assigneeId)));
  const projectOk = lock.project === null || lock.project.includes(lockLabel(issue.projectKey));
  return squadOk && projectOk;
}

function toScheduleTask(issue: LeanScheduleIssue, span: { start: string; end: string; inferred: boolean } | null): ScheduleTask {
  const updatedDate = ymdPart(issue.updatedDate);
  if (span == null) {
    return {
      issueKey: issue.issueKey,
      summary: issue.summary,
      status: issue.statusName,
      workflow: issue.workflow,
      points: issue.points,
      start: null,
      end: null,
      inferred: false,
      resolvedDate: null,
      updatedDate,
      projectKey: issue.projectKey,
    };
  }
  return {
    issueKey: issue.issueKey,
    summary: issue.summary,
    status: issue.statusName,
    workflow: issue.workflow,
    points: issue.points,
    start: span.start,
    end: span.end,
    inferred: span.inferred,
    resolvedDate: ymdPart(issue.resolutionDate) ?? updatedDate,
    updatedDate,
    projectKey: issue.projectKey,
  };
}

type EpicAcc = { key: string; label: string; tasks: ScheduleTask[] };

function sortEpics(epics: ScheduleEpic[]): ScheduleEpic[] {
  return epics.sort((a, b) => {
    if (a.key === NO_EPIC_KEY && b.key !== NO_EPIC_KEY) return 1;
    if (b.key === NO_EPIC_KEY && a.key !== NO_EPIC_KEY) return -1;
    return a.label.localeCompare(b.label);
  });
}

function peopleFrom(
  byUser: Map<number, Map<string, EpicAcc>>,
  namesByUserId: Map<number, string>,
  sortTasks: (a: ScheduleTask, b: ScheduleTask) => number
): SchedulePerson[] {
  const people: SchedulePerson[] = [];
  for (const [userId, epicsByKey] of byUser) {
    const epics = sortEpics(
      [...epicsByKey.values()].map((e) => ({
        key: e.key,
        label: e.label,
        tasks: e.tasks.slice().sort(sortTasks),
      }))
    );
    people.push({
      userId,
      name: namesByUserId.get(userId) ?? `User ${userId}`,
      epics,
    });
  }
  people.sort((a, b) => a.name.localeCompare(b.name));
  return people;
}

function pushTask(
  byUser: Map<number, Map<string, EpicAcc>>,
  issue: LeanScheduleIssue,
  task: ScheduleTask
) {
  let epics = byUser.get(issue.assigneeId);
  if (!epics) {
    epics = new Map();
    byUser.set(issue.assigneeId, epics);
  }
  const bucket = epicBucket(issue.parentKey, issue.parentSummary, issue.parentType);
  let epic = epics.get(bucket.key);
  if (!epic) {
    epic = { key: bucket.key, label: bucket.label, tasks: [] };
    epics.set(bucket.key, epic);
  }
  epic.tasks.push(task);
}

export function buildSchedule(args: {
  issues: LeanScheduleIssue[];
  namesByUserId: Map<number, string>;
  squadByUserId: Map<number, string | null>;
  lock: WorkloadLock;
  rangeStart: string;
  rangeEnd: string;
  jiraBrowseBase: string | null;
}): SchedulePayload {
  const inProgress = new Map<number, Map<string, EpicAcc>>();
  const done = new Map<number, Map<string, EpicAcc>>();
  const todo = new Map<number, Map<string, EpicAcc>>();

  for (const issue of args.issues) {
    if (!matchesLock(issue, args.squadByUserId, args.lock)) continue;

    const span = issueSpan({
      workflow: issue.workflow,
      actualStart: issue.actualStart,
      actualEnd: issue.actualEnd,
      createdDate: issue.createdDate,
      resolutionDate: issue.resolutionDate,
      updatedDate: issue.updatedDate,
      rangeEnd: args.rangeEnd,
    });
    if (span == null || !spansOverlap(span.start, span.end, args.rangeStart, args.rangeEnd)) continue;

    const task = toScheduleTask(issue, span);
    if (issue.workflow === "done") pushTask(done, issue, task);
    else if (issue.workflow === "backlog") pushTask(todo, issue, task);
    else pushTask(inProgress, issue, task);
  }

  const byStartThenKey = (a: ScheduleTask, b: ScheduleTask) =>
    (a.start ?? "").localeCompare(b.start ?? "") || a.issueKey.localeCompare(b.issueKey);

  return {
    weeks: enumerateScheduleWeeks(args.rangeStart, args.rangeEnd),
    holidays: [],
    leave: [],
    links: [],
    jira_browse_base: args.jiraBrowseBase,
    in_progress: peopleFrom(inProgress, args.namesByUserId, byStartThenKey),
    done: peopleFrom(done, args.namesByUserId, byStartThenKey),
    todo: peopleFrom(todo, args.namesByUserId, byStartThenKey),
  };
}

function filterPeopleUpdated(
  people: SchedulePerson[],
  rangeStart: string,
  rangeEnd: string
): SchedulePerson[] {
  const out: SchedulePerson[] = [];
  for (const person of people) {
    const epics: ScheduleEpic[] = [];
    for (const epic of person.epics) {
      const tasks = epic.tasks.filter((t) => {
        const u = t.updatedDate;
        return u != null && u >= rangeStart && u <= rangeEnd;
      });
      if (tasks.length > 0) epics.push({ ...epic, tasks });
    }
    if (epics.length > 0) out.push({ ...person, epics });
  }
  return out;
}

/** Keep only tasks whose Jira updated date falls in `[rangeStart, rangeEnd]`. */
export function filterScheduleUpdatedInRange(
  schedule: SchedulePayload,
  rangeStart: string,
  rangeEnd: string
): SchedulePayload {
  return {
    ...schedule,
    in_progress: filterPeopleUpdated(schedule.in_progress, rangeStart, rangeEnd),
    done: filterPeopleUpdated(schedule.done, rangeStart, rangeEnd),
    todo: filterPeopleUpdated(schedule.todo, rangeStart, rangeEnd),
  };
}

export function countScheduleTasks(schedule: SchedulePayload): number {
  const n = (people: SchedulePerson[]) =>
    people.reduce((s, p) => s + p.epics.reduce((e, epic) => e + epic.tasks.length, 0), 0);
  return n(schedule.in_progress) + n(schedule.done) + n(schedule.todo);
}

function mergePeople(groups: SchedulePerson[][]): SchedulePerson[] {
  const byUser = new Map<number, { name: string; epics: Map<string, ScheduleEpic> }>();
  for (const group of groups) {
    for (const person of group) {
      let rec = byUser.get(person.userId);
      if (!rec) {
        rec = { name: person.name, epics: new Map() };
        byUser.set(person.userId, rec);
      }
      for (const epic of person.epics) {
        let acc = rec.epics.get(epic.key);
        if (!acc) {
          acc = { key: epic.key, label: epic.label, tasks: [] };
          rec.epics.set(epic.key, acc);
        }
        const seen = new Set(acc.tasks.map((t) => t.issueKey));
        for (const task of epic.tasks) {
          if (seen.has(task.issueKey)) continue;
          seen.add(task.issueKey);
          acc.tasks.push(task);
        }
      }
    }
  }
  const byStartThenKey = (a: ScheduleTask, b: ScheduleTask) =>
    (a.start ?? "").localeCompare(b.start ?? "") || a.issueKey.localeCompare(b.issueKey);
  const people: SchedulePerson[] = [];
  for (const [userId, rec] of byUser) {
    people.push({
      userId,
      name: rec.name,
      epics: sortEpics(
        [...rec.epics.values()].map((e) => ({
          key: e.key,
          label: e.label,
          tasks: e.tasks.slice().sort(byStartThenKey),
        }))
      ),
    });
  }
  people.sort((a, b) => a.name.localeCompare(b.name));
  return people;
}

/** One people × epic tree: all statuses, only tasks updated in the range. */
export function updatedActivityPeople(
  schedule: SchedulePayload,
  rangeStart: string,
  rangeEnd: string
): SchedulePerson[] {
  const merged = mergePeople([schedule.in_progress, schedule.done, schedule.todo]);
  return filterPeopleUpdated(merged, rangeStart, rangeEnd);
}

export function excludeWorkflow(people: SchedulePerson[], workflow: ScheduleWorkflow): SchedulePerson[] {
  const out: SchedulePerson[] = [];
  for (const person of people) {
    const epics: ScheduleEpic[] = [];
    for (const epic of person.epics) {
      const tasks = epic.tasks.filter((t) => t.workflow !== workflow);
      if (tasks.length > 0) epics.push({ ...epic, tasks });
    }
    if (epics.length > 0) out.push({ ...person, epics });
  }
  return out;
}

export function countPeopleTasks(people: SchedulePerson[]): number {
  return people.reduce((s, p) => s + p.epics.reduce((e, epic) => e + epic.tasks.length, 0), 0);
}

export type ScheduleEpicPersonGroup = {
  key: string;
  label: string;
  people: { userId: number; name: string; tasks: ScheduleTask[] }[];
};

/** Flip person → epic → task into epic → person → task for the Gantt tree. */
export function pivotPeopleToEpics(people: SchedulePerson[]): ScheduleEpicPersonGroup[] {
  const byEpic = new Map<
    string,
    {
      label: string;
      people: Map<number, { name: string; tasks: ScheduleTask[]; seen: Set<string> }>;
    }
  >();
  for (const person of people) {
    for (const epic of person.epics) {
      let acc = byEpic.get(epic.key);
      if (!acc) {
        acc = { label: epic.label, people: new Map() };
        byEpic.set(epic.key, acc);
      }
      let personAcc = acc.people.get(person.userId);
      if (!personAcc) {
        personAcc = { name: person.name, tasks: [], seen: new Set() };
        acc.people.set(person.userId, personAcc);
      }
      for (const task of epic.tasks) {
        if (personAcc.seen.has(task.issueKey)) continue;
        personAcc.seen.add(task.issueKey);
        personAcc.tasks.push(task);
      }
    }
  }
  const byStartThenKey = (a: ScheduleTask, b: ScheduleTask) =>
    (a.start ?? "").localeCompare(b.start ?? "") || a.issueKey.localeCompare(b.issueKey);
  const epics: ScheduleEpicPersonGroup[] = [];
  for (const [key, acc] of byEpic) {
    const peopleRows = [...acc.people.entries()]
      .map(([userId, p]) => ({
        userId,
        name: p.name,
        tasks: p.tasks.slice().sort(byStartThenKey),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    epics.push({ key, label: acc.label, people: peopleRows });
  }
  return sortEpicGroups(epics);
}

function sortEpicGroups(epics: ScheduleEpicPersonGroup[]): ScheduleEpicPersonGroup[] {
  return epics.sort((a, b) => {
    if (a.key === NO_EPIC_KEY && b.key !== NO_EPIC_KEY) return 1;
    if (b.key === NO_EPIC_KEY && a.key !== NO_EPIC_KEY) return -1;
    return a.label.localeCompare(b.label);
  });
}

export function countEpicGroupTasks(epics: ScheduleEpicPersonGroup[]): number {
  return epics.reduce((s, e) => s + e.people.reduce((p, person) => p + person.tasks.length, 0), 0);
}

// ---------- Squad / Project grouping (Group → Epic → Person → Task) ----------

export const NO_SQUAD_KEY = "__no_squad__";
export const NO_SQUAD_LABEL = "No squad";
export const NO_PROJECT_KEY = "__no_project__";
export const NO_PROJECT_LABEL = "No project";

export type ScheduleGroup = { key: string; label: string; epics: ScheduleEpicPersonGroup[] };

function sortGroups(groups: ScheduleGroup[], noneKey: string): ScheduleGroup[] {
  return groups.sort((a, b) => {
    if (a.key === noneKey && b.key !== noneKey) return 1;
    if (b.key === noneKey && a.key !== noneKey) return -1;
    return a.label.localeCompare(b.label);
  });
}

/** Squad → epic → person → task — squad is a person-level attribute, so this
 *  just partitions people by squad before reusing the epic pivot per squad. */
export function pivotPeopleToSquads(
  people: SchedulePerson[],
  squadByUserId: Map<number, string>
): ScheduleGroup[] {
  const bySquad = new Map<string, { label: string; people: SchedulePerson[] }>();
  for (const person of people) {
    const raw = (squadByUserId.get(person.userId) ?? "").trim();
    const key = raw || NO_SQUAD_KEY;
    let acc = bySquad.get(key);
    if (!acc) {
      acc = { label: raw || NO_SQUAD_LABEL, people: [] };
      bySquad.set(key, acc);
    }
    acc.people.push(person);
  }
  const groups: ScheduleGroup[] = [...bySquad.entries()].map(([key, acc]) => ({
    key,
    label: acc.label,
    epics: pivotPeopleToEpics(acc.people),
  }));
  return sortGroups(groups, NO_SQUAD_KEY);
}

/** Project → epic → person → task — project is a per-task attribute (an
 *  epic's own children can span projects), so this pivots to epic → person →
 *  task first, then splits each person's tasks by their own project key. An
 *  epic can therefore appear under more than one project. */
export function pivotPeopleToProjects(people: SchedulePerson[]): ScheduleGroup[] {
  const byProject = new Map<
    string,
    { label: string; epics: Map<string, { label: string; people: Map<number, { name: string; tasks: ScheduleTask[] }> }> }
  >();

  for (const epic of pivotPeopleToEpics(people)) {
    for (const person of epic.people) {
      const tasksByProject = new Map<string, ScheduleTask[]>();
      for (const task of person.tasks) {
        const raw = (task.projectKey ?? "").trim();
        const key = raw || NO_PROJECT_KEY;
        const list = tasksByProject.get(key) ?? [];
        list.push(task);
        tasksByProject.set(key, list);
      }
      for (const [projectKey, tasks] of tasksByProject) {
        let projectAcc = byProject.get(projectKey);
        if (!projectAcc) {
          projectAcc = { label: projectKey === NO_PROJECT_KEY ? NO_PROJECT_LABEL : projectKey, epics: new Map() };
          byProject.set(projectKey, projectAcc);
        }
        let epicAcc = projectAcc.epics.get(epic.key);
        if (!epicAcc) {
          epicAcc = { label: epic.label, people: new Map() };
          projectAcc.epics.set(epic.key, epicAcc);
        }
        epicAcc.people.set(person.userId, { name: person.name, tasks });
      }
    }
  }

  const groups: ScheduleGroup[] = [];
  for (const [projectKey, projectAcc] of byProject) {
    const epics: ScheduleEpicPersonGroup[] = [];
    for (const [epicKey, epicAcc] of projectAcc.epics) {
      const peopleRows = [...epicAcc.people.entries()]
        .map(([userId, p]) => ({ userId, name: p.name, tasks: p.tasks }))
        .sort((a, b) => a.name.localeCompare(b.name));
      epics.push({ key: epicKey, label: epicAcc.label, people: peopleRows });
    }
    groups.push({ key: projectKey, label: projectAcc.label, epics: sortEpicGroups(epics) });
  }
  return sortGroups(groups, NO_PROJECT_KEY);
}

export function countGroupTasks(groups: ScheduleGroup[]): number {
  return groups.reduce((s, g) => s + countEpicGroupTasks(g.epics), 0);
}
