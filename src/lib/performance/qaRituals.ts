import type { PerfConfig } from "./config";
import { countInclusiveYmd, formatDuration } from "./dates";
import type { EpicDateFields } from "./issues";
import { classifyStatus, effectiveSP, isExcludedStatus, isQaUser, type NormIssue } from "./issueHelpers";
import { epicBucket, NO_EPIC_KEY, spansOverlap, ymdPart } from "./workloadSchedule";

// Single-select squad/project lock — QA Rituals' own filter, independent of
// Workload's (multi-select) WorkloadLock even though the shape once matched.
export type QaRitualsLock = { squad: string | null; project: string | null };

export type RitualBarId = "prep" | "scenario" | "testing" | "review";
export type RitualDetailId =
  | "prep"
  | "scenario"
  | "exec_positive"
  | "exec_negative"
  | "exec_exploratory"
  | "exec_other"
  | "review";

export type RitualTitleId = Exclude<RitualDetailId, "exec_other">;

export type RitualMatches = Record<RitualTitleId, string>;

export const DEFAULT_QA_RITUAL_MATCHES: RitualMatches = {
  prep: "Test data preparation",
  scenario: "Test Scenario creation",
  exec_positive: "[Test Execution][Positive Scenario]",
  exec_negative: "[Test Execution][Negative Scenario]",
  exec_exploratory: "[Test Execution][Exploratory Scenario]",
  review: "[Review] Result Test Doc QA",
};

export const MATCH_SETTING_KEYS: Record<RitualTitleId, string> = {
  prep: "performance.qa_ritual.match.prep",
  scenario: "performance.qa_ritual.match.scenario",
  exec_positive: "performance.qa_ritual.match.exec_positive",
  exec_negative: "performance.qa_ritual.match.exec_negative",
  exec_exploratory: "performance.qa_ritual.match.exec_exploratory",
  review: "performance.qa_ritual.match.review",
};

const TITLE_ORDER: RitualTitleId[] = [
  "prep",
  "scenario",
  "exec_positive",
  "exec_negative",
  "exec_exploratory",
  "review",
];

const DETAIL_ORDER: RitualDetailId[] = [
  "prep",
  "scenario",
  "exec_positive",
  "exec_negative",
  "exec_exploratory",
  "exec_other",
  "review",
];

const BAR_ORDER: RitualBarId[] = ["prep", "scenario", "testing", "review"];

// These ticket types are the shape of /api/qa/rituals as the browser receives it. The server-side builder also computes
// the fields in TicketServerFields; they are used only to build stage totals and are never read by the page, so
// toWireEpics() drops them from the response (about a quarter of the bytes). `done` stays: isDoneRitualEpic reads it.
export type RitualTicket = {
  issueKey: string;
  summary: string;
  status: string;
  done: boolean;
  assigneeName: string | null;
  detail: RitualDetailId;
  in_progress_seconds: number | null;
};

/** Per-ticket fields the builder computes but the response omits. */
export type TicketServerFields = {
  calendar_seconds: number;
  calendar_label: string;
  in_progress_label: string | null;
};

export type RitualTicketFull = RitualTicket & TicketServerFields;

export type QualityTicket = Omit<RitualTicket, "detail"> & { kind: "bug" | "defect" };

export type MixSliceId = "ritual" | "unmatched_te" | "defect" | "development" | "other";
export type MixTicketKind = "unmatched_te" | "development" | "other";

export type MixCell = {
  id: MixSliceId;
  ticket_count: number;
  story_point_sum: number | null;
};

export type MixTicket = Omit<RitualTicket, "detail"> & { mix: MixTicketKind };

export type QualityTicketFull = QualityTicket & TicketServerFields;
export type MixTicketFull = MixTicket & TicketServerFields;

export const MIX_ORDER: MixSliceId[] = [
  "ritual",
  "unmatched_te",
  "defect",
  "development",
  "other",
];

export const MIX_LABELS: Record<MixSliceId, string> = {
  ritual: "QA ritual",
  unmatched_te: "Unmatched TE",
  defect: "Defects & bugs",
  development: "Development",
  other: "Other",
};

