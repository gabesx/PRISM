"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import PersonActivityHeatmap, { type ActivitySeries } from "./PersonActivityHeatmap";
import ReportedDetailModal, { type ReportedDetailItem } from "./ReportedDetailModal";
import { Sparkline } from "./dashboard/Sparkline";
import { splitByAc, groupByService, groupByParent, classifyAc } from "@/lib/performance/personBugDefects";
import type { ReviewLoadEntry, StalePr, TaskRow } from "./dashboard/types";

// Per-person trend metric — the server picks this person's row out of the
// trends build, so the browser no longer downloads the whole team.
type PersonMetric = { value: number; previous: number; change_pct: number | null; spark: number[] };
type TrendRow = { key: string; name: string; metrics: Record<string, PersonMetric> };

// A single stat card. `sub` is the mockup's per-card caption; `metric` drives
// the delta/sparkline. Point-in-time cards pass no metric; `valueText` overrides
// the displayed value (e.g. "3.9d").
type RhythmCard = {
  key: string;
  label: string;
  sub: string;
  metric: PersonMetric | null;
  value?: number;
  valueText?: string;
};

// Only the dashboard slices this page renders — the BFF drops the rest of the
// SCM payload (cards, filter dropdowns, the whole visible roster) server-side.
type PersonDashboard = {
  tasks_done: TaskRow[];
  review_load: ReviewLoadEntry[];
  stale_prs: StalePr[];
  stale_pr_threshold_days: number;
};

type JiraIssue = {
  issue_key: string;
  summary: string | null;
  status: string;
  workflow: "done" | "in_progress" | "backlog";
};

type CycleTime = {
  value_days: number | null;
  previous_days: number | null;
  change_pct: number | null;
  count: number;
};

// A bug/defect this person reported (the "Reported" tab + Bug & Defects section).
type ReportedItem = {
  key: string;
  summary: string | null;
  kind: "defect" | "bug";
  status: string | null;
  priority: string | null;
  severity: string | null;
  date: string | null;
  service: string | null;
  parentKey: string | null;
  parentSummary: string | null;
  labels: string[];
};

// The whole page in one response — /api/performance/people/{id}.
type StuckWip = {
  threshold_days: number;
  items: { issue_key: string; summary: string | null; status: string; days: number }[];
  unknown_age: number;
};

type ConfluencePage = { id: string; title: string; url: string | null; date: string | null };
type ConfluenceCards = {
  enabled: boolean;
  created_count: number;
  updated_count: number;
  created: ConfluencePage[];
  updated: ConfluencePage[];
};
type PeerMetric = { mine: number | null; squad_median: number | null };
type PeerContext = {
  squad: string;
  member_count: number;
  completion_rate: PeerMetric;
  completed_point: PeerMetric;
};

type Payload = {
  issues: JiraIssue[];
  stuck_wip?: StuckWip;
  cycle_time: CycleTime;
  rework: { reopened: number; rework: number };
  reported: {
    items: ReportedItem[];
    ac_labels: string[];
    non_ac_labels: string[];
    attribution: "reporter" | "qa_union" | "eng_union";
  };
  activity: { series: ActivitySeries; confluence_warning: string | null };
  confluence: ConfluenceCards;
  peer: PeerContext | null;
  trends: { github: TrendRow | null; jira: TrendRow | null };
  dashboard: PersonDashboard | null;
  people?: { id: number; name: string }[];
};

type Props = {
  jiraUserId: number;
  name: string;
  people: { id: number; name: string }[];
  githubLogin: string | null;
  email: string | null;
  division: string | null;
  tribe: string | null;
  squad: string | null;
  rosterMemberId: number | null;
  jiraBrowseBase: string | null;
  defaultStart: string;
  defaultEnd: string;
};

// "3d ago" / "today" from an ISO timestamp.
function ago(iso: string | null): string {
  if (!iso) return "";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "1d ago";
  return `${days}d ago`;
}

const isPr = (t: TaskRow) => (t.url ?? "").includes("/pull/");

function Section({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-xl bg-white p-6 shadow-sm">
      <h2 className="font-semibold text-slate-900">{title}</h2>
      {subtitle && <p className="mb-4 mt-0.5 text-xs text-slate-500">{subtitle}</p>}
      {!subtitle && <div className="mb-4" />}
      {children}
    </section>
  );
}

