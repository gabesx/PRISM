"use client";

import { IN_PROGRESS_QUALITY_TITLE } from "@/lib/performance/inProgressQuality";
import { APP_TIMEZONE } from "@/lib/performance/dates";
import { DEFAULT_WORKING_PREFS, WORKING_PREFS_KEY, parseWorkingPrefs, serializeWorkingPrefs } from "@/lib/performance/workingHoursPrefs";
import { LUNCH, WORKING_PRESETS, formatTimeOfDay, parseWindow, skipDaysOf, type HoursFlag, type Window, type WorkingMode } from "@/lib/performance/workingHours";
import WorkingHoursToggle from "@/components/performance/WorkingHoursToggle";
import { useEffect, useId, useRef, useState } from "react";
import ListModal from "@/components/performance/ListModal";
import { CalendarFileError, likelyOwnCalendar, readCalendarFile, type CalendarFileEntry } from "@/lib/performance/calendarFile";
import { rowsToCsv } from "@/lib/performance/csvText";
import { parseCalendarToSectionRows } from "@/lib/performance/icalendar";
import { printElement } from "@/lib/performance/printForm";
import WorkloadAnalysisTemplate from "@/components/performance/WorkloadAnalysisTemplate";
import {
  addSectionRow,
  buildAnalysisCsvRows,
  type MonthsBasis,
  defaultTemplate,
  hoursPerStoryPointFor,
  monthsInFilter,
  projectOnlyTemplate,
  projectRowHours,
  removeSectionRow,
  standardItemsFor,
  emptyProfile,
  type AckRole,
  type Acks,
  type LeaveSummary,
  type Profile,
  type ProjectEntries,
  issueProgressHours,
  moveHoursFlag,
  officeWindowOf,
  type ProgressView,
  type ProjectRow,
  type SectionRow,
  type SectionRows,
  type TemplateConfig,
  type WorkHoursBasis,
  workHoursRows,
  workSummary,
} from "@/lib/performance/workloadAnalysis";
import CapacityEffortPanel, { CoverageLine, EpicEffortBlock } from "@/components/performance/CapacityEffortPanel";
import { capacityEffort, effortMetrics, effortViewOf, periodOf, projectCapacityHours } from "@/lib/performance/capacityEffort";

/** "Sat, Mar 14, 2026, 9:12 AM" in the application's time zone, so the weekday matches the Weekend flag the server computed. */
const fmtMoved = (iso: string): string =>
  new Date(iso).toLocaleString("en-US", { weekday: "short", month: "short", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: APP_TIMEZONE });

/** "08:00–17:00". */
const windowText = (w: Window): string => `${formatTimeOfDay(w.startMin)}–${formatTimeOfDay(w.endMin)}`;

/**
 * One In Progress date in the epic popup: when it happened, flagged when it fell on a weekend (Weekend) or, on a weekday,
 * outside the office hours being counted (Before hours / After hours).
 */
function MovedAt({
  iso,
  weekend,
  hoursFlag,
  minute,
  office,
  fallback,
}: {
  iso?: string;
  weekend?: boolean;
  hoursFlag?: HoursFlag | null;
  minute?: number;
  office: Window;
  fallback: React.ReactNode;
}) {
  if (!iso) return <>{fallback}</>;
  const at = minute === undefined ? "" : `Moved at ${formatTimeOfDay(minute)}, `;
  return (
    <>
      {fmtMoved(iso)}
      {weekend && (
        <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800" title="This happened on a Saturday or Sunday">
          Weekend
        </span>
      )}
      {hoursFlag && (
        <span
          className="ml-1.5 rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-800"
          title={`${at}${hoursFlag === "after" ? "after" : "before"} office hours (${windowText(office)})`}
        >
          {hoursFlag === "after" ? "After hours" : "Before hours"}
        </span>
      )}
    </>
  );
}

type Person = { id: number; name: string };
type ApiResponse = {
  success: boolean;
  message?: string;
  people: Person[];
  /** How many visible people are left out because they were not employed in the year. */
  notEmployedHidden?: number;
  /** Who to open on when no one is picked: the viewer's own person, else the first listed. */
  defaultPerson?: number | null;
  /** The person the data is for (an account merged into someone opens on them), and the accounts merged into them. */
  person?: number | null;
  mergedAliases?: { id: number; name: string }[];
  project: ProjectRow[] | null;
  projectEntries: ProjectEntries;
  acks: Acks;
  ackAllowed: Record<AckRole, boolean> | null;
  formVersion: string | null;
  /** Signatories with a name but no linked account, and whether this viewer (an admin) can link them by saving. */
  unlinkedSignatories?: AckRole[];
  canLinkSignatories?: boolean;
  /** Capacity and effort (panel and epic figures) is shown to admins and managers only. */
  canViewCapacityEffort?: boolean;
  calendar: CalendarStatus | null;
  leave: LeaveSummary | null;
  today: string;
  holidays: string[];
  cutiBersama?: string[];
  jiraBrowseBase: string | null;
  sectionRows: SectionRows;
  profile: Profile | null;
  template: TemplateConfig;
};

const PROJECT_ONLY_KEY = "workload-analysis.project-only";

const SELECT =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400";

type CalendarStatus = {
  available: boolean;
  connected: boolean;
  lastFetchedAt: string | null;
  lastError: string | null;
};

type ImportStats = {
  events: number;
  imported: number;
  skippedOneOff: number;
  skippedAllDay: number;
  skippedCancelled: number;
  skippedUnsupported: number;
  skippedOutsideYear: number;
  skippedTooLong: number;
  skippedDeclined: number;
  combined: number;
};

function describeImport(s: ImportStats): string {
  const skipped = [
    [s.skippedOneOff, "one-off"],
    [s.skippedAllDay, "all-day"],
    [s.skippedCancelled, "cancelled"],
    [s.skippedUnsupported, "unsupported repeat"],
    [s.skippedOutsideYear, "outside the year"],
    [s.skippedTooLong, "longer than 12 h (on-call, travel)"],
    [s.skippedDeclined, "declined"],
    [s.combined, "combined into an 'Other' row"],
  ]
    .filter(([n]) => (n as number) > 0)
    .map(([n, label]) => `${n} ${label}`);
  return `Imported ${s.imported} recurring event${s.imported === 1 ? "" : "s"}${skipped.length ? `; skipped ${skipped.join(", ")}` : ""}. Review, then Save details.`;
}