export function isEpicIssueType(typeName: string | null | undefined): boolean {
  return (typeName ?? "").trim().toLowerCase() === "epic";
}

export function mixAssigneeBucket(
  assigneeId: number | null,
  divisionOf: Map<number, string>,
  roleByUserId: Map<number, string | null>,
  cfg: PerfConfig
): MixTicketKind {
  if (assigneeId == null) return "other";
  const division = divisionOf.get(assigneeId) ?? null;
  const role = roleByUserId.get(assigneeId) ?? null;
  return isQaUser(division, role, cfg) ? "unmatched_te" : "development";
}

function sliceSp(
  rows: { storyPoint: number | null; estimatedStoryPoint: number | null }[]
): number | null {
  let sum: number | null = null;
  for (const row of rows) {
    if (row.storyPoint == null && row.estimatedStoryPoint == null) continue;
    sum = (sum ?? 0) + effectiveSP(row);
  }
  return sum;
}

export function mixCellsFromParts(parts: {
  ritual: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  unmatched_te: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  defect: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  development: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
  other: { storyPoint: number | null; estimatedStoryPoint: number | null }[];
}): MixCell[] {
  return MIX_ORDER.map((id) => ({
    id,
    ticket_count: parts[id].length,
    story_point_sum: sliceSp(parts[id]),
  }));
}

export type StageCell = {
  bar: RitualBarId;
  pipeline_seconds: number | null;
  pipeline_label: string | null;
  in_progress_sum_seconds: number | null;
  in_progress_sum_label: string | null;
};

export type RitualEpic = {
  id: string;
  key: string;
  label: string;
  projectKey: string;
  actual_start_date: string | null;
  due_date: string | null;
  end_date: string | null;
  stages: StageCell[];
  bug_count: number;
  defect_count: number;
  ritual: RitualTicket[];
  quality: QualityTicket[];
  mix: MixCell[];
  other: MixTicket[];
};

/** What buildQaRituals returns: the response shape plus the server-only ticket fields. */
export type RitualEpicFull = Omit<RitualEpic, "ritual" | "quality" | "other"> & {
  ritual: RitualTicketFull[];
  quality: QualityTicketFull[];
  other: MixTicketFull[];
};

function wireTicket<T extends TicketServerFields>(ticket: T): Omit<T, keyof TicketServerFields> {
  const { calendar_seconds, calendar_label, in_progress_label, ...rest } = ticket;
  void calendar_seconds;
  void calendar_label;
  void in_progress_label;
  return rest;
}

/** The epics as the API returns them: every ticket without its server-only fields. Everything else is passed through unchanged. */
export function toWireEpics(epics: RitualEpicFull[]): RitualEpic[] {
  return epics.map((epic) => ({
    ...epic,
    ritual: epic.ritual.map(wireTicket),
    quality: epic.quality.map(wireTicket),
    other: epic.other.map(wireTicket),
  }));
}

export type BuildQaRitualsArgs = {
  issues: NormIssue[];
  epicDateFields?: Map<string, EpicDateFields>;
  cfg: PerfConfig;
  matches: RitualMatches;
  rangeStart: string;
  rangeEnd: string;
  lock: QaRitualsLock;
  squadByUserId: Map<number, string | null>;
  visibleIdSet: Set<number> | null;
  divisionOf: Map<number, string>;
  roleByUserId: Map<number, string | null>;
};

export const HIDDEN_PROJECTS_SETTING_KEY = "performance.qa_ritual.hidden_projects";

export function hiddenRitualProjectsFromSettings(raw: Record<string, unknown>): string[] {
  const v = raw[HIDDEN_PROJECTS_SETTING_KEY];
  if (!Array.isArray(v)) return [];
  return v.map((item) => String(item).trim().toUpperCase()).filter(Boolean);
}

export function visibleProjectTabs(projects: string[], hidden: string[]): string[] {
  const hide = new Set(hidden.map((p) => p.trim().toUpperCase()).filter(Boolean));
  return projects.filter((p) => !hide.has(p.trim().toUpperCase()));
}

