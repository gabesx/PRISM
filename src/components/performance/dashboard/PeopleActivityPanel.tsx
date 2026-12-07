"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Users } from "lucide-react";
import { EmptyState, Skeleton } from "./ui";

type Props = { start: string; end: string; division: string; personId: string };

type ActivityPerson = {
  login: string;
  name: string;
  userId: number | null;
  division: string | null;
  mapped: boolean;
  mrCreated: number;
  mrApproved: number;
  totalRepos: number;
  totalPushes: number;
  totalEvents: number;
  locAdded: number;
  locRemoved: number;
  locUpdated: number;
  comments: number;
};

type MrDetail = {
  id: string;
  number: number | null;
  title: string;
  url: string | null;
  repo: string | null;
  state: string | null;
  reviewed: boolean;
  locAdded: number;
  locRemoved: number;
  locUpdated: number;
  createdDate: string | null;
  closeDate: string | null;
  ageDays: number | null;
};

type ActivityUserDetail = {
  login: string;
  timing: {
    first_mr_created: string | null;
    last_commit_date: string | null;
    last_mr_close: string | null;
    avg_age_days: number | null;
  };
  mrs: MrDetail[];
};

type ApiResponse = {
  success: boolean;
  message?: string;
  summary?: ActivityPerson[];
  detail?: ActivityUserDetail | null;
  meta?: { empty_reason: string | null; unmapped_count: number };
  truncation?: { truncated: boolean; cap: number; oldest_retained: string | null };
};

type SortCol =
  | "name"
  | "mrCreated"
  | "mrApproved"
  | "totalRepos"
  | "totalPushes"
  | "totalEvents"
  | "locRemoved"
  | "locAdded"
  | "locUpdated"
  | "comments";

// Summary columns in display order: [key, header, numeric?].
const COLUMNS: Array<[SortCol, string, boolean]> = [
  ["name", "User", false],
  ["mrCreated", "MR Created", true],
  ["mrApproved", "MR Approved", true],
  ["totalRepos", "Total Repo", true],
  ["totalPushes", "Total Pushes", true],
  ["totalEvents", "Total Events", true],
  ["locRemoved", "LoC Removed", true],
  ["locAdded", "LoC Added", true],
  ["locUpdated", "LoC Updated", true],
  ["comments", "Comment", true],
];

const NUM_FIELDS: Record<Exclude<SortCol, "name">, keyof ActivityPerson> = {
  mrCreated: "mrCreated",
  mrApproved: "mrApproved",
  totalRepos: "totalRepos",
  totalPushes: "totalPushes",
  totalEvents: "totalEvents",
  locRemoved: "locRemoved",
  locAdded: "locAdded",
  locUpdated: "locUpdated",
  comments: "comments",
};

const EMPTY_MESSAGE: Record<string, string> = {
  no_sync: "No GitHub sync yet — connect GitHub and run a sync from Settings.",
  no_activity: "No GitHub activity in this period. Try widening the date range.",
};

const nf = (n: number) => n.toLocaleString();

const PREVIEW_LIMIT = 8;

