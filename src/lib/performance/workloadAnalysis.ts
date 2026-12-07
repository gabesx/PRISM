import { APP_TIMEZONE, isValidDateStr, localDateStr } from "./dates";
import { isWeekendYmd } from "./leaveAvailability";
import { DEFAULT_OFFICE_WINDOW, hoursFlag, localMinuteOfDay, segmentHours, WORKING_PRESETS, weekdaySegments, type HoursFlag, type Segment, type Window, type WorkingMode } from "./workingHours";

// Workload Analysis ("Analisa Beban Kerja") — the per-position job-description
// form, template only for now. No data source yet: rows are blank and every
// total is 0 until the Google Calendar / Jira breakdown is wired in.

export type AnalysisSection = {
  id: string;
  /** Gray bar title. */
  title: string;
  /** The number in the bar's right cell (occurrences per month / period, as on the sheet). */
  frequency: number;
  /** Blank numbered rows. */
  rows: number;
  subtotalLabel: string;
};

export const ANALYSIS_SECTIONS: AnalysisSection[] = [
  { id: "daily", title: "DAILY BASIC", frequency: 22, rows: 6, subtotalLabel: "DAILY - SUB TOTAL HOURS PER MONTH" },
  { id: "weekly", title: "WEEKLY BASIC", frequency: 4, rows: 13, subtotalLabel: "WEEKLY - SUB TOTAL HOURS PER MONTH" },
  { id: "monthly", title: "MONTHLY BASIC", frequency: 1, rows: 12, subtotalLabel: "MONTHLY - SUB TOTAL HOURS PER MONTH" },
  { id: "quarter", title: "QUARTER BASIC", frequency: 4, rows: 3, subtotalLabel: "QUARTERLY - SUB TOTAL HOURS PER MONTH" },
  { id: "semester", title: "SEMESTER BASIC", frequency: 2, rows: 3, subtotalLabel: "SEMESTERLY - SUB TOTAL HOURS PER MONTH" },
  { id: "year", title: "YEAR BASIC", frequency: 1, rows: 4, subtotalLabel: "YEARLY - SUB TOTAL HOURS PER MONTH" },
  { id: "project", title: "PROJECT BASIC", frequency: 1, rows: 13, subtotalLabel: "PROJECT - SUB TOTAL HOURS PER MONTH" },
];

/** 22 working days × 8 hours, as printed on the sheet. */
export const WORK_HOURS_PER_MONTH = 176;

export const SIGNATURE_COLUMNS = ["Dibuat oleh.", "Diverifikasi oleh.", "Disetujui oleh."] as const;

// ---- PROJECT BASIC rows: epics/parents of one person's assigned issues ----

export const NO_PARENT_KEY = "No epic / parent";

import { isInProgressUnknown, type InProgressQuality } from "./inProgressQuality";

export type ProjectIssue = {
  key: string;
  summary: string;
  type: string | null;
  status: string;
  storyPoints: number;
  /** Hours the issue spent In Progress (Jira / our db); 0 when none is recorded. */
  inProgressHours?: number;
  /** How far inProgressHours can be trusted; `incomplete` with 0 hours means "unknown", not zero. Absent when no stored history was consulted. */
  inProgressQuality?: InProgressQuality;
  /** The issue's current status is an In Progress status (the app's own rule, PRD 6.5). A snapshot of today, not of the period. */
  inProgressNow?: boolean;
  /** When the issue first moved INTO In Progress (ISO instant). Absent when unknown or it never did. */
  inProgressFrom?: string;
  /** True when that moment falls on a Saturday or Sunday in the application's time zone. */
  inProgressFromWeekend?: boolean;
  /** When it last moved OUT of In Progress (ISO instant). Absent when it never did, or it is In Progress right now. */
  inProgressTo?: string;
  inProgressToWeekend?: boolean;
  /** Local minute of the day (0-1439, application time zone) of the move into In Progress; for the before/after-hours flag. */
  inProgressFromMinute?: number;
  /** Same for the move out of In Progress. */
  inProgressToMinute?: number;
  /**
   * The issue's In Progress time split into weekday segments [startMin, endMin] (minutes since local midnight, weekends dropped),
   * so the page can count any working window instantly. Absent when there is nothing to count.
   */
  inProgressWeekdaySegments?: Segment[];
  /**
   * Every stretch the issue spent In Progress as [start, end] epoch milliseconds (an open stretch ends at the moment the page was loaded).
   * Lets the page clip to a reporting period and merge overlapping issues (de-duplicated duration). Absent when there is nothing to count.
   */
  inProgressSpans?: Array<[number, number]>;
  /** YYYY-MM-DD the issue was created (the form's scope is by creation date). */
  createdDate?: string;
  /** YYYY-MM-DD of Jira's resolution date when it has one. Most Done issues have none, so it is only a check, never the sign of completion. */
  resolvedDate?: string;
  /** The status is a done status by the app's own rule (PRD 6.5). This, not the resolution date, tells completed from open work. */
  done?: boolean;
  /** Only on a squad's form: whose issue this is. */
  assignee?: string;
  /** Only on a squad's form: the assignee's person id (the trend analysis groups by it; names can repeat). */
  assigneeId?: number;
};

export type ProjectRow = {
  /** Group key — the parent summary (epic name), or NO_PARENT_KEY. Rows with the same summary merge. */
  key: string;
  summary: string;
  issueCount: number;
  /** Sum of the person's effective story points on this epic. */
  storyPoints: number;
  /** Sum of the issues' In Progress hours (0 when none is recorded). */
  inProgressHours?: number;
  /** How many of the issues have no In Progress figure because their status history is not completely stored (unknown, not zero). */
  inProgressUnknown?: number;
  /** Distinct issues in an In Progress status today / that entered In Progress in the year (see inProgressCount.ts). Set on a squad's or tribe's form. */
  inProgressNowCount?: number;
  inProgressHadCount?: number;
  /** The person's issues under this epic, biggest first — what the row is made of. */
  issues: ProjectIssue[];
};

/** How the page counts In Progress time: the mode, whether lunch is taken out, and the window of a custom mode. */
export type ProgressView = { mode: WorkingMode; skipLunch: boolean; custom?: Window | null; skipDays?: ReadonlySet<string> };
export const ELAPSED_VIEW: ProgressView = { mode: "elapsed", skipLunch: false };

/** The window being counted: a preset's, the custom one (null when it is not valid), or none while counting elapsed time. */
export function windowOf(view: ProgressView): Window | null {
  if (view.mode === "elapsed") return null;
  if (view.mode === "custom") return view.custom ?? null;
  return WORKING_PRESETS[view.mode];
}

/** Office hours used for the before/after-hours flag: the window being counted, else the default 08:00-17:00 (also when a custom window is invalid). */
export const officeWindowOf = (view: ProgressView): Window => windowOf(view) ?? DEFAULT_OFFICE_WINDOW;

/** The flag for one move: weekends are flagged on their own (Weekend), so only a weekday move can be before/after hours. */
export function moveHoursFlag(minute: number | undefined, weekend: boolean | undefined, view: ProgressView): HoursFlag | null {
  if (minute === undefined || weekend) return null;
  return hoursFlag(minute, officeWindowOf(view));
}

/** One issue's In Progress hours under `view`; null = unknown (history not stored), never a zero. */
export function issueProgressHours(i: ProjectIssue, view: ProgressView = ELAPSED_VIEW): number | null {
  if (isInProgressUnknown(i.inProgressQuality, i.inProgressHours)) return null;
  if (view.mode === "elapsed") return i.inProgressHours ?? 0;
  const window = windowOf(view);
  if (!window) return null; // a custom window that is not valid yet has no figure
  return segmentHours(i.inProgressWeekdaySegments ?? [], window, view.skipLunch, view.skipDays);
}

/** An epic row's In Progress hours under `view`: the server's elapsed sum, or the issues' working hours added up (unknown counts as 0 here, as it does in the elapsed sum). */
export function rowProgressHours(row: ProjectRow, view: ProgressView = ELAPSED_VIEW): number {
  if (view.mode === "elapsed") return row.inProgressHours ?? 0;
  return round2(row.issues.reduce((n, i) => n + (issueProgressHours(i, view) ?? 0), 0));
}

