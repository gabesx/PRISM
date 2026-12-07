"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import DataFreshnessChip from "@/components/performance/DataFreshnessChip";
import { AllSquadsSummary, AllSquadsTable } from "@/components/performance/capacity/AllSquads";
import { AllSquadsHeatmapTable, CapacityHeatmapTable, heatmapRange } from "@/components/performance/capacity/Heatmap";
import EditPanel from "@/components/performance/capacity/EditPanel";
import { api, auditSummary, fmtDate, fmtDateTime, humanAction, humanize, num, squadOptions, type Caps } from "@/components/performance/capacity/shared";
import { ALL_SQUADS, type AllSquadsView } from "@/lib/capacity/allSquads";
import { addDays, eachDay, isoWeekday, isYmd, type DayState, type PersonCapacity, type SquadCapacity } from "@/lib/capacity/calc";
import type { AllSquadsHeatmap, CapacityHeatmap, CapacityView as CapacityData } from "@/lib/capacity/load";

type Meta = { squads: string[]; capabilities: Caps; restricted: boolean };
type ViewResponse = Meta & { view: CapacityData };
type AllResponse = Meta & { all: AllSquadsView };
type Period = { id: number; name: string; state: string; start: string; end: string };
type Snapshot = { id: number; squad: string; periodStart: string; periodEnd: string; savedAt: string; restricted: boolean; suppressed: boolean; totals: SquadCapacity["totals"] | null };
type AuditEntry = { id: number; at: string; action: string; by: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null };
type Person = NonNullable<CapacityData["people"]>[number];
type Remote<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ok"; data: T };

const card = "min-w-0 max-w-full rounded-xl border border-slate-200 bg-white shadow-sm";
const select = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500";
const btn = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:cursor-not-allowed disabled:opacity-50";

/** The result is stored with the url + nonce it answers, so a different request simply reads as "loading". */
function useRemote<T>(url: string | null, nonce = 0): Remote<T> {
  const key = url === null ? null : `${nonce}|${url}`;
  const [done, setDone] = useState<{ key: string; result: Remote<T> } | null>(null);
  useEffect(() => {
    if (url === null || key === null) return;
    let cancelled = false;
    api<T>(url).then((r) => {
      if (cancelled) return;
      setDone({ key, result: r.ok ? { status: "ok", data: r.data } : { status: "error", message: r.message } });
    });
    return () => { cancelled = true; };
  }, [url, key]);
  return key !== null && done?.key === key ? done.result : { status: "loading" };
}

function localYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** Default planning period: this Monday to the Sunday two weeks later. */
function defaultPeriod(): { start: string; end: string } {
  const today = localYmd(new Date());
  const monday = addDays(today, -(isoWeekday(today) - 1));
  return { start: monday, end: addDays(monday, 20) };
}

const DAY: Record<DayState, { letter: string; label: string; cls: string }> = {
  available: { letter: "A", label: "Available", cls: "border-emerald-300 bg-emerald-100 text-emerald-900" },
  leave: { letter: "L", label: "Leave", cls: "border-amber-300 bg-amber-100 text-amber-900" },
  holiday: { letter: "H", label: "Holiday", cls: "border-sky-300 bg-sky-100 text-sky-900" },
  non_working: { letter: "-", label: "Non-working day", cls: "border-slate-200 bg-slate-100 text-slate-500" },
  unknown: { letter: "?", label: "Unknown: no schedule recorded", cls: "border-dashed border-slate-400 bg-white text-slate-700" },
  not_member: { letter: "", label: "Not a member of this squad", cls: "border-transparent bg-transparent text-transparent" },
};
const STATUS_LABEL: Record<PersonCapacity["status"], string> = { known: "Known", partial: "Partial", unknown: "Unknown", not_member: "Not a member" };

function Skeleton() {
  return (
    <div className="space-y-3" role="status" aria-label="Loading capacity">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-slate-100" />)}</div>
      <div className="h-48 animate-pulse rounded-xl bg-slate-100" />
    </div>
  );
}

