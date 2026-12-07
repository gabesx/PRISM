"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type State = "healthy" | "stale" | "failed" | "unknown";
const LOOK: Record<State, { text: string; tone: string; dot: string; title: string }> = {
  healthy: { text: "Data up to date", tone: "border-emerald-200 bg-emerald-50/70 text-emerald-800", dot: "bg-emerald-500", title: "Every data source expected to sync is within its schedule." },
  stale: { text: "Data may be stale", tone: "border-amber-200 bg-amber-50 text-amber-800", dot: "bg-amber-500", title: "At least one data source has not synced within its expected interval, so some numbers may be behind." },
  failed: { text: "Sync problem", tone: "border-red-200 bg-red-50 text-red-700", dot: "bg-red-500", title: "The latest synchronization of at least one data source failed, so some numbers may be behind." },
  unknown: { text: "Freshness unknown", tone: "border-slate-200 text-slate-500", dot: "bg-slate-400", title: "The freshness of the data could not be determined." },
};

/**
 * One compact word about whether the numbers on this page are current. It asks the server once and shows nothing until it
 * has an answer or if the request fails, because "could not check" must never read as "all good". Only admins and managers
 * get a link to Settings → Data Health; everyone else sees the state and nothing more.
 */
export default function DataFreshnessChip({ className = "" }: { className?: string }) {
  const [info, setInfo] = useState<{ state: State; canOpen: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/performance/data-freshness", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data?.success || !(data.state in LOOK)) return;
        setInfo({ state: data.state as State, canOpen: Boolean(data.can_open) });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!info) return null;
  const look = LOOK[info.state];
  const body = (
    <>
      <span aria-hidden className={`h-2 w-2 rounded-full ${look.dot}`} />
      {look.text}
    </>
  );
  const base = `inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium ${look.tone} ${className}`;
  return info.canOpen ? (
    <Link href="/settings/data-health" title={`${look.title} Open Data Health.`} className={`${base} hover:underline`}>
      {body}
    </Link>
  ) : (
    <span title={look.title} className={base}>
      {body}
    </span>
  );
}