export function ritualMatchesFromSettings(raw: Record<string, unknown>): RitualMatches {
  const out = { ...DEFAULT_QA_RITUAL_MATCHES };
  for (const id of TITLE_ORDER) {
    if (!Object.prototype.hasOwnProperty.call(raw, MATCH_SETTING_KEYS[id])) continue;
    const v = raw[MATCH_SETTING_KEYS[id]];
    out[id] = typeof v === "string" ? v.trim() : "";
  }
  return out;
}

const EXTRA_TITLE_NEEDLES: Partial<Record<RitualTitleId, string[]>> = {
  prep: ["test data prep", "preparation test data"],
  scenario: ["test document creation", "create test doc"],
  review: ["sign off", "test doc qa", "result test doc qa"],
};

function prepDataMatch(hay: string): boolean {
  if (hay.includes("test data prep") || hay.includes("test data preparation")) return true;
  if (hay.includes("preparation test data")) return true;
  return hay.includes("test data") && /\b(prep|preparation)\b/.test(hay);
}

function scenarioTestDocMatch(hay: string): boolean {
  if (!hay.includes("test doc")) return false;
  return !hay.includes("review") && !hay.includes("test doc qa");
}

function reviewTestDocMatch(hay: string): boolean {
  if (hay.includes("test doc qa") || hay.includes("result test doc qa")) return true;
  return hay.includes("review") && hay.includes("test doc");
}

function testingTitleMatch(hay: string): boolean {
  if (hay.includes("pre-live testing") || hay.includes("pre live testing")) return true;
  return /(?:^|\s|\[)uat(?:\s|\]|$|-)/.test(hay);
}

export function matchRitualDetail(
  summary: string | null,
  matches: RitualMatches
): RitualDetailId | null {
  const hay = (summary ?? "").toLowerCase();
  if (!hay) return null;
  for (const id of TITLE_ORDER) {
    const needle = matches[id].trim().toLowerCase();
    if (needle && hay.includes(needle)) return id;
    for (const extra of EXTRA_TITLE_NEEDLES[id] ?? []) {
      if (hay.includes(extra)) return id;
    }
    if (id === "prep" && prepDataMatch(hay)) return id;
    if (id === "scenario" && scenarioTestDocMatch(hay)) return id;
    if (id === "review" && reviewTestDocMatch(hay)) return id;
  }
  return null;
}

export function isTestExecutionType(typeName: string | null | undefined): boolean {
  return (typeName ?? "").trim().toLowerCase() === "test execution";
}

export function ritualDetailForIssue(
  summary: string | null,
  typeName: string | null | undefined,
  matches: RitualMatches
): RitualDetailId | null {
  const detail = matchRitualDetail(summary, matches);
  if (detail) return detail;
  const hay = (summary ?? "").toLowerCase();
  if (testingTitleMatch(hay)) return "exec_other";
  if (isTestExecutionType(typeName)) return "exec_other";
  return null;
}

export function stageFillRatio(pipelineSeconds: number | null, maxOnEpic: number): number {
  if (pipelineSeconds == null || pipelineSeconds <= 0 || maxOnEpic <= 0) return 0;
  return pipelineSeconds / maxOnEpic;
}

/** Share of an epic's in-progress total, 0–100. */
export function stageSharePercent(seconds: number | null, totalSeconds: number): number {
  if (seconds == null || seconds <= 0 || totalSeconds <= 0) return 0;
  return Math.round((seconds / totalSeconds) * 100);
}

/** Share of tickets in a slice, 0–100 (work-mix and volume rings). */
export function ticketSharePercent(count: number, totalCount: number): number {
  if (count <= 0 || totalCount <= 0) return 0;
  return Math.round((count / totalCount) * 100);
}

export const RITUAL_EPICS_PAGE_SIZE = 10;

export function paginateEpics<T>(items: T[], page: number, pageSize = RITUAL_EPICS_PAGE_SIZE): T[] {
  const start = Math.max(0, (page - 1) * pageSize);
  return items.slice(start, start + pageSize);
}