type IssueForRows = {
  issueKey: string;
  summary: string | null;
  statusName: string;
  typeName: string | null;
  assigneeId: number | null;
  excluded?: boolean;
  parentKey: string | null;
  parentSummary: string | null;
  storyPoint: number | null;
  estimatedStoryPoint: number | null;
  inProgressSeconds?: number | null;
  inProgressQuality?: InProgressQuality;
  /** Set by the caller from the app's status rule (`classifyStatus`); the status name alone cannot say it. */
  isInProgressNow?: boolean;
  inProgressEnteredAt?: string | null;
  inProgressLeftAt?: string | null;
  inProgressIntervals?: ReadonlyArray<readonly [number, number]>;
  /** YYYY-MM-DD; only used for the overview's date checks. */
  createdDate?: string | null;
  resolutionDate?: string | null;
  /** Set by the caller from the app's done-status rule; the status name alone cannot say it. */
  isDone?: boolean;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Saturday or Sunday on the calendar of the application's time zone (the same day the page prints for that instant). */
const isWeekendInstant = (iso: string): boolean => isWeekendYmd(localDateStr(new Date(iso)));

/** PROJECT BASIC rows in alphabetical order: case-insensitive, with numbers in numeric order ("Phase 2" before "Phase 10"). */
export const byProjectName = (a: { key: string }, b: { key: string }): number =>
  a.key.localeCompare(b.key, undefined, { sensitivity: "base", numeric: true }) || a.key.localeCompare(b.key);

/**
 * One row per parent summary among `personId`'s assigned issues, in alphabetical order.
 * Issues with no parent collapse into a single "no epic" row so the person's
 * whole load is accounted for. Story points follow the app's effective-SP rule
 * (the larger of actual and estimated).
 */
export function projectRowsForPerson(issues: IssueForRows[], personId: number): ProjectRow[] {
  const byKey = new Map<string, ProjectRow>();
  for (const issue of issues) {
    if (issue.assigneeId !== personId || issue.excluded) continue;
    const name = issue.parentSummary?.trim() || issue.parentKey?.trim() || NO_PARENT_KEY;
    const points = Math.max(issue.storyPoint ?? 0, issue.estimatedStoryPoint ?? 0);
    const detail: ProjectIssue = {
      key: issue.issueKey,
      summary: issue.summary?.trim() ?? "",
      type: issue.typeName,
      status: issue.statusName,
      storyPoints: round2(points),
      inProgressHours: round2(Math.max(issue.inProgressSeconds ?? 0, 0) / 3600),
      ...(issue.inProgressQuality ? { inProgressQuality: issue.inProgressQuality } : {}),
      ...(issue.inProgressEnteredAt
        ? { inProgressFrom: issue.inProgressEnteredAt, inProgressFromWeekend: isWeekendInstant(issue.inProgressEnteredAt), inProgressFromMinute: localMinuteOfDay(Date.parse(issue.inProgressEnteredAt), APP_TIMEZONE) }
        : {}),
      ...(issue.inProgressLeftAt
        ? { inProgressTo: issue.inProgressLeftAt, inProgressToWeekend: isWeekendInstant(issue.inProgressLeftAt), inProgressToMinute: localMinuteOfDay(Date.parse(issue.inProgressLeftAt), APP_TIMEZONE) }
        : {}),
      ...(issue.createdDate ? { createdDate: issue.createdDate.slice(0, 10) } : {}),
      ...(issue.resolutionDate ? { resolvedDate: issue.resolutionDate.slice(0, 10) } : {}),
      ...(issue.isDone ? { done: true } : {}),
      ...(issue.isInProgressNow ? { inProgressNow: true } : {}),
      ...(issue.inProgressIntervals?.length ? { inProgressWeekdaySegments: weekdaySegments(issue.inProgressIntervals, APP_TIMEZONE), inProgressSpans: issue.inProgressIntervals.map(([a, b]): [number, number] => [a, b]) } : {}),
    };
    const unknown = isInProgressUnknown(detail.inProgressQuality, detail.inProgressHours) ? 1 : 0;
    const row = byKey.get(name);
    if (row) {
      row.issueCount += 1;
      row.storyPoints = round2(row.storyPoints + points);
      row.inProgressHours = round2((row.inProgressHours ?? 0) + (detail.inProgressHours ?? 0));
      row.inProgressUnknown = (row.inProgressUnknown ?? 0) + unknown;
      row.issues.push(detail);
    } else {
      byKey.set(name, { key: name, summary: name, issueCount: 1, storyPoints: round2(points), inProgressHours: detail.inProgressHours, inProgressUnknown: unknown, issues: [detail] });
    }
  }
  for (const row of byKey.values()) {
    row.issues.sort((a, b) => b.storyPoints - a.storyPoints || a.key.localeCompare(b.key));
  }
  return [...byKey.values()].sort(byProjectName);
}

/** Jan 1 – Dec 31 of `year`; `endDate` is null for the current year (open-ended, like other pages). */
export function yearRange(year: number, today: string): { startDate: string; endDate: string | null } {
  const startDate = `${year}-01-01`;
  const end = `${year}-12-31`;
  return { startDate, endDate: today <= end ? null : end };
}

// ---- Per-person form fields (stored in the settings table, no migration) ----

export type Profile = {
  departemen: string;
  jabatan: string;
  level: string;
  /** Free text beside the totals, e.g. "First Join 1 December 2025". */
  remark: string;
  creator: string;
  verifier: string;
  approver: string;
  /** Show the Google Calendar panel and import; off = rows are typed by hand. */
  useCalendar: boolean;
  /** "YYYY-MM-DD" or "" — the employment window, so a year outside it can be left out later. */
  firstJoin: string;
  resignDate: string;
};

export type ProfileTextField = Exclude<keyof Profile, "useCalendar" | "firstJoin" | "resignDate">;
export const PROFILE_DATE_FIELDS = ["firstJoin", "resignDate"] as const;

export const PROFILE_FIELDS = ["departemen", "jabatan", "level", "remark", "creator", "verifier", "approver"] as const satisfies readonly ProfileTextField[];
export const PROFILE_KEY_PREFIX = "workload_analysis.person.";
export const profileKey = (jiraUserId: number): string => `${PROFILE_KEY_PREFIX}${jiraUserId}`;

const FIELD_MAX = 200;
const REMARK_MAX = 500;

export function emptyProfile(): Profile {
  return { departemen: "", jabatan: "", level: "", remark: "", creator: "", verifier: "", approver: "", useCalendar: false, firstJoin: "", resignDate: "" };
}

/** Accepts anything (stored JSON, a request body); keeps only trimmed, capped strings. */
export function sanitizeProfile(input: unknown): Profile {
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const out = emptyProfile();
  for (const field of PROFILE_FIELDS) {
    const v = raw[field];
    if (typeof v === "string") out[field] = v.trim().slice(0, field === "remark" ? REMARK_MAX : FIELD_MAX);
  }
  out.useCalendar = raw.useCalendar === true;
  for (const field of PROFILE_DATE_FIELDS) {
    const v = raw[field];
    out[field] = typeof v === "string" && isValidDateStr(v.trim()) ? v.trim() : "";
  }
  return out;
}

// ---- Template settings (admin): section titles/rows/frequencies, work hours ----

/** "Years up to and including `throughYear` use `hours` per story point." */
export type StoryPointEra = { throughYear: number; hours: number };

export type TemplateConfig = {
  workHoursPerMonth: number;
  /** Hours per story point for every year after the last era below (and for all years when there are none). */
  hoursPerStoryPoint: number;
  /** Earlier years estimated on a different scale (e.g. 1 SP = 1 day). Sorted by throughYear. */
  storyPointEras: StoryPointEra[];
  /** Recurring items every employee has (1-on-1s, appraisals…); they appear in their section while employed. */
  standardItems: StandardItem[];
  sections: AnalysisSection[];
};

export type StandardItem = { id: string; sectionId: string; text: string; hour: number; remark: string };

/**
 * Hours per story point for `year`: the era whose throughYear is the first one
 * at or after it, else the current rate. Story points were estimated by
 * complexity (about a day each) up to 2024 and as an hour each since.
 */
export function hoursPerStoryPointFor(template: Pick<TemplateConfig, "hoursPerStoryPoint" | "storyPointEras">, year: number | undefined): number {
  if (year === undefined) return template.hoursPerStoryPoint;
  const era = [...template.storyPointEras].sort((a, b) => a.throughYear - b.throughYear).find((e) => year <= e.throughYear);
  return era ? era.hours : template.hoursPerStoryPoint;
}

export const TEMPLATE_KEY = "workload_analysis.template";
export const MAX_ROWS_PER_SECTION = 50;

export function defaultTemplate(): TemplateConfig {
  return { workHoursPerMonth: WORK_HOURS_PER_MONTH, hoursPerStoryPoint: 1, storyPointEras: [], standardItems: [], sections: ANALYSIS_SECTIONS.map((s) => ({ ...s })) };
}

const clampInt = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};