function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-700">
      {message}
      {onRetry && <button type="button" className="ml-2 underline" onClick={onRetry}>Retry</button>}
    </div>
  );
}

function Stat({ title, value, help }: { title: string; value: ReactNode; help?: ReactNode }) {
  return (
    <div className={`${card} p-4`}>
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{title}</div>
      <div className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">{value}</div>
      {help && <p className="mt-1 text-xs text-slate-500">{help}</p>}
    </div>
  );
}

function Summary({ totals }: { totals: SquadCapacity["totals"] }) {
  return (
    <section aria-label="Squad summary" className="space-y-3">
      {totals.zeroCapacity && <p role="status" className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-800"><b>Zero capacity.</b> Every member has a schedule but none has an available working day in this period (for example, all on leave or holiday). This is a known zero, not missing data.</p>}
      {!totals.complete && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><span className="mr-2 inline-block rounded-full border border-amber-400 bg-amber-100 px-2 py-0.5 text-xs font-semibold">Incomplete</span>{totals.unknownMembers + totals.partialMembers} of {totals.members} member{totals.members === 1 ? "" : "s"} {totals.unknownMembers + totals.partialMembers === 1 ? "has" : "have"} no schedule recorded for part or all of this period, so these hours are a lower bound, not the squad&apos;s capacity.</p>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat title="Members" value={totals.members} help={`${totals.knownMembers} known · ${totals.partialMembers} partial · ${totals.unknownMembers} unknown`} />
        <Stat title="Available hours" value={num(totals.availableHours)} help={`${num(totals.availableDays)} available days`} />
        <Stat title="Non-delivery hours" value={num(totals.nonDeliveryHours)} />
        <Stat title="Delivery hours" value={num(totals.deliveryHours)} />
        <Stat title="Planned hours" value={num(totals.plannedHours)} />
        <Stat title="Allocation" value={totals.allocationPct === null ? "-" : `${num(totals.allocationPct)}%`} help={totals.allocationPct === null ? totals.allocationNote ?? "Not enough information to state an allocation." : "Planned hours as a share of delivery hours."} />
      </div>
    </section>
  );
}

function Warnings({ view, restricted }: { view: CapacityData; restricted: boolean }) {
  const items: ReactNode[] = [];
  if (restricted || view.restricted) items.push(<li key="restricted"><b>Restricted view.</b> These figures cover only the people in your performance visibility. Everyone else is left out.</li>);
  for (const w of view.warnings) items.push(<li key={w.code}>{w.message}{w.count !== undefined && <span className="text-slate-500"> ({w.count})</span>}</li>);
  if (items.length === 0) return null;
  return <ul role="status" className="list-disc space-y-1 rounded-lg border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-sm text-slate-700">{items}</ul>;
}

function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600" aria-label="Legend">
      {(["available", "leave", "holiday", "non_working", "unknown"] as const).map((k) => (
        <li key={k} className="inline-flex items-center gap-1.5"><span aria-hidden className={`inline-flex h-5 w-5 items-center justify-center rounded border text-[11px] font-semibold ${DAY[k].cls}`}>{DAY[k].letter}</span>{DAY[k].label}</li>
      ))}
      <li className="inline-flex items-center gap-1.5"><span aria-hidden className="inline-block h-5 w-5 rounded border border-dashed border-slate-200" />Blank: not a member</li>
    </ul>
  );
}

