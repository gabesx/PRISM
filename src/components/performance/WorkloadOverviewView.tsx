"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";
import { rowsToCsv } from "@/lib/performance/csvText";
import { ACK_ROLES, SIGNATURE_COLUMNS, type MonthsBasis } from "@/lib/performance/workloadAnalysis";
import { resignStatus, signoffSummary, type DateCheck, type OverviewRow } from "@/lib/performance/workloadOverview";

type Totals = { people: number; notEmployed: number; manHours: number; manPower: number };

const SELECT =
  "rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-400";
const STATE_LABEL = { signed: "Signed", pending: "Waiting", no_name: "No name" } as const;
const STATE_STYLE = {
  signed: "bg-emerald-50 text-emerald-700",
  pending: "bg-amber-50 text-amber-700",
  no_name: "bg-slate-100 text-slate-500",
} as const;

const CHECK_LABEL = {
  no_first_join: "No First Join",
  likely_mid_year: "May have joined mid-year",
  join_in_future: "First Join is in the future",
  resolved_before_join: "Work resolved before First Join",
} as const;
const CHECK_HELP = {
  no_first_join: "No First Join saved, so the whole year is counted. If they joined mid-year their Project hours look too low.",
  likely_mid_year: "No First Join saved, and their first ticket this year is dated",
  join_in_future: "First Join is after today:",
  resolved_before_join: "A ticket assigned to them was resolved on",
} as const;
const checkText = (c: DateCheck) => `${CHECK_LABEL[c.code]}${c.detail ? ` (${c.detail})` : ""}`;