const cleanText = (v: unknown, fallback: string): string => {
  const s = typeof v === "string" ? v.trim().slice(0, FIELD_MAX) : "";
  return s || fallback;
};

const MAX_ERAS = 10;
const cleanHours = (v: unknown): number | null =>
  v === "" || v == null || !Number.isFinite(Number(v)) ? null : Math.round(Math.min(1000, Math.max(0, Number(v))) * 100) / 100;

function sanitizeEras(input: unknown): StoryPointEra[] {
  if (!Array.isArray(input)) return [];
  const byYear = new Map<number, number>();
  for (const e of input.slice(0, MAX_ERAS * 2)) {
    if (!e || typeof e !== "object") continue;
    const year = Number((e as { throughYear?: unknown }).throughYear);
    const hours = cleanHours((e as { hours?: unknown }).hours);
    if (Number.isInteger(year) && year >= 2000 && year <= 2100 && hours !== null) byYear.set(year, hours); // last one wins
  }
  return [...byYear.entries()].sort((a, b) => a[0] - b[0]).slice(0, MAX_ERAS).map(([throughYear, hours]) => ({ throughYear, hours }));
}

/**
 * Merge a stored/posted template onto the defaults. Section ids are fixed (the
 * page keys PROJECT BASIC off "project"), so unknown ids are ignored and
 * missing ones keep their defaults.
 */
export function sanitizeTemplate(input: unknown): TemplateConfig {
  const base = defaultTemplate();
  const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const incoming = new Map<string, Record<string, unknown>>();
  if (Array.isArray(raw.sections)) {
    for (const s of raw.sections) {
      if (s && typeof s === "object" && typeof (s as { id?: unknown }).id === "string") {
        incoming.set((s as { id: string }).id, s as Record<string, unknown>);
      }
    }
  }
  return {
    workHoursPerMonth: clampInt(raw.workHoursPerMonth, 1, 744, base.workHoursPerMonth),
    hoursPerStoryPoint: Number.isFinite(Number(raw.hoursPerStoryPoint)) && raw.hoursPerStoryPoint !== "" && raw.hoursPerStoryPoint != null
      ? Math.round(Math.min(1000, Math.max(0, Number(raw.hoursPerStoryPoint))) * 100) / 100
      : base.hoursPerStoryPoint,
    storyPointEras: sanitizeEras(raw.storyPointEras),
    standardItems: sanitizeStandardItems(raw.standardItems),
    sections: base.sections.map((d) => {
      const s = incoming.get(d.id);
      if (!s) return d;
      return {
        id: d.id,
        title: cleanText(s.title, d.title),
        frequency: clampInt(s.frequency, 0, 366, d.frequency),
        rows: clampInt(s.rows, 0, MAX_ROWS_PER_SECTION, d.rows),
        subtotalLabel: cleanText(s.subtotalLabel, d.subtotalLabel),
      };
    }),
  };
}

// ---- PROJECT BASIC entries: hours and notes per epic, per person and year ----

export type ProjectEntry = { hour: number | null; remark: string };
export type ProjectEntries = Record<string, ProjectEntry>;

export const PROJECT_KEY_PREFIX = "workload_analysis.project.";
export const projectEntriesKey = (jiraUserId: number, year: number): string =>
  `${PROJECT_KEY_PREFIX}${jiraUserId}.${year}`;

/** Setting-key prefixes holding per-person data that must never be served from the shared settings endpoint. */
export const PRIVATE_KEY_PREFIXES = [PROFILE_KEY_PREFIX, PROJECT_KEY_PREFIX, "workload_analysis.sections."];

const MAX_ENTRIES = 500;
const MAX_HOURS = 10_000;

export function sanitizeProjectEntries(input: unknown): ProjectEntries {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const out: ProjectEntries = {};
  for (const [key, value] of Object.entries(raw).slice(0, MAX_ENTRIES)) {
    if (!key || key.length > 300 || !value || typeof value !== "object") continue;
    const v = value as { hour?: unknown; remark?: unknown };
    const hour =
      v.hour === null || v.hour === "" || v.hour === undefined
        ? null
        : Number.isFinite(Number(v.hour))
          ? Math.round(Math.min(MAX_HOURS, Math.max(0, Number(v.hour))) * 100) / 100
          : null;
    const remark = typeof v.remark === "string" ? v.remark.trim().slice(0, FIELD_MAX) : "";
    if (hour === null && remark === "") continue; // nothing worth storing
    out[key] = { hour, remark };
  }
  return out;
}

// ---- Manual rows for the non-project sections (typed per person until Calendar feeds them) ----

export type SectionSource = "manual" | "calendar";
export type SectionRow = { text: string; hour: number | null; remark: string; source?: SectionSource };
export type SectionRows = Record<string, SectionRow[]>;

export const SECTIONS_KEY_PREFIX = "workload_analysis.sections.";
export const sectionRowsKey = (jiraUserId: number): string => `${SECTIONS_KEY_PREFIX}${jiraUserId}`;

const MANUAL_SECTION_IDS = ANALYSIS_SECTIONS.map((x) => x.id).filter((id) => id !== "project");

const cleanHour = (v: unknown): number | null =>
  v === null || v === "" || v === undefined || !Number.isFinite(Number(v))
    ? null
    : Math.round(Math.min(MAX_HOURS, Math.max(0, Number(v))) * 100) / 100;

export function sanitizeSectionRows(input: unknown): SectionRows {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const out: SectionRows = {};
  for (const id of MANUAL_SECTION_IDS) {
    const list = Array.isArray(raw[id]) ? (raw[id] as unknown[]).slice(0, MAX_ROWS_PER_SECTION) : [];
    const rows = list.map((r): SectionRow => {
      const v = r && typeof r === "object" ? (r as Record<string, unknown>) : {};
      return {
        text: typeof v.text === "string" ? v.text.trim().slice(0, FIELD_MAX) : "",
        hour: cleanHour(v.hour),
        remark: typeof v.remark === "string" ? v.remark.trim().slice(0, FIELD_MAX) : "",
        source: v.source === "calendar" ? "calendar" : "manual",
      };
    });
    while (rows.length > 0 && !rows[rows.length - 1].text && rows[rows.length - 1].hour === null && !rows[rows.length - 1].remark) {
      rows.pop(); // positions matter, so only trailing blanks go
    }
    if (rows.length > 0) out[id] = rows;
  }
  return out;
}

// ---- The sub-total formulas ----

/** A full calendar year, the "total month filter" for any year that is over (or not begun). */
export const MONTHS_IN_FILTER = 12;

/** "running" averages over the months so far this year (default); "year" always uses all 12. */
export type MonthsBasis = "running" | "year";

/** The two employment dates (YYYY-MM-DD, "" when not set) that cut a person's months short. */
export type Employment = { firstJoin?: string; resignDate?: string };

const daysInMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1-12
const ymdKey = (y: number, m: number, d: number) => y * 10000 + m * 100 + d;
const parseYmd = (s?: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s ?? "");
  return m ? ymdKey(Number(m[1]), Number(m[2]), Number(m[3])) : null;
};

/**
 * The months counted for PROJECT BASIC in a form's year: the months the person was actually
 * there, up to the end of this month for the current year (October = 10, a whole
 * month), from their First Join (if later than 1 Jan) to their Resign Date (if
 * earlier). A part month is prorated by days, so someone who joined on 1 July
 * is averaged over 4 months in October, not 10. A future year, a person who was
 * not employed in the year, or the "year" basis gives 12.
 */
export function monthsInFilter(year?: number, now: Date = new Date(), basis: MonthsBasis = "running", employment: Employment = {}): number {
  if (basis !== "running" || year === undefined || year > now.getFullYear()) return MONTHS_IN_FILTER;
  const startCap = ymdKey(year, 1, 1);
  const endCap = year === now.getFullYear() ? ymdKey(year, now.getMonth() + 1, daysInMonth(year, now.getMonth() + 1)) : ymdKey(year, 12, 31);
  const start = Math.max(startCap, parseYmd(employment.firstJoin) ?? startCap);
  const end = Math.min(endCap, parseYmd(employment.resignDate) ?? endCap);
  if (start > end) return MONTHS_IN_FILTER;
  let months = 0;
  for (let m = Math.floor((start % 10000) / 100); m <= Math.floor((end % 10000) / 100); m++) {
    const dim = daysInMonth(year, m);
    const from = m === Math.floor((start % 10000) / 100) ? start % 100 : 1;
    const to = m === Math.floor((end % 10000) / 100) ? end % 100 : dim;
    months += (to - from + 1) / dim;
  }
  return Math.max(1, Math.round(months * 10) / 10);
}