export default function WorkloadAnalysisView({
  currentYear,
  canManageCalendars = false,
  initialYear,
  initialPerson = "",
  initialProjectOnly,
}: {
  currentYear: number;
  canManageCalendars?: boolean;
  /** From the overview's "Open" link. */
  initialYear?: number;
  initialPerson?: string;
  /** From ?view=project / full; undefined means use this browser's last choice. */
  initialProjectOnly?: boolean;
}) {
  const personId = useId();
  const yearId = useId();
  const [person, setPerson] = useState(initialPerson);
  const [year, setYear] = useState(initialYear ?? currentYear);
  const [people, setPeople] = useState<Person[]>([]);
  const [project, setProject] = useState<ProjectRow[]>([]);
  const [template, setTemplate] = useState<TemplateConfig>(defaultTemplate);
  const [profile, setProfile] = useState<Profile>(emptyProfile);
  const [entries, setEntries] = useState<ProjectEntries>({});
  const [acks, setAcks] = useState<Acks>({});
  const [ackAllowed, setAckAllowed] = useState<Record<AckRole, boolean> | null>(null);
  const [canViewCapacity, setCanViewCapacity] = useState(false);
  const [ackBusy, setAckBusy] = useState<AckRole | null>(null);
  // Which version of the form this view shows; sent with a tick so a tick on an out-of-date view is refused.
  const [formVersion, setFormVersion] = useState<string | null>(null);
  const [unlinked, setUnlinked] = useState<AckRole[]>([]);
  const [canLink, setCanLink] = useState(false);
  const [sectionRows, setSectionRows] = useState<SectionRows>({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [openEpic, setOpenEpic] = useState<ProjectRow | null>(null);
  // The epic popup's Hours column, expanded to also show the In Progress hours.
  const [issueHoursOpen, setIssueHoursOpen] = useState(false);
  // How In Progress time is counted, for the form and the epic popup alike: elapsed wall-clock, or only working time
  // (Mon-Fri, 08-17 or 09-18, lunch optional). One choice drives both, so the two never disagree.
  const [workMode, setWorkMode] = useState<WorkingMode>(DEFAULT_WORKING_PREFS.mode);
  const [skipLunch, setSkipLunch] = useState(DEFAULT_WORKING_PREFS.skipLunch);
  const [customStart, setCustomStart] = useState(DEFAULT_WORKING_PREFS.customStart); // the editable window of the Custom mode
  const [customEnd, setCustomEnd] = useState(DEFAULT_WORKING_PREFS.customEnd);
  const [skipHolidays, setSkipHolidays] = useState(DEFAULT_WORKING_PREFS.skipHolidays);
  const [skipCutiBersama, setSkipCutiBersama] = useState(DEFAULT_WORKING_PREFS.skipCutiBersama);
  const [holidays, setHolidays] = useState<string[]>([]);
  const [cutiBersama, setCutiBersama] = useState<string[]>([]);
  const customWindow = parseWindow(customStart, customEnd); // null while it is not a start before an end
  const [formHoursOpen, setFormHoursOpen] = useState(false); // the form's expanded Hour column (story points beside In Progress)
  const skipDays = skipHolidays ? skipDaysOf(holidays, cutiBersama, skipCutiBersama) : undefined;
  const progressView: ProgressView = { mode: workMode, skipLunch, custom: customWindow, skipDays };
  const office = officeWindowOf(progressView); // the window the before/after-hours flag is judged against
  const chooseWorkMode = (m: WorkingMode) => {
    setWorkMode(m);
    if (m !== "elapsed") {
      // the choice only means something next to the In progress figures, so show them
      setIssueHoursOpen(true);
      setFormHoursOpen(true);
    }
  };
  /** One issue's In Progress hours under the chosen mode; null = unknown (history not stored), never a zero. */
  const progressHours = (i: Parameters<typeof issueProgressHours>[0]): number | null => issueProgressHours(i, progressView);
  // This browser remembers the choice. It is read once after mount (not during render, so the server HTML matches) and saved on every change after that.
  const prefsLoaded = useRef(false);
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const p = parseWorkingPrefs(window.localStorage.getItem(WORKING_PREFS_KEY));
        setWorkMode(p.mode);
        setSkipLunch(p.skipLunch);
        setCustomStart(p.customStart);
        setCustomEnd(p.customEnd);
        setSkipHolidays(p.skipHolidays);
        setSkipCutiBersama(p.skipCutiBersama);
        if (p.mode !== "elapsed") {
          setIssueHoursOpen(true);
          setFormHoursOpen(true);
        }
      } catch {
        /* storage unavailable (private window, blocked): keep the defaults */
      }
      prefsLoaded.current = true;
    }, 0);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (!prefsLoaded.current) return;
    try {
      window.localStorage.setItem(WORKING_PREFS_KEY, serializeWorkingPrefs({ mode: workMode, skipLunch, customStart, customEnd, skipHolidays, skipCutiBersama }));
    } catch {
      /* storage unavailable or full: the choice just lasts until reload */
    }
  }, [workMode, skipLunch, customStart, customEnd, skipHolidays, skipCutiBersama]);
  const [jiraBase, setJiraBase] = useState<string | null>(null);
  const [calendar, setCalendar] = useState<CalendarStatus | null>(null);
  const [leave, setLeave] = useState<LeaveSummary | null>(null);
  const [today, setToday] = useState<string | undefined>(undefined);
  const [calUrl, setCalUrl] = useState("");
  const [calBusy, setCalBusy] = useState(false);
  const [calMsg, setCalMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [skipEmptyRows, setSkipEmptyRows] = useState(true);
  const [monthsBasis, setMonthsBasis] = useState<MonthsBasis>("running");
  const [fileEntries, setFileEntries] = useState<CalendarFileEntry[] | null>(null);
  const [fileChoice, setFileChoice] = useState(0);
  const [copyBusy, setCopyBusy] = useState(false);
  const [copyMsg, setCopyMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [projectOnly, setProjectOnly] = useState(initialProjectOnly ?? true);
  const [includeNotEmployed, setIncludeNotEmployed] = useState(false);
  const [notEmployedHidden, setNotEmployedHidden] = useState(0);
  // Set when the year is changed, so the person is dropped if they were not employed that year.
  const dropIfNotListed = useRef(false);
  const [mergedAliases, setMergedAliases] = useState<{ id: number; name: string }[]>([]);
  // Open on a person (the viewer, else the first listed) instead of an empty form, once; not again if they clear it.
  const autoPick = useRef(initialPerson === "");
  const [workBasis, setWorkBasis] = useState<WorkHoursBasis>("included");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // No ?view in the address: start from what this browser last chose (deferred, like the loads below).
  useEffect(() => {
    if (initialProjectOnly !== undefined) return;
    const t = setTimeout(() => {
      try {
        if (window.localStorage.getItem(PROJECT_ONLY_KEY) === "0") setProjectOnly(false); // on unless this browser last chose the whole form
      } catch {
        /* storage blocked: the full form is the default */
      }
    }, 0);
    return () => clearTimeout(t);
  }, [initialProjectOnly]);

  function changeProjectOnly(next: boolean) {
    setProjectOnly(next);
    try {
      window.localStorage.setItem(PROJECT_ONLY_KEY, next ? "1" : "0");
    } catch {
      /* ignore */
    }
    const url = new URL(window.location.href);
    url.searchParams.set("view", next ? "project" : "full");
    window.history.replaceState(window.history.state, "", url);
  }

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ year: String(year) });
    if (person) params.set("person", person);
    if (includeNotEmployed) params.set("include_not_employed", "true");
    // Defer so the state updates below are not synchronous inside the effect.
    const t = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/performance/workload-analysis?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const data: ApiResponse = await res.json();
        if (!res.ok || !data.success) {
          setError(data.message ?? "Failed to load workload analysis.");
          setProject([]);
        } else {
          setPeople(data.people);
          setNotEmployedHidden(data.notEmployedHidden ?? 0);
          setMergedAliases(data.mergedAliases ?? []);
          // An account merged into someone opens on that person.
          if (data.person != null && person !== "" && String(data.person) !== person) setPerson(String(data.person));
          const gone = dropIfNotListed.current && person !== "" && !data.people.some((p) => String(p.id) === person);
          dropIfNotListed.current = false;
          if (gone || (person === "" && autoPick.current)) {
            autoPick.current = false;
            setPerson(data.defaultPerson != null ? String(data.defaultPerson) : "");
          }
          setProject(data.project ?? []);
          setTemplate(data.template);
          setJiraBase(data.jiraBrowseBase);
          // Status (never the address) comes with the same response — no second round trip.
          setCalendar(data.calendar ?? null);
          setLeave(data.leave ?? null);
          setHolidays(data.holidays ?? []);
          setCutiBersama(data.cutiBersama ?? []);
          setToday(data.today);
          setCalMsg(null);
          setProfile(data.profile ?? emptyProfile());
          setEntries(data.projectEntries ?? {});
          setAcks(data.acks ?? {});
          setAckAllowed(data.ackAllowed ?? null);
          setFormVersion(data.formVersion ?? null);
          setUnlinked(data.unlinkedSignatories ?? []);
          setCanLink(data.canLinkSignatories === true);
          setCanViewCapacity(data.canViewCapacityEffort === true);
          setCopyMsg(null);
          setSectionRows(data.sectionRows ?? {});
          setDirty(false);
          setSaveStatus(null);
        }
      } catch (e) {
        if ((e as Error).name !== "AbortError") setError("Network error. Please try again.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 0);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [person, year, includeNotEmployed]);

  // Keep the address in step with the filters, so a copied link opens the same person and year.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (person) url.searchParams.set("person", person);
    else url.searchParams.delete("person");
    url.searchParams.set("year", String(year));
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  }, [person, year]);

  const years = Array.from({ length: Math.max(4, currentYear - year + 1) }, (_, i) => currentYear - i);


  async function calendarRequest(method: "PUT" | "DELETE") {
    setCalBusy(true);
    setCalMsg(null);
    try {
      const res = await fetch(
        `/api/performance/workload-analysis/calendar${method === "DELETE" ? `?person=${person}` : ""}`,
        {
          method,
          headers: { "Content-Type": "application/json" },
          body: method === "PUT" ? JSON.stringify({ person: Number(person), url: calUrl }) : undefined,
        }
      );
      const data = await res.json();
      if (!res.ok || !data.success) {
        setCalMsg({ ok: false, text: data.message ?? "Could not update the calendar." });
      } else {
        setCalendar(data.calendar);
        setCalUrl("");
        setCalMsg({ ok: true, text: method === "PUT" ? "Calendar address saved." : "Calendar removed." });
      }
    } catch {
      setCalMsg({ ok: false, text: "Network error. Please try again." });
    } finally {
      setCalBusy(false);
    }
  }

  // Meetings change year to year but mostly not by much: start this year from last year's rows.
  async function copyPreviousYear() {
    const hasTyped = Object.values(sectionRows).some((rows) => rows.some((r) => r.text || r.hour !== null));
    if (hasTyped && !window.confirm(`Replace the Daily to Year rows for ${year} with the rows from ${year - 1}?`)) return;
    setCopyBusy(true);
    setCopyMsg(null);
    try {
      const res = await fetch(`/api/performance/workload-analysis/previous-rows?person=${person}&year=${year}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setCopyMsg({ ok: false, text: data.message ?? "Could not read last year's rows." });
      } else if (data.count === 0) {
        setCopyMsg({ ok: true, text: `Nothing was saved for ${data.fromYear}.` });
      } else {
        setSectionRows(data.sections as SectionRows);
        setDirty(true);
        setSaveStatus(null);
        setCopyMsg({ ok: true, text: `Copied ${data.count} row${data.count === 1 ? "" : "s"} from ${data.fromYear}. Review, then Save details.` });
      }
    } catch {
      setCopyMsg({ ok: false, text: "Network error. Please try again." });
    } finally {
      setCopyBusy(false);
    }
  }

  // Shared by the live calendar and a picked file: show the rows (nothing is saved yet).
  function applyImport(sections: SectionRows, stats: ImportStats): boolean {
    const hasTyped = Object.values(sectionRows).some((rows) => rows.some((r) => r.text || r.hour !== null));
    if (hasTyped && !window.confirm(`Replace the Daily to Year rows for ${year} with the calendar's recurring events?`)) return false;
    setSectionRows(sections);
    setDirty(true);
    setSaveStatus(null);
    setCalMsg({ ok: true, text: describeImport(stats) });
    return true;
  }

  // A calendar file (.ics, or a .zip of them) is read here in the browser; it is never uploaded.
  async function onFilePicked(file: File | undefined) {
    if (!file) return;
    setCalBusy(true);
    setCalMsg(null);
    setFileEntries(null);
    try {
      const entries = await readCalendarFile(file);
      if (entries.length === 1) {
        const { sections, stats } = parseCalendarToSectionRows(entries[0].text, year);
        applyImport(sections, stats);
      } else {
        setFileEntries(entries);
        setFileChoice(likelyOwnCalendar(entries));
      }
    } catch (e) {
      setCalMsg({ ok: false, text: e instanceof CalendarFileError ? e.message : "Could not read that file." });
    } finally {
      setCalBusy(false);
    }
  }

  function importChosenFileCalendar() {
    const entry = fileEntries?.[fileChoice];
    if (!entry) return;
    const { sections, stats } = parseCalendarToSectionRows(entry.text, year);
    if (applyImport(sections, stats)) setFileEntries(null);
  }

  async function importFromCalendar() {
    const hasTyped = Object.values(sectionRows).some((rows) => rows.some((r) => r.text || r.hour !== null));
    if (hasTyped && !window.confirm(`Replace the Daily to Year rows for ${year} with the calendar's recurring events?`)) return;
    setCalBusy(true);
    setCalMsg(null);
    try {
      const res = await fetch("/api/performance/workload-analysis/calendar/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ person: Number(person), year }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setCalMsg({ ok: false, text: data.message ?? "Calendar import failed." });
      } else {
        setSectionRows(data.sections as SectionRows);
        setDirty(true);
        setSaveStatus(null);
        setCalMsg({ ok: true, text: describeImport(data.stats as ImportStats) });
        setCalendar((c) => (c ? { ...c, lastFetchedAt: new Date().toISOString(), lastError: null } : c));
      }
    } catch {
      setCalMsg({ ok: false, text: "Network error. Please try again." });
    } finally {
      setCalBusy(false);
    }
  }

  const hoursPerSp = hoursPerStoryPointFor(template, year);
  const standardItems = standardItemsFor(template, profile, year);
  // Capacity vs effort: the same work summary the form uses, for the days that really passed.
  const capSummary =
    person && leave && project.length > 0
      ? { ...workSummary({ year, today: today ?? new Date().toLocaleDateString("en-CA"), firstJoin: profile.firstJoin, resignDate: profile.resignDate, holidays, leaveDates: leave.dates ?? [] }), hoursTaken: Math.round(project.reduce((sum, r) => sum + projectRowHours(r, entries, hoursPerSp), 0) * 100) / 100 }
      : null;
  const capPeriod = capSummary ? periodOf(capSummary) : null;
  // The new comparisons count under the page's mode plus recorded leave days left out (as capacity does); the legacy figures keep progressView.
  const effortView = effortViewOf(progressView, leave?.dates ?? []);
  const capMetrics = capSummary ? capacityEffort({ rows: project, entries, hoursPerSp, view: effortView, period: capPeriod, capacityHours: projectCapacityHours(capSummary), rules: { skipHolidays, skipCutiBersama }, scope: { from: `${year}-01-01`, to: [`${year}-12-31`, today ?? new Date().toLocaleDateString("en-CA")].sort()[0] } }) : null;
  const capRows = capSummary ? workHoursRows(capSummary, monthsInFilter(year, new Date(), monthsBasis, profile), workBasis) : null;
  const personName = people.find((p) => String(p.id) === person)?.name ?? "";
  const fileBase = `analisa-beban-kerja_${personName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "person"}_${year}`;

  // A tick is saved the moment it is clicked (and records who and when); it never rides on Save details.
  async function changeAck(role: AckRole, acknowledged: boolean) {
    setAckBusy(role);
    setSaveStatus(null);
    try {
      const res = await fetch("/api/performance/workload-analysis/ack", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ person: Number(person), year, role, acknowledged, formVersion }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) setSaveStatus(data.message ?? "Could not update the acknowledgement.");
      else setAcks(data.acks);
    } catch {
      setSaveStatus("Network error. Please try again.");
    } finally {
      setAckBusy(null);
    }
  }

  // Both downloads use what is on screen, saved or not.
  function downloadCsv() {
    const periodSummary =
      projectOnly && leave
        ? workSummary({ year, today: today ?? new Date().toLocaleDateString("en-CA"), firstJoin: profile.firstJoin, resignDate: profile.resignDate, holidays, leaveDates: leave.dates ?? [] })
        : null;
    const rows = buildAnalysisCsvRows({
      personName,
      year,
      profile,
      template: projectOnly ? projectOnlyTemplate(template) : template,
      sectionRows,
      projectRows: project,
      projectEntries: entries,
      acks,
      standardItems,
      skipEmptyRows,
      basis: monthsBasis,
      workBasis,
      leave: leave ?? undefined,
      summary: periodSummary
        ? {
            ...periodSummary,
            hoursTaken: Math.round(project.reduce((sum, r) => sum + projectRowHours(r, entries, hoursPerSp), 0) * 100) / 100,
          }
        : undefined,
    });
    const url = URL.createObjectURL(new Blob([rowsToCsv(rows)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileBase}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Switching person or year reloads the form, which would drop unsaved edits.
  const confirmDiscard = () => !dirty || window.confirm("Discard your unsaved changes?");

  async function save() {
    setSaving(true);
    setSaveStatus(null);
    try {
      const res = await fetch("/api/performance/workload-analysis/profile", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ person: Number(person), profile, year, project: entries, sections: sectionRows }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setSaveStatus(data.message ?? "Could not save.");
      } else {
        setProfile(data.profile);
        if (data.acks) setAcks(data.acks);
        setEntries(data.project ?? entries);
        setSectionRows(data.sections ?? sectionRows);
        setDirty(false);
        setSaveStatus(
          data.acksToRenew > 0
            ? `Saved. ${data.acksToRenew} earlier acknowledgement${data.acksToRenew === 1 ? "" : "s"} could not be verified now that the signatory is linked, so they must be given again.`
            : data.acksCleared
              ? "Saved. The sign-offs for this year were cleared because the form changed."
              : "Saved."
        );
        if (data.ackAllowed) setAckAllowed(data.ackAllowed); // the names just saved decide who may tick
        if (data.formVersion) setFormVersion(data.formVersion);
        setUnlinked(data.unlinkedSignatories ?? []);
      }
    } catch {
      setSaveStatus("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="bg-white rounded-xl shadow-sm px-6 py-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="grid flex-1 gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <div>
            <label htmlFor={yearId} className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Project year (1 Jan – 31 Dec)
            </label>
            <select id={yearId} value={year} onChange={(e) => {
                if (confirmDiscard()) {
                  dropIfNotListed.current = true;
                  setYear(Number(e.target.value));
                }
              }}
              className={SELECT}
            >
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={personId} className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">
              Person
            </label>
            <select id={personId} value={person} onChange={(e) => {
                if (confirmDiscard()) setPerson(e.target.value);
              }}
              className={SELECT}
            >
              <option value="">Select a person…</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <label className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-500">
              <input type="checkbox" checked={includeNotEmployed} onChange={(e) => setIncludeNotEmployed(e.target.checked)} className="h-3.5 w-3.5 accent-violet-600" />
              Include people not employed in {year}
              {!includeNotEmployed && notEmployedHidden > 0 ? <span className="text-slate-400">({notEmployedHidden} hidden)</span> : null}
            </label>
            {mergedAliases.length > 0 && (
              <p className="mt-1 text-xs text-violet-700">
                Also counts {mergedAliases.map((a) => a.name).join(", ")} (merged account{mergedAliases.length === 1 ? "" : "s"}: their issues and leave).
              </p>
            )}
          </div>
          <fieldset>
            <legend className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500">Project hours per month averaged over</legend>
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-300 text-sm">
              {(
                [
                  ["running", "Running (months so far)"],
                  ["year", "Full year (12)"],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className={`cursor-pointer whitespace-nowrap px-3 py-2 focus-within:ring-2 focus-within:ring-indigo-400 ${monthsBasis === value ? "bg-indigo-600 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}
                >
                  <input
                    type="radio"
                    name="months-basis"
                    value={value}
                    checked={monthsBasis === value}
                    onChange={() => setMonthsBasis(value)}
                    className="sr-only"
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        <div className="rounded-xl bg-violet-50/50 px-4 py-3 ring-1 ring-violet-100 lg:w-80 lg:shrink-0">
          <div className="flex items-start gap-3">
            <button
              type="button"
              role="switch"
              aria-checked={projectOnly}
              aria-labelledby="wa-project-only-label"
              onClick={() => changeProjectOnly(!projectOnly)}
              className={`relative mt-0.5 inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-violet-400 ${
                projectOnly ? "bg-violet-600" : "bg-slate-300"
              }`}
            >
              <span className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${projectOnly ? "translate-x-6" : "translate-x-1"}`} />
            </button>
            <div>
              <span id="wa-project-only-label" className="text-sm font-bold text-slate-900">Show only PROJECT BASIC</span>
              <p className="mt-0.5 text-xs text-slate-500">
                {projectOnly
                  ? "Daily to Year and the calendar import are hidden; totals and downloads count PROJECT BASIC only."
                  : "Off: the whole form, with Daily to Year and the calendar import."}
              </p>
            </div>
          </div>
        </div>
        </div>
        <p className="mt-3 text-xs text-slate-500">
          People listed follow your visibility scope from Settings → User Management. PROJECT BASIC lists the
          epics/parents of the selected person&rsquo;s assigned Jira issues in that year. The Daily to Year rows and project hours
          are kept separately for each year, since meetings change from one year to the next.
        </p>
      </div>

      {person && !projectOnly && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl bg-white px-6 py-4 shadow-sm">
          <button
            type="button"
            role="switch"
            aria-checked={profile.useCalendar}
            aria-labelledby="wa-use-calendar-label"
            onClick={() => {
              setProfile({ ...profile, useCalendar: !profile.useCalendar });
              setDirty(true);
              setSaveStatus(null);
            }}
            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
              profile.useCalendar ? "bg-indigo-600" : "bg-slate-300"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                profile.useCalendar ? "translate-x-6" : "translate-x-1"
              }`}
            />
          </button>
          <span id="wa-use-calendar-label" className="text-sm font-medium text-slate-800">
            Fill Daily–Year from Google Calendar
          </span>
          <span className="text-xs text-slate-500">
            {profile.useCalendar
              ? "On — connect a calendar below, then import. Save details to remember this."
              : "Off — type the Daily to Year rows by hand."}
          </span>
          <button
            type="button"
            onClick={copyPreviousYear}
            disabled={copyBusy || year <= 2001}
            className="ml-auto rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            {copyBusy ? "Copying…" : `Copy rows from ${year - 1}`}
          </button>
          {copyMsg && (
            <span role={copyMsg.ok ? "status" : "alert"} className={`basis-full text-xs font-medium ${copyMsg.ok ? "text-slate-600" : "text-red-600"}`}>
              {copyMsg.text}
            </span>
          )}
        </div>
      )}

      {person && !projectOnly && profile.useCalendar && (
        <div className="bg-white rounded-xl shadow-sm px-6 py-5 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold text-slate-900">Google Calendar</h2>
            {!calendar ? null : !calendar.available ? (
              <span className="text-xs text-amber-700">
                Calendar storage isn&rsquo;t set up yet (database migration pending).
              </span>
            ) : calendar.connected ? (
              <>
                <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-700">
                  Connected
                </span>
                {calendar.lastFetchedAt && (
                  <span className="text-xs text-slate-500">
                    last read {new Date(calendar.lastFetchedAt).toLocaleString()}
                  </span>
                )}
                {calendar.lastError && <span className="text-xs text-red-600">{calendar.lastError}</span>}
                <button
                  type="button"
                  onClick={importFromCalendar}
                  disabled={calBusy}
                  className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                >
                  {calBusy ? "Reading…" : "Fill Daily–Year from calendar"}
                </button>
              </>
            ) : (
              <span className="text-xs text-slate-500">No calendar connected for this person.</span>
            )}
          </div>
          {calendar?.available && canManageCalendars && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-[16rem] flex-1">
                <label htmlFor="wa-cal-url" className="block text-xs font-medium text-slate-600 mb-1">
                  Secret address in iCal format (Calendar settings → Integrate calendar)
                </label>
                <input
                  id="wa-cal-url"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={calUrl}
                  onChange={(e) => setCalUrl(e.target.value)}
                  placeholder="https://calendar.google.com/calendar/ical/…/private-…/basic.ics"
                  className={SELECT}
                />
              </div>
              <button
                type="button"
                onClick={() => calendarRequest("PUT")}
                disabled={calBusy || !calUrl.trim()}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
              >
                {calendar.connected ? "Replace address" : "Save address"}
              </button>
              {calendar.connected && (
                <button
                  type="button"
                  onClick={() => calendarRequest("DELETE")}
                  disabled={calBusy}
                  className="rounded-lg border border-red-200 px-4 py-2 text-sm text-red-700 hover:bg-red-50 disabled:opacity-60"
                >
                  Remove
                </button>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-3">
            <label htmlFor="wa-cal-file" className="text-xs font-medium text-slate-600">
              No link? Import from a file (.ics, or the .zip from Google Calendar&rsquo;s export):
            </label>
            <input
              id="wa-cal-file"
              type="file"
              accept=".ics,.zip,text/calendar,application/zip"
              disabled={calBusy}
              onChange={(e) => {
                void onFilePicked(e.target.files?.[0]);
                e.target.value = ""; // picking the same file again should still fire
              }}
              className="text-xs text-slate-600 file:mr-3 file:rounded-lg file:border file:border-slate-300 file:bg-white file:px-3 file:py-1.5 file:text-xs file:text-slate-700 hover:file:bg-slate-50"
            />
            <span className="text-xs text-slate-400">Read in your browser, never uploaded.</span>
          </div>
          {fileEntries && (
            <fieldset className="space-y-1.5 rounded-lg border border-slate-200 px-4 py-3">
              <legend className="px-1 text-xs font-medium text-slate-600">That file holds {fileEntries.length} calendars. Which is this person&rsquo;s?</legend>
              {fileEntries.map((entry, i) => (
                <label key={`${entry.name}-${i}`} className="flex cursor-pointer items-center gap-2 text-sm text-slate-700">
                  <input type="radio" name="wa-cal-choice" checked={fileChoice === i} onChange={() => setFileChoice(i)} className="accent-indigo-600" />
                  <span>{entry.calendarName ?? entry.name}</span>
                  <span className="text-xs text-slate-400">{entry.events} events</span>
                </label>
              ))}
              <div className="flex gap-2 pt-1">
                <button type="button" onClick={importChosenFileCalendar} className="rounded-lg bg-indigo-600 px-4 py-1.5 text-sm font-semibold text-white hover:bg-indigo-700">
                  Import this calendar
                </button>
                <button type="button" onClick={() => setFileEntries(null)} className="rounded-lg border border-slate-300 px-4 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
                  Cancel
                </button>
              </div>
            </fieldset>
          )}
          {calMsg && (
            <p role={calMsg.ok ? "status" : "alert"} className={`text-xs font-medium ${calMsg.ok ? "text-slate-600" : "text-red-600"}`}>
              {calMsg.text}
            </p>
          )}
          <p className="text-xs text-slate-500">
            Only recurring, timed events are used: how often one repeats picks the section, its length is the
            hour, its title the description. The secret address is stored encrypted and never shown again.
          </p>
        </div>
      )}

      <div role="status" className="sr-only">{loading ? "Loading…" : ""}</div>
      {error && (
        <div role="alert" className="bg-white rounded-xl shadow-sm px-6 py-4 text-sm text-red-600">
          {error}
        </div>
      )}

      {person && project.length > 0 && (
        <div className="rounded-xl bg-white px-4 py-3 shadow-sm print:hidden">
          <WorkingHoursToggle mode={workMode} skipLunch={skipLunch} customStart={customStart} customEnd={customEnd} customValid={customWindow !== null} onMode={chooseWorkMode} onSkipLunch={setSkipLunch} onCustomStart={setCustomStart} onCustomEnd={setCustomEnd} skipHolidays={skipHolidays} skipCutiBersama={skipCutiBersama} onSkipHolidays={setSkipHolidays} onSkipCutiBersama={setSkipCutiBersama} />
        </div>
      )}

      {canViewCapacity && capSummary && capMetrics && (
        <CapacityEffortPanel
          m={capMetrics}
          workingDays={capSummary.realWorkingDays}
          periodText={capPeriod ? `${capPeriod.from} to ${capPeriod.to}` : "no period"}
          modeText={workMode === "elapsed" ? "elapsed (24/7)" : workMode === "custom" ? (customWindow ? windowText(customWindow) : "custom window not valid") : WORKING_PRESETS[workMode].label}
          manHours={capRows ? { expected: capRows.manHours.expected, taken: capRows.manHours.taken } : null}
          workHours={capRows ? { expected: capRows.workHours.expected, taken: capRows.workHours.taken } : null}
          year={year}
        />
      )}

      <div className={loading ? "opacity-60" : ""}>
        <WorkloadAnalysisTemplate
          progressView={progressView}
          hoursOpen={formHoursOpen}
          onHoursOpenChange={setFormHoursOpen}
          projectRows={project}
          onProjectOpen={setOpenEpic}
          projectEntries={entries}
          onProjectEntryChange={
            person
              ? (key, patch) => {
                  setEntries((prev) => {
                    const cur = prev[key] ?? { hour: null, remark: "" };
                    return { ...prev, [key]: { hour: patch.hour !== undefined ? patch.hour : cur.hour, remark: patch.remark ?? cur.remark } };
                  });
                  setDirty(true);
                  setSaveStatus(null);
                }
              : undefined
          }
          sectionRows={sectionRows}
          onSectionRowChange={
            person
              ? (sectionId, index, patch: Partial<SectionRow>) => {
                  setSectionRows((prev) => {
                    const list = [...(prev[sectionId] ?? [])];
                    while (list.length <= index) list.push({ text: "", hour: null, remark: "" });
                    list[index] = { ...list[index], ...patch };
                    return { ...prev, [sectionId]: list };
                  });
                  setDirty(true);
                  setSaveStatus(null);
                }
              : undefined
          }
          onSectionRowRemove={
            person
              ? (sectionId, index) => {
                  setSectionRows((prev) => removeSectionRow(prev, sectionId, index));
                  setDirty(true);
                  setSaveStatus(null);
                }
              : undefined
          }
          onSectionRowAdd={
            person
              ? (sectionId, visibleCount) => {
                  setSectionRows((prev) => addSectionRow(prev, sectionId, visibleCount));
                }
              : undefined
          }
          template={template}
          standardItems={standardItems}
          year={year}
          monthsBasis={monthsBasis}
          acks={acks}
          ackAllowed={ackAllowed}
          ackBusy={ackBusy}
          onAckChange={person ? changeAck : undefined}
          projectOnly={projectOnly}
          workBasis={workBasis}
          onWorkBasisChange={setWorkBasis}
          leave={person ? leave : null}
          holidays={holidays}
          today={today}
          profile={profile}
          onProfileChange={
            person
              ? (next) => {
                  setProfile(next);
                  setDirty(true);
                  setSaveStatus(null);
                }
              : undefined
          }
        />
      </div>

      {openEpic && (
        <ListModal
          title={openEpic.summary}
          subtitle={`${person ? people.find((p) => String(p.id) === person)?.name : ""} · ${year} · ${openEpic.issueCount} ${openEpic.issueCount === 1 ? "issue" : "issues"} · ${openEpic.storyPoints} story points`}
          onClose={() => setOpenEpic(null)}
          wide
        >
          <div className="mb-3">
            <WorkingHoursToggle mode={workMode} skipLunch={skipLunch} customStart={customStart} customEnd={customEnd} customValid={customWindow !== null} onMode={chooseWorkMode} onSkipLunch={setSkipLunch} onCustomStart={setCustomStart} onCustomEnd={setCustomEnd} skipHolidays={skipHolidays} skipCutiBersama={skipCutiBersama} onSkipHolidays={setSkipHolidays} onSkipCutiBersama={setSkipCutiBersama} />
          </div>
          {canViewCapacity && openEpic && (() => {
            const em = effortMetrics({ rows: [openEpic], entries, hoursPerSp, view: effortView, period: capPeriod });
            return (
              <>
                <EpicEffortBlock m={em} />
                <div className="-mt-1 mb-3"><CoverageLine m={em} /></div>
              </>
            );
          })()}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">Key</th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">Summary</th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">Status</th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold" title="The first time the issue moved into an In Progress status">Moved to In Progress</th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold" title="The last time the issue moved out of In Progress">Left In Progress</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-semibold">SP</th>
                  <th scope="col" className="py-1.5 text-right font-semibold">
                    <button
                      type="button"
                      onClick={() => setIssueHoursOpen((v) => !v)}
                      aria-expanded={issueHoursOpen}
                      title="Click to show the In Progress hours from Jira / our database beside the story-point hours"
                      className="rounded px-1 font-semibold uppercase tracking-wide hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                    >
                      Hours {issueHoursOpen ? "▾" : "▸"}
                    </button>
                  </th>
                  {issueHoursOpen && <th scope="col" className="py-1.5 pl-3 text-right font-semibold">{workMode === "elapsed" ? "In progress" : "In progress (working)"}</th>}
                </tr>
              </thead>
              <tbody>
                {openEpic.issues.map((i) => (
                  <tr key={i.key} className="border-t border-slate-100 align-top">
                    <td className="py-1.5 pr-3 whitespace-nowrap">
                      {jiraBase ? (
                        <a
                          href={`${jiraBase}/browse/${i.key}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-indigo-600 hover:underline"
                        >
                          {i.key}
                        </a>
                      ) : (
                        i.key
                      )}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-800">
                      {i.summary || "—"}
                      {i.type && <span className="ml-2 text-xs text-slate-400">{i.type}</span>}
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">{i.status}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">
                      <MovedAt
                        iso={i.inProgressFrom}
                        weekend={i.inProgressFromWeekend}
                        minute={i.inProgressFromMinute}
                        office={office}
                        hoursFlag={moveHoursFlag(i.inProgressFromMinute, i.inProgressFromWeekend, progressView)}
                        fallback={<span className="text-slate-400" title={i.inProgressQuality ? IN_PROGRESS_QUALITY_TITLE[i.inProgressQuality] : undefined}>{i.inProgressQuality === "incomplete" ? "n/a" : "—"}</span>}
                      />
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">
                      <MovedAt
                        iso={i.inProgressTo}
                        weekend={i.inProgressToWeekend}
                        minute={i.inProgressToMinute}
                        office={office}
                        hoursFlag={moveHoursFlag(i.inProgressToMinute, i.inProgressToWeekend, progressView)}
                        fallback={
                          i.inProgressQuality === "active" ? (
                            <span className="text-amber-600">Still in progress</span>
                          ) : (
                            <span className="text-slate-400" title={i.inProgressQuality ? IN_PROGRESS_QUALITY_TITLE[i.inProgressQuality] : undefined}>{i.inProgressQuality === "incomplete" ? "n/a" : "—"}</span>
                          )
                        }
                      />
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{i.storyPoints}</td>
                    <td className="py-1.5 text-right tabular-nums">
                      {Math.round(i.storyPoints * hoursPerSp * 100) / 100}
                    </td>
                    {issueHoursOpen && (
                      <td className="py-1.5 pl-3 text-right tabular-nums" title={i.inProgressQuality ? IN_PROGRESS_QUALITY_TITLE[i.inProgressQuality] : "Time in an In Progress status, from Jira / our database"}>
                        {progressHours(i) === null ? <span className="text-slate-400">n/a</span> : Math.round((progressHours(i) ?? 0) * 100) / 100}
                        {i.inProgressQuality === "active" && <span className="ml-1 text-xs text-amber-600">live</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-300 font-semibold">
                  <td colSpan={5} className="py-1.5 pr-3">Total</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{openEpic.storyPoints}</td>
                  <td className="py-1.5 text-right tabular-nums">
                    {Math.round(openEpic.storyPoints * hoursPerSp * 100) / 100}
                  </td>
                  {issueHoursOpen && (
                    <td className="py-1.5 pl-3 text-right tabular-nums">
                      {Math.round((workMode === "elapsed" ? (openEpic.inProgressHours ?? 0) : openEpic.issues.reduce((n, i) => n + (progressHours(i) ?? 0), 0)) * 100) / 100}
                    </td>
                  )}
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Moved to In Progress is the first time the issue entered an In Progress status; Left In Progress is the last time it left one
            (blank while it is still there). <span className="font-semibold text-amber-800">Weekend</span> marks a Saturday or Sunday in {APP_TIMEZONE}.{" "}
            <span className="font-semibold text-indigo-800">Before hours</span> / <span className="font-semibold text-indigo-800">After hours</span> mark a weekday move outside office hours: the window being counted,
            or {windowText(officeWindowOf({ mode: "elapsed", skipLunch: false }))} while counting elapsed time.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Hours here are story points × {hoursPerSp} h per point (the {year} scale from the template settings). A typed override on the row
            replaces the total on the form, not these per-issue numbers.
          </p>
          {issueHoursOpen && (
            <p className="mt-1 text-xs text-slate-500">
              {workMode === "elapsed" ? (
                <>In progress is the time each issue spent in an In Progress status (elapsed hours, not logged effort). An issue still open keeps counting.</>
              ) : (
                <>
                  In progress (working) counts only the time inside Monday to Friday, {workMode === "custom" ? (customWindow ? windowText(customWindow) : "a valid custom window (start before end)") : WORKING_PRESETS[workMode].label} ({APP_TIMEZONE}
                  {skipLunch ? `, without ${formatTimeOfDay(LUNCH.startMin)}–${formatTimeOfDay(LUNCH.endMin)} lunch` : ""}): everything outside the window, nights and weekends included, is left out{skipHolidays ? `, and so are the national public holidays${skipCutiBersama ? " and cuti bersama" : ""}` : ". Public holidays are counted"}.
                  An issue still open keeps counting until now.
                </>
              )}
              {(openEpic.inProgressUnknown ?? 0) > 0 && (
                <span className="ml-1 text-amber-700">
                  {openEpic.inProgressUnknown} issue{openEpic.inProgressUnknown === 1 ? "" : "s"} show n/a: their status history is not stored yet, so the time is unknown, not zero.
                </span>
              )}
            </p>
          )}
        </ListModal>
      )}

      {person && (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={save}
            // An admin can save an untouched form to link signatories that were typed before accounts were linked.
            disabled={saving || (!dirty && !(canLink && unlinked.length > 0))}
            className={`rounded-lg px-5 py-2 text-sm font-semibold text-white transition-colors disabled:opacity-60 ${
              dirty || (canLink && unlinked.length > 0) ? "bg-indigo-600 hover:bg-indigo-700" : "bg-slate-400"
            }`}
          >
            {saving ? "Saving…" : "Save details"}
          </button>
          <span className="hidden h-5 w-px bg-slate-200 sm:inline-block" aria-hidden />
          <button
            type="button"
            onClick={downloadCsv}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
          >
            Download CSV
          </button>
          <button
            type="button"
            onClick={() => printElement("wa-print", fileBase, { skipEmptyRows })}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50"
          >
            Download PDF
          </button>
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <input type="checkbox" checked={skipEmptyRows} onChange={(e) => setSkipEmptyRows(e.target.checked)} className="h-3.5 w-3.5 accent-indigo-600" />
            Skip empty rows in downloads
          </label>
          {dirty && <span role="status" className="text-xs font-medium text-amber-600">Unsaved changes</span>}
          {!dirty && saveStatus && <span role="status" className="text-xs font-medium text-slate-600">{saveStatus}</span>}
          {dirty && saveStatus && <span role="alert" className="text-xs font-medium text-red-600">{saveStatus}</span>}
          {!dirty && !saveStatus && unlinked.length > 0 && (
            <span role="status" className="text-xs font-medium text-amber-700">
              {canLink
                ? "A signatory isn't linked to an account yet, so only an admin can tick their box. Save details links it; any acknowledgement already given for that box that cannot be verified (most older ones) then has to be given again."
                : "A signatory isn't linked to an account yet. Only an admin can tick their box until an admin saves this form."}
            </span>
          )}
        </div>
      )}
    </>
  );
}