/** Issue keys whose changelog we should overlay for the visible epic cards. */
/**
 * The QA Rituals visibility rule for one issue: an issue assigned to someone
 * outside the actor's scope is hidden; an unassigned one is visible. Bugs and
 * defects (`quality` set) are the exception: on this page they are shown whoever
 * the assignee is, so the team can see the issue (the assignee's name is still
 * withheld when that person is out of scope, see `assigneeNameInScope`).
 * Shared by the board and the in-progress endpoint so the two can never disagree.
 */
export function issueVisibleInScope(
  assigneeId: number | null | undefined,
  visibleIdSet: ReadonlySet<number> | null,
  quality: "bug" | "defect" | null = null
): boolean {
  return quality !== null || !visibleIdSet || assigneeId == null || visibleIdSet.has(assigneeId);
}

/** The assignee's name, or null when that person is outside the actor's scope (their issue may still be shown). */
export function assigneeNameInScope(
  assigneeId: number | null | undefined,
  assigneeName: string | null,
  visibleIdSet: ReadonlySet<number> | null
): string | null {
  return !visibleIdSet || assigneeId == null || visibleIdSet.has(assigneeId) ? assigneeName : null;
}

export function ritualOverlayKeys(epics: Pick<RitualEpic, "ritual" | "quality" | "other">[]): string[] {
  return epics.flatMap((epic) => [...epic.ritual, ...epic.quality, ...epic.other].map((t) => t.issueKey));
}

/**
 * Project tab when the URL omitted `project`. Explicit `all` wins; otherwise
 * last used if still visible, else the first visible key.
 */
export function pickDefaultRitualProject(args: {
  tabProjects: string[];
  urlProject: string | null;
  lastProject: string | null;
}): string {
  const tabs = args.tabProjects.map((p) => p.trim().toUpperCase()).filter(Boolean);
  const url = (args.urlProject ?? "").trim();
  if (url.toLowerCase() === "all") return "all";
  const urlKey = url.toUpperCase();
  if (urlKey && tabs.includes(urlKey)) return urlKey;
  const last = (args.lastProject ?? "").trim();
  if (last.toLowerCase() === "all") return "all";
  const lastKey = last.toUpperCase();
  if (lastKey && tabs.includes(lastKey)) return lastKey;
  return tabs[0] ?? "all";
}

export function isDoneRitualEpic(epic: Pick<RitualEpic, "ritual" | "quality">): boolean {
  const tickets = [...epic.ritual, ...epic.quality];
  return tickets.length > 0 && tickets.every((t) => t.done);
}

export function filterRitualEpics(epics: RitualEpic[], doneOnly: boolean): RitualEpic[] {
  return doneOnly ? epics.filter(isDoneRitualEpic) : epics;
}

export type RitualFlavorLabel = "Positive" | "Negative" | "Exploratory" | "Other";

export type RitualOpenGroup =
  | { kind: "flat"; heading: string; tickets: RitualTicket[] }
  | { kind: "testing"; heading: "Testing"; flavors: { label: RitualFlavorLabel; tickets: RitualTicket[] }[] };

const TESTING_FLAVORS: { detail: RitualDetailId; label: RitualFlavorLabel }[] = [
  { detail: "exec_positive", label: "Positive" },
  { detail: "exec_negative", label: "Negative" },
  { detail: "exec_exploratory", label: "Exploratory" },
  { detail: "exec_other", label: "Other" },
];

export function ritualTicketsForBar(tickets: RitualTicket[], bar: RitualBarId): RitualTicket[] {
  return tickets.filter((t) => detailBar(t.detail) === bar);
}

export function rollUpRitualStages(epics: RitualEpic[]): StageCell[] {
  return BAR_ORDER.map((bar) => {
    const tickets = epics.flatMap((epic) => ritualTicketsForBar(epic.ritual, bar));
    const ip = sumInProgress(tickets);
    return {
      bar,
      pipeline_seconds: null,
      pipeline_label: null,
      in_progress_sum_seconds: ip.seconds,
      in_progress_sum_label: ip.label,
    };
  });
}