const PER_MONTH_DIRECT = new Set(["daily", "weekly", "monthly"]);

/**
 * Hours per month for one section from the sum of its Hour column.
 *   daily / weekly / monthly:        sum × frequency
 *   quarter / semester / year:       (sum × frequency) ÷ 12
 *   project:                         sum ÷ months counted (× frequency, 1)
 * The first six are standing duties, a rate that doesn't depend on the date or on when
 * someone joined. Only PROJECT is measured work (Jira, in a period), so only it is
 * averaged over the months counted.
 */
export function sectionSubtotal(
  section: Pick<AnalysisSection, "id" | "frequency">,
  hoursSum: number,
  totalMonths: number = MONTHS_IN_FILTER
): number {
  const months = section.id === "project" ? Math.max(1, totalMonths) : MONTHS_IN_FILTER;
  const raw = PER_MONTH_DIRECT.has(section.id) ? hoursSum * section.frequency : (hoursSum * section.frequency) / months;
  return Math.round(raw * 10) / 10;
}

/** Leave taken off the monthly capacity: leave days (8 h each) spread over the months counted. */
export function leaveAdjusted(args: { totalManHours: number; leaveDays: number; months: number; workHoursPerMonth: number }): { availableHours: number; manPowerAfterLeave: number } {
  const { totalManHours, leaveDays, months } = args;
  const base = args.workHoursPerMonth || WORK_HOURS_PER_MONTH;
  const leaveHoursPerMonth = (leaveDays * (base / 22)) / Math.max(1, months);
  const availableHours = Math.max(0, Math.round((base - leaveHoursPerMonth) * 10) / 10);
  return { availableHours, manPowerAfterLeave: availableHours > 0 ? Math.round((totalManHours / availableHours) * 100) / 100 : 0 };
}

/** Leave a person took in a year (weekdays only), as shown under the form's totals. */
export const leaveReasonText = (leave: LeaveSummary): string =>
  Object.entries(leave.byReason).map(([reason, n]) => `${reason} ${n}`).join(", ");

export type LeaveSummary = { days: number; byReason: Record<string, number>; /** The weekday leave dates (YYYY-MM-DD). */ dates?: string[] };

export const WORK_HOURS_PER_DAY = 8;
/** Hours a working day is expected to go to meetings; they come off the hours left for project work. */
export const MEETING_HOURS_PER_DAY = 3;
/** Days of leave a person is expected to take in a full year (annual leave and cuti bersama together). */
export const EXPECTED_LEAVE_DAYS_PER_YEAR = 16;

export type WorkSummary = {
  /**
   * The plan covers the whole year the person is employed (First Join, or 1 Jan, to Resign Date, or 31 Dec); it does not shrink as
   * the year goes by. Null when not employed in the year.
   */
  planFrom: string | null;
  planTo: string | null;
  /** The plan's length in months (12 for a whole year): the divisor of every expected per-month figure. */
  planMonths: number;
  /** Expected: weekdays x 8 h (261 weekdays = 2,088 h, 174 h a month). */
  expectedWeekdays: number;
  expectedWeekdayHours: number;
  /** Expected: the national public holidays (red calendar, not cuti bersama) that fall on a weekday in the plan. */
  expectedHolidayDays: number;
  expectedHolidayHours: number;
  /** Expected: EXPECTED_LEAVE_DAYS_PER_YEAR (scaled only when employed for part of the year). */
  expectedLeaveDays: number;
  expectedLeaveHours: number;
  /** Expected working days: weekdays less public holidays and leave; x 5 h for project works and x 3 h for meetings. */
  expectedWorkingDays: number;
  availableHours: number;
  meetingHours: number;

  /** What really happened: First Join (or 1 Jan) to Resign Date, today or 31 Dec. */
  from: string | null;
  to: string | null;
  weekdays: number;
  weekdayHours: number;
  /** National public holidays that fell on a weekday so far. */
  holidayDays: number;
  holidayHours: number;
  /** Leave recorded on weekdays that are not public holidays so far (any reason). */
  leaveDays: number;
  leaveHours: number;
  /** Real working days: weekdays less the holidays and leave that happened. Meetings taken: those days x 3 h. */
  realWorkingDays: number;
  meetingsTakenHours: number;
};

/** The rows of the TOTAL MAN HOURS PER MONTH group show the real values; the TOTAL WORK HOURS PER MONTH group shows the plan. */
export const REAL_ROWS = new Set(["manHours", "availableChild", "manTotal", "meetings", "manHoliday", "manLeave", "manPower"]);
export const rowSide = (id: string): "expected" | "taken" => (REAL_ROWS.has(id) ? "taken" : "expected");

/**
 * Whether the Work Hours Total (and TOTAL WORK HOURS PER MONTH) count the public holidays and leave:
 *   included  every weekday: 261 days x 8 h = 2,088 h = 174 h a month. The holiday and leave rows are part of it.
 *   excluded  the working days only, the weekdays less public holidays and leave: 232 days x 8 h = 1,856 h = 155 h a month.
 *             The holiday and leave rows are what is taken off the 2,088 h.
 */
export type WorkHoursBasis = "included" | "excluded";

export type HoursRow = {
  id: string;
  label: string;
  /** Days behind the hours in each column, when there are days. */
  expectedDays: number | null;
  takenDays: number | null;
  expected: number;
  taken: number;
};

/**
 * The work-hours table, per the sheet. TOTAL MAN HOURS PER MONTH and its parts show what really happened (the `taken` side);
 * TOTAL WORK HOURS PER MONTH and its parts show the plan for the whole year (the `expected` side). Both sides are kept so the
 * form can show the other one on hover. Man power compares the two.
 *   Total man hours per month    (available + meetings + public holiday + on leave) / 12 expected: 174 for a whole year;
 *                                (PROJECT hours + meetings taken + public holiday + leave taken) / months running taken
 *   Total work hours per month   the Work Hours Total / 12 expected (2,088 h = 174 h, or 1,856 h = 155 h); taken: the same so far / months running
 *   Work Hours Total             (inside both groups) every weekday x 8 h, or only the working days x 8 h: see WorkHoursBasis
 *   Public holiday               the national public holidays on a weekday in the year: the same in both columns
 *   On leave                     expected 16 days; taken the leave really recorded (any reason)
 *   Available for project works  working days x 5 h expected; the PROJECT BASIC hours taken
 *   Meetings                     working days x 3 h expected; real working days x 3 h taken
 *   Total man power needed       the real man hours per month / the planned work hours per month (1.00 = the plan exactly met)
 * Working days are weekdays less public holidays and leave. `months` is the months running (as for the form's PROJECT sub total).
 */