export default function PeopleActivityPanel({ start, end, division, personId }: Props) {
  const [resp, setResp] = useState<ApiResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sort, setSort] = useState<{ col: SortCol; dir: "asc" | "desc" }>({ col: "totalEvents", dir: "desc" });
  const [selected, setSelected] = useState<ActivityPerson | null>(null);
  const [detail, setDetail] = useState<ActivityUserDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ start_date: start });
    if (end) params.set("end_date", end);
    try {
      const res = await fetch(`/api/performance/events?${params}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const data: ApiResponse = await res.json();
      if (!res.ok || !data.success) {
        setError(data.message ?? "Failed to load people activity.");
        setResp(null);
      } else {
        setResp(data);
      }
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError("Network error. Please try again.");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [start, end]);

  useEffect(() => {
    if (!start) return;
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load, start]);

  // Fetch the per-user MR drill-down when a row is selected. Deferred so the
  // effect doesn't setState synchronously (react-hooks/set-state-in-effect).
  const loadDetail = useCallback(
    async (login: string, signal: AbortSignal) => {
      setDetailLoading(true);
      setDetail(null);
      const params = new URLSearchParams({ start_date: start, login });
      if (end) params.set("end_date", end);
      try {
        const res = await fetch(`/api/performance/events?${params}`, { cache: "no-store", signal });
        const data: ApiResponse = await res.json();
        if (data.success) setDetail(data.detail ?? null);
      } catch {
        // aborted or network error — modal shows the empty state
      } finally {
        if (!signal.aborted) setDetailLoading(false);
      }
    },
    [start, end]
  );

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    const t = setTimeout(() => void loadDetail(selected.login, controller.signal), 0);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [selected, loadDetail]);

  function toggleSort(col: SortCol) {
    setSort((prev) =>
      prev.col === col
        ? { col, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { col, dir: col === "name" ? "asc" : "desc" }
    );
  }

  // Division/person narrow the already-fetched, already-scoped rows client-side
  // — the events API has no division/person_id params (see Global Constraints).
  const people = useMemo(() => {
    const rows = resp?.summary ?? [];
    return rows.filter(
      (p) => (!division || p.division === division) && (!personId || String(p.userId) === personId)
    );
  }, [resp, division, personId]);

  const sortedRows = useMemo(() => {
    const rows = [...people];
    rows.sort((a, b) => {
      let cmp: number;
      if (sort.col === "name") cmp = a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      else cmp = (a[NUM_FIELDS[sort.col]] as number) - (b[NUM_FIELDS[sort.col]] as number);
      return sort.dir === "asc" ? cmp : -cmp;
    });
    return rows;
  }, [people, sort]);

  const emptyReason = resp?.meta?.empty_reason ?? null;
  const truncation = resp?.truncation?.truncated ? resp.truncation : null;
  const unmappedCount = people.filter((p) => !p.mapped).length;
  const hasMore = sortedRows.length > PREVIEW_LIMIT;
  const visibleRows = expanded ? sortedRows : sortedRows.slice(0, PREVIEW_LIMIT);
  // First paint: resp hasn't arrived yet, so there's nothing to distinguish
  // "loading" from "empty" without an explicit skeleton branch.
  const initialLoading = loading && !resp;

  const sortableTh = (col: SortCol, label: string, align: "left" | "right", pad = "px-3") => (
    <th key={col} className={`${pad} py-2 font-semibold ${align === "right" ? "text-right" : "text-left"}`}>
      <button
        type="button"
        onClick={() => toggleSort(col)}
        className={`inline-flex items-center gap-1 hover:text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 rounded ${
          align === "right" ? "flex-row-reverse" : ""
        } ${sort.col === col ? "text-slate-700" : ""}`}
      >
        {label}
        <span className="text-[9px] text-slate-400">
          {sort.col === col ? (sort.dir === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </button>
    </th>
  );

  return (
    <div className="rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_2px_rgba(15,23,42,0.05),0_8px_24px_-12px_rgba(15,23,42,0.12)]">
      {error && <div className="px-6 py-8 text-sm text-red-600">{error}</div>}

      {!error && initialLoading && (
        <div className="px-6 py-5">
          <Skeleton className="h-4 w-40" />
          <div className="mt-4 space-y-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        </div>
      )}

      {!error && !initialLoading && truncation && (
        <div
          className="mx-4 mt-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          role="status"
        >
          <p className="font-medium">This period has more activity than one read returns.</p>
          <p className="mt-1 text-amber-800">
            Capped at {truncation.cap.toLocaleString()} rows, newest first
            {truncation.oldest_retained ? `, back to ${truncation.oldest_retained.slice(0, 10)}` : ""}.
            Events before that are missing from these counts — narrow the date range to see them.
          </p>
        </div>
      )}

      {!error && !initialLoading && emptyReason && (
        <div className="px-6 py-12 text-center text-sm text-slate-500">
          {EMPTY_MESSAGE[emptyReason] ?? "No data for this period."}
        </div>
      )}

      {!error && !initialLoading && !emptyReason && people.length === 0 && (
        <div className="px-6 py-8">
          <EmptyState
            icon={Users}
            title="No matching contributors"
            description="No GitHub activity for this division/person in the selected period."
          />
        </div>
      )}

      {!error && !initialLoading && !emptyReason && people.length > 0 && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-6 pt-5 pb-3">
            <span className="text-xs text-slate-500">{people.length} contributors · click a row for details</span>
            <div className="flex items-center gap-3">
              {unmappedCount > 0 && (
                <span className="text-xs text-slate-400">
                  {unmappedCount} not linked to a roster member — map in Settings → Team Roster → GitHub mapping.
                </span>
              )}
              {hasMore && (
                <button
                  type="button"
                  onClick={() => setExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-indigo-600 transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] hover:bg-indigo-50 hover:text-indigo-700 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                >
                  {expanded ? (
                    <>
                      Show less <ChevronUp className="h-3.5 w-3.5" />
                    </>
                  ) : (
                    <>
                      Show all ({sortedRows.length}) <ChevronDown className="h-3.5 w-3.5" />
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
          <div className="overflow-x-auto border-t border-slate-100">
            <table className="w-full text-sm whitespace-nowrap">
              <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                <tr className="border-b border-slate-100">
                  {COLUMNS.map(([col, label, numeric], i) =>
                    sortableTh(col, label, numeric ? "right" : "left", i === 0 ? "px-4" : "px-3")
                  )}
                </tr>
              </thead>
              <tbody className={loading ? "opacity-50" : ""}>
                {visibleRows.map((p) => (
                  <tr
                    key={p.login}
                    onClick={() => setSelected(p)}
                    className="border-b border-slate-50 hover:bg-indigo-50/50 cursor-pointer"
                  >
                    <td className="px-4 py-2.5">
                      <span className="font-medium text-slate-900">{p.name}</span>
                      {p.division && <span className="ml-2 text-xs text-slate-400">{p.division}</span>}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.mrCreated)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.mrApproved)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.totalRepos)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.totalPushes)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-slate-900">
                      {nf(p.totalEvents)}
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-rose-600">{nf(p.locRemoved)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-emerald-700">{nf(p.locAdded)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.locUpdated)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-slate-700">{nf(p.comments)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-6 py-3 text-xs text-slate-400">
            MR Approved = the person&rsquo;s own MRs that received a review. Total Pushes = commits. LoC
            Updated = lines rewritten (min of additions/deletions per MR). Line counts come from MRs.
          </p>
        </>
      )}

      {selected && (
        <PeopleActivityDetailModal
          person={selected}
          detail={detail}
          loading={detailLoading}
          onClose={() => setSelected(null)}
        />
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-lg border border-slate-200 px-3 py-2">
      <div className="text-lg font-bold text-slate-900 tabular-nums">{value}</div>
      <div className="text-[11px] text-slate-500">{label}</div>
    </div>
  );
}

function PeopleActivityDetailModal({
  person,
  detail,
  loading,
  onClose,
}: {
  person: ActivityPerson;
  detail: ActivityUserDetail | null;
  loading: boolean;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/40 p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div className="mt-8 w-full max-w-5xl rounded-xl bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between px-6 py-4 border-b border-slate-100">
          <div>
            <h3 className="text-lg font-semibold text-slate-900">
              {person.name}
              {person.userId != null && (
                <Link
                  href={`/performance/people/${person.userId}`}
                  className="ml-2 text-sm font-normal text-indigo-600 hover:underline"
                >
                  full profile →
                </Link>
              )}
            </h3>
            <div className="text-xs text-slate-500 mt-0.5">
              @{person.login}
              {person.division && ` · ${person.division}`}
              {!person.mapped && " · not linked to a roster member"}
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-full p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="px-6 py-4 space-y-4">
          <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
            <Stat label="MR Created" value={nf(person.mrCreated)} />
            <Stat label="MR Approved" value={nf(person.mrApproved)} />
            <Stat label="Total Repo" value={nf(person.totalRepos)} />
            <Stat label="Total Pushes" value={nf(person.totalPushes)} />
            <Stat label="Total Events" value={nf(person.totalEvents)} />
            <Stat label="LoC Added" value={nf(person.locAdded)} />
            <Stat label="LoC Removed" value={nf(person.locRemoved)} />
            <Stat label="LoC Updated" value={nf(person.locUpdated)} />
            <Stat label="Comments" value={nf(person.comments)} />
            <Stat label="Avg MR age (d)" value={detail?.timing.avg_age_days ?? "—"} />
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-slate-500">
            <span>
              First MR created: <strong className="text-slate-700">{detail?.timing.first_mr_created ?? "—"}</strong>
            </span>
            <span>
              Last commit: <strong className="text-slate-700">{detail?.timing.last_commit_date ?? "—"}</strong>
            </span>
            <span>
              Last MR close: <strong className="text-slate-700">{detail?.timing.last_mr_close ?? "—"}</strong>
            </span>
          </div>

          <div className="rounded-lg border border-slate-200 overflow-hidden">
            <div className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-50 border-b border-slate-100">
              Merge requests {detail ? `(${detail.mrs.length})` : ""}
            </div>
            {loading ? (
              <div className="px-4 py-10 text-center text-sm text-slate-400">Loading…</div>
            ) : !detail || detail.mrs.length === 0 ? (
              <div className="px-4 py-10 text-center text-sm text-slate-400">
                No merge requests created in this period.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[50vh]">
                <table className="w-full text-sm whitespace-nowrap">
                  <thead className="text-[11px] uppercase tracking-wide text-slate-500 sticky top-0 bg-white">
                    <tr className="border-b border-slate-100">
                      <th className="px-3 py-2 text-left font-semibold">Id</th>
                      <th className="px-3 py-2 text-left font-semibold">Title</th>
                      <th className="px-3 py-2 text-left font-semibold">Repo</th>
                      <th className="px-3 py-2 text-left font-semibold">State</th>
                      <th className="px-3 py-2 text-center font-semibold">Reviewed</th>
                      <th className="px-3 py-2 text-right font-semibold">Added</th>
                      <th className="px-3 py-2 text-right font-semibold">Removed</th>
                      <th className="px-3 py-2 text-right font-semibold">Updated</th>
                      <th className="px-3 py-2 text-left font-semibold">Created</th>
                      <th className="px-3 py-2 text-left font-semibold">Closed</th>
                      <th className="px-3 py-2 text-right font-semibold">Age (d)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.mrs.map((m) => (
                      <tr key={m.id} className="border-b border-slate-50 hover:bg-slate-50/60">
                        <td className="px-3 py-2 tabular-nums text-slate-500">{m.id}</td>
                        <td className="px-3 py-2 max-w-[280px] truncate">
                          {m.url ? (
                            <a href={m.url} target="_blank" rel="noreferrer" className="text-indigo-600 hover:underline">
                              {m.title}
                            </a>
                          ) : (
                            m.title
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-500">{m.repo ?? "—"}</td>
                        <td className="px-3 py-2 text-slate-500 capitalize">{m.state ?? "—"}</td>
                        <td className="px-3 py-2 text-center">{m.reviewed ? "✓" : "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-emerald-700">{nf(m.locAdded)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-rose-600">{nf(m.locRemoved)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">{nf(m.locUpdated)}</td>
                        <td className="px-3 py-2 text-slate-500">{m.createdDate ?? "—"}</td>
                        <td className="px-3 py-2 text-slate-500">{m.closeDate ?? "—"}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">{m.ageDays ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