export function rollUpRitualMix(epics: RitualEpic[]): MixCell[] {
  return MIX_ORDER.map((id) => {
    let ticket_count = 0;
    let story_point_sum: number | null = null;
    for (const epic of epics) {
      const cell = epic.mix.find((c) => c.id === id);
      ticket_count += cell?.ticket_count ?? 0;
      if (cell?.story_point_sum != null) {
        story_point_sum = (story_point_sum ?? 0) + cell.story_point_sum;
      }
    }
    return { id, ticket_count, story_point_sum };
  });
}

export function ritualProjectKeys(epics: RitualEpic[]): string[] {
  return [...new Set(epics.map((e) => e.projectKey))].sort((a, b) => a.localeCompare(b));
}

/** Jira project keys from the loaded issue set (FIN, OPS, OD, …), not only ritual epics. */
export function issueProjectKeys(issues: { projectKey: string | null }[]): string[] {
  const keys = new Set<string>();
  for (const issue of issues) {
    const key = (issue.projectKey ?? "").trim();
    if (key) keys.add(key);
  }
  return [...keys].sort((a, b) => a.localeCompare(b));
}

export function ritualOpenGroups(tickets: RitualTicket[]): RitualOpenGroup[] {
  const of = (detail: RitualDetailId) => tickets.filter((t) => t.detail === detail);
  const groups: RitualOpenGroup[] = [];
  const prep = of("prep");
  if (prep.length) groups.push({ kind: "flat", heading: "Test data preparation", tickets: prep });
  const scenario = of("scenario");
  if (scenario.length) groups.push({ kind: "flat", heading: "Test scenario creation", tickets: scenario });
  const flavors = TESTING_FLAVORS.flatMap(({ detail, label }) => {
    const rows = of(detail);
    return rows.length ? [{ label, tickets: rows }] : [];
  });
  if (flavors.length) groups.push({ kind: "testing", heading: "Testing", flavors });
  const review = of("review");
  if (review.length) groups.push({ kind: "flat", heading: "Review · test doc QA", tickets: review });
  return groups;
}

export function detailBar(detail: RitualDetailId): RitualBarId {
  if (
    detail === "exec_positive" ||
    detail === "exec_negative" ||
    detail === "exec_exploratory" ||
    detail === "exec_other"
  ) {
    return "testing";
  }
  return detail;
}

export function qualityKind(
  typeName: string | null,
  cfg: Pick<PerfConfig, "bugIssueTypeNames" | "defectIssueTypeNames">
): "bug" | "defect" | null {
  const t = (typeName ?? "").trim().toLowerCase();
  if (!t) return null;
  if (cfg.bugIssueTypeNames.some((n) => n.trim().toLowerCase() === t)) return "bug";
  if (cfg.defectIssueTypeNames.some((n) => n.trim().toLowerCase() === t)) return "defect";
  return null;
}

const UNASSIGNED = "Unassigned";
export const squadLabel = (raw: string | null | undefined) => (raw ?? "").trim() || UNASSIGNED;

function parseYmd(raw: string | null): string | null {
  return ymdPart(raw);
}

function ticketSpan(
  createdDate: string | null,
  resolutionDate: string | null,
  rangeEnd: string
): { start: string; end: string } | null {
  const start = parseYmd(createdDate);
  if (!start) return null;
  const resolved = parseYmd(resolutionDate);
  let end = resolved ?? rangeEnd;
  if (end < start) end = start;
  return { start, end };
}

function clip(start: string, end: string, rangeStart: string, rangeEnd: string): { start: string; end: string } {
  return {
    start: start > rangeStart ? start : rangeStart,
    end: end < rangeEnd ? end : rangeEnd,
  };
}

function inclusiveSeconds(start: string, end: string): number {
  return countInclusiveYmd(start, end) * 86400;
}

function durationPair(seconds: number | null): { seconds: number | null; label: string | null } {
  if (seconds == null || seconds <= 0) return { seconds: null, label: null };
  return { seconds, label: formatDuration(seconds) };
}

