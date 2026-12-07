"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { AlertCircle, ArrowRight } from "lucide-react";
import {
  ActivityHeatmap,
  RepositoryDistribution,
  ReviewLoad,
  StalePrs,
  TopicBreakdown,
  TopContributors,
  TrendChart,
} from "./dashboard/AnalyticsPanels";
import { DashboardToolbar } from "./dashboard/DashboardToolbar";
import { KpiCard, KpiCardSkeleton } from "./dashboard/KpiCard";
import { PrCycleTimeCard } from "./dashboard/PrCycleTimeCard";
import { ReviewHealthCard } from "./dashboard/ReviewHealthCard";
import { TaskSummaryTable } from "./dashboard/TaskSummaryTable";
import PeopleActivityPanel from "./dashboard/PeopleActivityPanel";
import type { ApiPayload, DatePreset } from "./dashboard/types";
import { ChartSkeleton, SectionLabel } from "./dashboard/ui";

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function presetRange(preset: DatePreset): { start: string; end: string } {
  const today = new Date();
  const end = isoDate(today);
  if (preset === "this_month") return { start: `${end.slice(0, 7)}-01`, end };
  if (preset === "last_month") {
    const firstThisMonth = new Date(`${end.slice(0, 7)}-01T00:00:00Z`);
    const lastMonthEnd = new Date(firstThisMonth.getTime() - 1);
    return { start: `${lastMonthEnd.toISOString().slice(0, 7)}-01`, end: isoDate(lastMonthEnd) };
  }
  if (preset === "last_30_days") {
    const startDate = new Date(today);
    startDate.setUTCDate(startDate.getUTCDate() - 30);
    return { start: isoDate(startDate), end };
  }
  return { start: end, end };
}

