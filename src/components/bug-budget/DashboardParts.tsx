"use client";

import Link from "next/link";
import { useState } from "react";
import { MESSAGES, SEVERITY_ORDER, type StatCardId, type StatsResult } from "@/lib/performance/bugBudgetDomain";
import { COLUMN_DEFS, defaultVisibleColumns, interpolateM01, saveVisibleColumns, type ColumnId } from "./bugBudgetUi";
import { ModalDialog } from "./ModalDialog";

export const BTN = "rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50";
export const BTN_PRIMARY = "rounded-md border border-blue-700 bg-blue-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50";
export const CARD = "rounded-xl border border-slate-200 bg-white p-4 shadow-sm";

export function DashboardHeader({ onOpenBug, onOpenDefect, onColumns, exportHref, canManageSettings }: { onOpenBug: () => void; onOpenDefect: () => void; onColumns: () => void; exportHref: string; canManageSettings: boolean }) {
  return (
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-[1.75rem] font-semibold leading-tight text-slate-900">Bug Budget</h1>
        <p className="text-sm text-slate-600">{MESSAGES.M19}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={BTN} onClick={onOpenBug}>Open Bug Summary</button>
        <button type="button" className={BTN} onClick={onOpenDefect}>Open Defect Summary</button>
        {canManageSettings && <Link className={BTN} href="/settings#bug-budget">Settings</Link>}
        <button type="button" className={BTN} onClick={onColumns}>Columns</button>
        <a className="rounded-md border border-green-700 bg-green-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-800" href={exportHref}>Export CSV</a>
      </div>
    </header>
  );
}

export function ScopeBanner({ activeFilterCount, filteredTotal, databaseTotal, excludedDeleted, onViewAll }: { activeFilterCount: number; filteredTotal: number; databaseTotal: number; excludedDeleted: number; onViewAll: () => void }) {
  return (
    <>
      {activeFilterCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-200 bg-blue-50 px-4 py-2 text-sm text-blue-900">
          <span>{interpolateM01(filteredTotal, databaseTotal)}</span>
          <button type="button" className={BTN} onClick={onViewAll}>View all {databaseTotal} records</button>
        </div>
      )}
      {excludedDeleted > 0 && (
        <p className="text-xs text-slate-500" data-testid="deleted-note">
          {excludedDeleted} issue{excludedDeleted === 1 ? "" : "s"} confirmed deleted in Jira {excludedDeleted === 1 ? "is" : "are"} not counted anywhere on this page.
        </p>
      )}
    </>
  );
}

const CARD_STYLE: Record<string, string> = {
  primary: "border-blue-200 bg-blue-50", danger: "border-red-200 bg-red-50", success: "border-green-200 bg-green-50", critical: "border-orange-300 bg-orange-50", info: "border-sky-200 bg-sky-50", neutral: "border-slate-200 bg-slate-50",
};

function StatCard({ id, tone, label, value, meta, onSelect }: { id?: StatCardId; tone: string; label: string; value: string | number; meta?: string; onSelect: (id: StatCardId) => void }) {
  const body = (
    <>
      <div className="text-xs font-semibold uppercase tracking-wide text-slate-600">{label}</div>
      <div className="mt-1 text-3xl font-bold tabular-nums text-slate-900">{value}</div>
      {meta && <div className="mt-1 text-xs text-slate-600">{meta}</div>}
    </>
  );
  return id ? (
    <button type="button" onClick={() => onSelect(id)} className={`flex flex-col justify-start rounded-xl border p-4 text-left transition hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 ${CARD_STYLE[tone]}`} data-card={id}>{body}</button>
  ) : (
    <div className={`rounded-xl border p-4 ${CARD_STYLE[tone]}`}>{body}</div>
  );
}

export function StatCards({ stats, loading, onSelect }: { stats: StatsResult | null; loading?: boolean; onSelect: (id: StatCardId) => void }) {
  if (loading && !stats) {
    return (
      <div aria-busy="true" className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-[110px] animate-pulse rounded-xl bg-slate-100" />)}
      </div>
    );
  }
  if (!stats) return null;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
      <StatCard id="total" tone="primary" label="Total Issues" value={stats.total} meta={`${stats.bugs} bugs · ${stats.defects} defects`} onSelect={onSelect} />
      <StatCard id="open" tone="danger" label="Open Issues" value={stats.open} meta={`${stats.open_rate}% of current view`} onSelect={onSelect} />
      <StatCard id="closed" tone="success" label="Closed Issues" value={stats.closed} onSelect={onSelect} />
      <StatCard id="critical" tone="critical" label="Open Critical / Major" value={stats.open_critical_major} meta={`${stats.open_critical} critical · ${stats.open_high_priority} high priority`} onSelect={onSelect} />
      <StatCard id="recent" tone="info" label="Recent (30d)" value={stats.recent} onSelect={onSelect} />
      <StatCard tone="neutral" label="Avg Age (days)" value={Math.round(stats.avg_age)} meta={MESSAGES.M02} onSelect={onSelect} />
    </div>
  );
}