export default function WorkloadOverviewView({ currentYear, initialYear }: { currentYear: number; initialYear: number }) {
  const yearId = useId();
  const searchId = useId();
  const [year, setYear] = useState(initialYear);
  const [rows, setRows] = useState<OverviewRow[]>([]);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [includeNotEmployed, setIncludeNotEmployed] = useState(false);
  const [hideEmpty, setHideEmpty] = useState(true);
  const [hideResigned, setHideResigned] = useState(false);
  const [onlyDateChecks, setOnlyDateChecks] = useState(false);
  const [basis, setBasis] = useState<MonthsBasis>("running");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const t = setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ year: String(year) });
        if (includeNotEmployed) params.set("include_not_employed", "true");
        if (basis === "year") params.set("basis", "year");
        const res = await fetch(`/api/performance/workload-analysis/overview?${params}`, { cache: "no-store", signal: controller.signal });
        const data = await res.json();
        if (!res.ok || !data.success) {
          setError(data.message ?? "Failed to load the overview.");
          setRows([]);
        } else {
          setRows(data.rows);
          setTotals(data.totals);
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
  }, [year, includeNotEmployed, basis]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (!hideEmpty || r.hasData) &&
        (!hideResigned || resignStatus(r.resignDate) !== "gone") &&
        (!onlyDateChecks || r.dateChecks.length > 0) &&
        (!q || `${r.name} ${r.departemen} ${r.role ?? ""}`.toLowerCase().includes(q))
    );
  }, [rows, hideEmpty, hideResigned, onlyDateChecks, query]);
  const needDates = useMemo(() => rows.filter((r) => r.hasData && r.dateChecks.length > 0), [rows]);

  function downloadCsv() {
    const header = ["Person", "Departemen", "First Join", "Resign Date", "Employed in year", "Total man hours per month", "Total man power needed", "On leave (days)", "Available hours per month", "Man power after leave", ...SIGNATURE_COLUMNS, "Date check"];
    const body = shown.map((r) => [
      r.name,
      r.departemen,
      r.firstJoin,
      r.resignDate,
      r.employed ? "Yes" : "No",
      r.totalManHours,
      r.manPower.toFixed(2),
      r.leaveDays,
      r.availableHours,
      r.manPowerAfterLeave.toFixed(2),
      ...ACK_ROLES.map((role) => STATE_LABEL[r.signoffs[role]]),
      r.dateChecks.map(checkText).join("; "),
    ]);
    const url = URL.createObjectURL(new Blob([rowsToCsv([[`Workload overview ${year}`], [], header, ...body])], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `workload-overview_${year}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const years = Array.from({ length: 5 }, (_, i) => currentYear - i);
  const shownHours = Math.round(shown.reduce((s, r) => s + r.totalManHours, 0) * 100) / 100;
  const shownPower = Math.round(shown.reduce((s, r) => s + r.manPower, 0) * 100) / 100;
  const shownLeave = shown.reduce((s, r) => s + r.leaveDays, 0);
  const shownPowerAfterLeave = Math.round(shown.reduce((s, r) => s + r.manPowerAfterLeave, 0) * 100) / 100;

  return (
    <>
      <div className="bg-white rounded-xl shadow-sm px-6 py-5">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label htmlFor={yearId} className="block text-sm font-medium text-slate-700 mb-1">Year</label>
            <select id={yearId} value={year} onChange={(e) => setYear(Number(e.target.value))} className={SELECT}>
              {years.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
          <div className="min-w-[14rem] flex-1">
            <label htmlFor={searchId} className="block text-sm font-medium text-slate-700 mb-1">Search</label>
            <input id={searchId} type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Name, department or role" className={`${SELECT} w-full`} />
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={hideEmpty} onChange={(e) => setHideEmpty(e.target.checked)} className="h-4 w-4 accent-indigo-600" />
            Hide people with nothing on their form
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={includeNotEmployed} onChange={(e) => setIncludeNotEmployed(e.target.checked)} className="h-4 w-4 accent-indigo-600" />
            Show people not employed in {year}
            {totals && totals.notEmployed > 0 && !includeNotEmployed ? <span className="text-xs text-slate-400">({totals.notEmployed} hidden)</span> : null}
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={hideResigned} onChange={(e) => setHideResigned(e.target.checked)} className="h-4 w-4 accent-indigo-600" />
            Hide people who have resigned
          </label>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={onlyDateChecks} onChange={(e) => setOnlyDateChecks(e.target.checked)} className="h-4 w-4 accent-indigo-600" />
            Only people whose dates need checking
          </label>
          <fieldset>
            <legend className="block text-sm font-medium text-slate-700 mb-1">Project hours per month averaged over</legend>
            <div className="inline-flex overflow-hidden rounded-lg border border-slate-300 text-sm">
              {(
                [
                  ["running", "Running (months employed so far)"],
                  ["year", "Full year (12)"],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className={`cursor-pointer px-3 py-2 focus-within:ring-2 focus-within:ring-indigo-400 ${basis === value ? "bg-indigo-600 text-white" : "bg-white text-slate-700 hover:bg-slate-50"}`}>
                  <input type="radio" name="overview-months-basis" value={value} checked={basis === value} onChange={() => setBasis(value)} className="sr-only" />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          <button
            type="button"
            onClick={downloadCsv}
            disabled={loading || shown.length === 0}
            className="ml-auto rounded-lg border border-slate-300 px-4 py-2 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            Download CSV
          </button>
        </div>
      </div>

      {needDates.length > 0 && (
        <div role="note" className="rounded-xl border border-amber-200 bg-amber-50 px-6 py-3 text-sm text-amber-900">
          <b>{needDates.length}</b> {needDates.length === 1 ? "person has" : "people have"} dates to check ({needDates.filter((r) => r.dateChecks.some((c) => c.code === "likely_mid_year")).length} may have joined mid-year).
          Without a First Join the whole year is counted, so a mid-year joiner’s Project hours look too low. Open their form, fill in First Join, and press Save details.
          <button type="button" onClick={() => setOnlyDateChecks(true)} className="ml-2 font-medium underline">Show only them</button>
        </div>
      )}
      <div role="status" className="sr-only">{loading ? "Loading…" : ""}</div>
      {error && <div role="alert" className="bg-white rounded-xl shadow-sm px-6 py-4 text-sm text-red-600">{error}</div>}

      <div className={`bg-white rounded-xl shadow-sm ${loading ? "opacity-60" : ""}`}>
        <p className="px-4 pt-3 text-xs text-slate-500">
          Man power = man hours ÷ 176 working hours. After leave: available hours = 176 − (leave days × 8 ÷ months counted), man power after leave = man hours ÷ available hours.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-sm">
            <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th scope="col" className="px-4 py-3 font-semibold">Person</th>
                <th scope="col" className="px-4 py-3 font-semibold">Departemen</th>
                <th scope="col" className="px-4 py-3 text-right font-semibold">Man hours / month</th>
                <th scope="col" className="px-4 py-3 text-right font-semibold" title="Man hours per month ÷ working hours per month">Man power</th>
                <th scope="col" className="px-4 py-3 text-right font-semibold" title="Weekday leave days recorded in the year (Settings → Team Roster → On leave)">On leave (days)</th>
                <th scope="col" className="px-4 py-3 text-right font-semibold" title="Working hours per month minus average leave hours per month (leave days × 8 ÷ months counted)">Available hrs / month</th>
                <th scope="col" className="px-4 py-3 text-right font-semibold" title="Man hours per month ÷ available hours per month">Man power after leave</th>
                <th scope="col" className="px-4 py-3 font-semibold">Dates</th>
                <th scope="col" className="px-4 py-3 font-semibold">Sign-off</th>
                <th scope="col" className="px-4 py-3"><span className="sr-only">Open</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const { signed, named } = signoffSummary(r.signoffs);
                return (
                  <tr key={r.id} className={`border-t border-slate-100 ${r.employed ? "" : "text-slate-400"}`}>
                    <td className="px-4 py-2.5 font-medium">
                      {r.name}
                      {resignStatus(r.resignDate) === "gone" && (
                        <span className="ml-2 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-semibold text-red-700">Resigned {r.resignDate}</span>
                      )}
                      {resignStatus(r.resignDate) === "leaving" && (
                        <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700">Resigns {r.resignDate}</span>
                      )}
                      {!r.employed && <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-500">not employed {year}</span>}
                    </td>
                    <td className="px-4 py-2.5">{r.departemen || "—"}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{r.totalManHours}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{r.manPower.toFixed(2)}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{r.leaveDays || "—"}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{r.availableHours}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{r.manPowerAfterLeave.toFixed(2)}</td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {r.dateChecks.map((c) => (
                          <span key={c.code} title={`${CHECK_HELP[c.code]}${c.code === "no_first_join" ? "" : ` ${c.detail}.`}`} className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                            {checkText(c)}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {ACK_ROLES.map((role, i) => (
                          <span key={role} title={`${SIGNATURE_COLUMNS[i]} ${STATE_LABEL[r.signoffs[role]].toLowerCase()}`} className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATE_STYLE[r.signoffs[role]]}`}>
                            {["Made", "Verified", "Approved"][i]}: {STATE_LABEL[r.signoffs[role]]}
                          </span>
                        ))}
                        <span className="text-xs text-slate-400">{named > 0 ? `${signed}/${named}` : ""}</span>
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <Link href={`/performance/workload-analysis?tab=form&person=${r.id}&year=${year}`} className="text-indigo-700 hover:underline">
                        Open
                      </Link>
                    </td>
                  </tr>
                );
              })}
              {!loading && shown.length === 0 && (
                <tr>
                  <td colSpan={10} className="px-4 py-8 text-center text-sm text-slate-500">
                    No one to show for {year}.
                  </td>
                </tr>
              )}
            </tbody>
            {shown.length > 0 && (
              <tfoot>
                <tr className="border-t-2 border-slate-300 font-semibold">
                  <td className="px-4 py-3" colSpan={2}>{shown.length} {shown.length === 1 ? "person" : "people"} shown</td>
                  <td className="px-4 py-3 text-right tabular-nums">{shownHours}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{shownPower.toFixed(2)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{shownLeave || "—"}</td>
                  <td />
                  <td className="px-4 py-3 text-right tabular-nums">{shownPowerAfterLeave.toFixed(2)}</td>
                  <td colSpan={3} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    </>
  );
}