export default function GithubDashboardView({ defaultStartDate }: { defaultStartDate: string }) {
  const initial = presetRange("this_month");
  const [preset, setPreset] = useState<DatePreset>("this_month");
  // Applied start/end drive the fetch; drafts are bound to the toolbar's date
  // inputs and only commit (and trigger a fetch) on "Apply" or a preset pick —
  // otherwise every keystroke/nudge on the date pickers re-fetched the
  // dashboard's full payload.
  const [start, setStart] = useState(initial.start || defaultStartDate);
  const [end, setEnd] = useState(initial.end);
  const [draftStart, setDraftStart] = useState(initial.start || defaultStartDate);
  const [draftEnd, setDraftEnd] = useState(initial.end);
  const datesDirty = draftStart !== start || draftEnd !== end;
  const [division, setDivision] = useState("");
  const [personId, setPersonId] = useState("");
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ApiPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const chartsRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      setLoading(true);
      setError(null);
      try {
        const q = new URLSearchParams({ start_date: start, end_date: end });
        if (division) q.set("division", division);
        if (personId) q.set("person_id", personId);
        const res = await fetch(`/api/performance/dashboard?${q}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        const payload = (await res.json()) as ApiPayload;
        if (!res.ok || !payload.success) {
          setError("Failed to load dashboard.");
          setData(null);
        } else {
          setData(payload);
        }
      } catch (e) {
        if ((e as Error).name !== "AbortError") setError("Network error.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [start, end, division, personId]);

  const peopleOptions = useMemo(() => data?.filters.people ?? [], [data]);
  const divisions = data?.filters.divisions ?? [];
  const cards = data?.cards ?? [];

  const prCard = cards.find((c) => c.key === "prs_merged");

  // Repository distribution, contributors, and topics all come from the server
  // over the FULL dataset. (Don't derive them from tasks_done/tasks_in_progress —
  // those are the 20+20 recent-task sample, which only surfaces a sliver.)
  const repoDistribution = data?.repo_distribution ?? [];
  const contributors = data?.contributors ?? [];
  const topicTags = data?.topics ?? [];

  function applyPreset(next: DatePreset) {
    setPreset(next);
    if (next === "custom") return;
    const range = presetRange(next);
    setStart(range.start);
    setEnd(range.end);
    setDraftStart(range.start);
    setDraftEnd(range.end);
  }

  function applyDates() {
    setPreset("custom");
    setStart(draftStart);
    setEnd(draftEnd);
  }

  function clearFilters() {
    setDivision("");
    setPersonId("");
    applyPreset("this_month");
  }

  function scrollToCharts() {
    chartsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const syncLabel = loading ? "Updating…" : data?.sync.label ?? "—";

  // Department coverage notice — only flags the *actionable* gap: GitHub authors
  // active in this period who aren't linked to any roster member (their work is
  // going unattributed). We deliberately do NOT nag about roster members with no
  // GitHub login — plenty of roles (manual QA, PM, design) never have one, so
  // that's expected, not a problem to fix.
  const coverage = useMemo(() => {
    if (!division || !data) return null;
    const unmapped = data.unmapped_authors ?? 0;
    if (unmapped === 0) return null;
    const hasActivity =
      data.cards.some((c) => c.value > 0) ||
      data.tasks_done.length > 0 ||
      data.tasks_in_progress.length > 0;
    return { division, unmapped, hasActivity };
  }, [division, data]);

  return (
    <div className="min-h-screen bg-slate-50">
      <div className="mx-auto max-w-[1536px] px-4 py-6 sm:px-8">
        {/* Header */}
        <header className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div className="animate-enter">
            <h1 className="text-[1.75rem] font-bold leading-tight tracking-tight text-slate-900 sm:text-[2rem]">
              Performance Dashboard
            </h1>
            <p className="mt-1 text-sm text-slate-500">
              Engineering team performance from synced SCM and tracker data
              <span className="mx-2 text-slate-300" aria-hidden>
                ·
              </span>
              <span className="text-slate-400">
                synced <span className="font-medium text-slate-600">{syncLabel}</span>
              </span>
            </p>
          </div>
          <div
            className={`inline-flex animate-enter items-center gap-2 rounded-full px-3 py-1.5 text-xs font-semibold ring-1 transition-colors duration-200 ${
              loading
                ? "bg-amber-50 text-amber-700 ring-amber-200"
                : "bg-emerald-50 text-emerald-700 ring-emerald-200"
            }`}
            style={{ "--enter-delay": "60ms" } as CSSProperties}
            role="status"
            aria-live="polite"
          >
            <span className="relative flex h-2 w-2">
              {!loading && (
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
              )}
              <span className={`relative inline-flex h-2 w-2 rounded-full ${loading ? "animate-pulse bg-amber-500" : "bg-emerald-500"}`} />
            </span>
            {loading ? "Syncing" : "Live"}
          </div>
        </header>

        {/* Toolbar */}
        <div className="mb-6">
          <DashboardToolbar
            divisions={divisions}
            division={division}
            onDivisionChange={(d) => {
              setDivision(d);
              if (d) setPersonId("");
            }}
            people={peopleOptions}
            personId={personId}
            onPersonChange={setPersonId}
            preset={preset}
            onPresetChange={applyPreset}
            start={draftStart}
            end={draftEnd}
            onStartChange={(v) => {
              setPreset("custom");
              setDraftStart(v);
            }}
            onEndChange={(v) => {
              setPreset("custom");
              setDraftEnd(v);
            }}
            datesDirty={datesDirty}
            onApplyDates={applyDates}
            onReset={clearFilters}
          />
        </div>

        {data?.truncation?.truncated && (
          <div
            className="mb-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            role="status"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">This period has more activity than one read returns.</p>
              <p className="mt-1 text-amber-800">
                Capped at {data.truncation.cap.toLocaleString()} rows, newest first
                {data.truncation.oldest_retained
                  ? `, back to ${data.truncation.oldest_retained.slice(0, 10)}`
                  : ""}
                . Anything older is missing, so the current-period totals are sound but the
                “vs previous” comparisons understate. Narrow the date range for exact deltas.
              </p>
            </div>
          </div>
        )}

        {coverage && (
          <div
            className="mb-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
            role="status"
          >
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">
                {coverage.hasActivity
                  ? `Some ${coverage.division} activity may be unattributed.`
                  : `Unattributed ${coverage.division} activity in this period.`}
              </p>
              <p className="mt-1 text-amber-800">
                {coverage.unmapped} active GitHub author{coverage.unmapped === 1 ? "" : "s"} in this period
                {" "}
                {coverage.unmapped === 1 ? "isn't" : "aren't"} linked to any roster member.
              </p>
              <Link
                href="/settings/squad?tab=github"
                className="mt-1.5 inline-flex items-center gap-1 font-medium text-amber-900 underline underline-offset-2 hover:text-amber-950"
              >
                Fix in GitHub mapping
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Link>
            </div>
          </div>
        )}

        {error && (
          <div className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700" role="alert">
            {error}
          </div>
        )}

        <div
          className={`space-y-10 transition-opacity duration-200 ${
            loading && data ? "pointer-events-none opacity-50" : "opacity-100"
          }`}
          aria-busy={loading && Boolean(data)}
        >
          {/* KPI Grid — 12-col: 2 cols each on xl */}
          <section aria-labelledby="kpi-heading">
            <SectionLabel>
              <span id="kpi-heading">Key metrics</span>
            </SectionLabel>
            <div className="grid grid-cols-12 gap-3 sm:gap-4">
              {loading && !data
                ? Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="col-span-6 sm:col-span-4 xl:col-span-2">
                      <KpiCardSkeleton />
                    </div>
                  ))
                : cards.map((card, i) => (
                    <div
                      key={card.key}
                      className="col-span-6 animate-enter sm:col-span-4 xl:col-span-2"
                      style={{ "--enter-delay": `${i * 45}ms` } as CSSProperties}
                    >
                      <KpiCard card={card} onClick={scrollToCharts} />
                    </div>
                  ))}
            </div>
          </section>

          {/* Charts — 2×2, above the fold priority */}
          <section ref={chartsRef} aria-labelledby="charts-heading" className="scroll-mt-24">
            <SectionLabel>
              <span id="charts-heading">Trends & activity</span>
            </SectionLabel>
            <div className="grid grid-cols-12 gap-5 lg:gap-6">
              <div className="col-span-12 lg:col-span-6">
                {loading && !data ? <ChartSkeleton /> : <ActivityHeatmap cards={cards} startDate={start} endDate={end} />}
              </div>
              <div className="col-span-12 lg:col-span-6">
                {loading && !data ? (
                  <ChartSkeleton />
                ) : (
                  <TrendChart title="PR trend" subtitle="Merged pull requests over time" card={prCard} />
                )}
              </div>
              <div className="col-span-12 lg:col-span-6">
                {loading && !data ? <ChartSkeleton /> : <PrCycleTimeCard data={data?.pr_cycle_time} />}
              </div>
              <div className="col-span-12 lg:col-span-6">
                {loading && !data ? <ChartSkeleton /> : <ReviewHealthCard data={data?.review_health} />}
              </div>
              <div className="col-span-12 lg:col-span-6">
                {loading && !data ? (
                  <ChartSkeleton />
                ) : (
                  <StalePrs
                    rows={data?.stale_prs ?? []}
                    thresholdDays={data?.stale_pr_threshold_days ?? 3}
                  />
                )}
              </div>
              <div className="col-span-12 lg:col-span-6">
                {loading && !data ? (
                  <ChartSkeleton />
                ) : (
                  <RepositoryDistribution sourceMix={repoDistribution} />
                )}
              </div>
            </div>
          </section>

          {/* Work summary — 2 columns */}
          <section aria-labelledby="work-heading">
            <SectionLabel>
              <span id="work-heading">Work summary</span>
            </SectionLabel>
            <div className="grid grid-cols-12 gap-4">
              <div className="col-span-12 xl:col-span-6">
                <TaskSummaryTable
                  title="Latest completed"
                  subtitle="Merged PRs & closed issues in the selected range"
                  items={data?.tasks_done ?? []}
                  emptyTitle="No completed work"
                  emptyDescription="Merged PRs and closed tasks completed in this date range will appear here."
                />
              </div>
              <div className="col-span-12 xl:col-span-6">
                <TaskSummaryTable
                  title="In progress"
                  subtitle="Open PRs & issues active in the selected range"
                  items={data?.tasks_in_progress ?? []}
                  emptyTitle="Nothing in flight"
                  emptyDescription="Open PRs and issues with activity in this date range will show up here."
                />
              </div>
            </div>
          </section>

          {/* People activity — per-person GitHub stats, folded in from the
              retired /performance/events page. Own fetch, own loading state;
              filtered to the toolbar's division/person selection client-side. */}
          <section aria-labelledby="people-activity-heading">
            <SectionLabel>
              <span id="people-activity-heading">People activity</span>
            </SectionLabel>
            <PeopleActivityPanel start={start} end={end} division={division} personId={personId} />
          </section>

          {/* Bottom analytics — 3 columns */}
          <section aria-labelledby="analytics-heading">
            <SectionLabel>
              <span id="analytics-heading">Analytics</span>
            </SectionLabel>
            <div className="grid grid-cols-12 gap-4">
              <div className="col-span-12 md:col-span-6 xl:col-span-4">
                <TopicBreakdown topics={topicTags} />
              </div>
              <div className="col-span-12 md:col-span-6 xl:col-span-4">
                <TopContributors rows={contributors} />
              </div>
              <div className="col-span-12 md:col-span-6 xl:col-span-4">
                <ReviewLoad rows={data?.review_load ?? []} />
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