export function applyInProgressOverlay<
  // in_progress_label is optional: the response omits it (the page only displays the seconds), so rows from the API do not carry it.
  T extends { issueKey: string; in_progress_seconds: number | null; in_progress_label?: string | null },
>(rows: T[], overlay: Record<string, number | null>): T[] {
  return rows.map((row) => {
    if (!Object.prototype.hasOwnProperty.call(overlay, row.issueKey)) return row;
    const pair = durationPair(overlay[row.issueKey] ?? null);
    return { ...row, in_progress_seconds: pair.seconds, in_progress_label: pair.label };
  });
}

export function sumInProgress(rows: { in_progress_seconds: number | null }[]): {
  seconds: number | null;
  label: string | null;
} {
  let sum: number | null = null;
  for (const row of rows) {
    if (row.in_progress_seconds != null) sum = (sum ?? 0) + row.in_progress_seconds;
  }
  return durationPair(sum);
}

type Classified = {
  issue: NormIssue;
  clipStart: string;
  clipEnd: string;
  calendar_seconds: number;
  calendar_label: string;
  in_progress_seconds: number | null;
  in_progress_label: string | null;
  quality: "bug" | "defect" | null;
  detail: RitualDetailId | null;
  mixKind: MixTicketKind | null;
};

function ticketTimes(c: Classified) {
  return {
    calendar_seconds: c.calendar_seconds,
    calendar_label: c.calendar_label,
    in_progress_seconds: c.in_progress_seconds,
    in_progress_label: c.in_progress_label,
  };
}

function emptyStage(bar: RitualBarId): StageCell {
  return {
    bar,
    pipeline_seconds: null,
    pipeline_label: null,
    in_progress_sum_seconds: null,
    in_progress_sum_label: null,
  };
}

function epicYmd(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  return raw.slice(0, 10);
}

export function ritualParentEpicKeys(issues: NormIssue[]): string[] {
  const keys = new Set<string>();
  for (const issue of issues) {
    if ((issue.parentType ?? "").trim().toLowerCase() !== "epic") continue;
    const key = (issue.parentKey ?? "").trim();
    if (key) keys.add(key);
  }
  return [...keys];
}

function epicDatesFromChildren(rows: Classified[]): Pick<
  RitualEpic,
  "actual_start_date" | "due_date" | "end_date"
> {
  let start: string | null = null;
  let end: string | null = null;
  for (const row of rows) {
    const created = ymdPart(row.issue.createdDate);
    if (created && (!start || created < start)) start = created;
    const resolved = ymdPart(row.issue.resolutionDate);
    if (resolved && (!end || resolved > end)) end = resolved;
    if (row.clipEnd && (!end || row.clipEnd > end)) end = row.clipEnd;
  }
  return { actual_start_date: start, due_date: null, end_date: end };
}

export function epicDatesForEpic(
  epicIssue: NormIssue | undefined,
  extra: EpicDateFields | undefined,
  children: Classified[]
): Pick<RitualEpic, "actual_start_date" | "due_date" | "end_date"> {
  const fromChildren = epicDatesFromChildren(children);
  const actual_start_date =
    epicYmd(epicIssue?.actualStart) ??
    epicYmd(extra?.actualStart) ??
    epicYmd(extra?.createdDate) ??
    fromChildren.actual_start_date;
  const due_date = epicYmd(epicIssue?.dueDate) ?? epicYmd(extra?.dueDate);
  const end_date =
    epicYmd(epicIssue?.actualEnd) ??
    epicYmd(extra?.actualEnd) ??
    epicYmd(epicIssue?.resolutionDate) ??
    epicYmd(extra?.resolutionDate) ??
    fromChildren.end_date;
  return { actual_start_date, due_date, end_date };
}

export function epicDatesFromIssue(issue: NormIssue | undefined): Pick<
  RitualEpic,
  "actual_start_date" | "due_date" | "end_date"
> {
  if (!issue) {
    return { actual_start_date: null, due_date: null, end_date: null };
  }
  return {
    actual_start_date: epicYmd(issue.actualStart),
    due_date: epicYmd(issue.dueDate),
    end_date: epicYmd(issue.actualEnd) ?? epicYmd(issue.resolutionDate),
  };
}