export function workHoursRows(
  s: WorkSummary & { hoursTaken: number },
  months: number,
  workBasis: WorkHoursBasis = "included"
): { manHours: HoursRow; manChildren: HoursRow[]; workHours: HoursRow; workChildren: HoursRow[]; manPower: HoursRow } {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const r1 = (n: number) => Math.round(n * 10) / 10;
  const m = Math.max(0.1, months);
  const pm = Math.max(0.1, s.planMonths);
  const H = WORK_HOURS_PER_DAY;
  const none = { expectedDays: null, takenDays: null };
  // Public holidays are fixed by the calendar, so Taken is the same as Expected (the year's national holidays on a weekday).
  const holiday = { expectedDays: s.expectedHolidayDays, takenDays: s.expectedHolidayDays, expected: s.expectedHolidayHours, taken: s.expectedHolidayHours };
  const leave = { expectedDays: s.expectedLeaveDays, takenDays: s.leaveDays, expected: s.expectedLeaveHours, taken: s.leaveHours };
  const manExpected = r1((s.availableHours + s.meetingHours + holiday.expected + leave.expected) / pm);
  const manTaken = r1((s.hoursTaken + s.meetingsTakenHours + holiday.taken + leave.taken) / m);
  // The days and hours behind every "Work Hours Total": all the weekdays when holiday and leave are included, else the working days.
  const work =
    workBasis === "included"
      ? { days: s.expectedWeekdays, hours: s.expectedWeekdayHours, takenDays: s.weekdays, takenHours: s.weekdayHours }
      : { days: s.expectedWorkingDays, hours: s.expectedWorkingDays * H, takenDays: s.realWorkingDays, takenHours: s.realWorkingDays * H };
  const workExpected = r1(work.hours / pm);
  const workTaken = r1(work.takenHours / m);
  return {
    // The days behind it: every weekday, since public holidays and leave are part of the man hours (as in the work hours group).
    manHours: { id: "manHours", label: "Total man hours per month", expectedDays: s.expectedWeekdays, takenDays: s.weekdays, expected: manExpected, taken: manTaken },
    manChildren: [
      { id: "availableChild", label: "Available for project works", expectedDays: s.expectedWorkingDays, takenDays: null, expected: s.availableHours, taken: s.hoursTaken },
      { id: "manTotal", label: "Work Hours Total", expectedDays: work.days, takenDays: work.takenDays, expected: work.hours, taken: work.takenHours },
      { id: "meetings", label: "Meetings (working days)", expectedDays: s.expectedWorkingDays, takenDays: s.realWorkingDays, expected: s.meetingHours, taken: s.meetingsTakenHours },
      { id: "manHoliday", label: "Public holiday", ...holiday },
      { id: "manLeave", label: "On leave (including sick, other)", ...leave },
    ],
    workHours: { id: "workHours", label: "Total work hours per month", expectedDays: work.days, takenDays: work.takenDays, expected: workExpected, taken: workTaken },
    workChildren: [
      { id: "total", label: "Work Hours Total", expectedDays: work.days, takenDays: work.takenDays, expected: work.hours, taken: work.takenHours },
      { id: "holiday", label: "Public holiday", ...holiday },
      { id: "leave", label: "On leave (including sick, other)", ...leave },
    ],
    manPower: { id: "manPower", label: "Total man power needed", ...none, expected: manExpected > 0 ? 1 : 0, taken: workExpected > 0 ? r2(manTaken / workExpected) : 0 },
  };
}

const utcDay = (ymd: string): Date => new Date(`${ymd}T00:00:00.000Z`);
const isoDay = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * Hours a person could work in `year`: from their First Join (or 1 Jan) to their Resign Date, today or 31 Dec,
 * whichever comes first. `holidays` are the red-calendar public holidays only (not cuti bersama); leave on a cuti bersama
 * day is ordinary leave. See workHoursRows for how the totals are shared out.
 */
export function workSummary(args: {
  year: number;
  /** Today, YYYY-MM-DD. */
  today: string;
  firstJoin?: string;
  resignDate?: string;
  /** National public holidays (red calendar), any years. */
  holidays?: Iterable<string>;
  leaveDates?: Iterable<string>;
}): WorkSummary {
  const { year, today } = args;
  const planFrom = [`${year}-01-01`, args.firstJoin || ""].sort().pop()!;
  const planTo = [`${year}-12-31`, args.resignDate || "9999-12-31"].sort()[0];
  const from = planFrom;
  const to = [planTo, today].sort()[0];
  const empty: WorkSummary = {
    planFrom: null, planTo: null, planMonths: 0, expectedWeekdays: 0, expectedWeekdayHours: 0, expectedHolidayDays: 0, expectedHolidayHours: 0,
    expectedLeaveDays: 0, expectedLeaveHours: 0, expectedWorkingDays: 0, availableHours: 0, meetingHours: 0,
    from: null, to: null, weekdays: 0, weekdayHours: 0, holidayDays: 0, holidayHours: 0, leaveDays: 0, leaveHours: 0, realWorkingDays: 0, meetingsTakenHours: 0,
  };
  if (planFrom > planTo) return empty;
  const holidays = new Set(args.holidays ?? []);
  // Walk a stretch of days: weekdays, how many are national holidays, and the weekdays that are not.
  const walk = (start: string, end: string) => {
    const workdays = new Set<string>();
    let weekdays = 0;
    let holidayDays = 0;
    if (start <= end) {
      for (const d = utcDay(start); isoDay(d) <= end; d.setUTCDate(d.getUTCDate() + 1)) {
        const dow = d.getUTCDay();
        const ymd = isoDay(d);
        if (dow === 0 || dow === 6) continue;
        weekdays += 1;
        if (holidays.has(ymd)) holidayDays += 1;
        else workdays.add(ymd);
      }
    }
    return { weekdays, holidayDays, workdays };
  };
  const H = WORK_HOURS_PER_DAY;
  const plan = walk(planFrom, planTo);
  const real = walk(from, to);
  const leaveDays = new Set([...(args.leaveDates ?? [])].filter((d) => real.workdays.has(d))).size;
  // 16 days of leave a year: all of them for a person there the whole year, a share for part of it.
  const daysInYear = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86_400_000;
  const planDays = (utcDay(planTo).getTime() - utcDay(planFrom).getTime()) / 86_400_000 + 1;
  const share = Math.min(1, planDays / daysInYear);
  const expectedLeaveDays = Math.round(EXPECTED_LEAVE_DAYS_PER_YEAR * share);
  const expectedWorkingDays = Math.max(0, plan.weekdays - plan.holidayDays - expectedLeaveDays);
  const realWorkingDays = Math.max(0, real.weekdays - real.holidayDays - leaveDays);
  return {
    planFrom, planTo, planMonths: Math.round(share * 12 * 100) / 100,
    expectedWeekdays: plan.weekdays, expectedWeekdayHours: plan.weekdays * H,
    expectedHolidayDays: plan.holidayDays, expectedHolidayHours: plan.holidayDays * H,
    expectedLeaveDays, expectedLeaveHours: expectedLeaveDays * H,
    expectedWorkingDays,
    availableHours: expectedWorkingDays * (H - MEETING_HOURS_PER_DAY),
    meetingHours: expectedWorkingDays * MEETING_HOURS_PER_DAY,
    from: from <= to ? from : null, to: from <= to ? to : null,
    weekdays: real.weekdays, weekdayHours: real.weekdays * H,
    holidayDays: real.holidayDays, holidayHours: real.holidayDays * H,
    leaveDays, leaveHours: leaveDays * H,
    realWorkingDays, meetingsTakenHours: realWorkingDays * MEETING_HOURS_PER_DAY,
  };
}

/** The template with only the PROJECT BASIC section, for the form's "only PROJECT BASIC" view. */
export function projectOnlyTemplate(template: TemplateConfig): TemplateConfig {
  return { ...template, sections: template.sections.filter((s) => s.id === "project") };
}

/** What a PROJECT BASIC row shows: the typed override, else the story points × hours per point. */
export function projectRowHours(row: ProjectRow, entries: ProjectEntries, hoursPerStoryPoint: number): number {
  return entries[row.key]?.hour ?? round2(row.storyPoints * hoursPerStoryPoint);
}

export type AnalysisTotals = {
  sections: { id: string; hoursSum: number; subtotal: number }[];
  totalManHours: number;
  manPower: number;
};

export function computeAnalysis(args: {
  template: TemplateConfig;
  sectionRows: SectionRows;
  projectRows: ProjectRow[];
  projectEntries: ProjectEntries;
  totalMonths?: number;
  /** Which months to average over when `totalMonths` isn't given. */
  basis?: MonthsBasis;
  /** First Join / Resign Date, which shorten the months counted. */
  employment?: Employment;
  /** The form's year, which picks the story-point scale. */
  year?: number;
  /** The standard items that apply to this person this year (see standardItemsFor). */
  standardItems?: StandardItem[];
}): AnalysisTotals {
  const { template, sectionRows, projectRows, projectEntries, year, standardItems = [] } = args;
  const totalMonths = args.totalMonths ?? monthsInFilter(year, new Date(), args.basis, args.employment);
  const hoursPerSp = hoursPerStoryPointFor(template, year);
  const sections = template.sections.map((section) => {
    const hours =
      section.id === "project"
        ? projectRows.map((r) => projectRowHours(r, projectEntries, hoursPerSp))
        : [
            ...standardItems.filter((i) => i.sectionId === section.id).map((i) => i.hour),
            ...(sectionRows[section.id] ?? []).map((r) => r.hour ?? 0),
          ];
    const hoursSum = round2(hours.reduce((a, b) => a + b, 0));
    return { id: section.id, hoursSum, subtotal: sectionSubtotal(section, hoursSum, totalMonths) };
  });
  const totalManHours = Math.round(sections.reduce((sum, x) => sum + x.subtotal, 0) * 10) / 10;
  return { sections, totalManHours, manPower: round2(totalManHours / template.workHoursPerMonth) };
}

