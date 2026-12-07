import type { LucideIcon } from "lucide-react";
import { TrendingDown, TrendingUp } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

// Layered, low-contrast elevation — reads as depth without heavy drop shadows.
const CARD_SHADOW = "shadow-[0_1px_2px_rgba(15,23,42,0.05),0_8px_24px_-12px_rgba(15,23,42,0.12)]";
const CARD_HOVER =
  "transition-[transform,box-shadow,border-color] duration-200 ease-[var(--ease-out)] hover:-translate-y-0.5 hover:border-slate-300/70 hover:shadow-[0_2px_4px_rgba(15,23,42,0.06),0_16px_40px_-16px_rgba(15,23,42,0.18)]";

export function DashboardCard({
  title,
  subtitle,
  action,
  icon: Icon,
  children,
  className = "",
  style,
  hoverable = true,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  icon?: LucideIcon;
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
  hoverable?: boolean;
}) {
  return (
    <div
      style={style}
      className={`flex h-full flex-col rounded-2xl border border-slate-200/80 bg-white ${CARD_SHADOW} ${
        hoverable ? CARD_HOVER : ""
      } ${className}`}
    >
      <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-100 px-5 py-4">
        <div className="flex min-w-0 items-start gap-2.5">
          {Icon && (
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
              <Icon className="h-4 w-4" aria-hidden />
            </span>
          )}
          <div className="min-w-0">
            <h3 className="truncate text-[0.95rem] font-semibold tracking-tight text-slate-800">{title}</h3>
            {subtitle && <p className="mt-0.5 text-xs text-slate-500">{subtitle}</p>}
          </div>
        </div>
        {action}
      </div>
      <div className="min-h-0 flex-1 p-5">{children}</div>
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`skeleton-shimmer rounded-lg bg-slate-200/60 ${className}`} />;
}

export function ChartSkeleton() {
  return (
    <div className={`flex h-full min-h-[220px] flex-col rounded-2xl border border-slate-200/80 bg-white p-5 ${CARD_SHADOW}`}>
      <Skeleton className="h-5 w-32" />
      <Skeleton className="mt-2 h-3 w-48" />
      <Skeleton className="mt-6 h-10 w-20" />
      <Skeleton className="mt-4 h-24 w-full rounded-xl" />
    </div>
  );
}

export function Avatar({ name, size = "sm" }: { name: string; size?: "sm" | "xs" }) {
  const initials = name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  const sizeClass = size === "xs" ? "h-5 w-5 text-[9px]" : "h-6 w-6 text-[10px]";
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-blue-50 font-semibold text-blue-700 ring-1 ring-blue-100 ${sizeClass}`}
      aria-hidden
      title={name}
    >
      {initials || "?"}
    </span>
  );
}

export function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <h2 className="mb-4 flex items-center gap-2 text-[0.7rem] font-bold uppercase tracking-[0.08em] text-slate-500">
      {children}
    </h2>
  );
}

export function EmptyState({
  icon: Icon,
  title,
  description,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 px-6 py-10 text-center">
      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white text-slate-400 ring-1 ring-slate-200">
        <Icon className="h-5 w-5" aria-hidden />
      </div>
      <p className="text-sm font-semibold text-slate-700">{title}</p>
      <p className="mt-1 max-w-xs text-sm text-slate-500">{description}</p>
    </div>
  );
}

/**
 * Trend delta badge. `changePct` positive = up; `invert` flips which direction
 * counts as "good" (e.g. cycle time — lower is better). Shared by the KPI cards,
 * trend chart, and cycle-time card so the semantics stay identical everywhere.
 */
export function DeltaPill({
  changePct,
  invert = false,
  size = "sm",
}: {
  changePct: number | null;
  invert?: boolean;
  size?: "sm" | "xs";
}) {
  const pad = size === "xs" ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-0.5 text-xs";
  if (changePct == null || changePct === 0) {
    return (
      <span className={`inline-flex items-center gap-0.5 rounded-md bg-slate-100 font-semibold text-slate-500 ${pad}`}>
        {changePct == null ? "—" : "0%"}
      </span>
    );
  }
  const up = changePct > 0;
  const good = invert ? !up : up;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-md font-semibold tabular-nums ${pad} ${
        good ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-600"
      }`}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {up ? "+" : ""}
      {changePct}%
    </span>
  );
}