export function buildQaRituals(args: BuildQaRitualsArgs): RitualEpicFull[] {
  const {
    issues,
    epicDateFields,
    cfg,
    matches,
    rangeStart,
    rangeEnd,
    lock,
    squadByUserId,
    visibleIdSet,
    divisionOf,
    roleByUserId,
  } = args;
  const classified: Classified[] = [];
  const epicByKey = new Map<string, NormIssue>();
  for (const issue of issues) {
    if (isEpicIssueType(issue.typeName)) epicByKey.set(issue.issueKey, issue);
  }

  for (const issue of issues) {
    if (issue.excluded || isExcludedStatus(issue.statusName, cfg)) continue;

    const quality = qualityKind(issue.typeName, cfg);
    if (!issueVisibleInScope(issue.assigneeId, visibleIdSet, quality)) continue;

    if (lock.project && (issue.projectKey ?? "").trim() !== lock.project) continue;

    if (lock.squad) {
      if (issue.assigneeId == null) continue;
      if (squadLabel(squadByUserId.get(issue.assigneeId)) !== lock.squad) continue;
    }

    const span = ticketSpan(issue.createdDate, issue.resolutionDate, rangeEnd);
    if (!span) continue;
    if (!spansOverlap(span.start, span.end, rangeStart, rangeEnd)) continue;

    const clipped = clip(span.start, span.end, rangeStart, rangeEnd);
    const calendar = durationPair(inclusiveSeconds(clipped.start, clipped.end));
    if (calendar.seconds == null || calendar.label == null) continue;

    if (isEpicIssueType(issue.typeName)) continue;

    const ip = durationPair(issue.inProgressSeconds);
    const detail = quality ? null : ritualDetailForIssue(issue.summary, issue.typeName, matches);
    const mixKind =
      quality || detail
        ? null
        : mixAssigneeBucket(issue.assigneeId, divisionOf, roleByUserId, cfg);

    classified.push({
      issue,
      clipStart: clipped.start,
      clipEnd: clipped.end,
      calendar_seconds: calendar.seconds,
      calendar_label: calendar.label,
      in_progress_seconds: ip.seconds,
      in_progress_label: ip.label,
      quality,
      detail,
      mixKind,
    });
  }

  type Acc = {
    key: string;
    label: string;
    projectKey: string;
    ritual: Classified[];
    quality: Classified[];
    other: Classified[];
  };
  const byEpic = new Map<string, Acc>();

  for (const row of classified) {
    const bucket = epicBucket(row.issue.parentKey, row.issue.parentSummary, row.issue.parentType);
    const projectKey = (row.issue.projectKey ?? "").trim() || UNASSIGNED;
    const accKey = `${projectKey}:${bucket.key}`;
    let acc = byEpic.get(accKey);
    if (!acc) {
      acc = { key: bucket.key, label: bucket.label, projectKey, ritual: [], quality: [], other: [] };
      byEpic.set(accKey, acc);
    }
    if (row.quality) acc.quality.push(row);
    else if (row.detail) acc.ritual.push(row);
    else acc.other.push(row);
  }

  const detailRank = new Map(DETAIL_ORDER.map((id, i) => [id, i]));
  const mixRank = new Map(MIX_ORDER.map((id, i) => [id, i]));

  const epics: RitualEpicFull[] = [...byEpic.values()].map((acc) => {
    const ritual = acc.ritual
      .slice()
      .sort((a, b) => {
        const rank = (detailRank.get(a.detail!) ?? 99) - (detailRank.get(b.detail!) ?? 99);
        if (rank !== 0) return rank;
        return a.issue.issueKey.localeCompare(b.issue.issueKey);
      })
      .map(
        (c): RitualTicketFull => ({
          issueKey: c.issue.issueKey,
          summary: (c.issue.summary ?? "").trim(),
          status: c.issue.statusName,
          assigneeName: c.issue.assigneeName,
          detail: c.detail!,
          done: classifyStatus(c.issue, cfg) === "done",
          ...ticketTimes(c),
        })
      );

    const quality = acc.quality
      .slice()
      .sort((a, b) => {
        if (a.quality !== b.quality) return a.quality === "defect" ? -1 : 1;
        return a.issue.issueKey.localeCompare(b.issue.issueKey);
      })
      .map(
        (c): QualityTicketFull => ({
          issueKey: c.issue.issueKey,
          summary: (c.issue.summary ?? "").trim(),
          status: c.issue.statusName,
          assigneeName: assigneeNameInScope(c.issue.assigneeId, c.issue.assigneeName, visibleIdSet),
          kind: c.quality!,
          done: classifyStatus(c.issue, cfg) === "done",
          ...ticketTimes(c),
        })
      );

    const other = acc.other
      .slice()
      .sort((a, b) => {
        const rank = (mixRank.get(a.mixKind!) ?? 99) - (mixRank.get(b.mixKind!) ?? 99);
        if (rank !== 0) return rank;
        return a.issue.issueKey.localeCompare(b.issue.issueKey);
      })
      .map(
        (c): MixTicketFull => ({
          issueKey: c.issue.issueKey,
          summary: (c.issue.summary ?? "").trim(),
          status: c.issue.statusName,
          assigneeName: c.issue.assigneeName,
          mix: c.mixKind!,
          done: classifyStatus(c.issue, cfg) === "done",
          ...ticketTimes(c),
        })
      );

    const mix = mixCellsFromParts({
      ritual: acc.ritual.map((c) => c.issue),
      unmatched_te: acc.other.filter((c) => c.mixKind === "unmatched_te").map((c) => c.issue),
      defect: acc.quality.map((c) => c.issue),
      development: acc.other.filter((c) => c.mixKind === "development").map((c) => c.issue),
      other: acc.other.filter((c) => c.mixKind === "other").map((c) => c.issue),
    });

    const stages = BAR_ORDER.map((bar) => {
      const inBar = acc.ritual.filter((c) => detailBar(c.detail!) === bar);
      if (inBar.length === 0) return emptyStage(bar);

      let minStart = inBar[0].clipStart;
      let maxEnd = inBar[0].clipEnd;
      let ipSum: number | null = null;
      for (const c of inBar) {
        if (c.clipStart < minStart) minStart = c.clipStart;
        if (c.clipEnd > maxEnd) maxEnd = c.clipEnd;
        if (c.in_progress_seconds != null) ipSum = (ipSum ?? 0) + c.in_progress_seconds;
      }
      const pipeline = durationPair(inclusiveSeconds(minStart, maxEnd));
      const ip = durationPair(ipSum);
      return {
        bar,
        pipeline_seconds: pipeline.seconds,
        pipeline_label: pipeline.label,
        in_progress_sum_seconds: ip.seconds,
        in_progress_sum_label: ip.label,
      };
    });

    const childRows = [...acc.ritual, ...acc.quality, ...acc.other];
    return {
      id: `${acc.projectKey}:${acc.key}`,
      key: acc.key,
      label: acc.label,
      projectKey: acc.projectKey,
      ...epicDatesForEpic(
        acc.key !== NO_EPIC_KEY ? epicByKey.get(acc.key) : undefined,
        acc.key !== NO_EPIC_KEY ? epicDateFields?.get(acc.key) : undefined,
        childRows
      ),
      stages,
      bug_count: quality.filter((q) => q.kind === "bug").length,
      defect_count: quality.filter((q) => q.kind === "defect").length,
      ritual,
      quality,
      mix,
      other,
    };
  });

  const pipelineSum = (e: RitualEpic) =>
    e.stages.reduce((sum, s) => sum + (s.pipeline_seconds ?? 0), 0);

  epics.sort((a, b) => {
    if (a.key === NO_EPIC_KEY && b.key !== NO_EPIC_KEY) return 1;
    if (b.key === NO_EPIC_KEY && a.key !== NO_EPIC_KEY) return -1;
    const diff = pipelineSum(b) - pipelineSum(a);
    if (diff !== 0) return diff;
    return a.label.localeCompare(b.label);
  });

  return epics;
}
