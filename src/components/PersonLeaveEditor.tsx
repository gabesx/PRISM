"use client";

import { type ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import LeaveAvailabilityOverview from "./LeaveAvailabilityOverview";
import {
  filterAndSortLeaveRanges,
  groupLeaveRanges,
  hasLeaveFilter,
  LEAVE_REASON_LABELS,
  LEAVE_REASONS,
  MAX_LEAVE_NOTE,
  rangeKey,
  type LeaveDayRow,
  type LeaveReason,
} from "@/lib/performance/leaveRanges";

type JiraUserOption = { id: number; name: string };

export type PersonLeaveEditorProps = {
  jiraUsers: JiraUserOption[];
  holidayYmds?: string[];
};

const inputCls =
  "w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-emerald-500";

const leaveTemplate = "Person,From,Until,Reason,Notes\n";

type ImportError = {
  row: number;
  message: string;
};

type ImportResponse = {
  success?: boolean;
  savedRanges?: number;
  savedDays?: number;
  errorCount?: number;
  errors?: ImportError[];
  message?: string;
};

function calendarDaysInclusive(start: string, end: string): number {
  if (!start || !end || end < start) return 0;
  const a = Date.parse(`${start}T00:00:00Z`);
  const b = Date.parse(`${end}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000) + 1;
}

const LEAVE_PAGE_SIZES = [25, 50, 100, 200, "all"] as const;
type LeavePageSize = (typeof LEAVE_PAGE_SIZES)[number];

export default function PersonLeaveEditor({ jiraUsers, holidayYmds = [] }: PersonLeaveEditorProps) {
  const [days, setDays] = useState<LeaveDayRow[]>([]);
  const [personQuery, setPersonQuery] = useState("");
  const [personOpen, setPersonOpen] = useState(false);
  const [personHighlight, setPersonHighlight] = useState(0);
  const personBoxRef = useRef<HTMLDivElement>(null);
  const csvInputRef = useRef<HTMLInputElement>(null);
  const [jiraUserId, setJiraUserId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState<LeaveReason>("annual");
  const [otherNote, setOtherNote] = useState("");
  const [listQuery, setListQuery] = useState("");
  const [reasonFilter, setReasonFilter] = useState<LeaveReason | "all">("all");
  const [fromFilter, setFromFilter] = useState("");
  const [toFilter, setToFilter] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkReason, setBulkReason] = useState<LeaveReason>("sick");
  const [bulkNote, setBulkNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; msg: string; errors?: ImportError[] } | null>(
    null,
  );

  const span = useMemo(() => calendarDaysInclusive(startDate, endDate), [startDate, endDate]);

  const personMatches = useMemo(() => {
    const q = personQuery.trim().toLowerCase();
    const list = q
      ? jiraUsers.filter((j) => j.name.toLowerCase().includes(q))
      : jiraUsers;
    return [...list].sort((a, b) => a.name.localeCompare(b.name));
  }, [jiraUsers, personQuery]);

  const ranges = useMemo(() => groupLeaveRanges(days), [days]);
  const listFilter = useMemo(() => ({ query: listQuery, reason: reasonFilter, from: fromFilter, to: toFilter }), [listQuery, reasonFilter, fromFilter, toFilter]);
  const filtering = hasLeaveFilter(listFilter);
  // Latest first.
  const visibleRanges = useMemo(() => filterAndSortLeaveRanges(ranges, listFilter), [ranges, listFilter]);

  // The list can run to hundreds of ranges: show it a page at a time. Selection is kept across pages; "select all" applies to the page on screen.
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<LeavePageSize>(25);
  const perPage = pageSize === "all" ? Math.max(1, visibleRanges.length) : pageSize;
  const pageCount = Math.max(1, Math.ceil(visibleRanges.length / perPage));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * perPage;
  const pageRanges = useMemo(() => visibleRanges.slice(pageStart, pageStart + perPage), [visibleRanges, pageStart, perPage]);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/person-leave");
      let data: { success?: boolean; message?: string; days?: LeaveDayRow[] } = {};
      try {
        data = await res.json();
      } catch {
        setStatus({ ok: false, msg: `Could not load leave days (HTTP ${res.status}).` });
        return;
      }
      if (res.ok && data.success) {
        setDays(data.days ?? []);
        setSelected(new Set());
      } else setStatus({ ok: false, msg: data.message ?? `Could not load leave days (HTTP ${res.status}).` });
    } catch {
      setStatus({ ok: false, msg: "Network error loading leave days." });
    }
  }, []);

  useEffect(() => {
    // Defer so the effect doesn't synchronously setState (react-hooks/set-state-in-effect).
    const t = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    function onDoc(e: MouseEvent) {
      if (!personBoxRef.current?.contains(e.target as Node)) setPersonOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  async function handleAdd() {
    const userId = Number(jiraUserId);
    const start = startDate;
    const end = endDate || startDate;
    if (!Number.isInteger(userId) || userId <= 0 || !start) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/person-leave", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jiraUserId: userId,
          startDate: start,
          endDate: end,
          reason,
          otherNote: otherNote.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setStatus({ ok: false, msg: data.message ?? "Save failed." });
        return;
      }
      const n = Number(data.saved) || 0;
      setStatus({
        ok: true,
        msg: `Saved ${n} calendar day${n === 1 ? "" : "s"} — performance cache invalidated.`,
      });
      setStartDate("");
      setEndDate("");
      setOtherNote("");
      await load();
    } catch {
      setStatus({ ok: false, msg: "Network error." });
    } finally {
      setBusy(false);
    }
  }

  function selectedRefs() {
    return visibleRanges
      .filter((r) => selected.has(rangeKey(r)))
      .map((r) => ({ jiraUserId: r.jiraUserId, startDate: r.startDate, endDate: r.endDate }));
  }

  async function handleDeleteRanges(refs: { jiraUserId: number; startDate: string; endDate: string }[]) {
    if (refs.length === 0) return;
    if (!confirm(`Remove ${refs.length} leave range${refs.length === 1 ? "" : "s"}?`)) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/person-leave", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ranges: refs }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setStatus({ ok: true, msg: "Removed — performance cache invalidated." });
        await load();
      } else {
        setStatus({ ok: false, msg: data.message ?? "Delete failed." });
      }
    } catch {
      setStatus({ ok: false, msg: "Network error." });
    } finally {
      setBusy(false);
    }
  }

  async function handleBulkReason() {
    const refs = selectedRefs();
    if (refs.length === 0) return;
    setBusy(true);
    setStatus(null);
    try {
      const res = await fetch("/api/settings/person-leave", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reason: bulkReason,
          otherNote: bulkNote.trim(),
          ranges: refs,
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setStatus({ ok: true, msg: "Reason updated — performance cache invalidated." });
        await load();
      } else {
        setStatus({ ok: false, msg: data.message ?? "Update failed." });
      }
    } catch {
      setStatus({ ok: false, msg: "Network error." });
    } finally {
      setBusy(false);
    }
  }

  async function handleCsvChosen(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;

    setBusy(true);
    setStatus(null);
    try {
      const text = await file.text();
      const res = await fetch("/api/settings/person-leave/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csv: text }),
      });
      const data: ImportResponse = await res.json();
      if (!res.ok || !data.success) {
        setStatus({
          ok: false,
          msg: data.message ?? `Import failed (HTTP ${res.status}).`,
          errors: data.errors,
        });
        return;
      }

      const savedRanges = data.savedRanges ?? 0;
      const savedDays = data.savedDays ?? 0;
      const errorCount = data.errorCount ?? 0;
      setStatus({
        ok: true,
        msg: `Saved ${savedRanges} range(s) (${savedDays} days).${
          errorCount ? ` ${errorCount} row(s) skipped.` : ""
        }`,
        errors: data.errors,
      });
      await load();
    } catch {
      setStatus({ ok: false, msg: "Network error importing CSV." });
    } finally {
      setBusy(false);
      input.value = "";
    }
  }

  const allVisibleSelected =
    pageRanges.length > 0 && pageRanges.every((r) => selected.has(rangeKey(r)));

  function toggleAllVisible() {
    setSelected((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        for (const r of pageRanges) next.delete(rangeKey(r));
      } else {
        for (const r of pageRanges) next.add(rangeKey(r));
      }
      return next;
    });
  }

  const chosen = jiraUsers.find((j) => String(j.id) === jiraUserId);

  function pickPerson(j: JiraUserOption) {
    setJiraUserId(String(j.id));
    setPersonQuery(j.name);
    setPersonOpen(false);
  }

  function clearPerson() {
    setJiraUserId("");
    setPersonQuery("");
    setPersonOpen(true);
  }

  return (
    <div className="space-y-4">
      <LeaveAvailabilityOverview jiraUsers={jiraUsers} days={days} holidayYmds={holidayYmds} />
      <section className="bg-white rounded-xl shadow-sm p-6 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">Record leave</h2>
          <p className="text-sm text-slate-500 mt-1">Saving a range overwrites those days. Reason is for the calendar; expected SP still uses weekdays only.</p>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div ref={personBoxRef} className="relative min-w-[14rem] flex-1">
            <span className="block text-xs font-medium text-slate-600">Person</span>
            {chosen ? (
              <div className={`${inputCls} mt-1 flex items-center justify-between gap-2`}>
                <span className="truncate text-slate-900">{chosen.name}</span>
                <button
                  type="button"
                  onClick={clearPerson}
                  className="shrink-0 text-xs font-medium text-slate-500 hover:text-slate-800"
                >
                  Change
                </button>
              </div>
            ) : (
              <>
                <input
                  value={personQuery}
                  onChange={(e) => {
                    setPersonQuery(e.target.value);
                    setPersonHighlight(0);
                    setPersonOpen(true);
                  }}
                  onFocus={() => setPersonOpen(true)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setPersonOpen(false);
                      return;
                    }
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setPersonHighlight((i) => Math.min(i + 1, Math.max(personMatches.length - 1, 0)));
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setPersonHighlight((i) => Math.max(i - 1, 0));
                    }
                    if (e.key === "Enter" && personMatches[personHighlight]) {
                      e.preventDefault();
                      pickPerson(personMatches[personHighlight]);
                    }
                  }}
                  placeholder="Choose from the list"
                  autoComplete="off"
                  className={`${inputCls} mt-1`}
                />
                {personOpen && (
                  <ul className="absolute z-30 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-lg">
                    {personMatches.length === 0 ? (
                      <li className="px-2.5 py-2 text-slate-500">No one matches</li>
                    ) : (
                      personMatches.map((j, i) => (
                        <li key={j.id}>
                          <button
                            type="button"
                            className={`w-full px-2.5 py-1.5 text-left ${
                              i === personHighlight ? "bg-slate-100" : "hover:bg-slate-50"
                            }`}
                            onMouseEnter={() => setPersonHighlight(i)}
                            onClick={() => pickPerson(j)}
                          >
                            {j.name}
                          </button>
                        </li>
                      ))
                    )}
                  </ul>
                )}
              </>
            )}
          </div>
          <label className="block w-[10.5rem] text-xs font-medium text-slate-600">
            From
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                if (!endDate || endDate < e.target.value) setEndDate(e.target.value);
              }}
              className={`${inputCls} mt-1`}
            />
          </label>
          <label className="block w-[10.5rem] text-xs font-medium text-slate-600">
            Until
            <input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
              className={`${inputCls} mt-1`}
            />
          </label>
          <label className="block min-w-[10rem] text-xs font-medium text-slate-600">
            Reason
            <select
              value={reason}
              onChange={(e) => setReason(e.target.value as LeaveReason)}
              className={`${inputCls} mt-1`}
            >
              {LEAVE_REASONS.map((r) => (
                <option key={r} value={r}>
                  {LEAVE_REASON_LABELS[r]}
                </option>
              ))}
            </select>
          </label>
          <label className="block min-w-[12rem] flex-1 text-xs font-medium text-slate-600">
            Notes
            <input
              value={otherNote}
              maxLength={MAX_LEAVE_NOTE}
              onChange={(e) => setOtherNote(e.target.value)}
              placeholder="Optional, except for Other"
              className={`${inputCls} mt-1`}
            />
          </label>
          <div className="flex flex-col justify-end gap-1">
            <button
              type="button"
              onClick={handleAdd}
              disabled={busy || !jiraUserId || !startDate || span < 1 || (reason === "other" && !otherNote.trim())}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              Save leave
            </button>
            {span > 0 && (
              <p className="text-xs text-slate-500">
                {span} calendar day{span === 1 ? "" : "s"}
              </p>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
          <input
            ref={csvInputRef}
            type="file"
            accept=".csv,text/csv"
            onChange={(event) => void handleCsvChosen(event)}
            disabled={busy}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => csvInputRef.current?.click()}
            disabled={busy}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {busy ? "Working…" : "Upload CSV"}
          </button>
          <a
            download="leave-template.csv"
            href={`data:text/csv;charset=utf-8,${encodeURIComponent(leaveTemplate)}`}
            className="text-sm font-medium text-emerald-700 hover:text-emerald-800"
          >
            Download template
          </a>
          <p className="basis-full text-xs text-slate-500">
            Headers: Person, From, Until, Reason, Notes. Dates YYYY-MM-DD. Rows in the file add or
            overwrite those days; other leave is kept.
          </p>
        </div>
      </section>

      <section className="bg-white rounded-xl shadow-sm">
        <div className="px-6 pt-5 pb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-sm font-semibold text-slate-900 uppercase tracking-wide">
            On leave ({visibleRanges.length}
            {filtering ? ` of ${ranges.length}` : ""})
          </h2>
          <input
            value={listQuery}
            onChange={(e) => {
              setListQuery(e.target.value);
              setPage(0);
            }}
            placeholder="Search people…"
            className={`${inputCls} max-w-xs`}
          />
          <div className="w-full flex flex-wrap items-end gap-3 text-xs text-slate-600">
            <label className="flex flex-col gap-1">
              Reason
              <select
                value={reasonFilter}
                onChange={(e) => {
                  setReasonFilter(e.target.value as LeaveReason | "all");
                  setPage(0);
                }}
                className={`${inputCls} w-auto`}
              >
                <option value="all">All reasons</option>
                {LEAVE_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {LEAVE_REASON_LABELS[r]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1">
              From
              <input
                type="date"
                value={fromFilter}
                max={toFilter || undefined}
                onChange={(e) => {
                  setFromFilter(e.target.value);
                  setPage(0);
                }}
                className={`${inputCls} w-auto`}
              />
            </label>
            <label className="flex flex-col gap-1">
              To
              <input
                type="date"
                value={toFilter}
                min={fromFilter || undefined}
                onChange={(e) => {
                  setToFilter(e.target.value);
                  setPage(0);
                }}
                className={`${inputCls} w-auto`}
              />
            </label>
            {filtering && (
              <button
                type="button"
                onClick={() => {
                  setListQuery("");
                  setReasonFilter("all");
                  setFromFilter("");
                  setToFilter("");
                  setPage(0);
                }}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Clear filters
              </button>
            )}
          </div>
          {status && (
            <div className={`text-sm ${status.ok ? "text-emerald-700" : "text-red-600"}`}>
              <p>{status.msg}</p>
              {status.errors && status.errors.length > 0 && (
                <ul className="mt-1 list-disc pl-5">
                  {status.errors.map((error, index) => (
                    <li key={`${error.row}-${index}`}>
                      Row {error.row}: {error.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        {selected.size > 0 && (
          <div className="px-6 pb-3 flex flex-wrap items-end gap-3">
            <label className="block text-xs font-medium text-slate-600">
              Change reason
              <select
                value={bulkReason}
                onChange={(e) => setBulkReason(e.target.value as LeaveReason)}
                className={`${inputCls} mt-1`}
              >
                {LEAVE_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {LEAVE_REASON_LABELS[r]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs font-medium text-slate-600">
              Notes
              <input
                value={bulkNote}
                maxLength={MAX_LEAVE_NOTE}
                onChange={(e) => setBulkNote(e.target.value)}
                placeholder="Optional, except for Other"
                className={`${inputCls} mt-1`}
              />
            </label>
            <button
              type="button"
              onClick={() => void handleBulkReason()}
              disabled={busy || (bulkReason === "other" && !bulkNote.trim())}
              className="rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
            >
              Apply to {selectedRefs().length}
            </button>
            <button
              type="button"
              onClick={() => void handleDeleteRanges(selectedRefs())}
              disabled={busy}
              className="rounded-lg border border-red-200 px-3 py-2 text-sm font-semibold text-red-700 disabled:opacity-50"
            >
              Delete selected
            </button>
          </div>
        )}
        {visibleRanges.length === 0 ? (
          <p className="px-6 pb-6 text-sm text-slate-500">
            No leave recorded
            {filtering ? " matching those filters" : ""}. Weekday leave days reduce that
            person&apos;s expected SP; weekends and public holidays are already excluded.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-[11px] uppercase tracking-wide text-slate-500 bg-slate-50">
                <tr>
                  <th className="px-4 py-2 text-left font-semibold">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleAllVisible}
                      aria-label="Select all ranges on this page"
                    />
                  </th>
                  <th className="px-4 py-2 text-left font-semibold">Person</th>
                  <th className="px-4 py-2 text-left font-semibold">From</th>
                  <th className="px-4 py-2 text-left font-semibold">Until</th>
                  <th className="px-4 py-2 text-left font-semibold">Reason</th>
                  <th className="px-4 py-2 text-left font-semibold">Notes</th>
                  <th className="px-4 py-2 text-left font-semibold">Days</th>
                  <th className="px-4 py-2 text-right font-semibold"> </th>
                </tr>
              </thead>
              <tbody>
                {pageRanges.map((r) => {
                  const key = rangeKey(r);
                  return (
                    <tr key={key} className="border-t border-slate-100">
                      <td className="px-4 py-2">
                        <input
                          type="checkbox"
                          checked={selected.has(key)}
                          onChange={() => {
                            setSelected((prev) => {
                              const next = new Set(prev);
                              if (next.has(key)) next.delete(key);
                              else next.add(key);
                              return next;
                            });
                          }}
                          aria-label={`Select ${r.name} ${r.startDate}–${r.endDate}`}
                        />
                      </td>
                      <td className="px-4 py-2 font-medium text-slate-900">{r.name}</td>
                      <td className="px-4 py-2 text-slate-700">{r.startDate}</td>
                      <td className="px-4 py-2 text-slate-700">{r.endDate}</td>
                      <td className="px-4 py-2 text-slate-700">{LEAVE_REASON_LABELS[r.reason]}</td>
                      <td className="px-4 py-2 text-slate-700">{r.otherNote || "—"}</td>
                      <td className="px-4 py-2 text-slate-700">{r.calendarDays}</td>
                      <td className="px-4 py-2 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            void handleDeleteRanges([
                              { jiraUserId: r.jiraUserId, startDate: r.startDate, endDate: r.endDate },
                            ])
                          }
                          disabled={busy}
                          className="text-sm text-red-600 hover:text-red-700 disabled:opacity-50"
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {visibleRanges.length > LEAVE_PAGE_SIZES[0] && (
          <nav aria-label="Leave pages" className="px-6 py-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600">
            <span>
              Showing {pageStart + 1}–{Math.min(pageStart + perPage, visibleRanges.length)} of {visibleRanges.length}
            </span>
            <label className="flex items-center gap-2">
              Rows per page
              <select
                value={String(pageSize)}
                onChange={(e) => {
                  setPageSize(e.target.value === "all" ? "all" : (Number(e.target.value) as LeavePageSize));
                  setPage(0);
                }}
                className="rounded-lg border border-slate-300 px-2 py-1 text-sm text-slate-900"
              >
                {LEAVE_PAGE_SIZES.map((n) => (
                  <option key={n} value={String(n)}>
                    {n === "all" ? "All" : n}
                  </option>
                ))}
              </select>
            </label>
            <span className="flex items-center gap-2">
              <button type="button" onClick={() => setPage(currentPage - 1)} disabled={currentPage === 0} className="rounded-lg border border-slate-300 px-3 py-1 font-medium disabled:opacity-40">
                Previous
              </button>
              <span>
                Page {currentPage + 1} of {pageCount}
              </span>
              <button type="button" onClick={() => setPage(currentPage + 1)} disabled={currentPage >= pageCount - 1} className="rounded-lg border border-slate-300 px-3 py-1 font-medium disabled:opacity-40">
                Next
              </button>
            </span>
          </nav>
        )}
      </section>
    </div>
  );
}
