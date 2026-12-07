import type { CSSProperties } from "react";
import { addDays, isoWeekday, isYmd } from "@/lib/capacity/calc";
import type { AllSquadsHeatmap, CapacityHeatmap } from "@/lib/capacity/load";
import { cellLabel, classifyCell, fmtDate, intensityBucket, num, type CellKind, type HeatCell } from "@/components/performance/capacity/shared";

// The capacity heatmap: people (or the squad) by week. Presentational and hook-free, so it renders on the server for tests.
// Colour is never the only signal: every cell carries its number or the word Unknown, and a pattern distinguishes Unknown from 0.

export const HEATMAP_DEFAULT_WEEKS = 8;
export const HEATMAP_MAX_WEEKS = 26;

/** Monday on or before `start`, and how many whole weeks cover start..end (at least 1, at most 26). */
export function heatmapRange(start: string, end: string): { start: string; weeks: number } {
  if (!isYmd(start)) return { start, weeks: HEATMAP_DEFAULT_WEEKS };
  const monday = addDays(start, -(isoWeekday(start) - 1));
  if (!isYmd(end) || end < start) return { start: monday, weeks: HEATMAP_DEFAULT_WEEKS };
  const days = Math.round((Date.parse(`${end}T00:00:00.000Z`) - Date.parse(`${monday}T00:00:00.000Z`)) / 86_400_000) + 1;
  return { start: monday, weeks: Math.max(1, Math.min(HEATMAP_MAX_WEEKS, Math.ceil(days / 7))) };
}

const BUCKET_CLASS = ["", "bg-emerald-100 text-emerald-900", "bg-emerald-300 text-emerald-950", "bg-emerald-500 text-white", "bg-emerald-700 text-white"] as const;
const UNKNOWN_STYLE: CSSProperties = { backgroundImage: "repeating-linear-gradient(45deg, #e2e8f0 0, #e2e8f0 4px, #f8fafc 4px, #f8fafc 8px)" };

export function cellClass(kind: CellKind, bucket: number): string {
  if (kind === "unknown") return "border border-dashed border-slate-500 text-slate-800";
  if (kind === "not_member") return "text-slate-400";
  if (kind === "zero") return "border-2 border-red-700 bg-red-50 text-red-900";
  if (kind === "partial") return `border-2 border-dotted border-amber-700 ${BUCKET_CLASS[bucket] || "bg-amber-50 text-amber-900"}`;
  return BUCKET_CLASS[bucket];
}

function Cell({ name, week, c, max }: { name: string; week: string; c: HeatCell; max: number }) {
  const kind = classifyCell(c);
  const label = cellLabel(name, week, c);
  const bucket = kind === "value" || kind === "partial" ? intensityBucket(c.availableDays, max) : 0;
  const markers = [c.holidayDays > 0 ? `H${c.holidayDays}` : null, c.leaveDays > 0 ? `L${c.leaveDays}` : null].filter(Boolean);
  return (
    <td title={label} data-kind={kind} data-bucket={bucket} style={kind === "unknown" ? UNKNOWN_STYLE : undefined} className={`h-12 min-w-[4.5rem] px-1.5 py-1 text-center align-middle text-xs ${cellClass(kind, bucket)}`}>
      <span className="sr-only">{label}</span>
      <span aria-hidden="true" className="block leading-tight">
        {kind === "unknown" ? <span className="font-semibold">Unknown</span> : kind === "not_member" ? <span>–</span> : (
          <>
            <span className="font-semibold">{kind === "partial" ? "≥ " : ""}{num(c.availableDays)} d</span>
            <span className="block">{num(c.deliveryHours)} h{kind === "partial" ? "+" : ""}</span>
          </>
        )}
        {markers.length > 0 && <span className="block text-[10px] font-medium">{markers.join(" ")}</span>}
      </span>
    </td>
  );
}

type SquadWeek = CapacityHeatmap["squadWeeks"][number];

/** One squad-total cell (shared by the single-squad table and the All-squads table). */
function SquadWeekCell({ s, weekStart, squadMax }: { s: SquadWeek; weekStart: string; squadMax: number }) {
  const week = fmtDate(weekStart);
  if (!s) return <td data-kind="suppressed" title={`Week of ${week}: too few members to show without individual access`} className="px-1.5 py-1 text-center text-xs text-slate-600"><span className="sr-only">Week of {week}: suppressed, too few members to show without individual access</span><span aria-hidden="true">Hidden (small group)</span></td>;
  if (s.members === 0) return <td data-kind="not_member" title={`Week of ${week}: no members`} className="px-1.5 py-1 text-center text-xs text-slate-400"><span className="sr-only">Week of {week}: no members</span><span aria-hidden="true">–</span></td>;
  const b = intensityBucket(s.deliveryHours, squadMax);
  const label = `Week of ${week}: ${s.members} member${s.members === 1 ? "" : "s"}, ${num(s.availableDays)} available days, ${num(s.deliveryHours)} delivery hours${s.complete ? "" : "; incomplete, some members have no schedule so this is a lower bound"}`;
  return (
    <td data-kind={s.complete ? "value" : "partial"} data-bucket={b} title={label} className={`px-1.5 py-1 text-center text-xs ${cellClass(s.complete ? "value" : "partial", b)}`}>
      <span className="sr-only">{label}</span>
      <span aria-hidden="true" className="block leading-tight"><span className="font-semibold">{s.complete ? "" : "≥ "}{num(s.availableDays)} d</span><span className="block">{num(s.deliveryHours)} h{s.complete ? "" : "+"}</span></span>
    </td>
  );
}

