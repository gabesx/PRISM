"use client";

import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  dayLookup,
  formatMonthTitle,
  highestAbsenceDay,
  isNonWorkingColumn,
  leaveCode,
  monthSummary,
  monthYmds,
  rangeCoveringDay,
  shiftMonth,
  weekdayShort,
  type LeaveCode,
} from "@/lib/performance/leaveAvailability";
import {
  groupLeaveRanges,
  LEAVE_REASON_LABELS,
  type LeaveDayRow,
  type LeaveReason,
} from "@/lib/performance/leaveRanges";

type Person = { id: number; name: string };

type CellDetail = {
  name: string;
  reason: string;
  note: string;
  span: string;
  calendarDays: number;
};

const CODE_CLASS: Record<LeaveCode, string> = {
  L: "bg-emerald-100 text-emerald-900",
  SL: "bg-amber-100 text-amber-900",
  ML: "bg-indigo-100 text-indigo-900",
  O: "bg-slate-200 text-slate-800",
};

const SUMMARY_ROWS: { key: LeaveReason; label: string; code: LeaveCode }[] = [
  { key: "annual", label: "Annual leave", code: "L" },
  { key: "sick", label: "Sick leave", code: "SL" },
  { key: "maternity", label: "Maternity", code: "ML" },
  { key: "other", label: "Other", code: "O" },
];