// ---- Profile <-> table row (the two employment dates are DATE columns) ----

const toDbDate = (ymd: string): Date | null => (ymd ? new Date(`${ymd}T00:00:00.000Z`) : null);
const fromDbDate = (d: Date | string | null | undefined): string =>
  d instanceof Date ? d.toISOString().slice(0, 10) : typeof d === "string" ? d.slice(0, 10) : "";

/** The writable columns for a Profile, with the dates as Date | null. */
export function profileToRow(profile: Profile) {
  const { firstJoin, resignDate, ...rest } = profile;
  return { ...rest, firstJoin: toDbDate(firstJoin), resignDate: toDbDate(resignDate) };
}

/** A stored row (or nothing) back to a Profile. */
export function profileFromRow(row: unknown): Profile {
  const r = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
  return sanitizeProfile({
    ...r,
    firstJoin: fromDbDate(r.firstJoin as Date | string | null | undefined),
    resignDate: fromDbDate(r.resignDate as Date | string | null | undefined),
  });
}

/** Resigning before joining is a typo, not a state worth saving. */
export const employmentDatesValid = (p: Pick<Profile, "firstJoin" | "resignDate">): boolean =>
  !p.firstJoin || !p.resignDate || p.resignDate >= p.firstJoin;

// ---- Download: the form as CSV rows ----

type Cell = string | number | null;

/**
 * The on-screen form as CSV rows, in sheet order. Built from the same numbers
 * the page shows (typed rows, Jira-derived project hours with overrides, and
 * the sheet's sub-total formulas), so the file never disagrees with the screen.
 */
export function buildAnalysisCsvRows(args: {
  personName: string;
  year: number;
  profile: Profile;
  template: TemplateConfig;
  sectionRows: SectionRows;
  projectRows: ProjectRow[];
  projectEntries: ProjectEntries;
  acks?: Acks;
  standardItems?: StandardItem[];
  /** Leave out the sheet's blank numbered rows (the rest are renumbered). */
  skipEmptyRows?: boolean;
  basis?: MonthsBasis;
  /** Leave taken in the year; adds the on-leave lines under the totals. */
  leave?: LeaveSummary;
  /** The project-only view's block: expected / available / taken / leave hours. */
  summary?: WorkSummary & { hoursTaken: number };
  /** How TOTAL WORK HOURS PER MONTH is worked out (see WorkHoursBasis). */
  workBasis?: WorkHoursBasis;
}): Cell[][] {
  const { personName, year, profile, template, sectionRows, projectRows, projectEntries, acks = {}, standardItems = [], skipEmptyRows = false, basis, leave, summary, workBasis } = args;
  const totals = computeAnalysis({ template, sectionRows, projectRows, projectEntries, year, standardItems, basis, employment: profile });
  const hoursPerSp = hoursPerStoryPointFor(template, year);
  const subtotalOf = (id: string) => totals.sections.find((s) => s.id === id)?.subtotal ?? 0;
  const out: Cell[][] = [
    ["ANALISA BEBAN KERJA"],
    ["Person", personName],
    ["Year", year],
    [],
    ["1. Departemen", profile.departemen],
    ["2. Nama Jabatan", profile.jabatan],
    ["3. Level Jabatan", profile.level],
    ["4. First Join", profile.firstJoin],
    ["5. Resign Date", profile.resignDate],
    [],
    ["NO", "Detail Job Description", "Hour", "Remarks"],
  ];
  for (const section of template.sections) {
    out.push([section.title, "", "", section.frequency]);
    if (section.id === "project") {
      const count = skipEmptyRows ? projectRows.length : Math.max(section.rows, projectRows.length);
      for (let i = 0; i < count; i++) {
        const row = projectRows[i];
        out.push(
          row
            ? [i + 1, row.summary, projectRowHours(row, projectEntries, hoursPerSp), projectEntries[row.key]?.remark ?? ""]
            : [i + 1, "", "", ""]
        );
      }
    } else {
      const standard = standardItems.filter((s) => s.sectionId === section.id);
      standard.forEach((s, i) => out.push([i + 1, s.text, s.hour, s.remark || "Standard"]));
      const typed = (sectionRows[section.id] ?? []).filter((r) => !skipEmptyRows || r.text || r.hour !== null || r.remark);
      const count = skipEmptyRows ? typed.length : Math.max(section.rows, (sectionRows[section.id] ?? []).length);
      for (let i = 0; i < count; i++) {
        const row = typed[i];
        out.push([standard.length + i + 1, row?.text ?? "", row?.hour ?? "", row?.remark ?? ""]);
      }
    }
    out.push([section.subtotalLabel, "", subtotalOf(section.id), ""], []);
  }
  if (!summary) {
    out.push(
      ["TOTAL MAN HOURS PER MONTH", "", totals.totalManHours, profile.remark],
      ["TOTAL WORK HOURS PER MONTH", "", template.workHoursPerMonth],
      ["TOTAL MAN POWER NEEDED", "", totals.manPower.toFixed(2)]
    );
  }
  if (summary) {
    out.push(
      [],
      ["", "Days", "Hours"],
      ...(() => {
        const t = workHoursRows(summary, monthsInFilter(year, new Date(), basis, profile), workBasis);
        return [t.manHours, ...t.manChildren, t.workHours, ...t.workChildren, t.manPower].map((r): Cell[] => [
          (["availableChild", "manTotal", "meetings", "manHoliday", "manLeave", "total", "holiday", "leave"].includes(r.id) ? "  " : "") + r.label,
          (rowSide(r.id) === "taken" ? r.takenDays : r.expectedDays) !== null ? `${rowSide(r.id) === "taken" ? r.takenDays : r.expectedDays} days` : "",
          r[rowSide(r.id)],
        ]);
      })(),
      ["Remark", profile.remark]
    );
  } else if (leave) {
    const adj = leaveAdjusted({ totalManHours: totals.totalManHours, leaveDays: leave.days, months: monthsInFilter(year, new Date(), basis, profile), workHoursPerMonth: template.workHoursPerMonth });
    out.push(
      [`ON LEAVE IN ${year} (DAYS)`, "", leave.days, leaveReasonText(leave)],
      ["AVAILABLE WORK HOURS PER MONTH", "", adj.availableHours],
      ["MAN POWER AFTER LEAVE", "", adj.manPowerAfterLeave.toFixed(2)]
    );
  }
  out.push(
    [],
    ["Jakarta."],
    [...SIGNATURE_COLUMNS],
    [profile.creator, profile.verifier, profile.approver],
    ACK_ROLES.map((role) => (acks[role] ? `Acknowledged ${formatAckDate(acks[role]!.at)}${acks[role]!.by ? ` by ${acks[role]!.by}` : ""}` : "Not acknowledged"))
  );
  return out;
}

/**
 * Add one blank row to a typed section, after the `visibleCount` rows now on
 * screen (typed rows plus the sheet's blank ones). The list is padded out to
 * that count first so the new row really is the last one shown. Capped per section.
 */
export function addSectionRow(rows: SectionRows, sectionId: string, visibleCount: number): SectionRows {
  const list = [...(rows[sectionId] ?? [])];
  const target = Math.min(MAX_ROWS_PER_SECTION, visibleCount + 1);
  while (list.length < target) list.push({ text: "", hour: null, remark: "" });
  return { ...rows, [sectionId]: list };
}

// ---- Sign-off ticks under each signatory ----

export const ACK_ROLES = ["creator", "verifier", "approver"] as const;
export type AckRole = (typeof ACK_ROLES)[number];
export type Ack = {
  at: string;
  by: string;
  /** The app user who ticked; absent on ticks saved before ids were recorded. */
  byUserId?: number;
  /** Fingerprint of the form's content (not its links) when it was ticked; absent on older ticks. */
  contentVersion?: string;
};
export type Acks = Partial<Record<AckRole, Ack>>;

