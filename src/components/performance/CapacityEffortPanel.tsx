"use client";

import { useId, useState } from "react";
import type { CapacityEffort, CapacityWarning, EffortMetrics } from "@/lib/performance/capacityEffort";

const OPEN_KEY = "performance.capacityEffort.open";

const n2 = (n: number): string => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const hours = (n: number | null): string => (n === null ? "n/a" : `${n2(n)} h`);
const percent = (n: number | null, signed = false): string => (n === null ? "n/a" : `${signed && n > 0 ? "+" : ""}${n.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`);

/** Conditions worth attention (amber). */
const WARNING_TEXT: Partial<Record<CapacityWarning, string>> = {
  plannedDemandOver100: "Planned demand is over 100% of the project capacity: the planned effort needs more hours than the capacity of this period. It is a planning signal, not a judgement of anyone's performance.",
  plannedNotPeriodAligned: "Part of the planned effort cannot be reliably allocated to the capacity period: it includes issues that are not done and typed overrides, which have no planned dates. Planned demand compares the full planned effort with this period's capacity as a planning comparison; no proportional allocation is applied.",
  periodNarrowerThanScope: "The capacity period is shorter than the days the planned effort comes from (the person joined or left within the year), so planned demand includes issues created outside the days that capacity covers.",
  observedOverCapacity: "Observed In Progress duration is above the project capacity. It is historical time spent in an In Progress status, not logged work, so it is not overtime and not a measure of performance.",
  incompleteHistory: "Some issues have no complete status history stored yet. They are left out of every observed figure (their time is unknown, not zero).",
  noCapacity: "There are no project working days in this period, so the percentages are not available.",
  noPeriod: "There is no period to measure: no days between First Join and Resign Date or today.",
  invalidWindow: "The custom window is not valid (start must be before end), so observed durations are not available.",
};
/** Why a percentage is not shown (grey): its two sides would not be comparable. */
const SUPPRESSED_TEXT: Partial<Record<CapacityWarning, string>> = {
  coverageElapsed: "Observed time coverage is not shown in elapsed mode: elapsed (24/7) time is not utilisation of working-hour capacity. Pick a working-hours mode above.",
  coverageHolidaysCounted: "Observed time coverage is not shown: public holidays are counted in the observed duration but capacity leaves them out. Tick “Skip public holidays” to compare.",
  coverageCutiSkipped: "Observed time coverage is not shown: cuti bersama is left out of the observed duration but capacity treats it as a working day (leave only when recorded). Untick “Also cuti bersama” to compare.",
};

function Card({ label, value, sub, testId }: { label: string; value: string; sub: string; testId: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3" data-testid={testId}>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{value}</div>
      <div className="mt-1 text-xs text-slate-500">{sub}</div>
    </div>
  );
}

function Stat({ label, value, sub, testId }: { label: string; value: string; sub?: string; testId: string }) {
  return (
    <div data-testid={testId}>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5 text-sm font-semibold tabular-nums text-slate-900">{value}</dd>
      {sub && <dd className="text-xs text-slate-500">{sub}</dd>}
    </div>
  );
}

/** What is counted and what is left out of the observed figures. */
export function CoverageLine({ m, noun = "issues" }: { m: EffortMetrics; noun?: string }) {
  const c = m.counts;
  const left: string[] = [];
  if (c.notCompleted > 0) left.push(`${c.notCompleted} not completed within the period`);
  if (c.truncated > 0) left.push(`${c.truncated} with In Progress time outside the period`);
  if (c.overrideExcluded > 0) left.push(`${c.overrideExcluded} in an epic with a typed effort override`);
  return (
    <p className="text-xs text-slate-600" data-testid="effort-coverage">
      Status history is known for {c.knownHistory} of {c.issues} {noun}; {c.missingHistory} excluded for missing history. {c.missingPoints} without story points.
      {" "}Hours per point and the variance rest on {c.comparable} completed {c.comparable === 1 ? "issue" : "issues"}
      {left.length > 0 ? `; left out: ${left.join(", ")}.` : "."}
    </p>
  );
}

