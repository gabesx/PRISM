"use client";

import { IN_PROGRESS_QUALITY_TITLE } from "@/lib/performance/inProgressQuality";
import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { APP_TIMEZONE } from "@/lib/performance/dates";
import WorkingHoursToggle from "@/components/performance/WorkingHoursToggle";
import { useWorkingHoursChoice } from "@/components/performance/useWorkingHoursChoice";
import { LUNCH, WORKING_PRESETS, formatTimeOfDay, type Window } from "@/lib/performance/workingHours";
import { NO_TRIBE, coverageNotes, type TribeCoverage } from "@/lib/performance/workloadTribes";
import ListModal from "@/components/performance/ListModal";
import MultiPick from "@/components/performance/MultiPick";
import WorkloadTrendSection from "@/components/performance/WorkloadTrendSection";
import { apiParams, withFilterParams } from "@/lib/performance/workloadFilters";
import { CARD, CardHeader, ProjectBasicCard, SummaryPanel, summaryHints } from "@/components/performance/WorkloadProjectOnlyLayout";
import { rowsToCsv } from "@/lib/performance/csvText";
import { printElement } from "@/lib/performance/printForm";
import {
  defaultTemplate,
  hoursPerStoryPointFor,
  issueProgressHours,
  rowProgressHours,
  rowSide,
  type HoursRow,
  type MonthsBasis,
  type ProjectRow,
  type TemplateConfig,
  type WorkHoursBasis,
} from "@/lib/performance/workloadAnalysis";
import type { GroupForm } from "@/lib/performance/workloadProjects";

type ApiResponse = GroupForm & {
  success: boolean;
  message?: string;
  tribes: { name: string; squads: string[]; members: number }[];
  /** Everyone the tribe / squad selection offers (employed in the year), whoever is picked in the Engineer filter. */
  roster: { id: number; name: string; tribe: string; squad: string }[];
  /** Today (YYYY-MM-DD, application time zone). */
  today: string;
  /** Admins and managers only (the trend shows each engineer's own recorded workload). */
  canViewTrend: boolean;
  coverage: TribeCoverage;
  holidays: string[];
  cutiBersama: string[];
  jiraBrowseBase: string | null;
  template: TemplateConfig;
};

const SELECT =
  "w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-400";
const windowText = (w: Window): string => `${formatTimeOfDay(w.startMin)}–${formatTimeOfDay(w.endMin)}`;
const LABEL = "mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500";

