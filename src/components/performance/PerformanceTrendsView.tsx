"use client";

import { useCallback, useEffect, useState } from "react";
import TrendChart from "./TrendChart";
import SyncAgeChip from "./SyncAgeChip";
import PersonTrendTable, {
  type PersonPageLink,
  type PersonTrendTableRow,
} from "./PersonTrendTable";
import { InfoTip } from "./dashboard/AnalyticsPanels";
import ListModal from "./ListModal";

type QualityItem = {
  key: string;
  summary: string | null;
  kind: "defect" | "bug";
  reporter: string | null;
  priority: string | null;
  severity: string | null;
  date: string | null;
};

// What the drill-down modal is currently showing (null = closed).
type ModalState =
  | { kind: "quality"; which: "defect" | "bug" }
  | { kind: "confluence"; person: string; column: "created" | "updated"; pages: PersonPageLink[] }
  | null;

type Bucket = {
  period: string;
  label: string;
  completed_point: number;
  completed_task: number;
  defect_count: number;
  bug_count: number;
};

type Granularity = "month" | "week";

function SectionCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="bg-white rounded-xl shadow-sm">
      <div className="px-6 pt-5 pb-3">
        <h2 className="font-semibold text-slate-900">{title}</h2>
        {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
      </div>
      {children}
    </section>
  );
}