/** Keeps only well-formed ticks for the three known roles. */
export function sanitizeAcks(input: unknown): Acks {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const out: Acks = {};
  for (const role of ACK_ROLES) {
    const v = raw[role];
    if (!v || typeof v !== "object") continue;
    const { at, by, byUserId, contentVersion } = v as { at?: unknown; by?: unknown; byUserId?: unknown; contentVersion?: unknown };
    if (typeof at === "string" && !Number.isNaN(Date.parse(at))) {
      out[role] = { at, by: typeof by === "string" ? by.trim().slice(0, FIELD_MAX) : "" };
      if (typeof byUserId === "number" && Number.isInteger(byUserId)) out[role]!.byUserId = byUserId;
      if (typeof contentVersion === "string" && /^[0-9a-f]{20}$/.test(contentVersion)) out[role]!.contentVersion = contentVersion;
    }
  }
  return out;
}

/** "25 Oct 2026" for a tick, in the app's calendar (Asia/Jakarta). */
export function formatAckDate(at: string): string {
  return new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Jakarta" });
}

// ---- Standard recurring items (1-on-1, performance appraisal…) ----

const MAX_STANDARD_ITEMS = 30;

export function sanitizeStandardItems(input: unknown): StandardItem[] {
  if (!Array.isArray(input)) return [];
  const out: StandardItem[] = [];
  const seen = new Set<string>();
  for (const raw of input.slice(0, MAX_STANDARD_ITEMS * 2)) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const text = typeof r.text === "string" ? r.text.trim().slice(0, FIELD_MAX) : "";
    const hour = cleanHour(r.hour);
    const sectionId = typeof r.sectionId === "string" ? r.sectionId : "";
    if (!text || hour === null || !MANUAL_SECTION_IDS.includes(sectionId)) continue;
    let id = typeof r.id === "string" && /^[\w-]{1,40}$/.test(r.id) ? r.id : `item-${out.length + 1}`;
    while (seen.has(id)) id = `${id}-x`;
    seen.add(id);
    out.push({ id, sectionId, text, hour, remark: typeof r.remark === "string" ? r.remark.trim().slice(0, FIELD_MAX) : "" });
    if (out.length >= MAX_STANDARD_ITEMS) break;
  }
  return out;
}

/** Whether the person was employed for any part of `year` (no join date = from the start, no resign date = still here). */
export function isEmployedInYear(profile: Pick<Profile, "firstJoin" | "resignDate">, year: number): boolean {
  return (!profile.firstJoin || profile.firstJoin <= `${year}-12-31`) && (!profile.resignDate || profile.resignDate >= `${year}-01-01`);
}

/** The standard items that belong on this person's form for `year`: all of them while employed, none otherwise. */
export function standardItemsFor(
  template: Pick<TemplateConfig, "standardItems">,
  profile: Pick<Profile, "firstJoin" | "resignDate">,
  year: number | undefined
): StandardItem[] {
  if (year === undefined) return template.standardItems;
  return isEmployedInYear(profile, year) ? template.standardItems : [];
}

// ---- Sign-offs belong to a year, and only the signatory (or an admin) may tick ----

export type AcksByYear = Record<string, Acks>;

const ackYearOf = (at: string) => new Date(at).toLocaleDateString("en-CA", { timeZone: "Asia/Jakarta" }).slice(0, 4);

/**
 * Stored shape is { "2026": { creator: {...}, ... } }. The first version stored
 * the ticks flat, with no year; those are read as belonging to the year they
 * were ticked in, and rewritten in the new shape the next time they change.
 */
export function sanitizeAcksByYear(input: unknown): AcksByYear {
  const raw = input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const out: AcksByYear = {};
  const add = (year: string, acks: Acks) => {
    if (Object.keys(acks).length > 0) out[year] = { ...out[year], ...acks };
  };
  for (const [key, value] of Object.entries(raw)) {
    if (/^\d{4}$/.test(key)) add(key, sanitizeAcks(value));
  }
  const legacy = sanitizeAcks(raw); // flat roles at the top level
  for (const role of ACK_ROLES) {
    const ack = legacy[role];
    if (ack) add(ackYearOf(ack.at), { [role]: ack });
  }
  return out;
}

export const acksForYear = (byYear: AcksByYear, year: number): Acks => byYear[String(year)] ?? {};

const nameTokens = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Whether an app user's name and a signatory's typed name are the same person:
 * every word of the shorter one appears in the longer one ("Emile" matches
 * "Emile Francois"), and a name of fewer than 3 letters ("AI") never matches.
 */
export function namesMatch(a: string, b: string): boolean {
  const [short, long] = [nameTokens(a), nameTokens(b)].sort((x, y) => x.length - y.length);
  if (short.length === 0 || short.join("").length < 3) return false;
  return short.every((t) => long.includes(t));
}

/**
 * The app user each signatory box is linked to (null = nobody, so admin-only).
 * Authorization to tick uses this id, never the typed name.
 */
export type SignatoryUserIds = Record<AckRole, number | null>;

export const noSignatoryUsers = (): SignatoryUserIds => ({ creator: null, verifier: null, approver: null });

/** The three id columns of a stored profile row (anything else, or no row, is "unlinked"). */
export function signatoryIdsFromRow(row: unknown): SignatoryUserIds {
  const r = row && typeof row === "object" ? (row as Record<string, unknown>) : {};
  const id = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : null);
  return { creator: id(r.creatorUserId), verifier: id(r.verifierUserId), approver: id(r.approverUserId) };
}

/**
 * An admin may tick any box; anyone else only a box linked to their own user id.
 * A blank or unlinked box is admin-only.
 */
export const canAckAs = (viewer: { id: number; isAdmin: boolean }, signatoryUserId: number | null): boolean =>
  viewer.isAdmin || (signatoryUserId !== null && signatoryUserId === viewer.id);

/**
 * The one app user a typed signatory name refers to, or null when it matches
 * nobody or more than one person. An exact full-name match wins over a looser
 * one. This is only used when a name is *assigned*; ticking is checked by id.
 */
export function resolveSignatoryUser(name: string, users: ReadonlyArray<{ id: number; name: string }>): number | null {
  const wanted = nameTokens(name).join(" ");
  if (!wanted) return null;
  const exact = users.filter((u) => nameTokens(u.name).join(" ") === wanted);
  if (exact.length === 1) return exact[0].id;
  if (exact.length > 1) return null;
  const loose = users.filter((u) => namesMatch(u.name, name));
  return loose.length === 1 ? loose[0].id : null;
}

/**
 * POLICY (isolated here so it is one line to change): who may put their own
 * user id on a signatory box. A second-party control — Verifier, Approver — must
 * never be self-assigned by a non-admin. The Creator box may be self-assigned
 * only on the person's own form (an employee preparing their own sheet).
 * Admins may assign anyone, themselves included.
 */
export function selfAssignmentAllowed(role: AckRole, ctx: { isAdmin: boolean; isOwnForm: boolean }): boolean {
  return ctx.isAdmin || (role === "creator" && ctx.isOwnForm);
}

export type SignatoryPlan = { ok: true; ids: SignatoryUserIds } | { ok: false; role: AckRole; reason: "self" | "subject" | "acknowledged" };

/**
 * Decide the stored user link of each signatory box for a save.
 *  - blank name → unlinked;
 *  - name unchanged → keep the link. An admin's save also (re)links a box that is unlinked or whose
 *    linked account is no longer an active user, to the one active user the name resolves to;
 *  - name changed → link the one user it resolves to, or none.
 * Refused (`ok: false`) when a non-admin would
 *  - replace or remove a signatory who has already acknowledged, in any year ("acknowledged"): only an admin may,
 *  - name themselves, unless it is Creator on their own form ("self"), or
 *  - make the person the form is about its Verifier or Approver ("subject"): nobody approves their own sheet.
 * `users` are the active app users; `subjectUserIds` are those among them who ARE the form's person.
 */