const DETAIL_KEY = "performance.bugBudget.severityDetail";

export function SeverityPanel({ breakdown, loading }: { breakdown: StatsResult["severity_breakdown"] | null | undefined; loading?: boolean }) {
  // The panel renders nothing until data has arrived (client-side), so reading the remembered choice at mount cannot cause a hydration mismatch.
  const [open, setOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return sessionStorage.getItem(DETAIL_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () =>
    setOpen((v) => {
      try {
        sessionStorage.setItem(DETAIL_KEY, !v ? "1" : "0");
      } catch {
        /* ignore */
      }
      return !v;
    });
  // While the first answer is on its way, hold the panel's space (about five bars) so the filters and table below do not jump down when it arrives.
  if (!breakdown) return loading ? <div aria-busy="true" className="h-[211px] animate-pulse rounded-xl bg-slate-100" /> : null;
  const rows = SEVERITY_ORDER.map((sev) => ({ sev, data: breakdown[sev] })).filter((r) => r.data && r.data.total > 0);
  if (rows.length === 0) {
    return (
      <section className={CARD}>
        <h3 className="font-semibold text-slate-900">Severity breakdown</h3>
        <p className="mt-1 text-sm text-slate-500">No severity data for the current filters.</p>
      </section>
    );
  }
  const max = Math.max(...rows.map((r) => r.data!.total));
  return (
    <section className={CARD} aria-label="Severity breakdown">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="font-semibold text-slate-900">Severity breakdown</h3>
        <button type="button" className={BTN} onClick={toggle}>{open ? "Hide AC / priority detail" : "Show AC / priority detail"}</button>
      </div>
      <div className="space-y-2">
        {rows.map(({ sev, data }) => (
          <div key={sev}>
            <div className="flex items-center gap-3 text-sm">
              <span className="w-20 text-slate-700">{sev}</span>
              <div className="h-3 flex-1 overflow-hidden rounded bg-slate-100" role="img" aria-label={`${sev}: ${data!.total}`}>
                <div className="h-full rounded bg-blue-600" style={{ width: `${Math.round((data!.total / max) * 100)}%` }} />
              </div>
              <strong className="w-10 text-right tabular-nums">{data!.total}</strong>
            </div>
            {open && (
              <div className="ml-24 text-xs text-slate-500">
                AC-related {data!.ac_related} · Non-AC {data!.non_ac_related} · High {data!.high_priority} · Med {data!.medium_priority} · Low {data!.low_priority}
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

export function ColumnVisibilityModal({ open, initial, onClose, onApplied }: { open: boolean; initial: Record<ColumnId, boolean>; onClose: () => void; onApplied: (v: Record<ColumnId, boolean>) => void }) {
  // The dialog body mounts fresh on every open, so its draft always starts from the current choice.
  return open ? <ColumnDialog initial={initial} onClose={onClose} onApplied={onApplied} /> : null;
}

function ColumnDialog({ initial, onClose, onApplied }: { initial: Record<ColumnId, boolean>; onClose: () => void; onApplied: (v: Record<ColumnId, boolean>) => void }) {
  const [draft, setDraft] = useState(initial);
  return (
    <ModalDialog label="Column visibility" onClose={onClose} className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl bg-white p-5 shadow-xl backdrop:bg-black/40">
      <div>
        <h2 className="text-lg font-semibold text-slate-900">Columns</h2>
        <p className="mb-3 text-sm text-slate-500">Choose which columns the table shows. The Key column is always shown.</p>
        <ul className="grid grid-cols-2 gap-2">
          {COLUMN_DEFS.map((c) => (
            <li key={c.id}>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={draft[c.id]} disabled={c.required} onChange={(e) => setDraft((d) => ({ ...d, [c.id]: e.target.checked }))} />
                {c.label}
              </label>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex justify-between gap-2">
          <button type="button" className={BTN} onClick={() => setDraft(defaultVisibleColumns())}>Reset</button>
          <div className="flex gap-2">
            <button type="button" className={BTN} onClick={onClose}>Cancel</button>
            <button type="button" className={BTN_PRIMARY} onClick={() => { saveVisibleColumns(draft); onApplied(draft); onClose(); }}>Apply</button>
          </div>
        </div>
      </div>
    </ModalDialog>
  );
}
