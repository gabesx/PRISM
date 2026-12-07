"use client";

import { useEffect } from "react";
import { X } from "lucide-react";

type StatusLogEntry = { from: string | null; to: string; at: string; seconds: number | null };

export type ReportedDetailItem = {
  issue_key: string;
  summary: string | null;
  created_date: string | null;
  updated_date: string | null;
  actual_start: string | null;
  actual_end: string | null;
  in_progress_duration: string | null;
  status_log: StatusLogEntry[];
  type: string | null;
  status: string;
  sprint: string | null;
  sprint_count: number;
  story_point: number | null;
  estimated_story_point: number | null;
  duration: string | null; // work duration (pre-formatted)
  assignee: string | null;
  reporter: string | null;
  kind: "defect" | "bug";
  severity: string | null;
  priority: string | null;
  service: string | null;
  parentKey: string | null;
  parentSummary: string | null;
  labels: string[];
};

// PRD §8 duration format (mirrors the users table).
function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null || seconds <= 0) return "0m";
  if (seconds >= 86400) return `${Math.round((seconds / 86400) * 10) / 10}d`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${Math.round((seconds / 3600) * 10) / 10}h`;
}
function fmtDate(value: string | null): string {
  if (!value) return "—";
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(d.getTime())
    ? "—"
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}
function fmtDateTime(value: string | null): { date: string; time: string } | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return {
    date: d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    time: d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true }),
  };
}
function statusTotals(log: StatusLogEntry[]): { status: string; seconds: number }[] {
  const order: string[] = [];
  const totals = new Map<string, number>();
  for (const e of log) {
    for (const name of [e.from, e.to].filter((n): n is string => !!n)) {
      if (!totals.has(name)) {
        totals.set(name, 0);
        order.push(name);
      }
    }
    if (e.from && e.seconds != null && e.seconds > 0) totals.set(e.from, (totals.get(e.from) ?? 0) + e.seconds);
  }
  return order.map((status) => ({ status, seconds: totals.get(status) ?? 0 }));
}

const HEADERS = [
  "Key", "Summary", "Created", "Updated", "Actual start", "Actual end", "In Progress",
  "Status log", "Type", "Status", "Sprint", "Story pt", "Est. pt", "Work duration",
  "Assignee", "Reporter",
];

function DateTimeCell({ value }: { value: string | null }) {
  const dt = fmtDateTime(value);
  if (!dt) return <>—</>;
  return (
    <>
      {dt.date}
      <div className="text-[11px] text-slate-400">{dt.time}</div>
    </>
  );
}

export default function ReportedDetailModal({
  title,
  subtitle,
  items,
  loading,
  jiraBase,
  onClose,
}: {
  title: string;
  subtitle?: string;
  items: ReportedDetailItem[];
  loading: boolean;
  jiraBase: string | null;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 backdrop-blur-sm sm:p-8"
      onClick={onClose}
    >
      <div
        className="mt-4 w-[min(1400px,96vw)] rounded-2xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div>
            <h2 className="font-semibold text-slate-900">{title}</h2>
            <p className="text-xs text-slate-500">
              {loading ? "Loading…" : `${items.length} issue${items.length === 1 ? "" : "s"}`}
              {subtitle ? ` · ${subtitle}` : ""}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="-mr-2 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="max-h-[75vh] overflow-auto">
          {loading ? (
            <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
          ) : items.length === 0 ? (
            <p className="py-12 text-center text-sm text-slate-500">Nothing to show.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-white">
                <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  {HEADERS.map((h) => (
                    <th key={h} className="whitespace-nowrap px-3 py-2">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const totals = statusTotals(i.status_log ?? []);
                  return (
                    <tr key={i.issue_key} className="border-t border-slate-100 align-top">
                      <td className="whitespace-nowrap px-3 py-2.5 font-medium">
                        {jiraBase ? (
                          <a
                            href={`${jiraBase}/browse/${i.issue_key}`}
                            target="_blank"
                            rel="noreferrer"
                            className="font-mono text-xs text-blue-600 hover:underline"
                          >
                            {i.issue_key} ↗
                          </a>
                        ) : (
                          <span className="font-mono text-xs">{i.issue_key}</span>
                        )}
                      </td>
                      <td className="min-w-[240px] px-3 py-2.5 text-slate-700">{i.summary ?? "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">{fmtDate(i.created_date)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">{fmtDate(i.updated_date)}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                        <DateTimeCell value={i.actual_start} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-600">
                        <DateTimeCell value={i.actual_end} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold text-slate-900">
                        {i.in_progress_duration ?? "—"}
                      </td>
                      <td className="px-3 py-2.5">
                        {totals.length > 0 ? (
                          <div className="space-y-0.5">
                            {totals.map((t) => (
                              <div key={t.status} className="flex items-center justify-between gap-3 text-xs whitespace-nowrap">
                                <span className="text-slate-500">{t.status}</span>
                                <span className="font-medium text-slate-700">{fmtDuration(t.seconds)}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] text-slate-700">
                          {i.type ?? "—"}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-700">{i.status}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate-600">{i.sprint ?? (i.sprint_count || "—")}</td>
                      <td className="px-3 py-2.5 text-right text-slate-700">{i.story_point ?? "—"}</td>
                      <td className="px-3 py-2.5 text-right text-slate-700">{i.estimated_story_point ?? "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right text-slate-700">{i.duration ?? "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-700">{i.assignee ?? "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-slate-700">{i.reporter ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
