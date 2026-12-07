"use client";

import { useMemo, useState, type ReactNode } from "react";
import {
  Activity,
  AlarmClock,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  Hourglass,
  Info,
  Tags,
  UserCheck,
  Users,
} from "lucide-react";
import type { ContributorEntry, ReviewLoadEntry, StalePr, TopicEntry, WorkItem } from "./types";
import { AnimatedNumber } from "./AnimatedNumber";
import type { MetricCard } from "./types";
import { Sparkline } from "./Sparkline";
import { DashboardCard, DeltaPill, EmptyState } from "./ui";

const SOURCE_COLORS = ["#2563eb", "#16a34a", "#d97706", "#7c3aed", "#ec4899", "#0891b2"] as const;

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function formatTooltip(dateStr: string, count: number): string {
  const date = new Date(`${dateStr}T00:00:00Z`);
  const formatted = date.toLocaleDateString(undefined, {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  if (count === 0) return `No contributions on ${formatted}`;
  if (count === 1) return `1 contribution on ${formatted}`;
  return `${count} contributions on ${formatted}`;
}

function levelFromValue(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  const ratio = value / max;
  if (ratio <= 0.25) return 1;
  if (ratio <= 0.5) return 2;
  if (ratio <= 0.75) return 3;
  return 4;
}

export function ActivityHeatmap({
  cards,
  startDate,
  endDate,
}: {
  cards: MetricCard[];
  startDate: string;
  endDate: string;
}) {
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);
  const dailyValues = useMemo(
    () => cards.find((c) => c.sparkline.length > 0)?.sparkline ?? [],
    [cards]
  );
  const metricSeries = useMemo(() => {
    const byKey: Record<string, number[]> = {};
    for (const card of cards) byKey[card.key] = card.sparkline ?? [];
    return byKey;
  }, [cards]);
  const calendar = useMemo(() => {
    const start = new Date(`${startDate}T00:00:00Z`);
    const end = new Date(`${endDate}T00:00:00Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return null;

    const alignedStart = new Date(start);
    alignedStart.setUTCDate(alignedStart.getUTCDate() - alignedStart.getUTCDay());
    const alignedEnd = new Date(end);
    alignedEnd.setUTCDate(alignedEnd.getUTCDate() + (6 - alignedEnd.getUTCDay()));

    const cells: Array<{ date: string; value: number; inRange: boolean; dayIndex: number | null }> = [];
    const valueByDate = new Map<string, number>();
    const indexByDate = new Map<string, number>();
    const dayCount = Math.floor((end.getTime() - start.getTime()) / 86400000) + 1;
    for (let i = 0; i < dayCount; i += 1) {
      const d = new Date(start);
      d.setUTCDate(start.getUTCDate() + i);
      const key = isoDate(d);
      valueByDate.set(key, dailyValues[i] ?? 0);
      indexByDate.set(key, i);
    }

    for (let d = new Date(alignedStart); d <= alignedEnd; d.setUTCDate(d.getUTCDate() + 1)) {
      const key = isoDate(d);
      const inRange = d >= start && d <= end;
      cells.push({
        date: key,
        value: inRange ? valueByDate.get(key) ?? 0 : 0,
        inRange,
        dayIndex: inRange ? (indexByDate.get(key) ?? null) : null,
      });
    }

    const weeks: typeof cells[] = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

    const monthMarkers: Array<{ label: string; weekIdx: number }> = [];
    for (let i = 0; i < weeks.length; i += 1) {
      const weekStart = weeks[i][0];
      if (!weekStart) continue;
      const dt = new Date(`${weekStart.date}T00:00:00Z`);
      if (i === 0 || dt.getUTCDate() <= 7) {
        monthMarkers.push({
          label: `${dt.getUTCFullYear()}/${String(dt.getUTCMonth() + 1).padStart(2, "0")}`,
          weekIdx: i,
        });
      }
    }

    const maxValue = Math.max(0, ...cells.map((c) => c.value));
    return { weeks, monthMarkers, maxValue, dayCount };
  }, [startDate, endDate, dailyValues]);

  const hasData = (calendar?.maxValue ?? 0) > 0;
  const hovered = useMemo(() => {
    if (!calendar) return null;
    const fallback = calendar.weeks.flat().find((c) => c.inRange) ?? null;
    const cell =
      calendar.weeks.flat().find((c) => c.date === hoveredDate && c.inRange) ??
      fallback;
    if (!cell || cell.dayIndex == null) return null;
    return {
      date: cell.date,
      contributions: cell.value,
      prs: metricSeries.prs_merged?.[cell.dayIndex] ?? 0,
      commits: metricSeries.commits?.[cell.dayIndex] ?? 0,
      tasksClosed: metricSeries.tasks_closed?.[cell.dayIndex] ?? 0,
      created: metricSeries.created?.[cell.dayIndex] ?? 0,
    };
  }, [calendar, hoveredDate, metricSeries]);
  const rangeLabel = useMemo(() => {
    if (!calendar) return "Invalid date range";
    const start = new Date(`${startDate}T00:00:00Z`);
    const end = new Date(`${endDate}T00:00:00Z`);
    const startFmt = start.toLocaleDateString("en-CA");
    const endFmt = end.toLocaleDateString("en-CA");
    const dayWord = calendar.dayCount === 1 ? "day" : "days";
    return `Last ${calendar.dayCount} ${dayWord} (${startFmt} to ${endFmt})`;
  }, [calendar, startDate, endDate]);

  return (
    <DashboardCard title="Activity" subtitle={rangeLabel} icon={Activity}>
      {!calendar ? (
        <EmptyState
          icon={Activity}
          title="Invalid date range"
          description="Choose a valid date range to render activity."
        />
      ) : !hasData ? (
        <EmptyState
          icon={Activity}
          title="No activity yet"
          description="Activity will appear here once your team starts shipping in this period."
        />
      ) : (
        <div className="overflow-x-auto">
          <div className="min-w-[760px]">
            <div className="mb-2 flex h-5 text-xs text-slate-500">
              <div className="w-8" />
              <div className="relative flex-1">
                {calendar.monthMarkers.map((month) => (
                  <span
                    key={`${month.label}-${month.weekIdx}`}
                    className="absolute top-0"
                    style={{ left: `${month.weekIdx * 14}px` }}
                  >
                    {month.label}
                  </span>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <div className="w-8 shrink-0 space-y-[6px] pt-0.5 text-xs text-slate-500">
                <div className="h-3.5" />
                <div className="h-3.5">Mon</div>
                <div className="h-3.5" />
                <div className="h-3.5">Wed</div>
                <div className="h-3.5" />
                <div className="h-3.5">Fri</div>
                <div className="h-3.5" />
              </div>

              <div className="flex gap-[3px]">
                {calendar.weeks.map((week, weekIdx) => (
                  <div key={weekIdx} className="grid grid-rows-7 gap-[3px]">
                    {week.map((cell) => {
                      const level = levelFromValue(cell.value, calendar.maxValue);
                      const levelClass = [
                        "bg-slate-100",
                        "bg-emerald-200",
                        "bg-emerald-300",
                        "bg-emerald-400",
                        "bg-emerald-500",
                      ][level];
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          disabled={!cell.inRange}
                          title={formatTooltip(cell.date, cell.value)}
                          aria-label={formatTooltip(cell.date, cell.value)}
                          onMouseEnter={() => setHoveredDate(cell.date)}
                          onFocus={() => setHoveredDate(cell.date)}
                          className={`h-3.5 w-3.5 rounded-[3px] transition-shadow duration-100 ease-[var(--ease-out)] hover:ring-1 hover:ring-slate-400 ${
                            cell.inRange ? levelClass : "bg-transparent"
                          }`}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-3 flex items-center justify-end gap-2 text-xs text-slate-500">
              <span>Less</span>
              {[0, 1, 2, 3, 4].map((level) => {
                const levelClass = [
                  "bg-slate-100",
                  "bg-emerald-200",
                  "bg-emerald-300",
                  "bg-emerald-400",
                  "bg-emerald-500",
                ][level];
                return <span key={level} className={`h-3.5 w-3.5 rounded-[3px] ${levelClass}`} />;
              })}
              <span>More</span>
            </div>

            {hovered && (
              <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                <div className="font-medium text-slate-800">
                  {new Date(`${hovered.date}T00:00:00Z`).toLocaleDateString("en-CA")} · {hovered.contributions} total contributions
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-600">
                  <span>PRs: {hovered.prs}</span>
                  <span>Commits: {hovered.commits}</span>
                  <span>Tasks closed: {hovered.tasksClosed}</span>
                  <span>Created: {hovered.created}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </DashboardCard>
  );
}

export function TrendChart({ title, subtitle, card }: { title: string; subtitle: string; card: MetricCard | undefined }) {
  return (
    <DashboardCard title={title} subtitle={subtitle} icon={BarChart3}>
      {card ? (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <AnimatedNumber
              value={card.value}
              decimals={card.key === "cycle_days" ? 1 : 0}
              className="text-4xl font-bold text-slate-900"
            />
            <span className="inline-flex items-center gap-1.5 text-sm text-slate-500">
              <DeltaPill changePct={card.change_pct} invert={card.invert_delta} />
              vs prior period
            </span>
          </div>
          <p className="text-xs text-slate-400">
            Prior period: <span className="font-medium text-slate-500">{card.previous}</span>
          </p>
          <div className="rounded-xl bg-slate-50/80 p-3">
            <Sparkline values={card.sparkline} />
          </div>
        </div>
      ) : (
        <EmptyState
          icon={BarChart3}
          title="No trend data"
          description="There isn't enough data in this range to plot a trend."
        />
      )}
    </DashboardCard>
  );
}

export function RepositoryDistribution({ sourceMix }: { sourceMix: [string, number][] }) {
  const [active, setActive] = useState<number | null>(null);
  const total = sourceMix.reduce((acc, [, c]) => acc + c, 0);

  const gradient = useMemo(() => {
    if (!total) return "conic-gradient(#e2e8f0 0deg 360deg)";
    let current = 0;
    const stops: string[] = [];
    sourceMix.forEach(([, count], index) => {
      const degrees = (count / total) * 360;
      stops.push(`${SOURCE_COLORS[index % SOURCE_COLORS.length]} ${current}deg ${current + degrees}deg`);
      current += degrees;
    });
    if (current < 360) stops.push(`#e2e8f0 ${current}deg 360deg`);
    return `conic-gradient(${stops.join(", ")})`;
  }, [sourceMix, total]);

  return (
    <DashboardCard
      title="Repository distribution"
      subtitle={
        sourceMix.length === 0
          ? "Work items (PRs + issues) by repository"
          : `Work items (PRs + issues) by repository · ${sourceMix.length} repos active`
      }
      icon={FolderGit2}
    >
      {sourceMix.length === 0 ? (
        <EmptyState
          icon={FolderGit2}
          title="No repositories"
          description="Repository breakdown appears when work is linked to repos in this period."
        />
      ) : (
        <div className="flex items-center gap-5">
          <div
            className="h-28 w-28 shrink-0 rounded-full ring-4 ring-slate-50 transition-shadow duration-300 ease-[var(--ease-out)]"
            style={{ background: gradient }}
            role="img"
            aria-label="Repository distribution chart"
          />
          <ul className="max-h-56 min-w-0 flex-1 space-y-1 overflow-y-auto pr-1">
            {sourceMix.map(([source, count], index) => {
              const pct = total ? Math.round((count / total) * 100) : 0;
              const isActive = active === index;
              return (
                <li key={source}>
                  <button
                    type="button"
                    onClick={() => setActive(isActive ? null : index)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-sm transition-colors duration-150 ease-[var(--ease-out)] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                      isActive ? "bg-blue-50 ring-1 ring-blue-200" : "hover:bg-slate-50"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: SOURCE_COLORS[index % SOURCE_COLORS.length] }}
                      />
                      <span className={`truncate ${isActive ? "font-medium text-slate-900" : "text-slate-700"}`}>
                        {source}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums text-slate-600">
                      {count} <span className="text-slate-400">({pct}%)</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </DashboardCard>
  );
}

/** Shared drill-down list of PRs/issues, each linking out with a status dot. */
function WorkItemList({ items, extra }: { items: WorkItem[]; extra?: number }) {
  return (
    <ul className="max-h-52 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-2 text-xs">
      {items.length === 0 ? (
        <li className="text-slate-400">No item details captured.</li>
      ) : (
        items.map((it, i) => (
          <li key={i} className="flex items-baseline gap-1.5">
            <span
              className={`relative top-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                it.status === "done" ? "bg-emerald-500" : "bg-amber-500"
              }`}
              title={it.status}
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate">
              {it.url ? (
                <a
                  href={it.url}
                  target="_blank"
                  rel="noreferrer"
                  className="text-blue-600 hover:underline"
                  title={it.title}
                >
                  {it.title}
                </a>
              ) : (
                <span className="text-slate-700" title={it.title}>
                  {it.title}
                </span>
              )}
            </span>
            {it.repo && (
              <span className="shrink-0 text-slate-400" title={it.repo}>
                {it.repo.split("/").pop()}
              </span>
            )}
          </li>
        ))
      )}
      {extra && extra > 0 ? <li className="text-slate-400">+{extra} more…</li> : null}
    </ul>
  );
}

export function TopicBreakdown({ topics }: { topics: TopicEntry[] }) {
  const [active, setActive] = useState<string | null>(null);
  const selected = topics.find((t) => t.topic === active) ?? null;

  return (
    <DashboardCard
      title="Topic breakdown"
      subtitle="Recurring words in titles — click one to see the items"
      icon={Tags}
    >
      {topics.length === 0 ? (
        <EmptyState
          icon={Tags}
          title="No topics detected"
          description="Topics are inferred from task titles once enough work is logged."
        />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {topics.map(({ topic, count }) => (
              <button
                key={topic}
                type="button"
                aria-pressed={active === topic}
                onClick={() => setActive(active === topic ? null : topic)}
                className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-[background-color,color,transform] duration-150 ease-[var(--ease-out)] active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                  active === topic
                    ? "bg-blue-600 text-white shadow-sm"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {topic}{" "}
                <span className={active === topic ? "text-blue-100" : "text-slate-400"}>({count})</span>
              </button>
            ))}
          </div>
          {selected && (
            <div>
              <p className="mb-1 text-xs text-slate-500">
                Items mentioning <span className="font-semibold text-slate-700">“{selected.topic}”</span>
              </p>
              <WorkItemList items={selected.items} extra={selected.count - selected.items.length} />
            </div>
          )}
        </div>
      )}
    </DashboardCard>
  );
}

export function TopContributors({ rows }: { rows: ContributorEntry[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <DashboardCard
      title="Top contributors"
      subtitle={
        rows.length === 0
          ? "Contributors active this period"
          : `${rows.length} contributor${rows.length === 1 ? "" : "s"} active · click to see their work`
      }
      icon={Users}
    >
      {rows.length === 0 ? (
        <EmptyState
          icon={Users}
          title="No contributors yet"
          description="Contributor rankings will show once work is authored in this period."
        />
      ) : (
        <>
          {/* Column key — the numbers on each row are Done · In progress · Total. */}
          <div className="mb-1 flex items-center gap-2 border-b border-slate-100 pb-1.5 pl-3 pr-3 text-[10px] font-medium uppercase tracking-wide text-slate-400">
            <span className="flex-1 pl-[18px]">Contributor</span>
            <span className="grid w-24 grid-cols-3 gap-1 text-right">
              <span className="text-emerald-600">Done</span>
              <span className="text-amber-600">Open</span>
              <span className="text-slate-500">Total</span>
            </span>
          </div>
          <ul className="max-h-80 space-y-0.5 overflow-y-auto">
            {rows.map((row) => {
              const isOpen = expanded === row.name;
              return (
                <li key={row.name}>
                  <button
                    type="button"
                    onClick={() => setExpanded(isOpen ? null : row.name)}
                    aria-expanded={isOpen}
                    title={`${row.name}: ${row.done} done, ${row.inProgress} in progress, ${row.total} total`}
                    className={`flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left transition-colors duration-150 ease-[var(--ease-out)] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 ${
                      isOpen ? "bg-blue-50 ring-1 ring-blue-200" : "hover:bg-slate-50"
                    }`}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-1">
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
                      )}
                      <span
                        className={`truncate text-sm ${
                          isOpen ? "font-semibold text-slate-900" : "font-medium text-slate-800"
                        }`}
                      >
                        {row.name}
                      </span>
                    </span>
                    <span className="grid w-24 grid-cols-3 gap-1 text-right text-sm tabular-nums">
                      <span className="text-emerald-600">{row.done}</span>
                      <span className="text-amber-600">{row.inProgress}</span>
                      <span className="font-semibold text-slate-900">{row.total}</span>
                    </span>
                  </button>
                  {isOpen && (
                    <div className="px-1 pb-1 pt-1">
                      <WorkItemList items={row.items} extra={row.total - row.items.length} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </DashboardCard>
  );
}

/** Small "ⓘ" affordance that toggles an explanatory popover. */
export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-flex">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onBlur={() => setOpen(false)}
        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 transition-colors duration-150 hover:bg-slate-100 hover:text-slate-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <Info className="h-4 w-4" aria-hidden />
      </button>
      {open && (
        <div
          role="tooltip"
          className="absolute right-0 top-8 z-30 w-72 rounded-xl border border-slate-200 bg-white p-3 text-left text-xs leading-relaxed text-slate-600 shadow-lg"
        >
          {children}
        </div>
      )}
    </span>
  );
}

export function ReviewLoad({ rows }: { rows: ReviewLoadEntry[] }) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const max = Math.max(1, ...rows.map((r) => r.reviews));
  return (
    <DashboardCard
      title="Review load"
      subtitle={
        rows.length === 0
          ? "Distinct PRs reviewed per person"
          : `Distinct PRs reviewed per person · ${rows.length} reviewer${rows.length === 1 ? "" : "s"}`
      }
      icon={UserCheck}
      action={
        <InfoTip label="How review load is calculated">
          <p className="font-semibold text-slate-700">Reviews given per person</p>
          <p className="mt-1">
            The number of <strong>distinct pull requests each person reviewed</strong> (approved,
            commented, or requested changes) that were active in the selected period.
          </p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
            <li>A PR counts once per reviewer, regardless of how many comments they left.</li>
            <li>Authors are never counted as reviewers of their own PR.</li>
            <li>Bot accounts appear if they leave reviews.</li>
          </ul>
          <p className="mt-1.5">
            This is review work <em>completed</em> in the window — not a pending queue. Click a row
            to list the PRs.
          </p>
        </InfoTip>
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          icon={UserCheck}
          title="No reviews captured"
          description="Reviews given appear here once a sync records PR reviewers for this period."
        />
      ) : (
        <ul className="max-h-96 space-y-2 overflow-y-auto pr-1">
          {rows.map((r) => {
            const pct = Math.round((r.reviews / max) * 100);
            const isOpen = expanded === r.login;
            return (
              <li key={r.login}>
                <button
                  type="button"
                  onClick={() => setExpanded(isOpen ? null : r.login)}
                  aria-expanded={isOpen}
                  className="w-full space-y-1 rounded-lg px-1.5 py-1 text-left transition-colors duration-150 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
                >
                  <div className="flex items-center justify-between gap-2 text-sm">
                    <span
                      className={`flex min-w-0 items-center gap-1 ${r.mapped ? "font-medium text-slate-800" : "text-slate-500"}`}
                      title={r.mapped ? r.name : `Unlinked GitHub login: ${r.name}`}
                    >
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />
                      )}
                      <span className="truncate">{r.name}</span>
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums text-slate-900">{r.reviews}</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-slate-100">
                    {/* scaleX rather than width: transform animates on the
                        compositor, width relayouts every frame. The parent
                        clips and rounds, so the bar itself needs no radius. */}
                    <div
                      className="h-full w-full origin-left bg-blue-500 transition-transform duration-500 ease-[var(--ease-out)]"
                      style={{ transform: `scaleX(${Math.max(0, Math.min(100, pct)) / 100})` }}
                    />
                  </div>
                </button>
                {isOpen && (
                  <ul className="mt-1 max-h-48 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-2 text-xs">
                    {r.items.length === 0 ? (
                      <li className="text-slate-400">No PR details captured for this reviewer.</li>
                    ) : (
                      r.items.map((it, i) => (
                        <li key={i} className="flex items-baseline gap-1">
                          <span className="min-w-0 flex-1 truncate">
                            {it.url ? (
                              <a
                                href={it.url}
                                target="_blank"
                                rel="noreferrer"
                                className="text-blue-600 hover:underline"
                                title={it.title}
                              >
                                {it.title}
                              </a>
                            ) : (
                              <span title={it.title} className="text-slate-700">
                                {it.title}
                              </span>
                            )}
                          </span>
                          {it.repo && (
                            <span className="shrink-0 text-slate-400" title={it.repo}>
                              {it.repo.split("/").pop()}
                            </span>
                          )}
                        </li>
                      ))
                    )}
                    {r.reviews > r.items.length && (
                      <li className="text-slate-400">+{r.reviews - r.items.length} more…</li>
                    )}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </DashboardCard>
  );
}

function ageBadgeClass(days: number): string {
  if (days >= 30) return "bg-red-50 text-red-700 ring-red-200/80";
  if (days >= 7) return "bg-amber-50 text-amber-700 ring-amber-200/80";
  return "bg-slate-100 text-slate-600 ring-slate-200/80";
}

function StalePrRow({ pr }: { pr: StalePr }) {
  return (
    <li className="flex items-start gap-2 rounded-lg px-1.5 py-1.5 transition-colors hover:bg-slate-50">
      <span
        className={`mt-0.5 shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums ring-1 ring-inset ${ageBadgeClass(pr.ageDays)}`}
        title={`Open ${pr.ageDays} day${pr.ageDays === 1 ? "" : "s"}`}
      >
        {pr.ageDays}d
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm">
          {pr.url ? (
            <a
              href={pr.url}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-slate-800 hover:text-blue-600"
              title={pr.title}
            >
              {pr.title}
            </a>
          ) : (
            <span className="font-medium text-slate-800" title={pr.title}>
              {pr.title}
            </span>
          )}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
          {pr.reviewed ? (
            <span className="inline-flex items-center gap-1 text-sky-700">
              <Hourglass className="h-3 w-3" aria-hidden /> In review
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 text-amber-700">
              <AlarmClock className="h-3 w-3" aria-hidden /> Awaiting review
            </span>
          )}
          <span aria-hidden>·</span>
          <span className="truncate" title={pr.author}>
            {pr.author}
          </span>
          {pr.repo && (
            <>
              <span aria-hidden>·</span>
              <span className="truncate text-slate-400" title={pr.repo}>
                {pr.repo.split("/").pop()}
              </span>
            </>
          )}
        </div>
      </div>
    </li>
  );
}

export function StalePrs({ rows, thresholdDays }: { rows: StalePr[]; thresholdDays: number }) {
  // Bucket by age so a long list stays scannable — nothing is dropped.
  const buckets = [
    { key: "abandoned", label: "Abandoned", hint: "30+ days", min: 30, dot: "bg-red-500" },
    { key: "stale", label: "Stale", hint: "7–29 days", min: 7, dot: "bg-amber-500" },
    { key: "aging", label: "Aging", hint: `${thresholdDays}–6 days`, min: 0, dot: "bg-slate-400" },
  ].map((b, i, all) => {
    const upper = i === 0 ? Infinity : all[i - 1].min;
    return { ...b, rows: rows.filter((p) => p.ageDays >= b.min && p.ageDays < upper) };
  }).filter((b) => b.rows.length > 0);

  return (
    <DashboardCard
      title="Stale PRs"
      subtitle={
        rows.length === 0
          ? `Open ${thresholdDays}+ days — needs follow-up`
          : `${rows.length} open ${thresholdDays}+ days — needs follow-up`
      }
      icon={AlarmClock}
      action={
        <InfoTip label="What counts as a stale PR">
          <p className="font-semibold text-slate-700">Open PRs to follow up on</p>
          <p className="mt-1">
            Every PR still <strong>open for {thresholdDays}+ days</strong>, grouped by age (oldest
            first). The threshold is set in GitHub settings. Reflects the most recent sync, so a PR
            merged since then may appear briefly.
          </p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
            <li>
              <span className="font-medium text-red-700">Abandoned</span> (30+ days) /{" "}
              <span className="font-medium text-amber-700">Stale</span> (7–29) /{" "}
              <span className="font-medium text-slate-600">Aging</span> (under a week).
            </li>
            <li>
              <span className="font-medium text-amber-700">Awaiting review</span> — no review yet.{" "}
              <span className="font-medium text-sky-700">In review</span> — reviewed, not merged.
            </li>
          </ul>
        </InfoTip>
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          icon={CheckCircle2}
          title="Nothing stale"
          description={`No PRs have been open longer than ${thresholdDays} days.`}
        />
      ) : (
        <div className="max-h-96 space-y-3 overflow-y-auto">
          {buckets.map((b) => (
            <div key={b.key}>
              <div className="sticky top-0 z-10 mb-1 flex items-center gap-1.5 bg-white/95 py-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500 backdrop-blur">
                <span className={`h-2 w-2 rounded-full ${b.dot}`} aria-hidden />
                {b.label}
                <span className="font-normal text-slate-400">
                  {b.hint} · {b.rows.length}
                </span>
              </div>
              <ul className="space-y-1.5">
                {b.rows.map((pr, i) => (
                  <StalePrRow key={pr.url ?? `${pr.title}-${i}`} pr={pr} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </DashboardCard>
  );
}
