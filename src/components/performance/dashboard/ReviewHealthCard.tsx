"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, GitPullRequest, ShieldCheck, TrendingDown, TrendingUp } from "lucide-react";
import type { ReviewHealth } from "./types";
import { InfoTip } from "./AnalyticsPanels";
import { DashboardCard, EmptyState } from "./ui";

function PointsDelta({ pts }: { pts: number | null }) {
  if (pts == null || pts === 0) return null;
  const up = pts > 0; // higher coverage is better
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span
      className={`mb-1 inline-flex items-center gap-0.5 rounded-md px-2 py-0.5 text-xs font-semibold tabular-nums ${
        up ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-600"
      }`}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {up ? "+" : ""}
      {pts} pts
    </span>
  );
}

export function ReviewHealthCard({ data }: { data: ReviewHealth | undefined }) {
  const d = data;
  const [showUnreviewed, setShowUnreviewed] = useState(false);

  return (
    <DashboardCard
      title="Review health"
      subtitle="Merged PRs reviewed before merge"
      icon={ShieldCheck}
      action={
        <InfoTip label="What review health measures">
          <p className="font-semibold text-slate-700">Share of merges that got a review</p>
          <p className="mt-1">
            Of the PRs <strong>merged in this period</strong>, the percent that had at least one
            review recorded <strong>before</strong> they merged.
          </p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
            <li>
              <span className="font-medium text-red-700">Unreviewed</span> merges are the risk —
              code that landed with no second pair of eyes. Expand the count to see which.
            </li>
            <li>The points delta compares this period&apos;s coverage to the prior one.</li>
          </ul>
        </InfoTip>
      }
    >
      {!d || d.merged === 0 ? (
        <EmptyState
          icon={GitPullRequest}
          title="No merged PRs"
          description="Review coverage appears once pull requests are merged in this period."
        />
      ) : (
        <div className="flex h-full flex-col">
          <div className="flex items-end gap-2">
            <span className="text-[2.5rem] font-bold leading-none tracking-tight tabular-nums text-slate-900">
              {d.coverage_pct ?? 0}%
            </span>
            <PointsDelta pts={d.coverage_pts_change} />
          </div>
          <p className="mt-1.5 text-[11px] font-medium text-slate-400">
            {d.reviewed} of {d.merged} merged PR{d.merged === 1 ? "" : "s"} reviewed before merge
          </p>

          <div className="mt-4 flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`${d.coverage_pct ?? 0}% reviewed`}>
            <div className="bg-emerald-500 transition-[width] duration-500 ease-[var(--ease-out)]" style={{ width: `${d.coverage_pct ?? 0}%` }} />
            <div className="bg-red-400 transition-[width] duration-500 ease-[var(--ease-out)]" style={{ width: `${d.unreviewed_pct ?? 0}%` }} />
          </div>

          <div className="mt-2.5 flex items-center justify-between text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden />
              Reviewed <span className="font-semibold tabular-nums text-slate-900">{d.reviewed}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full bg-red-400" aria-hidden />
              Unreviewed{" "}
              <span className={`font-semibold tabular-nums ${d.unreviewed > 0 ? "text-red-600" : "text-slate-900"}`}>
                {d.unreviewed}
              </span>
              <span className="text-slate-400">({d.unreviewed_pct ?? 0}%)</span>
            </span>
          </div>

          {d.unreviewed > 0 && d.unreviewed_items.length > 0 && (
            <div className="mt-3">
              <button
                type="button"
                onClick={() => setShowUnreviewed((v) => !v)}
                aria-expanded={showUnreviewed}
                className="inline-flex items-center gap-1 rounded-md text-xs font-medium text-red-600 transition-colors hover:text-red-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                {showUnreviewed ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                )}
                {showUnreviewed ? "Hide" : "Review"} the {d.unreviewed} unreviewed merge
                {d.unreviewed === 1 ? "" : "s"}
              </button>
              {showUnreviewed && (
                <ul className="mt-1.5 max-h-44 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-2 text-xs">
                  {d.unreviewed_items.map((it, i) => (
                    <li key={it.url ?? `${it.title}-${i}`} className="flex items-baseline gap-1.5">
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
                  ))}
                  {d.unreviewed > d.unreviewed_items.length && (
                    <li className="text-slate-400">+{d.unreviewed - d.unreviewed_items.length} more…</li>
                  )}
                </ul>
              )}
            </div>
          )}

          <p className="mt-auto pt-3 text-xs text-slate-500">
            Prior period:{" "}
            <span className="font-medium text-slate-600">
              {d.prev_coverage_pct == null ? "—" : `${d.prev_coverage_pct}%`}
            </span>
          </p>
        </div>
      )}
    </DashboardCard>
  );
}