function StatusBadge({ workflow, label }: { workflow?: string; label: string }) {
  const cls =
    workflow === "done"
      ? "bg-emerald-50 text-emerald-700"
      : workflow === "in_progress"
        ? "bg-amber-50 text-amber-700"
        : "bg-slate-100 text-slate-600";
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${cls}`}>{label}</span>;
}

const PER_PAGE_OPTIONS = [10, 20, 100, "all"] as const;
type PerPage = 10 | 20 | 100 | "all";

type PagingControls = {
  status: string;
  setStatus: (s: string) => void;
  statuses: string[];
  perPage: PerPage;
  setPerPage: (p: PerPage) => void;
  page: number;
  lastPage: number;
  total: number;
  prev: () => void;
  next: () => void;
};

// Client-side status filter + page-size + pager over an already-fetched list.
function useStatusPaging<T>(items: T[], statusOf: (t: T) => string | null) {
  const [status, setStatusRaw] = useState("all");
  const [perPage, setPerPageRaw] = useState<PerPage>(20);
  const [page, setPage] = useState(1);

  const statuses = useMemo(
    () => Array.from(new Set(items.map((i) => statusOf(i) || "—"))).sort(),
    [items, statusOf]
  );
  const filtered = useMemo(
    () => (status === "all" ? items : items.filter((i) => (statusOf(i) || "—") === status)),
    [items, status, statusOf]
  );
  const total = filtered.length;
  const size = perPage === "all" ? Math.max(total, 1) : perPage;
  const lastPage = Math.max(1, Math.ceil(total / size));
  const cur = Math.min(page, lastPage);
  const rows = perPage === "all" ? filtered : filtered.slice((cur - 1) * perPage, cur * perPage);

  return {
    rows,
    controls: {
      status,
      setStatus: (s: string) => { setStatusRaw(s); setPage(1); },
      statuses,
      perPage,
      setPerPage: (p: PerPage) => { setPerPageRaw(p); setPage(1); },
      page: cur,
      lastPage,
      total,
      prev: () => setPage(Math.max(1, cur - 1)),
      next: () => setPage(Math.min(lastPage, cur + 1)),
    } satisfies PagingControls,
  };
}

function ListControls({ c }: { c: PagingControls }) {
  const selectCls = "rounded-md border border-slate-200 px-2 py-1 text-slate-700";
  const from = c.total === 0 ? 0 : (c.page - 1) * (c.perPage === "all" ? c.total : c.perPage) + 1;
  const to = c.perPage === "all" ? c.total : Math.min(c.page * c.perPage, c.total);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-600">
      <label className="flex items-center gap-1.5">
        <span className="text-slate-400">Status</span>
        <select value={c.status} onChange={(e) => c.setStatus(e.target.value)} className={selectCls}>
          <option value="all">All statuses</option>
          {c.statuses.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-1.5">
        <span className="text-slate-400">Show</span>
        <select
          value={String(c.perPage)}
          onChange={(e) => c.setPerPage(e.target.value === "all" ? "all" : (Number(e.target.value) as PerPage))}
          className={selectCls}
        >
          {PER_PAGE_OPTIONS.map((o) => (
            <option key={o} value={String(o)}>
              {o === "all" ? "All" : o}
            </option>
          ))}
        </select>
      </label>
      <span className="text-slate-400">
        {from}–{to} of {c.total}
      </span>
      {c.lastPage > 1 && (
        <span className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={c.prev}
            disabled={c.page <= 1}
            className="rounded-md border border-slate-200 px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            ← Prev
          </button>
          <span className="text-slate-500">
            Page {c.page} / {c.lastPage}
          </span>
          <button
            type="button"
            onClick={c.next}
            disabled={c.page >= c.lastPage}
            className="rounded-md border border-slate-200 px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            Next →
          </button>
        </span>
      )}
    </div>
  );
}

const issueStatusOf = (i: JiraIssue) => i.status;
const reportedStatusOf = (i: ReportedItem) => i.status;

// Canonical orders for the Bug & Defects breakdowns; unknowns are appended and
// null/empty falls into "Unspecified" (always last).
const SEVERITY_ORDER = ["Critical", "Major", "Moderate", "Minor", "Low"];
const PRIORITY_ORDER = ["Highest", "High", "Medium", "Low", "Lowest"];

function normLevel(raw: string | null, canonical: string[]): string {
  const t = (raw ?? "").trim();
  if (!t) return "Unspecified";
  return canonical.find((c) => c.toLowerCase() === t.toLowerCase()) ?? t;
}

// Build ordered columns + per-column counts for a reported-item field.
function tally(items: ReportedItem[], get: (i: ReportedItem) => string | null, canonical: string[]) {
  const counts: Record<string, number> = {};
  for (const it of items) {
    const k = normLevel(get(it), canonical);
    counts[k] = (counts[k] ?? 0) + 1;
  }
  const extras = Object.keys(counts).filter((k) => !canonical.includes(k) && k !== "Unspecified");
  const cols = [...new Set([...canonical, ...extras, "Unspecified"])];
  return { cols, counts, total: items.length };
}

// A one-row breakdown table with red heat cells (darker = more), matching the mockup.
function HeatTable({
  name,
  cols,
  counts,
  total,
  onCell,
}: {
  name: string;
  cols: string[];
  counts: Record<string, number>;
  total: number;
  onCell?: (col: string) => void;
}) {
  const max = Math.max(0, ...cols.map((c) => counts[c] ?? 0));
  const heat = (n: number) => {
    if (n <= 0 || max <= 0) return "text-slate-300";
    const r = n / max;
    if (r > 0.66) return "bg-red-400 text-white font-semibold";
    if (r > 0.33) return "bg-red-200 text-slate-800";
    return "bg-red-50 text-slate-700";
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            <th className="py-2 pr-4">Reporter</th>
            {cols.map((c) => (
              <th key={c} className="px-3 py-2 text-center">{c}</th>
            ))}
            <th className="px-3 py-2 text-center">Total</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-slate-100">
            <td className="py-2 pr-4 font-medium text-slate-800">{name}</td>
            {cols.map((c) => {
              const n = counts[c] ?? 0;
              const clickable = Boolean(onCell) && n > 0;
              return (
                <td key={c} className={`px-3 py-2 text-center tabular-nums ${heat(n)}`}>
                  {clickable ? (
                    <button type="button" onClick={() => onCell!(c)} className="w-full hover:underline focus:outline-none">
                      {n}
                    </button>
                  ) : (
                    n || ""
                  )}
                </td>
              );
            })}
            <td className="px-3 py-2 text-center font-semibold tabular-nums text-slate-900">
              {onCell && total > 0 ? (
                <button type="button" onClick={() => onCell("Total")} className="hover:underline focus:outline-none">
                  {total}
                </button>
              ) : (
                total
              )}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

// Element-wise sum of aligned sparklines (same window ⇒ same bucket order).
function sumSpark(a: number[], b: number[]): number[] {
  const n = Math.max(a.length, b.length);
  return Array.from({ length: n }, (_, i) => (a[i] ?? 0) + (b[i] ?? 0));
}

// Merge PersonMetrics into one — values/previous summed, sparklines added,
// change_pct recomputed. Used for Events (∑ GitHub activity) and Closed (Jira + GitHub).
function combineMetrics(metrics: (PersonMetric | undefined)[]): PersonMetric {
  let value = 0;
  let previous = 0;
  let spark: number[] = [];
  for (const m of metrics) {
    if (!m) continue;
    value += m.value;
    previous += m.previous;
    spark = sumSpark(spark, m.spark);
  }
  const change_pct = previous > 0 ? ((value - previous) / previous) * 100 : null;
  return { value, previous, change_pct, spark };
}

function DeltaText({ metric }: { metric: PersonMetric }) {
  const pct = metric.change_pct;
  if (pct == null || Math.round(pct) === 0) {
    return <span className="text-slate-400">→ no change</span>;
  }
  const up = pct > 0;
  return (
    <span className="text-slate-500">
      {up ? "▲ +" : "▼ "}
      {Math.round(pct)}% vs prior
    </span>
  );
}

function RhythmCardView({ card }: { card: RhythmCard }) {
  const value = card.valueText ?? (card.metric ? card.metric.value : (card.value ?? 0));
  const hasSpark = card.metric?.spark.some((v) => v > 0) ?? false;
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
          {card.label}
        </div>
        {hasSpark && card.metric && (
          <span className="h-7 w-16 shrink-0">
            <Sparkline values={card.metric.spark} compact />
          </span>
        )}
      </div>
      <div className="mt-1 text-3xl font-bold tabular-nums text-slate-900">{value}</div>
      <div className="mt-1 text-[11px] leading-snug text-slate-500">{card.sub}</div>
      {card.metric && (
        <div className="mt-1 text-[11px]">
          <DeltaText metric={card.metric} />
        </div>
      )}
    </div>
  );
}

// "You" vs the squad median for one metric — context, not a verdict, so no
// red/green coloring: a squad median is a shape of the team, not a target.
function PeerCardView({
  label,
  mine,
  squadMedian,
  format,
}: {
  label: string;
  mine: number | null;
  squadMedian: number | null;
  format: (n: number) => string;
}) {
  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
      <div className="mt-1 text-3xl font-bold tabular-nums text-slate-900">
        {mine != null ? format(mine) : "—"}
      </div>
      <div className="mt-1 text-[11px] leading-snug text-slate-500">
        Squad median: {squadMedian != null ? format(squadMedian) : "—"}
      </div>
    </div>
  );
}

export default function PersonPerformanceView(props: Props) {
  const router = useRouter();
  const [start, setStart] = useState(props.defaultStart);
  const [end, setEnd] = useState(props.defaultEnd);
  // Draft dates are bound to the inputs; applied `start`/`end` (which drive
  // the fetch) only move on explicit "Apply", so keystrokes/arrow-nudges on
  // the date pickers don't re-fetch on every intermediate value.
  const [draftStart, setDraftStart] = useState(props.defaultStart);
  const [draftEnd, setDraftEnd] = useState(props.defaultEnd);
  const datesDirty = draftStart !== start || draftEnd !== end;
  function applyDates() {
    setStart(draftStart);
    setEnd(draftEnd);
  }
  // In-header person switcher (jump between profiles without the directory).
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switchQuery, setSwitchQuery] = useState("");
  // "Copy link" feedback — resets on its own, no need to track a timer.
  const [linkCopied, setLinkCopied] = useState(false);
  const [data, setData] = useState<Payload | null>(null);
  const filteredPeople = useMemo(() => {
    const list = data?.people ?? props.people;
    const q = switchQuery.trim().toLowerCase();
    return (q ? list.filter((p) => p.name.toLowerCase().includes(q)) : list).slice(0, 200);
  }, [data?.people, props.people, switchQuery]);
  useEffect(() => {
    if (!switcherOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSwitcherOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [switcherOpen]);
  const [tab, setTab] = useState<"assigned" | "pr_authored" | "reported" | "reviewed">("assigned");

  // Mirror the range into the URL so a copied link reopens the same window.
  // replaceState rather than router.replace: this page is force-dynamic, so a
  // navigation would re-run the server component just to change two query
  // params the client already holds.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("start_date") === start && url.searchParams.get("end_date") === end) {
      return;
    }
    url.searchParams.set("start_date", start);
    url.searchParams.set("end_date", end);
    window.history.replaceState(null, "", url);
  }, [start, end]);

  // One request for the whole page, superseded (and aborted) whenever the date
  // range or the person changes — a slow earlier range can no longer land on
  // top of a newer one.
  useEffect(() => {
    const ctrl = new AbortController();
    void fetch(
      `/api/performance/people/${props.jiraUserId}?start_date=${start}&end_date=${end}`,
      { cache: "no-store", signal: ctrl.signal }
    )
      .then((r) => r.json())
      .then((d) => setData(d?.success ? (d as Payload) : null))
      .catch(() => {
        if (!ctrl.signal.aborted) setData(null);
      });
    return () => ctrl.abort();
  }, [props.jiraUserId, start, end]);

  const dash = data?.dashboard ?? null;
  const stuck = data?.stuck_wip ?? null;
  const issues = useMemo(() => data?.issues ?? [], [data]);
  const reported = useMemo(() => data?.reported.items ?? [], [data]);
  const acLabelSets = useMemo(
    () => ({ ac: data?.reported.ac_labels ?? [], nonAc: data?.reported.non_ac_labels ?? [] }),
    [data]
  );
  // Attribution: QA/TE = name on reporter or owner; engineers = assignee or owner.
  const attrMode: "qa" | "eng" = data?.reported.attribution === "eng_union" ? "eng" : "qa";
  const activity = data?.activity ?? null;
  const confluence = data?.confluence ?? null;
  const peer = data?.peer ?? null;
  const ghRow = data?.trends.github ?? null;
  const jiraRow = data?.trends.jira ?? null;

  const mergedPrs = useMemo(() => (dash?.tasks_done ?? []).filter(isPr), [dash]);
  const closed = useMemo(() => (dash?.tasks_done ?? []).filter((t) => !isPr(t)), [dash]);
  const reviews = useMemo(
    () => (dash?.review_load ?? []).flatMap((e) => e.items),
    [dash]
  );

  // Rhythm cards — mix of GitHub trend metrics and Jira throughput.
  const rhythm = useMemo<RhythmCard[]>(() => {
    const gh = ghRow?.metrics ?? {};
    const jira = jiraRow?.metrics ?? {};
    const empty: PersonMetric = { value: 0, previous: 0, change_pct: null, spark: [] };
    return [
      {
        key: "events",
        label: "Events",
        sub: "GitHub activity this window",
        metric: combineMetrics([gh.prs_merged, gh.commits, gh.tasks_closed, gh.reviews, gh.comments]),
      },
      {
        key: "in_progress",
        label: "In progress",
        sub: "assigned, status=in_progress (point-in-time)",
        metric: null,
        value: issues.filter((i) => i.workflow === "in_progress").length,
      },
      {
        key: "closed",
        label: "Closed",
        sub: "tasks closed in window (Jira + GitHub)",
        metric: combineMetrics([jira.tasks, gh.tasks_closed]),
      },
      {
        key: "merged_prs",
        label: "Merged PRs",
        sub: "PRs merged in window",
        metric: gh.prs_merged ?? empty,
      },
      {
        key: "reviews",
        label: "Reviews",
        sub: "reviews delivered in window",
        metric: gh.reviews ?? empty,
      },
    ];
  }, [ghRow, jiraRow, issues]);

  // Quality cards — all server-derived now. Reopened & rework still read the
  // Jira status logs, but they are counted where the logs already live rather
  // than shipping a changelog per issue to the browser.
  const quality = useMemo<RhythmCard[]>(() => {
    const reopened = data?.rework.reopened ?? 0;
    const rework = data?.rework.rework ?? 0;
    const ct = data?.cycle_time ?? null;
    const cycleMetric: PersonMetric | null =
      ct && ct.value_days != null
        ? { value: ct.value_days, previous: ct.previous_days ?? 0, change_pct: ct.change_pct, spark: [] }
        : null;
    return [
      {
        key: "cycle",
        label: "Median cycle time",
        sub: `${ct?.count ?? 0} closed in window (Jira + GitHub PRs), created → done`,
        metric: cycleMetric,
        valueText: ct?.value_days != null ? `${ct.value_days}d` : "—",
      },
      {
        key: "reopened",
        label: "Reopened",
        sub: "tasks moved back from done after closing",
        metric: null,
        value: reopened,
      },
      {
        key: "rework",
        label: "Rework",
        sub: "back-and-forth rounds on a task (backward status moves)",
        metric: null,
        value: rework,
      },
    ];
  }, [data]);

  // Status filter + pagination for the Assigned and Reported tabs.
  const assignedPaging = useStatusPaging(issues, issueStatusOf);
  const reportedPaging = useStatusPaging(reported, reportedStatusOf);

  // Rich reported-issue detail for the drill-down modal (lazy; changelog is slow).
  const [detail, setDetail] = useState<{ items: ReportedDetailItem[]; range: string } | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailModal, setDetailModal] = useState<{ title: string; pred: (i: ReportedDetailItem) => boolean } | null>(null);

  const openDetail = useCallback(
    (title: string, pred: (i: ReportedDetailItem) => boolean) => {
      setDetailModal({ title, pred });
      const range = `${start}:${end}`;
      if (detail?.range === range || detailLoading) return;
      setDetailLoading(true);
      void fetch(`/api/performance/reported-detail?user_id=${props.jiraUserId}&attribution=auto&start_date=${start}&end_date=${end}`, { cache: "no-store" })
        .then((r) => r.json())
        .then((d) => setDetail({ items: d?.success ? ((d.items ?? []) as ReportedDetailItem[]) : [], range }))
        .catch(() => setDetail({ items: [], range }))
        .finally(() => setDetailLoading(false));
    },
    [props.jiraUserId, start, end, detail, detailLoading]
  );

  // Bug & Defects breakdown (reporter-attributed, over the selected range).
  const bugDefects = useMemo(() => {
    const bugs = reported.filter((r) => r.kind === "bug").length;
    const defects = reported.filter((r) => r.kind === "defect").length;
    const ratio = defects > 0 ? (bugs / defects).toFixed(2) : bugs > 0 ? "∞" : "0.00";
    const slip = bugs + defects > 0 ? `${Math.round((bugs / (bugs + defects)) * 100)}%` : "0%";
    return {
      bugs,
      defects,
      ratio,
      slip,
      severity: tally(reported, (i) => i.severity, SEVERITY_ORDER),
      priority: tally(reported, (i) => i.priority, PRIORITY_ORDER),
    };
  }, [reported]);

  // AC vs non-AC (by label), per service/feature, and per epic/parent — all
  // cuts of the same reported set (src/lib/performance/personBugDefects).
  const acSplit = useMemo(
    () => splitByAc(reported, acLabelSets.ac, acLabelSets.nonAc),
    [reported, acLabelSets]
  );
  const serviceGroups = useMemo(() => groupByService(reported), [reported]);
  const parentGroups = useMemo(() => groupByParent(reported), [reported]);
  const parentMax = useMemo(
    () => Math.max(1, ...parentGroups.map((g) => g.total)),
    [parentGroups]
  );
  // QA/TE: reporter or owner. Engineers: assignee or owner.
  const attrPhrase = attrMode === "qa" ? "reported or owned by" : "assigned to or owned by";

  const jiraUrl = (key: string) =>
    props.jiraBrowseBase ? `${props.jiraBrowseBase}/browse/${key}` : null;

  const identity = [
    props.githubLogin && `GH: ${props.githubLogin}`,
    props.email,
    [props.tribe, props.squad].filter(Boolean).join(" · ") || null,
  ]
    .filter(Boolean)
    .join("  ·  ");

  // The URL already carries start/end (synced above), so "share" is just
  // handing the current, already-shareable link to the clipboard.
  const copyLink = useCallback(() => {
    void navigator.clipboard.writeText(window.location.href).then(() => {
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    });
  }, []);

  const exportCsvUrl = `/api/users/${props.jiraUserId}/performance/export?start_date=${start}&end_date=${end}&format=csv`;

  return (
    <div className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
      <Link
        href="/performance/workload"
        className="inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-700"
      >
        ← Back to Workload
      </Link>
      {/* Identity header + date range */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <button
                type="button"
                onClick={() => setSwitcherOpen((o) => !o)}
                className="group flex items-center gap-1.5 text-2xl font-bold tracking-tight text-slate-900 hover:text-indigo-700 focus:outline-none"
                title="Switch person"
              >
                {props.name}
                <span className="text-base font-normal text-slate-400 group-hover:text-indigo-500">▾</span>
              </button>
              {switcherOpen && (
                <>
                  <button
                    type="button"
                    aria-hidden
                    tabIndex={-1}
                    onClick={() => setSwitcherOpen(false)}
                    className="fixed inset-0 z-10 cursor-default"
                  />
                  <div className="absolute left-0 z-20 mt-1 w-72 rounded-lg border border-slate-200 bg-white shadow-lg">
                    <input
                      autoFocus
                      value={switchQuery}
                      onChange={(e) => setSwitchQuery(e.target.value)}
                      placeholder="Search people…"
                      className="w-full rounded-t-lg border-b border-slate-100 px-3 py-2 text-sm text-slate-800 focus:outline-none"
                    />
                    <ul className="max-h-72 overflow-y-auto py-1">
                      {filteredPeople.map((p) => (
                        <li key={p.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setSwitcherOpen(false);
                              if (p.id !== props.jiraUserId) router.push(`/performance/people/${p.id}`);
                            }}
                            className={`block w-full px-3 py-1.5 text-left text-sm hover:bg-indigo-50 ${
                              p.id === props.jiraUserId
                                ? "bg-slate-50 font-semibold text-indigo-700"
                                : "text-slate-700"
                            }`}
                          >
                            {p.name}
                          </button>
                        </li>
                      ))}
                      {filteredPeople.length === 0 && (
                        <li className="px-3 py-2 text-sm text-slate-400">No match</li>
                      )}
                    </ul>
                  </div>
                </>
              )}
            </div>
            {props.division && (
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">
                {props.division}
              </span>
            )}
          </div>
          {identity && <p className="mt-1 text-xs text-slate-500">{identity}</p>}
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <span className="text-slate-400">Date range</span>
            <input
              type="date"
              value={draftStart}
              max={draftEnd || undefined}
              onChange={(e) => setDraftStart(e.target.value)}
              className="rounded-md border border-slate-200 px-2 py-1 text-slate-700"
            />
            <span className="text-slate-400">—</span>
            <input
              type="date"
              value={draftEnd}
              min={draftStart || undefined}
              onChange={(e) => setDraftEnd(e.target.value)}
              className="rounded-md border border-slate-200 px-2 py-1 text-slate-700"
            />
            <button
              type="button"
              onClick={applyDates}
              disabled={!datesDirty}
              className="rounded-md bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white disabled:cursor-default disabled:bg-slate-300"
            >
              Apply
            </button>
          </div>
          <div className="flex items-center gap-3">
            <Link
              href={`/users/${props.jiraUserId}/performance?start_date=${start}&end_date=${end}`}
              className="text-xs font-medium text-indigo-600 hover:underline"
            >
              Full issue list →
            </Link>
            <a
              href={exportCsvUrl}
              className="text-xs font-medium text-indigo-600 hover:underline"
            >
              Export CSV
            </a>
            <button
              type="button"
              onClick={copyLink}
              className="text-xs font-medium text-indigo-600 hover:underline focus:outline-none"
            >
              {linkCopied ? "Link copied" : "Copy link"}
            </button>
          </div>
        </div>
      </header>

      {props.rosterMemberId == null && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          No GitHub/roster mapping for this person, so GitHub-based sections (rhythm, quality,
          activity, highlights) are unavailable. Assigned Jira tasks are shown below.
        </div>
      )}

      {/* Highlights */}
      {props.rosterMemberId != null && (
        <Section title="Highlights" subtitle="Most recent completed work and reviews in this range.">
          <div className="grid gap-6 sm:grid-cols-3">
            <HighlightList title={`Merged PRs (${mergedPrs.length})`} items={mergedPrs.slice(0, 5)} />
            <HighlightList title={`Closed (${closed.length})`} items={closed.slice(0, 5)} />
            <div>
              <div className="mb-2 text-sm font-semibold text-slate-700">Reviews ({reviews.length})</div>
              {reviews.length === 0 ? (
                <p className="text-xs text-slate-400">None in range.</p>
              ) : (
                <ul className="space-y-1.5">
                  {reviews.slice(0, 5).map((r, i) => (
                    <li key={`${r.url ?? r.title}-${i}`} className="truncate text-sm">
                      {r.url ? (
                        <a href={r.url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                          {r.title}
                        </a>
                      ) : (
                        <span className="text-slate-700">{r.title}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Section>
      )}

      {/* Currently slowing them down — aging Jira WIP + long-review PRs */}
      {(props.rosterMemberId != null || (stuck?.items.length ?? 0) > 0) && (
        <Section
          title="Currently slowing them down"
          subtitle={`Jira issues sitting in one status ≥ ${stuck?.threshold_days ?? 5} days, and open PRs in review ≥ ${dash?.stale_pr_threshold_days ?? 3} days.`}
        >
          <div className="mb-4">
            <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
              Sitting in progress
            </div>
            {(stuck?.items.length ?? 0) === 0 ? (
              <p className="text-sm text-slate-500">
                Nothing has been sitting in the same status that long.
                {(stuck?.unknown_age ?? 0) > 0 &&
                  ` (${stuck?.unknown_age} in-progress issue${stuck?.unknown_age === 1 ? "" : "s"} could not be aged — changelog unavailable.)`}
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {(stuck?.items ?? []).slice(0, 8).map((i) => (
                  <li key={i.issue_key} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0 truncate text-sm">
                      {props.jiraBrowseBase ? (
                        <a
                          href={`${props.jiraBrowseBase}/browse/${i.issue_key}`}
                          target="_blank"
                          rel="noreferrer"
                          className="text-blue-600 hover:underline"
                        >
                          {i.issue_key}
                        </a>
                      ) : (
                        <span className="text-slate-700">{i.issue_key}</span>
                      )}
                      <span className="ml-2 text-slate-700">{i.summary}</span>
                    </span>
                    <span className="shrink-0 text-xs text-slate-500">
                      <span className={i.days >= (stuck?.threshold_days ?? 5) * 2 ? "font-semibold text-red-600" : "text-amber-700"}>
                        {Math.round(i.days)}d
                      </span>{" "}
                      in {i.status}
                    </span>
                  </li>
                ))}
                {(stuck?.items.length ?? 0) > 8 && (
                  <li className="py-2 text-xs text-slate-500">
                    +{(stuck?.items.length ?? 0) - 8} more
                  </li>
                )}
              </ul>
            )}
          </div>
          <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
            PRs in review
          </div>
          {(dash?.stale_prs ?? []).length === 0 ? (
            <p className="text-sm text-slate-500">No PRs sitting in review.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {(dash?.stale_prs ?? []).map((p, i) => (
                <li key={`${p.url ?? p.title}-${i}`} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0 truncate text-sm">
                    {p.url ? (
                      <a href={p.url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                        {p.title}
                      </a>
                    ) : (
                      <span className="text-slate-700">{p.title}</span>
                    )}
                    {p.repo && <span className="ml-2 text-xs text-slate-400">{p.repo}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-slate-500">
                    {p.ageDays}d {p.reviewed ? "· reviewed" : "· unreviewed"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      )}

      {/* Rhythm — 5 cards mixing GitHub activity + Jira throughput */}
      <Section
        title="Rhythm"
        subtitle="Higher load isn't always bad — a conversation prompt, not a verdict. Framed against the equally-sized prior window."
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {rhythm.map((c) => (
            <RhythmCardView key={c.key} card={c} />
          ))}
        </div>
      </Section>

      {/* Squad context — this person vs their squad's median (plan.md C, optional) */}
      {peer && (
        <Section
          title="Squad context"
          subtitle={`vs the ${peer.member_count} other visible ${peer.member_count === 1 ? "member" : "members"} of ${peer.squad}, same window.`}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <PeerCardView
              label="Completion rate"
              mine={peer.completion_rate.mine}
              squadMedian={peer.completion_rate.squad_median}
              format={(n) => `${Math.round(n * 100)}%`}
            />
            <PeerCardView
              label="Completed points"
              mine={peer.completed_point.mine}
              squadMedian={peer.completed_point.squad_median}
              format={(n) => `${n}`}
            />
          </div>
        </Section>
      )}

      {/* Quality & accountability — cycle time (Jira + GitHub), reopened, rework */}
      <Section
        title="Quality & accountability"
        subtitle="Evidence for job understanding — cycle time mixes Jira tasks and GitHub PRs; reopened & rework read the Jira status logs."
      >
        <div className="grid gap-3 sm:grid-cols-3">
          {quality.map((c) => (
            <RhythmCardView key={c.key} card={c} />
          ))}
        </div>
      </Section>

      {/* Bug & Defects — role-attributed, by ratio / severity / priority */}
      <Section
        title="Bug & Defects"
        subtitle={`Bugs & defects ${attrPhrase} this person (${
          attrMode === "qa" ? "QA/TE" : "engineer"
        }). Bug ratio = bugs ÷ defects · Bug slip = bugs ÷ (bugs + defects).`}
      >
        {reported.length === 0 ? (
          <p className="text-sm text-slate-500">No bugs or defects {attrPhrase} this person in this range.</p>
        ) : (
          <div className="space-y-5">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <th className="py-2 pr-4">Person</th>
                    <th className="px-3 py-2 text-center">Bugs</th>
                    <th className="px-3 py-2 text-center">Defects</th>
                    <th className="px-3 py-2 text-center">Bug ratio</th>
                    <th className="px-3 py-2 text-center">Bug slip</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t border-slate-100">
                    <td className="py-2 pr-4 font-medium text-slate-800">{props.name}</td>
                    <td className="px-3 py-2 text-center tabular-nums text-slate-800">
                      {bugDefects.bugs > 0 ? (
                        <button
                          type="button"
                          onClick={() => openDetail("Bugs", (i) => i.kind === "bug")}
                          className="text-blue-600 hover:underline focus:outline-none"
                        >
                          {bugDefects.bugs}
                        </button>
                      ) : (
                        0
                      )}
                    </td>
                    <td className="px-3 py-2 text-center tabular-nums text-slate-800">
                      {bugDefects.defects > 0 ? (
                        <button
                          type="button"
                          onClick={() => openDetail("Defects", (i) => i.kind === "defect")}
                          className="text-blue-600 hover:underline focus:outline-none"
                        >
                          {bugDefects.defects}
                        </button>
                      ) : (
                        0
                      )}
                    </td>
                    <td className="px-3 py-2 text-center font-semibold tabular-nums text-slate-900">{bugDefects.ratio}</td>
                    <td className="px-3 py-2 text-center font-semibold tabular-nums text-slate-900">{bugDefects.slip}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div>
              <div className="mb-1 text-xs font-semibold text-slate-500">By severity</div>
              <HeatTable
                name={props.name}
                cols={bugDefects.severity.cols}
                counts={bugDefects.severity.counts}
                total={bugDefects.severity.total}
                onCell={(col) =>
                  openDetail(
                    col === "Total" ? "Bugs & defects — all" : `Bugs & defects — severity: ${col}`,
                    col === "Total" ? () => true : (i) => normLevel(i.severity, SEVERITY_ORDER) === col
                  )
                }
              />
            </div>

            <div>
              <div className="mb-1 text-xs font-semibold text-slate-500">By priority</div>
              <HeatTable
                name={props.name}
                cols={bugDefects.priority.cols}
                counts={bugDefects.priority.counts}
                total={bugDefects.priority.total}
                onCell={(col) =>
                  openDetail(
                    col === "Total" ? "Bugs & defects — all" : `Bugs & defects — priority: ${col}`,
                    col === "Total" ? () => true : (i) => normLevel(i.priority, PRIORITY_ORDER) === col
                  )
                }
              />
            </div>

            {/* AC-related vs non-AC (by Jira label) */}
            <div>
              <div className="mb-1 text-xs font-semibold text-slate-500">
                AC-related vs non-AC{" "}
                <span className="font-normal text-slate-400">
                  (labels: {acLabelSets.ac.join(", ") || "—"} vs {acLabelSets.nonAc.join(", ") || "—"})
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      <th className="py-2 pr-4">Bucket</th>
                      <th className="px-3 py-2 text-center">Bugs</th>
                      <th className="px-3 py-2 text-center">Defects</th>
                      <th className="px-3 py-2 text-center">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {([
                      ["ac", "AC-related"],
                      ["non_ac", "Non-AC"],
                      ["unlabelled", "Unlabelled"],
                    ] as const).map(([k, label]) => (
                      <tr key={k} className="border-t border-slate-100">
                        <td className="py-2 pr-4 font-medium text-slate-800">{label}</td>
                        <td className="px-3 py-2 text-center tabular-nums text-slate-800">{acSplit[k].bugs}</td>
                        <td className="px-3 py-2 text-center tabular-nums text-slate-800">{acSplit[k].defects}</td>
                        <td className="px-3 py-2 text-center font-semibold tabular-nums text-slate-900">
                          {acSplit[k].total > 0 ? (
                            <button
                              type="button"
                              onClick={() =>
                                openDetail(
                                  `${label} — bugs & defects`,
                                  (i) => classifyAc(i.labels, acLabelSets.ac, acLabelSets.nonAc) === k
                                )
                              }
                              className="text-blue-600 hover:underline focus:outline-none"
                            >
                              {acSplit[k].total}
                            </button>
                          ) : (
                            0
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* By service / feature */}
            <div>
              <div className="mb-1 text-xs font-semibold text-slate-500">By service / feature</div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                      <th className="py-2 pr-4">Service</th>
                      <th className="px-3 py-2 text-center">Bugs</th>
                      <th className="px-3 py-2 text-center">Defects</th>
                      <th className="px-3 py-2 text-center">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {serviceGroups.map((g) => (
                      <tr key={g.key} className="border-t border-slate-100">
                        <td className="py-2 pr-4 font-medium text-slate-800">{g.label}</td>
                        <td className="px-3 py-2 text-center tabular-nums text-slate-800">{g.bugs}</td>
                        <td className="px-3 py-2 text-center tabular-nums text-slate-800">{g.defects}</td>
                        <td className="px-3 py-2 text-center font-semibold tabular-nums text-slate-900">
                          <button
                            type="button"
                            onClick={() =>
                              openDetail(`${g.label} — bugs & defects`, (i) =>
                                g.fallback ? !(i.service ?? "").trim() : (i.service ?? "").trim() === g.key
                              )
                            }
                            className="text-blue-600 hover:underline focus:outline-none"
                          >
                            {g.total}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* By epic / parent */}
            <div>
              <div className="mb-1 text-xs font-semibold text-slate-500">By epic / parent</div>
              <div className="space-y-1.5">
                {parentGroups.map((g) => (
                  <button
                    key={g.key}
                    type="button"
                    onClick={() =>
                      openDetail(`${g.label} — bugs & defects`, (i) =>
                        g.fallback ? !(i.parentKey ?? "").trim() : (i.parentKey ?? "").trim() === g.key
                      )
                    }
                    className="flex w-full items-center gap-2 text-xs hover:bg-slate-50 rounded px-1 py-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
                  >
                    <div className="w-40 shrink-0 truncate text-left text-slate-600" title={g.label}>
                      {g.label}
                    </div>
                    <div className="h-4 flex-1 overflow-hidden rounded bg-slate-100">
                      <div
                        className="h-full rounded bg-indigo-400"
                        style={{ width: `${(g.total / parentMax) * 100}%` }}
                        title={`${g.total} (${g.bugs} bug / ${g.defects} defect)`}
                      />
                    </div>
                    <div className="w-28 shrink-0 text-right tabular-nums text-slate-500">
                      {g.total} · {g.bugs}b/{g.defects}d
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <p className="text-[11px] text-slate-400">
              Service and epic/parent populate after a re-sync; older data groups under
              “Unassigned” / “No epic”. AC labels are editable in Settings.
            </p>
          </div>
        )}
      </Section>

      {/* Work activity — events over the selected range, by source */}
      <Section
        title={`Work activity (${start}${end ? ` – ${end}` : ""})`}
        subtitle="Events across GitHub, Jira, and Confluence over the selected range."
      >
        {activity ? (
          <PersonActivityHeatmap
            series={activity.series}
            startDate={start}
            endDate={end}
            warning={activity.confluence_warning}
          />
        ) : (
          <p className="py-8 text-center text-sm text-slate-400">Loading…</p>
        )}
      </Section>

      {/* Confluence — dedicated cards, not just the heatmap (plan.md C) */}
      {confluence?.enabled && (
        <Section
          title="Confluence"
          subtitle={`Pages created or last updated by this person, ${start}${end ? ` – ${end}` : ""}.`}
        >
          <div className="grid gap-6 sm:grid-cols-2">
            <ConfluenceList title={`Created (${confluence.created_count})`} items={confluence.created} />
            <ConfluenceList title={`Updated (${confluence.updated_count})`} items={confluence.updated} />
          </div>
        </Section>
      )}

      {/* Tasks */}
      <Section title="Tasks">
        <div className="mb-3 flex flex-wrap gap-1.5 text-xs">
          {(
            [
              ["assigned", `Assigned (${issues.length})`],
              ["pr_authored", `PR authored (${mergedPrs.length})`],
              ["reported", `Reported (${reported.length})`],
              ["reviewed", `Reviewed (${reviews.length})`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                tab === key ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "assigned" && <ListControls c={assignedPaging.controls} />}
        {tab === "reported" && <ListControls c={reportedPaging.controls} />}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-y border-slate-100 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <th className="py-2 pr-4">Title</th>
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Status</th>
              </tr>
            </thead>
            <tbody>
              {tab === "assigned" &&
                (assignedPaging.controls.total === 0 ? (
                  <EmptyRow label="No assigned Jira tasks in this range." />
                ) : (
                  assignedPaging.rows.map((it) => {
                    const url = jiraUrl(it.issue_key);
                    return (
                      <tr key={it.issue_key} className="border-b border-slate-50">
                        <td className="py-2.5 pr-4">
                          {url ? (
                            <a href={url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                              {it.summary ?? it.issue_key}
                            </a>
                          ) : (
                            <span className="text-slate-800">{it.summary ?? it.issue_key}</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-slate-500">jira</td>
                        <td className="px-3 py-2.5">
                          <StatusBadge workflow={it.workflow} label={it.status} />
                        </td>
                      </tr>
                    );
                  })
                ))}

              {tab === "pr_authored" &&
                (mergedPrs.length === 0 ? (
                  <EmptyRow label="No PRs authored (merged) in this range." />
                ) : (
                  mergedPrs.map((t) => (
                    <tr key={t.id} className="border-b border-slate-50">
                      <td className="py-2.5 pr-4">
                        {t.url ? (
                          <a href={t.url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                            {t.title}
                          </a>
                        ) : (
                          <span className="text-slate-800">{t.title}</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-500">{t.source || "github"}</td>
                      <td className="px-3 py-2.5">
                        <StatusBadge workflow="done" label="merged" />
                      </td>
                    </tr>
                  ))
                ))}

              {tab === "reported" &&
                (reportedPaging.controls.total === 0 ? (
                  <EmptyRow label="No bugs or defects reported in this range." />
                ) : (
                  reportedPaging.rows.map((it) => {
                    const url = jiraUrl(it.key);
                    return (
                      <tr key={it.key} className="border-b border-slate-50">
                        <td className="py-2.5 pr-4">
                          <span className="flex items-center gap-2">
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                it.kind === "bug" ? "bg-red-50 text-red-700" : "bg-pink-50 text-pink-700"
                              }`}
                            >
                              {it.kind}
                            </span>
                            {url ? (
                              <a href={url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                                {it.summary ?? it.key}
                              </a>
                            ) : (
                              <span className="text-slate-800">{it.summary ?? it.key}</span>
                            )}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-slate-500">jira</td>
                        <td className="px-3 py-2.5">
                          <StatusBadge label={it.status ?? "—"} />
                        </td>
                      </tr>
                    );
                  })
                ))}

              {tab === "reviewed" &&
                (reviews.length === 0 ? (
                  <EmptyRow label="No reviews delivered in this range." />
                ) : (
                  reviews.map((r, i) => (
                    <tr key={`${r.url ?? r.title}-${i}`} className="border-b border-slate-50">
                      <td className="py-2.5 pr-4">
                        {r.url ? (
                          <a href={r.url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                            {r.title}
                          </a>
                        ) : (
                          <span className="text-slate-800">{r.title}</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-500">{r.repo || "github"}</td>
                      <td className="px-3 py-2.5">
                        <StatusBadge label="reviewed" />
                      </td>
                    </tr>
                  ))
                ))}
            </tbody>
          </table>
        </div>
      </Section>

      {detailModal && (
        <ReportedDetailModal
          title={detailModal.title}
          subtitle={`${start}${end ? ` – ${end}` : ""}`}
          items={detail ? detail.items.filter(detailModal.pred) : []}
          loading={detailLoading || !detail}
          jiraBase={props.jiraBrowseBase}
          onClose={() => setDetailModal(null)}
        />
      )}
    </div>
  );
}

function EmptyRow({ label }: { label: string }) {
  return (
    <tr>
      <td colSpan={3} className="py-8 text-center text-sm text-slate-500">
        {label}
      </td>
    </tr>
  );
}

function ConfluenceList({ title, items }: { title: string; items: ConfluencePage[] }) {
  return (
    <div>
      <div className="mb-2 text-sm font-semibold text-slate-700">{title}</div>
      {items.length === 0 ? (
        <p className="text-xs text-slate-400">None in range.</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((p) => (
            <li key={p.id} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-sm">
                {p.url ? (
                  <a href={p.url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                    {p.title}
                  </a>
                ) : (
                  <span className="text-slate-700">{p.title}</span>
                )}
              </span>
              <span className="shrink-0 text-[11px] text-slate-400">{ago(p.date)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function HighlightList({
  title,
  items,
}: {
  title: string;
  items: TaskRow[];
}) {
  return (
    <div>
      <div className="mb-2 text-sm font-semibold text-slate-700">{title}</div>
      {items.length === 0 ? (
        <p className="text-xs text-slate-400">None in range.</p>
      ) : (
        <ul className="space-y-1.5">
          {items.map((t) => (
            <li key={t.id} className="flex items-baseline justify-between gap-2">
              <span className="min-w-0 truncate text-sm">
                {t.url ? (
                  <a href={t.url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">
                    {t.title}
                  </a>
                ) : (
                  <span className="text-slate-700">{t.title}</span>
                )}
              </span>
              <span className="shrink-0 text-[11px] text-slate-400">{ago(t.updated_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