function localToday(): { year: number; month: number; ymd: string } {
  const n = new Date();
  const year = n.getFullYear();
  const month = n.getMonth() + 1;
  const ymd = `${year}-${String(month).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
  return { year, month, ymd };
}

function formatPretty(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleString("en-GB", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

export default function LeaveAvailabilityOverview({
  jiraUsers,
  days,
  holidayYmds = [],
}: {
  jiraUsers: Person[];
  days: LeaveDayRow[];
  holidayYmds?: string[];
}) {
  const today = localToday();
  const [year, setYear] = useState(today.year);
  const [month, setMonth] = useState(today.month);
  const [detail, setDetail] = useState<CellDetail | null>(null);
  const holidays = useMemo(() => new Set(holidayYmds), [holidayYmds]);

  const ymds = useMemo(() => monthYmds(year, month), [year, month]);
  const ranges = useMemo(() => groupLeaveRanges(days), [days]);
  const lookup = useMemo(() => dayLookup(days), [days]);
  const summary = useMemo(() => monthSummary(days, year, month), [days, year, month]);
  const peak = useMemo(() => highestAbsenceDay(days, year, month), [days, year, month]);

  const people = useMemo(() => {
    const map = new Map<number, Person>();
    for (const j of jiraUsers) map.set(j.id, j);
    for (const row of days) {
      if (!map.has(row.jiraUserId)) map.set(row.jiraUserId, { id: row.jiraUserId, name: row.name });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [jiraUsers, days]);

  function go(delta: number) {
    const next = shiftMonth(year, month, delta);
    setYear(next.year);
    setMonth(next.month);
    setDetail(null);
  }

  function cellDetail(person: Person, ymd: string): CellDetail | null {
    const row = lookup.get(`${person.id}:${ymd}`);
    if (!row) return null;
    const range = rangeCoveringDay(ranges, person.id, ymd);
    const reasonKey = range?.reason ?? "annual";
    const span = range
      ? range.startDate === range.endDate
        ? formatPretty(range.startDate)
        : `${formatPretty(range.startDate)} to ${formatPretty(range.endDate)}`
      : formatPretty(ymd);
    return {
      name: person.name,
      reason: LEAVE_REASON_LABELS[reasonKey],
      note: range?.otherNote || row.otherNote || "",
      span,
      calendarDays: range?.calendarDays ?? 1,
    };
  }

  const navBtn =
    "inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50";

  return (
    <section className="bg-white rounded-xl shadow-sm overflow-hidden">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 px-6 py-5">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Leave and availability</h2>
          <p className="mt-0.5 text-sm text-slate-500">Who is away in the selected month.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => go(-1)} className={navBtn} aria-label="Previous month">
            <ChevronLeft className="h-4 w-4" />
          </button>
          <p className="min-w-[10rem] text-center text-sm font-semibold text-slate-900">
            {formatMonthTitle(year, month)}
          </p>
          <button type="button" onClick={() => go(1)} className={navBtn} aria-label="Next month">
            <ChevronRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => {
              const t = localToday();
              setYear(t.year);
              setMonth(t.month);
              setDetail(null);
            }}
            className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white hover:bg-slate-800"
          >
            Today
          </button>
        </div>
      </div>

      <div className="grid gap-3 px-6 py-5 sm:grid-cols-2 lg:grid-cols-4">
        {SUMMARY_ROWS.map(({ key, label, code }) => (
          <div key={key} className="rounded-xl border border-slate-100 bg-slate-50/80 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-xs font-medium text-slate-500">{label}</p>
              <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${CODE_CLASS[code]}`}>{code}</span>
            </div>
            <p className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">
              {summary.byReason[key].days}
              <span className="ml-1 text-sm font-normal text-slate-500">days</span>
            </p>
            <p className="text-xs text-slate-500">
              {summary.byReason[key].people} {summary.byReason[key].people === 1 ? "person" : "people"}
            </p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-x-6 gap-y-1 border-y border-slate-100 bg-slate-50 px-6 py-3 text-sm text-slate-600">
        <p>
          Unavailable <strong className="font-semibold text-slate-900">{summary.totalUnavailableDays}</strong> days
        </p>
        <p>
          <strong className="font-semibold text-slate-900">{summary.peopleWithLeave}</strong> people with leave
        </p>
        {peak ? (
          <p>
            Busiest day {formatPretty(peak.ymd)} ({peak.people} away)
          </p>
        ) : (
          <p>No leave recorded this month</p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 px-6 py-3 text-xs text-slate-600">
        <span className="font-medium text-slate-500">Legend</span>
        {SUMMARY_ROWS.map(({ label, code }) => (
          <span key={code} className={`rounded-md px-2 py-0.5 font-semibold ${CODE_CLASS[code]}`}>
            {code} {label}
          </span>
        ))}
        <span className="rounded-md bg-slate-100 px-2 py-0.5 font-medium text-slate-600">Off weekend or holiday</span>
      </div>

      {detail && (
        <div className="mx-6 mb-3 rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold text-slate-900">{detail.name}</p>
              <p className="text-slate-700">
                {detail.reason}
                {detail.note ? ` · ${detail.note}` : ""}
              </p>
              <p className="text-slate-500">
                {detail.span} · {detail.calendarDays} calendar day{detail.calendarDays === 1 ? "" : "s"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDetail(null)}
              className="text-xs font-medium text-slate-500 hover:text-slate-800"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="min-w-max w-full border-collapse text-xs">
          <thead>
            <tr>
              <th className="sticky left-0 z-20 min-w-[11rem] bg-white px-4 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500 border-b border-r border-slate-200">
                Who
              </th>
              {ymds.map((ymd) => {
                const off = isNonWorkingColumn(ymd, holidays);
                const isToday = ymd === today.ymd;
                const holiday = holidays.has(ymd);
                return (
                  <th
                    key={ymd}
                    title={holiday ? "Public holiday" : off ? "Weekend" : undefined}
                    className={`min-w-[2.1rem] px-0.5 py-2 text-center font-medium border-b border-slate-200 ${
                      off ? "bg-slate-100 text-slate-400" : "bg-white text-slate-600"
                    } ${isToday ? "text-emerald-700" : ""}`}
                  >
                    <span className="block text-[11px] leading-none">{Number(ymd.slice(8, 10))}</span>
                    <span className="mt-1 block text-[10px] font-normal uppercase tracking-wide">
                      {weekdayShort(ymd).slice(0, 2)}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {people.length === 0 ? (
              <tr>
                <td className="px-4 py-6 text-sm text-slate-500" colSpan={ymds.length + 1}>
                  No people in scope.
                </td>
              </tr>
            ) : (
              people.map((person) => (
                <tr key={person.id} className="hover:bg-slate-50/80">
                  <th className="sticky left-0 z-10 bg-white px-4 py-1.5 text-left font-medium text-slate-900 border-r border-b border-slate-100 whitespace-nowrap">
                    {person.name}
                  </th>
                  {ymds.map((ymd) => {
                    const row = lookup.get(`${person.id}:${ymd}`);
                    const off = isNonWorkingColumn(ymd, holidays);
                    const code = row ? leaveCode(row.reason) : null;
                    const isToday = ymd === today.ymd;
                    return (
                      <td
                        key={ymd}
                        className={`border-b border-slate-100 p-0.5 text-center ${
                          off ? "bg-slate-50" : ""
                        } ${isToday ? "bg-emerald-50/70" : ""}`}
                      >
                        {code ? (
                          <button
                            type="button"
                            onClick={() => setDetail(cellDetail(person, ymd))}
                            className={`w-full min-h-[1.65rem] rounded-md px-0.5 py-1 text-[11px] font-semibold ${CODE_CLASS[code]}`}
                          >
                            {code}
                          </button>
                        ) : (
                          <span className="block min-h-[1.65rem]" />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