function Calendar({ people, start, end }: { people: Person[]; start: string; end: string }) {
  const days = useMemo(() => eachDay(start, end), [start, end]);
  return (
    <section aria-label="Capacity calendar" className={`${card} p-4`}>
      <h2 className="mb-2 text-sm font-semibold text-slate-900">Capacity calendar</h2>
      <div className="mb-3"><Legend /></div>
      <div className="relative max-w-full overflow-x-auto">
        <table className="border-separate border-spacing-0 text-xs">
          <caption className="sr-only">Daily availability per person from {start} to {end}</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky left-0 z-10 min-w-36 bg-white px-2 py-1 text-left font-medium text-slate-600">Person</th>
              {days.map((d) => {
                const weekend = isoWeekday(d) >= 6;
                return (
                  <th key={d} scope="col" className={`px-0.5 py-1 text-center font-normal ${weekend ? "bg-slate-100 text-slate-400" : "text-slate-600"}`}>
                    <span className="block tabular-nums">{d.slice(8)}</span>
                    <span className="block text-[10px]" title={d}>{["M", "T", "W", "T", "F", "S", "S"][isoWeekday(d) - 1]}</span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {people.map((p) => (
              <tr key={p.jiraUserId}>
                <th scope="row" className="sticky left-0 z-10 bg-white px-2 py-0.5 text-left font-medium text-slate-800">{p.name}</th>
                {days.map((d) => {
                  const st = p.days?.[d] ?? "not_member";
                  const weekend = isoWeekday(d) >= 6;
                  const t = `${p.name}, ${d}: ${DAY[st].label}`;
                  return (
                    <td key={d} className={`px-0.5 py-0.5 text-center ${weekend ? "bg-slate-100" : ""}`}>
                      <span role="img" aria-label={t} title={t} className={`inline-flex h-6 w-6 items-center justify-center rounded border text-[11px] font-semibold ${DAY[st].cls} ${weekend ? "opacity-70" : ""}`}>{DAY[st].letter}</span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function AllocationTable({ people, canEdit, onEdit }: { people: Person[]; canEdit: boolean; onEdit: (p: Person, opener: HTMLElement) => void }) {
  const th = "px-2 py-2 text-right";
  return (
    <section aria-label="Engineer allocation" className={card}>
      <div className="border-b border-slate-100 px-4 py-3">
        <h2 className="text-sm font-semibold text-slate-900">Engineer allocation</h2>
        <p className="text-xs text-slate-500">Planning figures only. Listed alphabetically; not a measure of anyone&apos;s performance.</p>
      </div>
      <div className="relative max-w-full overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Capacity and allocation per person for the selected period</caption>
          <thead className="text-xs uppercase text-slate-500">
            <tr>
              <th scope="col" className="px-4 py-2">Name</th><th scope="col" className="px-2 py-2">Schedule</th>
              <th scope="col" className={th}>Share</th><th scope="col" className={th}>Avail. days</th><th scope="col" className={th}>Leave days</th><th scope="col" className={th}>Holiday days</th>
              <th scope="col" className={th}>Avail. hours</th><th scope="col" className={th}>Non-delivery</th><th scope="col" className={th}>Delivery</th><th scope="col" className={th}>Planned</th><th scope="col" className={th}>Allocation</th>
              <th scope="col" className="px-2 py-2">Data flags</th><th scope="col" className="px-2 py-2">Sources</th>
              {canEdit && <th scope="col" className="px-2 py-2"><span className="sr-only">Actions</span></th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {people.map((p) => (
              <tr key={p.jiraUserId}>
                <th scope="row" className="whitespace-nowrap px-4 py-1.5 font-medium text-slate-900">{p.name}</th>
                <td className="px-2 py-1.5"><span className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 text-xs text-slate-700">{STATUS_LABEL[p.status]}</span></td>
                <td className="px-2 py-1.5 text-right tabular-nums">{p.status === "not_member" ? "-" : `${num(p.sharePct)}%`}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{num(p.availableDays)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{num(p.leaveDays)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{num(p.holidayDays)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{num(p.availableHours)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{num(p.nonDeliveryHours)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{num(p.deliveryHours)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{num(p.plannedHours)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums" title={p.allocationNote ?? undefined}>{p.allocationPct === null ? (p.status === "unknown" ? "Unknown" : "-") : `${num(p.allocationPct)}%`}</td>
                <td className="px-2 py-1.5 text-xs text-slate-600">{p.flags.length ? p.flags.map(humanize).join(", ") : "-"}</td>
                <td className="px-2 py-1.5 text-xs text-slate-600">{p.sources.length ? p.sources.join(", ") : "-"}</td>
                {canEdit && <td className="px-2 py-1.5"><button type="button" className={btn} aria-label={`Edit planning records for ${p.name}`} onClick={(e) => onEdit(p, e.currentTarget)}>Edit</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Snapshots({ squad, nonce }: { squad: string; nonce: number }) {
  const snaps = useRemote<{ snapshots: Snapshot[] }>(`/api/performance/capacity/snapshots?squad=${encodeURIComponent(squad)}`, nonce);
  return (
    <section aria-label="Saved snapshots" className={`${card} p-4`}>
      <h2 className="text-sm font-semibold text-slate-900">Saved snapshots</h2>
      {snaps.status === "loading" && <p className="mt-2 text-sm text-slate-500" role="status">Loading…</p>}
      {snaps.status === "error" && <div className="mt-2"><ErrorBox message={snaps.message} /></div>}
      {snaps.status === "ok" && snaps.data.snapshots.length === 0 && <p className="mt-2 text-sm text-slate-500">No snapshots saved for this squad yet.</p>}
      {snaps.status === "ok" && snaps.data.snapshots.length > 0 && (
        <div className="relative mt-2 max-w-full overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Saved capacity snapshots for {squad}</caption>
            <thead className="text-xs uppercase text-slate-500"><tr><th scope="col" className="px-2 py-1">Period</th><th scope="col" className="px-2 py-1">Saved</th><th scope="col" className="px-2 py-1 text-right">Members</th><th scope="col" className="px-2 py-1 text-right">Available h</th><th scope="col" className="px-2 py-1 text-right">Delivery h</th><th scope="col" className="px-2 py-1 text-right">Planned h</th><th scope="col" className="px-2 py-1">Completeness</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {snaps.data.snapshots.map((s) => (
                <tr key={s.id}>
                  <td className="px-2 py-1">{fmtDate(s.periodStart)} to {fmtDate(s.periodEnd)}</td>
                  <td className="px-2 py-1">{fmtDateTime(s.savedAt)}</td>
                  {s.totals ? (
                    <>
                      <td className="px-2 py-1 text-right tabular-nums">{s.totals.members}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{num(s.totals.availableHours)}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{num(s.totals.deliveryHours)}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{num(s.totals.plannedHours)}</td>
                      <td className="px-2 py-1 text-xs">{s.totals.complete ? "Complete" : "Incomplete"}</td>
                    </>
                  ) : <td className="px-2 py-1 text-xs text-slate-500" colSpan={5}>Too few members to show figures.</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function History() {
  const [open, setOpen] = useState(false);
  const [nonce, setNonce] = useState(0);
  const audit = useRemote<{ entries: AuditEntry[] }>(open ? "/api/performance/capacity/audit" : null, nonce);
  return (
    <section aria-label="Change history" className={`${card} p-4`}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">Change history</h2>
        <button type="button" className={btn} aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "Hide" : "Show"}</button>
      </div>
      {open && audit.status === "loading" && <p className="mt-2 text-sm text-slate-500" role="status">Loading…</p>}
      {open && audit.status === "error" && <div className="mt-2"><ErrorBox message={audit.message} onRetry={() => setNonce((n) => n + 1)} /></div>}
      {open && audit.status === "ok" && (audit.data.entries.length === 0 ? <p className="mt-2 text-sm text-slate-500">No changes recorded yet.</p> : (
        <div className="mt-2 max-h-96 max-w-full overflow-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Planning changes, newest first</caption>
            <thead className="text-xs uppercase text-slate-500"><tr><th scope="col" className="px-2 py-1">When</th><th scope="col" className="px-2 py-1">Who</th><th scope="col" className="px-2 py-1">Action</th><th scope="col" className="px-2 py-1">Summary</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {audit.data.entries.map((e) => (
                <tr key={e.id}><td className="whitespace-nowrap px-2 py-1">{fmtDateTime(e.at)}</td><td className="px-2 py-1">{e.by ?? "-"}</td><td className="px-2 py-1">{humanAction(e.action)}</td><td className="px-2 py-1 text-slate-600">{auditSummary(e.after, e.before)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </section>
  );
}

function Freshness({ view }: { view: CapacityData }) {
  const f = view.freshness;
  return (
    <p className="text-xs text-slate-500">
      Calculated {fmtDateTime(view.generatedAt)}. Inputs last changed: memberships {fmtDateTime(f.membershipsUpdatedAt)} · schedules {fmtDateTime(f.schedulesUpdatedAt)} · adjustments {fmtDateTime(f.adjustmentsUpdatedAt)} · leave recorded {fmtDateTime(f.leaveRecordedAt)}.
    </p>
  );
}

function HeatmapSection({ squad, start, end, nonce }: { squad: string; start: string; end: string; nonce: number }) {
  const r = heatmapRange(start, end);
  const res = useRemote<{ heatmap: CapacityHeatmap }>(`/api/performance/capacity/weekly?${new URLSearchParams({ squad, start: r.start, weeks: String(r.weeks) })}`, nonce);
  return (
    <section aria-label="Weekly capacity heatmap" className={`${card} space-y-2 p-3`}>
      <h2 className="text-sm font-semibold text-slate-900">Weekly capacity heatmap</h2>
      {res.status === "loading" && <p role="status" className="text-sm text-slate-500">Loading heatmap…</p>}
      {res.status === "error" && <p role="alert" className="text-sm text-red-700">{res.message}</p>}
      {res.status === "ok" && <CapacityHeatmapTable heatmap={res.data.heatmap} />}
    </section>
  );
}

function AllHeatmapSection({ start, end, nonce }: { start: string; end: string; nonce: number }) {
  const r = heatmapRange(start, end);
  const res = useRemote<{ heatmap: AllSquadsHeatmap }>(`/api/performance/capacity/weekly?${new URLSearchParams({ squad: ALL_SQUADS, start: r.start, weeks: String(r.weeks) })}`, nonce);
  return (
    <section aria-label="Weekly capacity heatmap by squad" className={`${card} space-y-2 p-3`}>
      <h2 className="text-sm font-semibold text-slate-900">Weekly capacity heatmap</h2>
      {res.status === "loading" && <p role="status" className="text-sm text-slate-500">Loading heatmap…</p>}
      {res.status === "error" && <p role="alert" className="text-sm text-red-700">{res.message}</p>}
      {res.status === "ok" && <AllSquadsHeatmapTable heatmap={res.data.heatmap} />}
    </section>
  );
}

function CapacityInner() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [nonce, setNonce] = useState(0);
  const [panelFor, setPanelFor] = useState<{ jiraUserId: number; name: string } | null>(null);
  const [snapMsg, setSnapMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [snapPending, setSnapPending] = useState(false);
  const [snapNonce, setSnapNonce] = useState(0);
  const opener = useRef<HTMLElement | null>(null);

  const fallback = useMemo(() => defaultPeriod(), []);
  const qStart = params.get("start") ?? "";
  const qEnd = params.get("end") ?? "";
  const validRange = isYmd(qStart) && isYmd(qEnd) && qEnd >= qStart;
  const start = validRange ? qStart : fallback.start;
  const end = validRange ? qEnd : fallback.end;

  const meta = useRemote<Meta>("/api/performance/capacity", nonce);
  const squads = meta.status === "ok" ? meta.data.squads : [];
  const qSquad = params.get("squad") ?? "";
  const isAll = qSquad === ALL_SQUADS && squads.length > 0;
  const squad = isAll ? ALL_SQUADS : squads.includes(qSquad) ? qSquad : (squads[0] ?? "");

  const setQuery = useCallback((next: Record<string, string>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    router.replace(`${pathname}?${p.toString()}`, { scroll: false });
  }, [params, pathname, router]);

  const viewUrl = squad && !isAll ? `/api/performance/capacity?${new URLSearchParams({ squad, start, end, days: "1" })}` : null;
  const view = useRemote<ViewResponse>(viewUrl, nonce);
  const allUrl = isAll ? `/api/performance/capacity?${new URLSearchParams({ squad: ALL_SQUADS, start, end })}` : null;
  const allView = useRemote<AllResponse>(allUrl, nonce);
  const periods = useRemote<{ sprints: Period[] }>(squad ? `/api/performance/capacity/periods?squad=${encodeURIComponent(squad)}` : null);
  const sprints = periods.status === "ok" ? periods.data.sprints : [];
  const activeSprint = sprints.find((s) => s.start === start && s.end === end)?.id ?? "";

  const caps = view.status === "ok" ? view.data.capabilities : allView.status === "ok" ? allView.data.capabilities : meta.status === "ok" ? meta.data.capabilities : null;
  const refetch = useCallback(() => setNonce((n) => n + 1), []);

  const closePanel = useCallback(() => {
    setPanelFor(null);
    const el = opener.current;
    setTimeout(() => el?.focus(), 0);
  }, []);

  async function saveSnapshot() {
    setSnapPending(true);
    setSnapMsg(null);
    const r = await api<{ id: number; created: boolean }>("/api/performance/capacity/snapshots", { method: "POST", body: { squad, start, end } });
    setSnapPending(false);
    if (!r.ok) { setSnapMsg({ ok: false, text: r.message }); return; }
    setSnapMsg({ ok: true, text: r.data.created ? "Snapshot saved." : "An identical snapshot was already saved." });
    setSnapNonce((n) => n + 1);
  }

  const v = view.status === "ok" ? view.data.view : null;
  const dateInput = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500";

  return (
    <div className="mx-auto w-full min-w-0 max-w-6xl space-y-4 p-4">
      <header className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h1 className="text-xl font-semibold text-slate-900">Capacity</h1>
            <p className="max-w-3xl text-sm text-slate-500">Available working days = scheduled working days - holidays - approved leave. Unknown means no schedule is recorded; it is never counted as zero.</p>
          </div>
          <DataFreshnessChip />
        </div>
        {v && <Freshness view={v} />}
      </header>

      {meta.status === "loading" && <Skeleton />}
      {meta.status === "error" && <ErrorBox message={meta.message} onRetry={refetch} />}
      {meta.status === "ok" && squads.length === 0 && (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-600">
          <p className="font-medium text-slate-800">No squads are available to you.</p>
          <p className="mt-1">Squads come from the roster. Ask an administrator to assign engineers to a squad.</p>
        </div>
      )}

      {meta.status === "ok" && squads.length > 0 && (
        <>
          <div className="flex flex-wrap items-end gap-3" role="group" aria-label="Capacity filters">
            <div className="space-y-1">
              <label htmlFor="cap-squad" className="block text-xs font-medium text-slate-600">Squad</label>
              <select id="cap-squad" className={select} value={squad} onChange={(e) => setQuery({ squad: e.target.value, start, end })}>{squadOptions(squads).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
            </div>
            <div className="space-y-1">
              <label htmlFor="cap-period" className="block text-xs font-medium text-slate-600">Planning period</label>
              <select id="cap-period" className={select} value={String(activeSprint)} onChange={(e) => { const s = sprints.find((x) => String(x.id) === e.target.value); if (s) setQuery({ squad, start: s.start, end: s.end }); }} disabled={sprints.length === 0}>
                <option value="">Custom range</option>
                {sprints.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.state}</option>)}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="cap-start" className="block text-xs font-medium text-slate-600">From</label>
              <input id="cap-start" type="date" className={dateInput} value={start} max={end} onChange={(e) => { if (isYmd(e.target.value)) setQuery({ squad, start: e.target.value, end: e.target.value > end ? e.target.value : end }); }} />
            </div>
            <div className="space-y-1">
              <label htmlFor="cap-end" className="block text-xs font-medium text-slate-600">To</label>
              <input id="cap-end" type="date" className={dateInput} value={end} min={start} onChange={(e) => { if (isYmd(e.target.value)) setQuery({ squad, start, end: e.target.value }); }} />
            </div>
            {!isAll && caps?.snapshot && <button type="button" className={btn} onClick={saveSnapshot} disabled={snapPending || !v || v.suppressed}>{snapPending ? "Saving…" : "Save snapshot"}</button>}
          </div>
          <div aria-live="polite" className="min-h-0 text-sm">
            {snapMsg && (snapMsg.ok ? <p className="text-emerald-700">{snapMsg.text}</p> : <p role="alert" className="text-red-700">{snapMsg.text}</p>)}
            {periods.status === "error" && <p className="text-xs text-slate-500">Sprint periods could not be loaded ({periods.message}). A custom range still works.</p>}
          </div>

          {isAll && allView.status === "loading" && <Skeleton />}
          {isAll && allView.status === "error" && <ErrorBox message={allView.message} onRetry={refetch} />}
          {isAll && allView.status === "ok" && (
            <>
              <p className="text-sm text-slate-600">All squads · {fmtDate(allView.data.all.period.start)} to {fmtDate(allView.data.all.period.end)}</p>
              {allView.data.all.restricted && <ul role="status" className="list-disc space-y-1 rounded-lg border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-sm text-slate-700"><li><b>Restricted view.</b> These figures cover only the people in your performance visibility. Everyone else is left out.</li></ul>}
              {allView.data.all.totals.members === 0 && allView.data.all.hiddenSquads === 0
                ? <p role="status" className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-700">No members in this period across the squads you can see.</p>
                : <AllSquadsSummary view={allView.data.all} />}
              <AllSquadsTable view={allView.data.all} onOpenSquad={(s) => setQuery({ squad: s, start, end })} />
              <AllHeatmapSection start={allView.data.all.period.start} end={allView.data.all.period.end} nonce={nonce} />
              <p role="note" className="text-sm text-slate-600">Choose a squad to edit planning records or save a snapshot. Both are per squad.</p>
            </>
          )}
          {!isAll && view.status === "loading" && <Skeleton />}
          {view.status === "error" && <ErrorBox message={view.message} onRetry={refetch} />}
          {!isAll && v && view.status === "ok" && (
            <>
              <p className="text-sm text-slate-600">{v.squad} · {fmtDate(v.period.start)} to {fmtDate(v.period.end)}</p>
              <Warnings view={v} restricted={view.data.restricted} />
              {v.suppressed || !v.totals ? (
                <p role="status" className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-700">This squad has too few members to show figures without individual access.</p>
              ) : v.totals.members === 0 ? (
                <p role="status" className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-700">No members in this period. Add memberships, or confirm the roster has this squad.</p>
              ) : (
                <Summary totals={v.totals} />
              )}
              {v.people && v.people.length > 0 && (() => {
                const people = [...v.people].sort((a, b) => a.name.localeCompare(b.name));
                return (
                  <>
                    <Calendar people={people} start={v.period.start} end={v.period.end} />
                    <AllocationTable people={people} canEdit={view.data.capabilities.edit} onEdit={(p, el) => { opener.current = el; setPanelFor({ jiraUserId: p.jiraUserId, name: p.name }); }} />
                  </>
                );
              })()}
              <HeatmapSection squad={v.squad} start={v.period.start} end={v.period.end} nonce={nonce} />
              <Snapshots squad={v.squad} nonce={snapNonce} />
              {view.data.capabilities.individual && <History />}
            </>
          )}
        </>
      )}

      {!isAll && panelFor && caps?.edit && <EditPanel person={panelFor} caps={caps} squads={squads} currentSquad={squad} onClose={closePanel} onChanged={refetch} />}
    </div>
  );
}

export default function CapacityView() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-6xl p-4"><Skeleton /></div>}>
      <CapacityInner />
    </Suspense>
  );
}