export default function PerformanceTrendsView({
  startDate,
  endDate,
}: {
  startDate: string;
  endDate: string;
}) {
  const [granularity, setGranularity] = useState<Granularity>("week");
  const [start, setStart] = useState(startDate);
  const [end, setEnd] = useState(endDate);
  const [excludeBots, setExcludeBots] = useState(true);
  const [selectedDepts, setSelectedDepts] = useState<string[]>([]);
  const [deptOptions, setDeptOptions] = useState<{ canFilter: boolean; departments: string[] }>({
    canFilter: false,
    departments: [],
  });

  const [defects, setDefects] = useState<Bucket[] | null>(null);
  const [defectsLoading, setDefectsLoading] = useState(true);
  const [defectsError, setDefectsError] = useState<string | null>(null);
  const [qualityMeta, setQualityMeta] = useState<{ defect_types: string[]; bug_types: string[] } | null>(null);
  const [qualityItems, setQualityItems] = useState<QualityItem[]>([]);
  const [jiraBaseUrl, setJiraBaseUrl] = useState<string | null>(null);
  const [sync, setSync] = useState<{ at: string | null; label: string } | null>(null);
  const [modal, setModal] = useState<ModalState>(null);
  const [breakdown, setBreakdown] = useState<{
    by_priority: Record<string, number>;
    by_severity: Record<string, number>;
    severity_available: boolean;
  } | null>(null);

  const [confluence, setConfluence] = useState<
    { enabled: boolean; rows: PersonTrendTableRow[] } | null
  >(null);
  const [confluenceLoading, setConfluenceLoading] = useState(true);

  const [jira, setJira] = useState<PersonTrendTableRow[] | null>(null);
  const [jiraLoading, setJiraLoading] = useState(true);

  const [github, setGithub] = useState<PersonTrendTableRow[] | null>(null);
  const [githubLoading, setGithubLoading] = useState(true);

  const params = useCallback(() => {
    const p = new URLSearchParams({ start_date: start, granularity });
    if (end) p.set("end_date", end);
    if (excludeBots) p.set("exclude_bots", "1");
    if (selectedDepts.length) p.set("divisions", selectedDepts.join(","));
    return p;
  }, [start, end, granularity, excludeBots, selectedDepts]);

  // Department filter is only offered to users who can see everyone.
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/performance/trends/meta", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        if (cancelled || !d?.success) return;
        setDeptOptions({ canFilter: Boolean(d.unrestricted), departments: (d.departments ?? []) as string[] });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const loadDefects = useCallback(async () => {
    setDefectsLoading(true);
    setJiraLoading(true);
    setDefectsError(null);
    try {
      const res = await fetch(`/api/performance/trends?${params()}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setDefectsError(data.message ?? "Failed to load trends.");
        setJira([]);
      } else {
        setDefects(data.buckets as Bucket[]);
        if (data.quality_meta) setQualityMeta(data.quality_meta);
        if (data.breakdown) setBreakdown(data.breakdown);
        setQualityItems((data.quality_items ?? []) as QualityItem[]);
        setJiraBaseUrl((data.jira_base_url ?? null) as string | null);
        setSync((data.sync ?? null) as { at: string | null; label: string } | null);
        setJira(Array.isArray(data.jira_people) ? (data.jira_people as PersonTrendTableRow[]) : []);
      }
    } catch {
      setDefectsError("Network error.");
      setJira([]);
    } finally {
      setDefectsLoading(false);
      setJiraLoading(false);
    }
  }, [params]);

  const loadPeople = useCallback(
    async (
      path: string,
      set: (rows: PersonTrendTableRow[]) => void,
      done: (b: boolean) => void,
      onMeta?: (data: Record<string, unknown>) => void
    ) => {
      done(true);
      try {
        const res = await fetch(`${path}?${params()}`, { cache: "no-store" });
        const data = await res.json();
        onMeta?.(data);
        set(res.ok && data.success ? ((data.rows ?? []) as PersonTrendTableRow[]) : []);
      } catch {
        set([]);
      } finally {
        done(false);
      }
    },
    [params]
  );

  useEffect(() => {
    if (!start) return;
    const t = setTimeout(() => {
      void loadDefects();
      void loadPeople("/api/performance/trends/github", setGithub, setGithubLoading);
      void loadPeople(
        "/api/performance/trends/confluence",
        (rows) => setConfluence((c) => ({ enabled: c?.enabled ?? true, rows })),
        setConfluenceLoading,
        (data) => setConfluence({ enabled: data.enabled !== false, rows: (data.rows ?? []) as PersonTrendTableRow[] })
      );
    }, 0);
    return () => clearTimeout(t);
  }, [start, loadDefects, loadPeople]);

  const defectLabels = (defects ?? []).map((b) => b.label);
  const hasQuality = (defects ?? []).some((b) => b.defect_count || b.bug_count);
  const totalDefects = (defects ?? []).reduce((a, b) => a + b.defect_count, 0);
  const totalBugs = (defects ?? []).reduce((a, b) => a + b.bug_count, 0);

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-xl font-semibold text-slate-900">Trends</h1>
            <SyncAgeChip at={sync?.at ?? null} label={sync?.label} loading={defectsLoading} />
          </div>
          <p className="text-sm text-slate-500">
            Per-person Confluence, Jira, and GitHub activity plus quality over time — scoped to the
            people assigned to you.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <span className="text-slate-400">From</span>
            <input
              type="date"
              value={start}
              max={end || undefined}
              onChange={(e) => setStart(e.target.value)}
              className="rounded-md border border-slate-200 px-2 py-1 text-slate-700"
            />
          </label>
          <label className="flex items-center gap-1.5 text-xs text-slate-600">
            <span className="text-slate-400">to</span>
            <input
              type="date"
              value={end}
              min={start || undefined}
              onChange={(e) => setEnd(e.target.value)}
              className="rounded-md border border-slate-200 px-2 py-1 text-slate-700"
            />
          </label>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={excludeBots}
              onChange={(e) => setExcludeBots(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300"
            />
            Exclude bots
          </label>
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5 text-xs">
            {(["week", "month"] as const).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => setGranularity(g)}
                className={`rounded-md px-2.5 py-1 font-medium capitalize transition-colors ${
                  granularity === g ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {g}
              </button>
            ))}
          </div>
        </div>
      </header>

      {deptOptions.canFilter && deptOptions.departments.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-500">Departments</span>
          {deptOptions.departments.map((d) => {
            const on = selectedDepts.includes(d);
            return (
              <button
                key={d}
                type="button"
                onClick={() =>
                  setSelectedDepts((prev) => (on ? prev.filter((x) => x !== d) : [...prev, d]))
                }
                className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                  on ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {d}
              </button>
            );
          })}
          {selectedDepts.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedDepts([])}
              className="text-xs font-medium text-slate-500 underline underline-offset-2 hover:text-slate-700"
            >
              Clear
            </button>
          )}
          <span className="text-xs text-slate-400">
            {selectedDepts.length === 0 ? "all departments" : `${selectedDepts.length} selected`}
          </span>
        </div>
      )}

      {/* 1. Trends — Confluence (per person) */}
      <SectionCard title="Trends — Confluence" subtitle="Pages created & updated per person">
        {confluence && !confluence.enabled ? (
          <div className="px-6 py-12 text-center text-sm text-slate-500">
            Confluence isn&apos;t enabled. Turn it on in Settings → Integrations.
          </div>
        ) : (
          <PersonTrendTable
            columns={[
              { key: "created", label: "Created" },
              { key: "updated", label: "Updated" },
            ]}
            rows={confluence?.rows ?? []}
            loading={confluenceLoading}
            emptyLabel="No Confluence pages created or updated for the people assigned to you in this range."
            onMetricClick={(row, col) =>
              setModal({
                kind: "confluence",
                person: row.name,
                column: col as "created" | "updated",
                pages: row.pages?.[col] ?? [],
              })
            }
          />
        )}
      </SectionCard>

      {/* 2. Trends — Jira Task (per person) */}
      <SectionCard title="Trends — Jira Task" subtitle="Completed points & tasks per person">
        <PersonTrendTable
          columns={[
            { key: "points", label: "Completed points" },
            { key: "tasks", label: "Completed tasks" },
          ]}
          rows={jira ?? []}
          loading={jiraLoading}
          emptyLabel="No completed work for the people assigned to you in this range."
        />
      </SectionCard>

      {/* 3. Trends — Defects & Bugs (team, bar chart) */}
      <SectionCard title="Trends — Defects & Bugs" subtitle="Defects & bugs by report date">
        {defectsError ? (
          <div className="px-6 py-8 text-sm text-red-600">{defectsError}</div>
        ) : defectsLoading && !defects ? (
          <div className="px-6 py-12 text-center text-sm text-slate-400">Loading…</div>
        ) : (
          <div className={`px-6 pb-6 ${defectsLoading ? "opacity-50" : ""}`}>
            {/* Info bar — totals + what counts as a defect vs a bug. */}
            <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
              <button
                type="button"
                disabled={totalDefects === 0}
                onClick={() => setModal({ kind: "quality", which: "defect" })}
                className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 enabled:hover:bg-slate-100 disabled:cursor-default focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <span className="inline-block h-2 w-2 rounded-sm" style={{ background: "#db2777" }} />
                Defects{" "}
                <span
                  className={`font-semibold tabular-nums ${totalDefects > 0 ? "text-blue-600 underline decoration-blue-300 decoration-dotted underline-offset-2" : "text-slate-900"}`}
                >
                  {totalDefects}
                </span>
              </button>
              <button
                type="button"
                disabled={totalBugs === 0}
                onClick={() => setModal({ kind: "quality", which: "bug" })}
                className="inline-flex items-center gap-1.5 rounded px-1 py-0.5 enabled:hover:bg-slate-100 disabled:cursor-default focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <span className="inline-block h-2 w-2 rounded-sm" style={{ background: "#dc2626" }} />
                Bugs{" "}
                <span
                  className={`font-semibold tabular-nums ${totalBugs > 0 ? "text-blue-600 underline decoration-blue-300 decoration-dotted underline-offset-2" : "text-slate-900"}`}
                >
                  {totalBugs}
                </span>
              </button>
              <span className="text-slate-400">
                {totalDefects + totalBugs} reported {selectedDepts.length ? `· ${selectedDepts.join(", ")}` : ""}
              </span>
              {/* Priority breakdown — inline chips (the dimension the sync captures). */}
              {breakdown && Object.keys(breakdown.by_priority).length > 0 && (
                <span className="flex flex-wrap items-center gap-1.5">
                  <span className="text-slate-400">Priority</span>
                  {Object.entries(breakdown.by_priority)
                    .sort((a, b) => b[1] - a[1])
                    .map(([name, n]) => (
                      <span
                        key={name}
                        className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5"
                      >
                        {name} <span className="font-semibold tabular-nums text-slate-900">{n}</span>
                      </span>
                    ))}
                </span>
              )}
              <InfoTip label="What counts as a defect vs a bug">
                <p className="font-semibold text-slate-700">Quality items, by report date</p>
                <p className="mt-1">
                  Counted from the issue type and attributed to the <strong>reporter</strong>, bucketed
                  by when they were reported.
                </p>
                <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
                  <li>
                    <span className="font-medium text-pink-700">Defects</span>:{" "}
                    {qualityMeta?.defect_types?.length ? qualityMeta.defect_types.join(", ") : "—"}
                  </li>
                  <li>
                    <span className="font-medium text-red-700">Bugs</span>:{" "}
                    {qualityMeta?.bug_types?.length ? qualityMeta.bug_types.join(", ") : "—"} (weighted
                    heavier — a bug is an escaped defect)
                  </li>
                </ul>
                {breakdown && (
                  <>
                    <p className="mt-2 font-medium text-slate-700">By priority</p>
                    {Object.keys(breakdown.by_priority).length === 0 ? (
                      <p className="text-slate-400">None in range.</p>
                    ) : (
                      <ul className="mt-0.5 space-y-0.5">
                        {Object.entries(breakdown.by_priority)
                          .sort((a, b) => b[1] - a[1])
                          .map(([name, n]) => (
                            <li key={name} className="flex justify-between gap-3">
                              <span>{name}</span>
                              <span className="font-semibold tabular-nums text-slate-700">{n}</span>
                            </li>
                          ))}
                      </ul>
                    )}
                    <p className="mt-2 font-medium text-slate-700">By severity</p>
                    {breakdown.severity_available ? (
                      <ul className="mt-0.5 space-y-0.5">
                        {Object.entries(breakdown.by_severity)
                          .sort((a, b) => b[1] - a[1])
                          .map(([name, n]) => (
                            <li key={name} className="flex justify-between gap-3">
                              <span>{name}</span>
                              <span className="font-semibold tabular-nums text-slate-700">{n}</span>
                            </li>
                          ))}
                      </ul>
                    ) : (
                      <p className="text-slate-400">
                        Severity isn&apos;t captured by the current Jira sync (history mode), so it
                        can&apos;t be broken down here.
                      </p>
                    )}
                  </>
                )}
              </InfoTip>
            </div>
            {hasQuality ? (
              <TrendChart
                labels={defectLabels}
                series={[
                  { name: "Defects", color: "#db2777", values: (defects ?? []).map((b) => b.defect_count) },
                  { name: "Bugs", color: "#dc2626", values: (defects ?? []).map((b) => b.bug_count) },
                ]}
              />
            ) : (
              <div className="py-10 text-center text-sm text-slate-500">
                No defects or bugs reported in this range.
              </div>
            )}
          </div>
        )}
      </SectionCard>

      {/* 4. Trends — GitHub (per person) */}
      <SectionCard title="Trends — GitHub" subtitle="Per-person activity this period vs prior">
        <PersonTrendTable
          columns={[
            { key: "prs_merged", label: "PRs merged" },
            { key: "commits", label: "Commits" },
            { key: "tasks_closed", label: "Tasks closed" },
            { key: "reviews", label: "Reviews" },
            { key: "comments", label: "Comments" },
          ]}
          rows={github ?? []}
          loading={githubLoading}
          emptyLabel="No GitHub activity for the people assigned to you in this range."
        />
      </SectionCard>

      {modal?.kind === "quality" &&
        (() => {
          const items = qualityItems.filter((i) => i.kind === modal.which);
          const label = modal.which === "defect" ? "Defects" : "Bugs";
          return (
            <ListModal
              title={label}
              subtitle={`${items.length} reported by the people assigned to you · ${start}${end ? ` → ${end}` : ""}`}
              onClose={() => setModal(null)}
            >
              {items.length === 0 ? (
                <p className="py-6 text-center text-sm text-slate-500">Nothing to show.</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {items.map((it) => (
                    <li key={it.key} className="flex items-start gap-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          {jiraBaseUrl ? (
                            <a
                              href={`${jiraBaseUrl}/browse/${it.key}`}
                              target="_blank"
                              rel="noreferrer"
                              className="shrink-0 font-mono text-xs font-semibold text-blue-600 hover:underline"
                            >
                              {it.key}
                            </a>
                          ) : (
                            <span className="shrink-0 font-mono text-xs font-semibold text-slate-600">
                              {it.key}
                            </span>
                          )}
                          <span className="truncate text-sm text-slate-800">{it.summary ?? "—"}</span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-400">
                          {it.reporter && <span>{it.reporter}</span>}
                          {it.priority && <span>Priority: {it.priority}</span>}
                          {it.severity && <span>Severity: {it.severity}</span>}
                        </div>
                      </div>
                      {it.date && (
                        <span className="shrink-0 tabular-nums text-xs text-slate-400">{it.date}</span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </ListModal>
          );
        })()}

      {modal?.kind === "confluence" && (
        <ListModal
          title={`${modal.person} — pages ${modal.column}`}
          subtitle={`${modal.pages.length} page${modal.pages.length === 1 ? "" : "s"} · ${start}${end ? ` → ${end}` : ""}`}
          onClose={() => setModal(null)}
        >
          {modal.pages.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">Nothing to show.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {modal.pages.map((p) => (
                <li key={p.id} className="flex items-start justify-between gap-3 py-2.5">
                  {p.url ? (
                    <a
                      href={p.url}
                      target="_blank"
                      rel="noreferrer"
                      className="min-w-0 flex-1 truncate text-sm text-blue-600 hover:underline"
                    >
                      {p.title}
                    </a>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-sm text-slate-800">{p.title}</span>
                  )}
                  {p.date && (
                    <span className="shrink-0 tabular-nums text-xs text-slate-400">
                      {p.date.slice(0, 10)}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </ListModal>
      )}
    </div>
  );
}
