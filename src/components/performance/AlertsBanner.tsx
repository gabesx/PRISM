"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type Summary = { state: "off" | "clear" | "alerts" | "unknown" | "unavailable"; active?: number; critical?: number; highest?: "critical" | "warning" | null };

/**
 * A single line above Team Performance. It appears only when there is something to say: active alerts, or an evaluation that failed or
 * could not judge anything (never a green "all good" for those). Switched off or clear, it renders nothing. It carries counts only,
 * no squad or source names, and it is asked for after the page has rendered so it never delays the dashboard.
 */
export default function AlertsBanner() {
  const [s, setS] = useState<Summary | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/performance/alerts/summary", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.success) setS(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!s || s.state === "off" || s.state === "clear") return null;
  const critical = s.highest === "critical";
  const alerts = s.state === "alerts";
  const text = alerts
    ? `${s.active} performance alert${s.active === 1 ? "" : "s"} ${s.active === 1 ? "requires" : "require"} attention${critical ? `, including ${s.critical} critical` : ""}.`
    : s.state === "unknown"
      ? "Alerts could not be evaluated with the data currently available."
      : "Alert status is unavailable right now.";
  const tone = alerts
    ? critical
      ? "border-red-200/90 bg-gradient-to-br from-red-50/90 to-rose-50/50"
      : "border-amber-200/90 bg-gradient-to-br from-amber-50/90 to-orange-50/50"
    : "border-slate-200 bg-slate-50";
  const ink = alerts ? (critical ? "text-red-950" : "text-amber-950") : "text-slate-700";
  const eyebrow = alerts ? (critical ? "text-red-800/80" : "text-amber-800/80") : "text-slate-500";
  const iconTone = alerts
    ? critical
      ? "bg-red-100 border-red-200/80 text-red-700"
      : "bg-amber-100 border-amber-200/80 text-amber-700"
    : "bg-slate-100 border-slate-200 text-slate-500";
  return (
    <div
      data-alerts-banner
      role={alerts ? "alert" : "status"}
      className={`flex flex-col justify-between gap-3 rounded-2xl border p-4 shadow-sm sm:p-5 xl:col-span-4 ${tone}`}
    >
      <div className="flex items-start gap-3">
        <div className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border ${iconTone}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
            <line x1="12" y1="9" x2="12" y2="13" />
            <line x1="12" y1="17" x2="12.01" y2="17" />
          </svg>
        </div>
        <div>
          <div className={`text-xs font-semibold uppercase tracking-wider ${eyebrow}`}>
            {alerts ? "Threshold alert" : "Alert status"}
          </div>
          <p className={`mt-0.5 text-sm font-semibold ${ink}`}>{text}</p>
        </div>
      </div>
      <div className="flex items-center justify-end border-t border-black/5 pt-2">
        <Link
          href="/performance/alerts"
          className={`inline-flex items-center gap-1 rounded-lg bg-black/5 px-2.5 py-1 text-xs font-semibold transition-colors hover:bg-black/10 ${ink}`}
        >
          {alerts ? "View alerts" : "Open Alerts"} <span aria-hidden>→</span>
        </Link>
      </div>
    </div>
  );
}