/** The person's capacity against planned effort and the observed In Progress duration. */
export default function CapacityEffortPanel({
  m,
  workingDays,
  periodText,
  modeText,
  year,
  manHours,
  workHours,
}: {
  m: CapacityEffort;
  workingDays: number;
  periodText: string;
  modeText: string;
  year: number;
  /** The form's "Total man hours per month" (taken = from the planned hours so far, expected = the plan). */
  manHours: { expected: number; taken: number } | null;
  /** The form's "Total work hours per month" (gross: every weekday, before holidays and leave). */
  workHours: { expected: number; taken: number } | null;
}) {
  const warnings = m.warnings.filter((w) => WARNING_TEXT[w]);
  const suppressed = m.warnings.filter((w) => SUPPRESSED_TEXT[w]);
  const b = m.plannedBreakdown;
  // Collapsed by default; the choice is remembered in this browser. Storage can be blocked, so every access is guarded.
  const [open, setOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const bodyId = useId();
  const toggle = () => {
    try {
      window.localStorage.setItem(OPEN_KEY, open ? "0" : "1");
    } catch {}
    setOpen(!open);
  };
  return (
    <section aria-label="Capacity and effort" className="rounded-xl bg-white px-4 py-4 shadow-sm print:hidden" data-testid="capacity-effort">
      <button type="button" onClick={toggle} aria-expanded={open} aria-controls={bodyId} data-testid="capacity-effort-toggle" className="flex w-full flex-wrap items-baseline justify-between gap-2 text-left">
        <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wide text-slate-900">
          <span aria-hidden="true" className={`inline-block text-xs text-slate-500 transition-transform ${open ? "rotate-90" : ""}`}>▶</span>
          Capacity and effort
        </h2>
        <span className="text-xs text-slate-500">{periodText} · {modeText}</span>
      </button>
      {!open && (
        <p className="mt-2 text-xs text-slate-600" data-testid="capacity-effort-summary">
          Capacity <b className="tabular-nums">{hours(m.capacityHours)}</b> · planned <b className="tabular-nums">{hours(m.plannedEffortHours)}</b> · observed <b className="tabular-nums">{hours(m.dedupedHours)}</b>
        </p>
      )}
      <div id={bodyId} hidden={!open}>
      <div className="mt-3 grid gap-3 md:grid-cols-3">
        <Card testId="effort-capacity" label="Available project capacity" value={hours(m.capacityHours)} sub={`${workingDays} working days × 5 h (8 h less 3 h of meetings), after holidays and leave`} />
        <Card testId="effort-planned" label="Planned effort" value={hours(m.plannedEffortHours)} sub={`${n2(m.storyPoints)} story points × ${n2(m.estimatedHoursPerSp)} h per point, typed overrides respected. Every issue created in ${year}, open or done.`} />
        <Card
          testId="effort-observed"
          label="Observed In Progress duration (de-duplicated)"
          value={hours(m.dedupedHours)}
          sub={m.summedHours === null ? "Not available" : `Historical status time, not logged effort. Summed over issues: ${hours(m.summedHours)} (issues overlap, so the sum can exceed the working hours).`}
        />
      </div>
      <p className="mt-2 text-xs text-slate-600" data-testid="effort-breakdown">
        Planned effort by what the data supports (done issues created in the period are the only ones the data place in it; nothing is apportioned): completed within the period <b className="tabular-nums">{hours(b.completedInPeriod.hours)}</b> ({b.completedInPeriod.issues} issues)
        {" · "}not completed <b className="tabular-nums">{hours(b.notCompleted.hours)}</b> ({b.notCompleted.issues} issues)
        {b.override.epics > 0 && <>{" · "}typed override <b className="tabular-nums">{hours(b.override.hours)}</b> ({b.override.epics} {b.override.epics === 1 ? "epic" : "epics"})</>}
      </p>
      <dl className="mt-4 grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat testId="effort-demand" label="Planned demand ÷ capacity" value={percent(m.plannedDemandPct)} sub="Planning comparison, not utilisation: all planned effort, open issues and typed overrides included" />
        <Stat testId="effort-completed-demand" label="Completed planned effort ÷ capacity" value={percent(m.completedPlannedPct)} sub="Completed estimated demand, not work performed: not productivity or utilisation" />
        <Stat testId="effort-coverage-pct" label="Observed time coverage" value={m.observedCoveragePct === null ? "n/a" : percent(m.observedCoveragePct)} sub={`De-duplicated duration ÷ capacity, same exclusions. Lower bound: only issues created in ${year}.`} />
        <Stat testId="effort-hps" label="Hours per story point" value={`${n2(m.estimatedHoursPerSp)} h estimated · ${m.observedHoursPerSp === null ? "n/a" : `${n2(m.observedHoursPerSp)} h observed`}`} sub={`Observed${m.basis === "elapsed" ? " (elapsed hours)" : ""}: completed issues only (${m.counts.comparable})`} />
        <Stat testId="effort-variance" label="Estimate variance" value={percent(m.estimateVariancePct, true)} sub={`(Summed${m.basis === "elapsed" ? " elapsed" : ""} duration − planned) ÷ planned, same completed issues`} />
      </dl>
      {(manHours || workHours) && (
        <p className="mt-3 text-xs text-slate-500" data-testid="effort-secondary">
          Context from the form{workHours && <> · gross work hours per month <b className="tabular-nums text-slate-700">{n2(workHours.taken)}</b> (plan {n2(workHours.expected)})</>}
          {manHours && <> · total man hours per month <b className="tabular-nums text-slate-700">{n2(manHours.taken)}</b> (plan {n2(manHours.expected)}; includes the planned project hours)</>}
        </p>
      )}
      <div className="mt-3"><CoverageLine m={m} /></div>
      {warnings.length > 0 && (
        <ul className="mt-3 space-y-1.5" data-testid="effort-warnings">
          {warnings.map((w) => (
            <li key={w} role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">{WARNING_TEXT[w]}</li>
          ))}
        </ul>
      )}
      {suppressed.length > 0 && (
        <ul className="mt-2 space-y-1" data-testid="effort-suppressed">
          {suppressed.map((w) => (
            <li key={w} className="text-xs text-slate-500">{SUPPRESSED_TEXT[w]}</li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs leading-relaxed text-slate-500">
        Observed In Progress duration is how long issues sat in an In Progress status in the past, not logged work. It is clipped to the period, counted the way the selector above is set,
        and leaves out recorded leave days like capacity does. Only issues created in {year} are included (the form&rsquo;s scope), so observed figures are lower bounds.
        Capacity is not divided between epics: an epic only shows its own planned effort and observed duration.
      </p>
      </div>
    </section>
  );
}

/** One epic's effort figures for the popup. Capacity is deliberately absent: it is not split between epics. */
export function EpicEffortBlock({ m }: { m: EffortMetrics }) {
  const c = m.counts;
  const elapsed = m.basis === "elapsed" ? " (elapsed)" : "";
  return (
    <div className="mb-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3" data-testid="epic-effort">
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-5">
        <Stat testId="epic-planned" label="Planned effort" value={hours(m.plannedEffortHours)} sub={m.overridden ? "Typed override" : `${n2(m.storyPoints)} points × ${n2(m.estimatedHoursPerSp)} h`} />
        <Stat testId="epic-summed" label={`Summed In Progress${elapsed}`} value={hours(m.summedHours)} sub="Historical status time, issues added up" />
        <Stat testId="epic-deduped" label={`De-duplicated In Progress${elapsed}`} value={hours(m.dedupedHours)} sub="Overlap counted once" />
        <Stat testId="epic-sp" label="Story points" value={n2(m.storyPoints)} sub={`${n2(m.estimatedHoursPerSp)} h per point configured`} />
        <Stat testId="epic-hps" label="Observed hours per point" value={m.observedHoursPerSp === null ? "n/a" : `${n2(m.observedHoursPerSp)} h`} sub={`Completed issues only (${c.comparable})`} />
        <Stat testId="epic-variance" label="Estimate variance" value={m.overridden ? "n/a (typed override)" : percent(m.estimateVariancePct, true)} sub="(Summed − planned) ÷ planned, completed issues" />
        <Stat testId="epic-missing-points" label="Missing story points" value={String(c.missingPoints)} />
        <Stat testId="epic-missing-history" label="Missing status history" value={String(c.missingHistory)} sub={c.missingHistory > 0 ? "Excluded from observed figures" : undefined} />
      </dl>
    </div>
  );
}
