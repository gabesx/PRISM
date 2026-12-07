"use client";

import type { LucideIcon } from "lucide-react";
import {
  Activity,
  Clock,
  GitCommit,
  GitPullRequest,
  GitPullRequestCreate,
  ListChecks,
} from "lucide-react";
import { AnimatedNumber } from "./AnimatedNumber";
import type { MetricCard } from "./types";
import { Sparkline } from "./Sparkline";
import { DeltaPill, Skeleton } from "./ui";

const ICONS: Record<string, LucideIcon> = {
  prs_merged: GitPullRequest,
  commits: GitCommit,
  tasks_closed: ListChecks,
  throughput: Activity,
  cycle_days: Clock,
  created: GitPullRequestCreate,
};

const CARD_SHADOW = "shadow-[0_1px_2px_rgba(15,23,42,0.05),0_8px_24px_-12px_rgba(15,23,42,0.12)]";

function absDelta(card: MetricCard): string {
  const diff = card.value - card.previous;
  if (diff === 0) return "No change vs prior period";
  const sign = diff > 0 ? "+" : "";
  const rounded = card.key === "cycle_days" ? diff.toFixed(1) : diff;
  return `${sign}${rounded} vs prior period`;
}

export function KpiCardSkeleton() {
  return (
    <div className={`flex h-[160px] flex-col rounded-2xl border border-slate-200/80 bg-white p-5 ${CARD_SHADOW}`}>
      <Skeleton className="h-3 w-24" />
      <Skeleton className="mt-4 h-11 w-20" />
      <Skeleton className="mt-2 h-4 w-28" />
      <Skeleton className="mt-auto h-8 w-full rounded-lg" />
    </div>
  );
}

export function KpiCard({ card, onClick }: { card: MetricCard; onClick?: () => void }) {
  const Icon = ICONS[card.key] ?? Activity;
  const decimals = card.key === "cycle_days" ? 1 : 0;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${card.label}: ${card.value}. ${absDelta(card)}. View trend.`}
      className={`group flex h-[160px] w-full flex-col rounded-2xl border border-slate-200/80 bg-white p-5 text-left ${CARD_SHADOW} transition-[transform,box-shadow,border-color] duration-200 ease-[var(--ease-out)] hover:-translate-y-0.5 hover:border-blue-300/70 hover:shadow-[0_2px_4px_rgba(37,99,235,0.08),0_16px_40px_-16px_rgba(37,99,235,0.28)] active:scale-[0.985] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[0.7rem] font-semibold uppercase tracking-[0.06em] text-slate-500">{card.label}</span>
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-50 text-slate-400 transition-colors duration-200 ease-[var(--ease-out)] group-hover:bg-blue-50 group-hover:text-blue-500">
          <Icon className="h-4 w-4" aria-hidden />
        </span>
      </div>

      <div className="mt-2.5 flex items-end gap-2">
        <AnimatedNumber
          value={card.value}
          decimals={decimals}
          className="text-[2.5rem] font-bold leading-none tracking-tight text-slate-900"
        />
        <span className="mb-1">
          <DeltaPill changePct={card.change_pct} invert={card.invert_delta} />
        </span>
      </div>
      <p className="mt-1.5 text-[11px] font-medium text-slate-400">{absDelta(card)}</p>

      <div className="mt-auto pt-2">
        <Sparkline values={card.sparkline} compact />
      </div>
    </button>
  );
}