/** The Person form's "Show only PROJECT BASIC" layout for a tribe or squad: every figure is the members' own, added up. */
export default function WorkloadProjectsView({
  currentYear,
  initialYear,
  initialTribe = "",
  initialSquad = "",
  initialPeople = [],
  initialProjects = [],
}: {
  currentYear: number;
  initialYear: number;
  initialTribe?: string;
  initialSquad?: string;
  initialPeople?: number[];
  initialProjects?: string[];
}) {
  const tribeId = useId();
  const squadId = useId();
  const yearId = useId();
  const [tribe, setTribe] = useState(initialTribe);
  const [squad, setSquad] = useState(initialSquad);
  const [year, setYear] = useState(initialYear);
  // Engineer filter (server side: it changes the whole form) and Project filter (page side: it narrows the trend numerator and the project table).
  const [people, setPeople] = useState<number[]>(initialPeople);
  const [projects, setProjects] = useState<string[]>(initialProjects);
  const [roster, setRoster] = useState<ApiResponse["roster"]>([]);
  const [today, setToday] = useState("");
  const [canViewTrend, setCanViewTrend] = useState(false);
  const [monthsBasis, setMonthsBasis] = useState<MonthsBasis>("running");
  const [workBasis, setWorkBasis] = useState<WorkHoursBasis>("included");
  const [tribes, setTribes] = useState<ApiResponse["tribes"]>([]);
  const [template, setTemplate] = useState<TemplateConfig>(defaultTemplate);
  const [form, setForm] = useState<GroupForm | null>(null);
  const [coverage, setCoverage] = useState<TribeCoverage | null>(null);
  const [holidays, setHolidays] = useState<string[]>([]);
  const [cutiBersama, setCutiBersama] = useState<string[]>([]);
  // null = automatic: open while a working-hours mode is chosen (the choice only means something beside the In Progress figures, also after a reload
  // that restored it), closed for elapsed; a click on the header sets it by hand until the next mode choice.
  const [issueHoursPref, setIssueHoursPref] = useState<boolean | null>(null);
  // How In Progress time is counted, one choice for the epic rows, the sub total and the popup (the person form's own control).
  const work = useWorkingHoursChoice(holidays, cutiBersama);
  const progressView = work.view;
  const [formHoursPref, setFormHoursPref] = useState<boolean | null>(null);
  const issueHoursOpen = issueHoursPref ?? work.mode !== "elapsed";
  const formHoursOpen = formHoursPref ?? work.mode !== "elapsed";
  const setIssueHoursOpen = (fn: (v: boolean) => boolean) => setIssueHoursPref(fn(issueHoursOpen));
  const chooseWorkMode: typeof work.toggleProps.onMode = (m) => {
    work.toggleProps.onMode(m);
    setIssueHoursPref(null);
    setFormHoursPref(null);
  };
  const [jiraBase, setJiraBase] = useState<string | null>(null);
  const [openEpic, setOpenEpic] = useState<ProjectRow | null>(null);
  // The epic popup's Hours column, expanded to also show the In Progress hours.
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The engineer ids sent to the server, as a string so the request re-runs when the choice changes, not when the array is re-created.
  const peopleKey = people.join(",");
  const peopleList = useMemo(() => (peopleKey ? peopleKey.split(",").map(Number) : []), [peopleKey]);

  useEffect(() => {
    const controller = new AbortController();
    const params = apiParams({ tribe, squad, year, people: peopleList });
    if (monthsBasis === "year") params.set("basis", "year");
    if (workBasis === "excluded") params.set("work_basis", "excluded");
    const t = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/performance/workload-analysis/projects?${params}`, { cache: "no-store", signal: controller.signal });
        const data: ApiResponse = await res.json();
        if (!res.ok || !data.success) {
          setError(data.message ?? "Failed to load the squad form.");
          setForm(null);
        } else {
          setTribes(data.tribes);
          setRoster(data.roster ?? []);
          setToday(data.today ?? "");
          setCanViewTrend(data.canViewTrend === true);
          setCoverage(data.coverage);
          setHolidays(data.holidays ?? []);
          setCutiBersama(data.cutiBersama ?? []);
          setTemplate(data.template);
          setJiraBase(data.jiraBrowseBase);
          setForm(data);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tribe, squad, year, monthsBasis, workBasis, peopleKey]);

  // Keep the address in step with the filters, so a copied link opens the same tribe, squad, engineers, projects and year. Every other parameter
  // (tab=projects, ...) is left as it is.
  useEffect(() => {
    const next = withFilterParams(new URL(window.location.href), { tribe, squad, year, people: peopleList, projects });
    if (next.href !== window.location.href) window.history.replaceState(window.history.state, "", next);
  }, [tribe, squad, year, peopleList, projects]);

  const noTribe = tribe === NO_TRIBE;
  const squads = tribes.find((t) => t.name === tribe)?.squads ?? [];
  const years = Array.from({ length: Math.max(4, currentYear - year + 1) }, (_, i) => currentYear - i);
  const tribeLabel = noTribe ? "No tribe" : tribe || "All tribes";
  const label = [tribeLabel, noTribe ? "" : squad || (tribe ? "All squads" : "")].filter(Boolean).join(" / ");
  const hoursPerSp = hoursPerStoryPointFor(template, year);
  const members = form?.members ?? [];
  // The Project filter only counts projects that exist for the engineers now selected, so a stale choice can never empty the page.
  const activeProjects = useMemo(() => projects.filter((k) => form?.projectRows.some((r) => r.key === k)), [projects, form]);
  const shownRows = useMemo(() => (activeProjects.length ? (form?.projectRows ?? []).filter((r) => activeProjects.includes(r.key)) : (form?.projectRows ?? [])), [activeProjects, form]);
  const shownSubtotal = activeProjects.length && form ? Math.round((shownRows.reduce((n, r) => n + (form.projectEntries[r.key]?.hour ?? 0), 0) / Math.max(0.1, form.projectMonths)) * 10) / 10 : (form?.projectSubtotal ?? 0);
  const trendRules = useMemo(() => ({ skipHolidays: work.skipHolidays, skipCutiBersama: work.skipCutiBersama }), [work.skipHolidays, work.skipCutiBersama]);
  const rosterIds = useMemo(() => roster.map((r) => r.id), [roster]);
  const fileBase = `analisa-beban-kerja_${label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "all"}_${year}`;

  // Hover detail: the members each figure is the sum of.
  const lines = (pick: (m: GroupForm["members"][number]) => number) => `Members: ${members.map((m) => `${m.name} ${pick(m)}`).join(", ") || "none"}`;
  const details = {
    manHours: lines((m) => m.manHoursPerMonth),
    manPower: `${members.length} ${members.length === 1 ? "member" : "members"}. ${lines((m) => m.manPower)} (each over their own work hours)`,
  };
  const hints = summaryHints({ scope: "squad", workBasis, planMonths: 12 });

  // Members, with who has resigned (red) and who is leaving (orange) picked out.
  const fmtDate = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const memberChips = (
    <div>
      <span className="text-slate-600">{members.length} {members.length === 1 ? "person" : "people"} employed in {year}</span>
      {members.length > 0 && (
        <ul className="mt-1.5 flex flex-wrap gap-1.5">
          {members.map((m) => (
            <li
              key={m.id}
              title={m.resignStatus === "resigned" ? `Resigned ${fmtDate(m.resignDate)}` : m.resignStatus === "resigning" ? `Resigns ${fmtDate(m.resignDate)}` : undefined}
              className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ${
                m.resignStatus === "resigned"
                  ? "bg-red-50 text-red-700 ring-red-200"
                  : m.resignStatus === "resigning"
                    ? "bg-amber-50 text-amber-800 ring-amber-300"
                    : "bg-slate-50 text-slate-800 ring-slate-200"
              }`}
            >
              {m.name}
              {m.resignStatus && <span className="ml-1.5 font-medium">{m.resignStatus === "resigned" ? "Resigned" : "Resigns"} {fmtDate(m.resignDate)}</span>}
            </li>
          ))}
        </ul>
      )}
      {members.some((m) => m.resignStatus) && (
        <p className="mt-1.5 text-[11px] text-slate-500">
          <span className="mr-1 inline-block h-2 w-2 rounded-full bg-red-400 align-middle" /> already resigned
          <span className="ml-3 mr-1 inline-block h-2 w-2 rounded-full bg-amber-400 align-middle" /> leaving (resign date ahead)
        </p>
      )}
    </div>
  );

  function downloadCsv() {
    if (!form) return;
    const s = form.summary;
    const summaryRows: HoursRow[] = [s.manHours, ...s.manChildren, s.workHours, ...s.workChildren, s.manPower];
    const indented = new Set(["availableChild", "manTotal", "meetings", "manHoliday", "manLeave", "total", "holiday", "leave"]);
    const csv = rowsToCsv([
      ["ANALISA BEBAN KERJA"],
      ["Group", label],
      ["Year", year],
      ["Members", members.map((m) => m.name).join(", ")],
      [],
      ["NO", "Detail Job Description", "Hour", "Remarks"],
      ["", "PROJECT BASIC", "", 1],
      ...form.projectRows.map((r, i) => [i + 1, r.summary, form.projectEntries[r.key]?.hour ?? "", form.projectEntries[r.key]?.remark ?? ""]),
      ["", "PROJECT - SUB TOTAL HOURS PER MONTH", form.projectSubtotal, ""],
      [],
      ["", "Days", "Hours"],
      ...summaryRows.map((r) => {
        const side = rowSide(r.id);
        const days = side === "taken" ? r.takenDays : r.expectedDays;
        return [(indented.has(r.id) ? "  " : "") + r.label, days !== null ? `${days} days` : "", r.id === "manPower" ? r[side].toFixed(2) : r[side]];
      }),
    ]);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${fileBase}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <>
      <div className="bg-white rounded-xl shadow-sm px-6 py-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]">
          <div>
            <label htmlFor={tribeId} className={LABEL}>Tribe</label>
            <select id={tribeId} value={tribe} onChange={(e) => { setTribe(e.target.value); setSquad(""); setPeople([]); }} className={SELECT}>
              <option value="">All tribes{coverage ? ` (${coverage.visiblePeople})` : ""}</option>
              {tribes.map((t) => (
                <option key={t.name} value={t.name}>{t.name} ({t.members})</option>
              ))}
              {coverage && coverage.withoutTribe > 0 && <option value={NO_TRIBE}>No tribe ({coverage.withoutTribe})</option>}
            </select>
          </div>
          <div>
            <label htmlFor={squadId} className={LABEL}>Squad</label>
            <select id={squadId} value={squad} onChange={(e) => { setSquad(e.target.value); setPeople([]); }} disabled={!tribe || noTribe} className={`${SELECT} disabled:bg-slate-50 disabled:text-slate-400`}>
              <option value="">{noTribe ? "Not applicable" : tribe ? "All squads" : "Pick a tribe first"}</option>
              {squads.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={yearId} className={LABEL}>Project year (1 Jan – 31 Dec)</label>
            <select id={yearId} value={year} onChange={(e) => setYear(Number(e.target.value))} className={SELECT}>
              {years.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
          <fieldset>
            <legend className={LABEL}>Project hours per month averaged over</legend>
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-300 text-sm">
              {(
                [
                  ["running", "Running (months so far)"],
                  ["year", "Full year (12)"],
                ] as const
              ).map(([value, text]) => (
                <label
                  key={value}
                  className={`cursor-pointer whitespace-nowrap px-3 py-2 focus-within:ring-2 focus-within:ring-violet-400 ${monthsBasis === value ? "bg-violet-600 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}
                >
                  <input type="radio" name="projects-months-basis" value={value} checked={monthsBasis === value} onChange={() => setMonthsBasis(value)} className="sr-only" />
                  {text}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        <div className="mt-4 grid gap-4 sm:grid-cols-2">
          <MultiPick
            label="Engineer"
            allLabel={`All engineers${roster.length ? ` (${roster.length})` : ""}`}
            noun="engineers"
            options={roster.map((r) => ({ value: String(r.id), label: r.name }))}
            selected={people.map(String)}
            onChange={(v) => setPeople(v.map(Number))}
          />
          <MultiPick label="Project (epic)" allLabel="All projects" noun="projects" options={(form?.projectRows ?? []).map((r) => ({ value: r.key, label: r.summary }))} selected={projects} onChange={setProjects} />
        </div>
        {activeProjects.length > 0 && (
          <p className="mt-2 text-xs text-slate-500">
            Project filter: narrows the Workload Trend Analysis and the project table. Capacity is not narrowed, and the summary on the right still covers all projects.
          </p>
        )}
        <p className="mt-3 text-xs text-slate-500">
          PROJECT BASIC for a whole tribe or squad, read-only. The PROJECT sub total is the squad&rsquo;s hours ÷ the months running. Total man
          hours per month adds up each member&rsquo;s own (their First Join / Resign Date, leave, public holidays); total work hours per month is
          one person&rsquo;s calendar; man power is the first ÷ the second, the number of people the work needs. Hover any value for what it is
          worked out from. People listed follow your visibility scope; people not employed that year are left out.
        </p>
      </div>

      {coverage && coverageNotes(coverage, tribe, year).length > 0 && (
        <div role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 print:hidden">
          <ul className="list-disc space-y-0.5 pl-4">
            {coverageNotes(coverage, tribe, year).map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-xl bg-white px-4 py-3 shadow-sm print:hidden">
        <WorkingHoursToggle {...work.toggleProps} onMode={chooseWorkMode} />
      </div>

      {form && (
        <section aria-label="In Progress count" className="rounded-xl bg-white px-4 py-3 shadow-sm print:hidden">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-slate-600">
            <span className="font-semibold uppercase tracking-wide text-slate-500">In Progress count</span>
            <span title="Distinct issues whose status is In Progress today (the same rule as the In Progress hours; stages like Code review or Waiting for deployment are not counted). A snapshot of now, not of the year. It does not change with the working-hours choice.">
              In progress now <strong className="ml-1 text-base text-slate-900 tabular-nums">{form.inProgressCount.now}</strong>
            </span>
            <span title={`Distinct issues that entered an In Progress status during ${year}. An issue that went in and out several times counts once. History, not current status. It does not change with the working-hours choice.`}>
              Had In Progress time in {year} <strong className="ml-1 text-base text-slate-900 tabular-nums">{form.inProgressCount.hadTime}</strong>
            </span>
            <span className="text-slate-500" title="Issues in this form: the ones created in the year (the form's scope), each counted once.">of {form.inProgressCount.issues} issues</span>
            {form.inProgressCount.unknownHistory > 0 && (
              <span className="text-amber-700" title="Their status history is not stored completely, so whether they ever entered In Progress is unknown (not zero). Their current status is still counted above.">
                {form.inProgressCount.unknownHistory} with unknown history
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Counts of issues, separate from the In Progress hours. Hours: {progressView.mode === "elapsed" ? "elapsed (24/7)" : progressView.mode === "custom" ? (work.custom ? windowText(work.custom) : "custom window not valid") : WORKING_PRESETS[progressView.mode].label}.
          </p>
        </section>
      )}

      {form && canViewTrend && (
        <WorkloadTrendSection
          year={year}
          today={today}
          members={form.members}
          rosterIds={rosterIds}
          rows={form.projectRows}
          holidays={holidays}
          view={progressView}
          rules={trendRules}
          projectKeys={activeProjects}
          scopeLabel={`${label}${people.length ? ` · ${form.members.length} selected` : ""}`}
          loading={loading}
          onUseOfficeHours={() => chooseWorkMode("0817")}
        />
      )}

      <div role="status" className="sr-only">{loading ? "Loading…" : ""}</div>
      {error && <div role="alert" className="bg-white rounded-xl shadow-sm px-6 py-4 text-sm text-red-600">{error}</div>}

      <div id="wa-print" className={`grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] print:block print:space-y-4 ${loading ? "opacity-60" : ""}`}>
        <div className="space-y-6 print:space-y-4">
          <section className={CARD}>
            <CardHeader icon={<><circle cx="12" cy="8" r="3.5" /><path d="M5 20c0-3.6 3.1-6 7-6s7 2.4 7 6" /></>} title="Analisa Beban Kerja" />
            <dl className="divide-y divide-slate-100 text-sm">
              {(
                [
                  ["1. Tribe", tribeLabel],
                  ["2. Squad", noTribe ? "n/a" : squad || "All squads"],
                  ["3. Members", memberChips],
                  ["4. Year", `${year} (1 Jan – 31 Dec)`],
                ] as [string, ReactNode][]
              ).map(([k, v]) => (
                <div key={k} className="grid grid-cols-[11rem_minmax(0,1fr)] items-center">
                  <dt className="px-5 py-2.5 text-slate-700">{k}</dt>
                  <dd className="border-l border-slate-100 px-4 py-2.5 font-semibold text-slate-900">{v}</dd>
                </div>
              ))}
            </dl>
          </section>

          <ProjectBasicCard
            year={year}
            projectRows={shownRows}
            projectEntries={form?.projectEntries ?? {}}
            onProjectOpen={setOpenEpic}
            hoursPerStoryPoint={hoursPerSp}
            projectSubtotal={shownSubtotal}
            months={form?.projectMonths ?? 12}
            progressView={progressView}
            hoursOpen={formHoursOpen}
            onHoursOpenChange={setFormHoursPref}
            frequency={template.sections.find((x) => x.id === "project")?.frequency ?? 1}
            subtotalHint={`The squad's PROJECT BASIC hours (${form?.projectHours ?? 0}) ÷ the months running (${form?.projectMonths ?? 12}): 12 for the full year, the months so far otherwise (11 in November). ${lines((m) => m.projectHours)} (hours)`}
          />
        </div>

        <div className="space-y-6 print:space-y-4">
          {form ? (
            <SummaryPanel
              rows={form.summary}
              hints={hints}
              details={details}
              workBasis={workBasis}
              onWorkBasisChange={setWorkBasis}
              workloadPercent={members.length > 0 ? (form.summary.manPower.taken / members.length) * 100 : 0}
            />
          ) : (
            <p className="text-sm text-slate-500">{loading ? "Loading…" : "Nothing to show."}</p>
          )}
        </div>
      </div>

      {openEpic && (
        <ListModal
          title={openEpic.summary}
          subtitle={`${label} · ${year} · ${openEpic.issueCount} ${openEpic.issueCount === 1 ? "issue" : "issues"} · ${openEpic.storyPoints} story points${openEpic.inProgressNowCount !== undefined ? ` · ${openEpic.inProgressNowCount} in progress now · ${openEpic.inProgressHadCount ?? 0} had In Progress time` : ""}`}
          onClose={() => setOpenEpic(null)}
        >
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">Key</th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">Summary</th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">Assignee</th>
                  <th scope="col" className="py-1.5 pr-3 font-semibold">Status</th>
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
                  {issueHoursOpen && <th scope="col" className="py-1.5 pl-3 text-right font-semibold">{progressView.mode === "elapsed" ? "In progress" : "In progress (working)"}</th>}
                </tr>
              </thead>
              <tbody>
                {openEpic.issues.map((i) => (
                  <tr key={i.key} className="border-t border-slate-100 align-top">
                    <td className="py-1.5 pr-3 whitespace-nowrap">
                      {jiraBase ? (
                        <a href={`${jiraBase}/browse/${i.key}`} target="_blank" rel="noopener noreferrer" className="text-violet-600 hover:underline">{i.key}</a>
                      ) : (
                        i.key
                      )}
                    </td>
                    <td className="py-1.5 pr-3 text-slate-800">
                      {i.summary || "—"}
                      {i.type && <span className="ml-2 text-xs text-slate-400">{i.type}</span>}
                    </td>
                    <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">{i.assignee ?? "—"}</td>
                    <td className="py-1.5 pr-3 whitespace-nowrap text-slate-600">{i.status}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{i.storyPoints}</td>
                    <td className="py-1.5 text-right tabular-nums">{Math.round(i.storyPoints * hoursPerSp * 100) / 100}</td>
                    {issueHoursOpen && (
                      <td className="py-1.5 pl-3 text-right tabular-nums" title={i.inProgressQuality ? IN_PROGRESS_QUALITY_TITLE[i.inProgressQuality] : "Time in an In Progress status, from Jira / our database"}>
                        {issueProgressHours(i, progressView) === null ? <span className="text-slate-400">n/a</span> : Math.round((issueProgressHours(i, progressView) ?? 0) * 100) / 100}
                        {i.inProgressQuality === "active" && <span className="ml-1 text-xs text-amber-600">live</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-300 font-semibold">
                  <td colSpan={4} className="py-1.5 pr-3">Total</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{openEpic.storyPoints}</td>
                  <td className="py-1.5 text-right tabular-nums">{Math.round(openEpic.storyPoints * hoursPerSp * 100) / 100}</td>
                  {issueHoursOpen && <td className="py-1.5 pl-3 text-right tabular-nums">{Math.round(rowProgressHours(openEpic, progressView) * 100) / 100}</td>}
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="mt-3 text-xs text-slate-500">
            Hours here are story points × {hoursPerSp} h per point (the {year} scale). The row on the form shows each member&rsquo;s hours added up,
            including any hours typed over that on their own form, so it can differ from this total.
          </p>
          {issueHoursOpen && (
            <p className="mt-1 text-xs text-slate-500">
              {progressView.mode === "elapsed" ? (
                <>In progress is the time each issue spent in an In Progress status (elapsed hours, not logged effort). An issue still open keeps counting.</>
              ) : (
                <>
                  In progress (working) counts only the time inside Monday to Friday, {progressView.mode === "custom" ? (work.custom ? windowText(work.custom) : "a valid custom window (start before end)") : WORKING_PRESETS[progressView.mode].label} ({APP_TIMEZONE}
                  {progressView.skipLunch ? `, without ${formatTimeOfDay(LUNCH.startMin)}–${formatTimeOfDay(LUNCH.endMin)} lunch` : ""}): everything outside the window, nights and weekends included, is left out{work.skipHolidays ? `, and so are the national public holidays${work.skipCutiBersama ? " and cuti bersama" : ""}` : ". Public holidays are counted"}.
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

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={downloadCsv} disabled={!form} className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60">
          Download CSV
        </button>
        <button
          type="button"
          onClick={() => printElement("wa-print", fileBase)}
          disabled={!form}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
        >
          Download PDF
        </button>
      </div>
    </>
  );
}