export function planSignatoryUsers(input: {
  editor: { id: number; isAdmin: boolean };
  isOwnForm: boolean;
  next: Record<AckRole, string>;
  current: { names: Record<AckRole, string>; ids: SignatoryUserIds };
  users: ReadonlyArray<{ id: number; name: string }>;
  subjectUserIds?: ReadonlySet<number>;
  /** Roles whose box has an acknowledgement in any year. */
  ackedRoles?: ReadonlySet<AckRole>;
}): SignatoryPlan {
  const { editor, isOwnForm, next, current, users } = input;
  const acked = input.ackedRoles ?? new Set<AckRole>();
  const subjects = input.subjectUserIds ?? new Set<number>();
  const active = new Set(users.map((u) => u.id));
  const ids = noSignatoryUsers();
  for (const role of ACK_ROLES) {
    const name = next[role];
    // Replacing or removing a signatory who has acknowledged is an admin's decision (the acknowledgement is then cleared).
    if (!editor.isAdmin && acked.has(role) && name !== current.names[role]) return { ok: false, role, reason: "acknowledged" };
    if (!name) continue;
    const changed = name !== current.names[role];
    const prev = current.ids[role];
    const relink = editor.isAdmin && (prev === null || !active.has(prev));
    if (!changed && !relink) {
      ids[role] = prev;
      continue;
    }
    const resolved = resolveSignatoryUser(name, users);
    if (!editor.isAdmin && resolved !== null) {
      if (resolved === editor.id && !selfAssignmentAllowed(role, { isAdmin: false, isOwnForm })) return { ok: false, role, reason: "self" };
      if (role !== "creator" && subjects.has(resolved)) return { ok: false, role, reason: "subject" };
    }
    ids[role] = resolved;
  }
  return { ok: true, ids };
}

/**
 * Whether a save moves a box from one person to another (or to nobody): a stored link that is
 * replaced. Linking a box that had no link is not a change of person. The typed name can stay identical,
 * so this is checked on its own: a tick given by one account must not survive for another.
 */
export function signatoryLinkChanged(before: SignatoryUserIds, after: SignatoryUserIds): boolean {
  return ACK_ROLES.some((role) => before[role] !== null && after[role] !== before[role]);
}

// ---- A signatory box changes hands: what happens to its acknowledgements ----

export type RoleChangeKind = "assigned" | "replaced" | "removed" | "linked" | "relinked";
export type RoleChange = { role: AckRole; kind: RoleChangeKind; previousUserId: number | null; nextUserId: number | null };

/**
 * Which boxes a save changes, and how. `linked` is the only quiet one: the typed name is the same and the
 * box merely gained the link it never had (names typed before links existed). Anything else moves the box to
 * a different person or to nobody.
 */
export function describeRoleChanges(
  before: { names: Record<AckRole, string>; ids: SignatoryUserIds },
  next: { names: Record<AckRole, string>; ids: SignatoryUserIds }
): RoleChange[] {
  const out: RoleChange[] = [];
  for (const role of ACK_ROLES) {
    const nameChanged = before.names[role] !== next.names[role];
    const previousUserId = before.ids[role];
    const nextUserId = next.ids[role];
    if (!nameChanged && previousUserId === nextUserId) continue;
    let kind: RoleChangeKind;
    if (next.names[role] === "") kind = "removed";
    else if (before.names[role] === "") kind = "assigned";
    else if (nameChanged) kind = "replaced";
    else kind = previousUserId === null ? "linked" : "relinked";
    out.push({ role, kind, previousUserId, nextUserId });
  }
  return out;
}

/** The roles that have an acknowledgement in any year. */
export const ackedRolesOf = (byYear: AcksByYear): Set<AckRole> => {
  const roles = new Set<AckRole>();
  for (const acks of Object.values(byYear)) for (const role of ACK_ROLES) if (acks[role]) roles.add(role);
  return roles;
};

export type AckEvidence = {
  year: number;
  role: AckRole;
  at: string;
  /** Display name recorded at the time; evidence only, never used to decide anything. */
  by: string;
  byUserId: number | null;
  /** Why it was kept or removed. */
  reason: "assignment_changed" | "content_changed" | "matched" | "actor_unknown" | "actor_mismatch" | "version_unknown" | "version_changed" | "content_version_unavailable";
};

/**
 * Whether an acknowledgement given while a box had no link survives that box being linked to `linkedUserId`.
 * Only when the recorded actor IS that user (by id: a display name is not proof, and neither is an ambiguous or
 * missing one) and the content is still the content that was acknowledged. Otherwise the signatory ticks again.
 */
export function ackSurvivesLink(ack: Ack, linkedUserId: number, currentContentVersion: string | null): { keep: boolean; reason: AckEvidence["reason"] } {
  if (typeof ack.byUserId !== "number") return { keep: false, reason: "actor_unknown" };
  if (ack.byUserId !== linkedUserId) return { keep: false, reason: "actor_mismatch" };
  if (!ack.contentVersion) return { keep: false, reason: "version_unknown" };
  if (currentContentVersion === null) return { keep: false, reason: "content_version_unavailable" };
  if (ack.contentVersion !== currentContentVersion) return { keep: false, reason: "version_changed" };
  return { keep: true, reason: "matched" };
}

/**
 * Apply role changes to the stored acknowledgements. A box that moves to someone else, to nobody, or is newly
 * assigned loses its acknowledgement in every year. A box that only gained a link keeps an acknowledgement
 * only if ackSurvivesLink says so. `contentVersionOf(year)` is the current content fingerprint of that year's
 * form, or null when it could not be established. Returns the new acks and the evidence of what was removed or
 * kept, for the audit log.
 */
export function resolveAcksForRoleChanges(
  acks: AcksByYear,
  changes: RoleChange[],
  contentVersionOf: (year: number) => string | null
): { acks: AcksByYear; removed: AckEvidence[]; kept: AckEvidence[] } {
  const next: AcksByYear = {};
  for (const [year, byRole] of Object.entries(acks)) next[year] = { ...byRole };
  const removed: AckEvidence[] = [];
  const kept: AckEvidence[] = [];
  for (const change of changes) {
    for (const [yearKey, byRole] of Object.entries(next)) {
      const ack = byRole[change.role];
      if (!ack) continue;
      const year = Number(yearKey);
      const evidence = (reason: AckEvidence["reason"]): AckEvidence => ({ year, role: change.role, at: ack.at, by: ack.by, byUserId: ack.byUserId ?? null, reason });
      if (change.kind === "linked" && change.nextUserId !== null) {
        const verdict = ackSurvivesLink(ack, change.nextUserId, contentVersionOf(year));
        if (verdict.keep) {
          kept.push(evidence(verdict.reason));
          continue;
        }
        removed.push(evidence(verdict.reason));
      } else {
        removed.push(evidence("assignment_changed"));
      }
      delete byRole[change.role];
      if (Object.keys(byRole).length === 0) delete next[yearKey];
    }
  }
  return { acks: next, removed, kept };
}

type FormContent = { profile: Profile; entries?: ProjectEntries; rows?: SectionRows };

const comparable = (c: FormContent) =>
  JSON.stringify({
    profile: PROFILE_FIELDS.concat(PROFILE_DATE_FIELDS as never).map((f) => c.profile[f as keyof Profile]),
    entries: c.entries && Object.entries(c.entries).sort(([a], [b]) => a.localeCompare(b)),
    rows:
      c.rows &&
      Object.entries(c.rows)
        .map(([id, list]) => [id, list.map((r) => [r.text, r.hour, r.remark])] as const)
        .sort(([a], [b]) => a.localeCompare(b)),
  });

/**
 * A string that changes whenever anything a sign-off covers changes: the header, signatory names and
 * links, the dates, and the year's project hours and typed rows. The form sends it back with a tick, and
 * the server compares it under the person lock, so a tick given on a stale view of the form is refused.
 */
export function formFingerprint(c: FormContent & { signatoryUserIds: SignatoryUserIds }): string {
  return comparable(c) + JSON.stringify(ACK_ROLES.map((r) => c.signatoryUserIds[r]));
}

/**
 * The same without the signatory links: what the form SAYS, not who is linked to its boxes. An
 * acknowledgement records it, so a later link of a previously unlinked box can tell whether the
 * content is still the content that was acknowledged.
 */
export const contentFingerprint = (c: FormContent): string => comparable(c);

/**
 * Whether a save changes what was signed off: the header, signatory names and
 * dates, plus the year's project hours and typed rows when the save carries them.
 * The calendar toggle and the rows' source are not content.
 */
export function formContentChanged(previous: FormContent, next: FormContent): boolean {
  const parts = (c: FormContent): FormContent => ({
    profile: c.profile,
    entries: next.entries === undefined ? undefined : c.entries,
    rows: next.rows === undefined ? undefined : c.rows,
  });
  return comparable(parts(previous)) !== comparable(parts(next));
}

/** Remove one typed row from a section; the rows after it move up. An emptied section is dropped. */
export function removeSectionRow(rows: SectionRows, sectionId: string, index: number): SectionRows {
  const list = (rows[sectionId] ?? []).filter((_, i) => i !== index);
  const next = { ...rows };
  if (list.length > 0) next[sectionId] = list;
  else delete next[sectionId];
  return next;
}