export function HeatmapLegend() {
  const item = "inline-flex items-center gap-1.5";
  const swatch = "inline-block h-4 w-6 rounded-sm align-middle";
  return (
    <ul aria-label="Heatmap legend" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700">
      <li className={item}><span aria-hidden="true" className="inline-flex overflow-hidden rounded-sm">{[1, 2, 3, 4].map((b) => <span key={b} className={`inline-block h-4 w-4 ${BUCKET_CLASS[b]}`} />)}</span>Available days: fewer to more (the number is always shown)</li>
      <li className={item}><span aria-hidden="true" style={UNKNOWN_STYLE} className={`${swatch} border border-dashed border-slate-500`} />Unknown: no schedule recorded (not zero)</li>
      <li className={item}><span aria-hidden="true" className={`${swatch} border-2 border-red-700 bg-red-50`} />0 d: scheduled, but nothing available</li>
      <li className={item}><span aria-hidden="true" className={`${swatch} border-2 border-dotted border-amber-700 bg-emerald-100`} />≥ d: partial, days without a schedule are not counted</li>
      <li className={item}><span aria-hidden="true" className="font-medium">H / L</span>Holiday days / leave days that week</li>
      <li className={item}><span aria-hidden="true">–</span>Not a member that week</li>
    </ul>
  );
}

export function CapacityHeatmapTable({ heatmap }: { heatmap: CapacityHeatmap }) {
  const { weeks, people, squadWeeks } = heatmap;
  const max = Math.max(0, ...(people ?? []).flatMap((p) => p.cells.map((c) => (c.status === "unknown" || c.status === "not_member" ? 0 : c.availableDays))));
  const wk = (i: number) => `Week of ${fmtDate(weeks[i].weekStart)}`;
  const squadMax = Math.max(0, ...squadWeeks.map((s) => s?.deliveryHours ?? 0));
  return (
    <section aria-label="Capacity heatmap" className="min-w-0 max-w-full space-y-2">
      <HeatmapLegend />
      <div className="relative overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-max min-w-full border-separate border-spacing-0.5 text-sm">
          <caption className="px-2 py-2 text-left text-sm font-semibold text-slate-900">
            Capacity by week, {heatmap.squad}
            <span className="block text-xs font-normal text-slate-500">{people ? "People are listed alphabetically, not ranked." : "Squad totals only: individual figures need individual access."}{heatmap.restricted ? " Covers only the people your access allows." : ""}</span>
          </caption>
          <thead>
            <tr>
              <th scope="col" className="px-2 py-1 text-left text-xs font-medium uppercase text-slate-500">{people ? "Person" : "Squad"}</th>
              {weeks.map((w, i) => <th key={w.weekStart} scope="col" className="px-1.5 py-1 text-center text-xs font-medium text-slate-600"><span className="sr-only">{wk(i)}</span><span aria-hidden="true">{fmtDate(w.weekStart).slice(0, 6)}</span></th>)}
            </tr>
          </thead>
          <tbody>
            {people?.map((p) => (
              <tr key={p.jiraUserId}>
                <th scope="row" className="whitespace-nowrap px-2 py-1 text-left text-sm font-medium text-slate-800">{p.name}</th>
                {p.cells.map((c, i) => <Cell key={weeks[i].weekStart} name={p.name} week={fmtDate(weeks[i].weekStart)} c={c} max={max} />)}
              </tr>
            ))}
            <tr>
              <th scope="row" className="whitespace-nowrap px-2 py-1 text-left text-sm font-semibold text-slate-900">{people ? "Squad total" : heatmap.squad}</th>
              {squadWeeks.map((s, i) => <SquadWeekCell key={weeks[i].weekStart} s={s} weekStart={weeks[i].weekStart} squadMax={squadMax} />)}
            </tr>
          </tbody>
        </table>
      </div>
      {people && people.length === 0 && <p role="status" className="text-sm text-slate-600">No members in this range.</p>}
    </section>
  );
}

/** Squad-by-week heatmap for "All squads": one row per squad (alphabetical, never ranked), squad totals only. */
export function AllSquadsHeatmapTable({ heatmap }: { heatmap: AllSquadsHeatmap }) {
  const { weeks, rows } = heatmap;
  const squadMax = Math.max(0, ...rows.flatMap((r) => r.squadWeeks.map((s) => s?.deliveryHours ?? 0)));
  return (
    <section aria-label="All squads capacity heatmap" className="min-w-0 max-w-full space-y-2">
      <HeatmapLegend />
      <div className="relative overflow-x-auto rounded-xl border border-slate-200 bg-white">
        <table className="w-max min-w-full border-separate border-spacing-0.5 text-sm">
          <caption className="px-2 py-2 text-left text-sm font-semibold text-slate-900">
            Capacity by week, all squads
            <span className="block text-xs font-normal text-slate-500">Squad totals only, listed alphabetically, not ranked.{heatmap.restricted ? " Covers only the people your access allows." : ""}{heatmap.truncated ? " Only the first squads (alphabetically) are shown." : ""}</span>
          </caption>
          <thead>
            <tr>
              <th scope="col" className="px-2 py-1 text-left text-xs font-medium uppercase text-slate-500">Squad</th>
              {weeks.map((w) => <th key={w.weekStart} scope="col" className="px-1.5 py-1 text-center text-xs font-medium text-slate-600"><span className="sr-only">Week of {fmtDate(w.weekStart)}</span><span aria-hidden="true">{fmtDate(w.weekStart).slice(0, 6)}</span></th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.squad}>
                <th scope="row" className="whitespace-nowrap px-2 py-1 text-left text-sm font-semibold text-slate-900">{r.squad}</th>
                {r.squadWeeks.map((s, i) => <SquadWeekCell key={weeks[i].weekStart} s={s} weekStart={weeks[i].weekStart} squadMax={squadMax} />)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
