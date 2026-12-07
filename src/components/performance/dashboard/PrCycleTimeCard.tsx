"use client";

import { Timer } from "lucide-react";
import { DashboardCard, DeltaPill } from "./ui";
import { InfoTip } from "./AnalyticsPanels";
import type { PrCycleTime } from "./types";

function fmtHours(v: number | null): string {
  if (v == null) return "—";
  return `${v.toFixed(1)}h`;
}

function StageRow({
  label,
  hours,
  changePct,
}: {
  label: string;
  hours: number | null;
  changePct: number | null;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-2.5">
      <span className="text-sm text-slate-600">{label}</span>
      <div className="flex items-baseline gap-2">
        <span className="text-2xl font-bold tabular-nums text-slate-900">{fmtHours(hours)}</span>
        {/* Lower cycle time is better → invert the delta semantics. */}
        <DeltaPill changePct={changePct} invert size="xs" />
      </div>
    </div>
  );
}

export function PrCycleTimeCard({ data }: { data: PrCycleTime | undefined }) {
  const d = data ?? {
    open_to_first_review_hours: null,
    open_to_first_review_previous: null,
    open_to_first_review_change_pct: null,
    first_review_to_merge_hours: null,
    first_review_to_merge_previous: null,
    first_review_to_merge_change_pct: null,
    sample_current: 0,
    sample_previous: 0,
  };

  return (
    <DashboardCard
      title="PR cycle time"
      subtitle="Median time through review, this period"
      icon={Timer}
      action={
        <InfoTip label="How PR cycle time is measured">
          <p className="font-semibold text-slate-700">Median review latency</p>
          <p className="mt-1">
            Across PRs <strong>merged in this period that had a review</strong>:
          </p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
            <li>
              <span className="font-medium">Open → first review</span> — how long a PR waits for its
              first review after opening.
            </li>
            <li>
              <span className="font-medium">First review → merge</span> — how long from that first
              review until it lands.
            </li>
          </ul>
          <p className="mt-1.5">
            Median (not average) so a few slow outliers don&apos;t skew it. Merges with no recorded
            review aren&apos;t measurable, so the sample can be smaller than total PRs merged.
          </p>
        </InfoTip>
      }
    >
      <div className="divide-y divide-slate-100">
        <StageRow
          label="Open → first review"
          hours={d.open_to_first_review_hours}
          changePct={d.open_to_first_review_change_pct}
        />
        <StageRow
          label="First review → merge"
          hours={d.first_review_to_merge_hours}
          changePct={d.first_review_to_merge_change_pct}
        />
      </div>
      <p className="mt-4 text-xs text-slate-500">
        <span className="font-medium text-slate-700">{d.sample_current}</span> reviewed merge
        {d.sample_current === 1 ? "" : "s"} measured
        <span className="mx-1.5 text-slate-300">·</span>
        prior: <span className="font-medium text-slate-600">{d.sample_previous}</span>
      </p>
    </DashboardCard>
  );
}
