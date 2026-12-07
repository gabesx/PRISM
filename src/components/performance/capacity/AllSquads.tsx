import type { ReactNode } from "react";
import type { AllSquadRow, AllSquadsTotals, AllSquadsView } from "@/lib/capacity/allSquads";
import { num } from "@/components/performance/capacity/shared";

// "All squads" summary and per-squad table. Presentational and hook-free, so it renders on the server for tests.
// Hours are squad-share weighted (a person split across squads counts once overall); planned hours and allocation are per-squad concepts and are not aggregated.

const card = "min-w-0 max-w-full rounded-xl border border-slate-200 bg-white shadow-sm";
const btn = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500";

function Stat({ title, value, help }: { title: string; value: ReactNode; help?: ReactNode }) {
  return (
    <div className={`${card} p-4`}>
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{title}</div>
      <div className="mt-2 text-2xl font-semibold tabular-nums text-slate-900">{value}</div>
      {help && <p className="mt-1 text-xs text-slate-500">{help}</p>}
    </div>
  );
}

export const STATUS_TEXT: Record<AllSquadRow["status"], string> = { complete: "Complete", incomplete: "Incomplete", empty: "No members", hidden: "Hidden (small group)" };

export function incompleteReason(view: Pick<AllSquadsView, "squads" | "hiddenSquads" | "truncated" | "squadCount">, totals: AllSquadsTotals): string | null {
  if (totals.complete) return null;
  const bits: string[] = [];
  const inc = view.squads.filter((s) => s.status === "incomplete").length;
  if (inc > 0) bits.push(`${inc} squad${inc === 1 ? "" : "s"} ${inc === 1 ? "has" : "have"} members with no schedule recorded for part or all of this period`);
  if (view.hiddenSquads > 0) bits.push(`${view.hiddenSquads} squad${view.hiddenSquads === 1 ? " is" : "s are"} too small to show without individual access and ${view.hiddenSquads === 1 ? "is" : "are"} left out`);
  if (view.truncated) bits.push(`only the first squads (alphabetically) of ${view.squadCount} are included`);
  return bits.length > 0 ? `${bits.join("; ")}. These hours are a lower bound, not the total capacity.` : null;
}

export function AllSquadsSummary({ view }: { view: AllSquadsView }) {
  const t = view.totals;
  const reason = incompleteReason(view, t);
  return (
    <section aria-label="All squads summary" className="space-y-3">
      {t.zeroCapacity && <p role="status" className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-800"><b>Zero capacity.</b> Every member has a schedule but none has an available working day in this period. This is a known zero, not missing data.</p>}
      {reason && <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><span className="mr-2 inline-block rounded-full border border-amber-400 bg-amber-100 px-2 py-0.5 text-xs font-semibold">Incomplete</span>{reason}</p>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Stat title="Members" value={t.members} help={`${t.knownMembers} known · ${t.partialMembers} partial · ${t.unknownMembers} unknown. Each person counted once.`} />
        <Stat title="Available hours" value={num(t.availableHours)} help={`${num(t.availableDays)} available days`} />
        <Stat title="Non-delivery hours" value={num(t.nonDeliveryHours)} />
        <Stat title="Delivery hours" value={num(t.deliveryHours)} help="Sum of the squads' delivery hours, weighted by each person's share of time." />
      </div>
    </section>
  );
}

export function AllSquadsTable({ view, onOpenSquad }: { view: AllSquadsView; onOpenSquad?: (squad: string) => void }) {
  const th = "px-2 py-2 text-right";
  return (
    <section aria-label="Capacity by squad" className={card}>
      <div className="border-b border-slate-100 px-4 py-3">
        <h2 className="text-sm font-semibold text-slate-900">Capacity by squad</h2>
        <p className="text-xs text-slate-500">Listed alphabetically; not a ranking. A person split across squads appears in each squad with that squad&apos;s share.</p>
      </div>
      <div className="relative max-w-full overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">Capacity per squad for the selected period</caption>
          <thead className="text-xs uppercase text-slate-500">
            <tr>
              <th scope="col" className="px-4 py-2">Squad</th><th scope="col" className={th}>Members</th><th scope="col" className={th}>Available days</th><th scope="col" className={th}>Delivery hours</th>
              <th scope="col" className="px-2 py-2">Status</th><th scope="col" className="px-2 py-2"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {view.squads.map((s) => {
              const none = s.status === "hidden";
              return (
                <tr key={s.squad} data-status={s.status}>
                  <th scope="row" className="whitespace-nowrap px-4 py-1.5 font-medium text-slate-900">{s.squad}</th>
                  <td className="px-2 py-1.5 text-right tabular-nums">{none ? "-" : s.members}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{none ? "-" : num(s.availableDays)}</td>
                  <td className="px-2 py-1.5 text-right tabular-nums">{none ? "-" : `${s.status === "incomplete" ? "≥ " : ""}${num(s.deliveryHours)}`}</td>
                  <td className="px-2 py-1.5"><span className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 text-xs text-slate-700">{STATUS_TEXT[s.status]}</span></td>
                  <td className="px-2 py-1.5"><button type="button" className={btn} aria-label={`Open squad ${s.squad}`} onClick={onOpenSquad ? () => onOpenSquad(s.squad) : undefined}>Open squad</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
