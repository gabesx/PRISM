"use client";

import Link from "next/link";

export type AttentionReason = "red_kpi" | "over_utilized" | "high_carry_over";

export type Attention = {
  counts: Record<AttentionReason, number>;
  total: number;
  high_carry_over_min_rate: number;
  people: {
    user_id: number;
    name: string;
    squad: string | null;
    completion_rate: number;
    carry_over_rate: number;
    reasons: AttentionReason[];
  }[];
};

const REASON_BADGE: Record<AttentionReason, { label: string; className: string }> = {
  red_kpi: { label: "Behind", className: "bg-red-50 text-red-700 border-red-200" },
  over_utilized: { label: "Over utilised", className: "bg-orange-50 text-orange-700 border-orange-200" },
  high_carry_over: { label: "Carry-over", className: "bg-violet-50 text-violet-700 border-violet-200" },
};

function pct(v: number): string {
  return `${Math.round(v * 1000) / 10}%`;
}

// The first thing a manager sees: the people the 20-column table would make
// them hunt for. Counts are over the whole period; names are the top slice.
export default function AttentionStrip({
  attention,
  onFilterRed,
}: {
  attention: Attention;
  onFilterRed?: () => void;
}) {
  const { counts, total, people } = attention;
  const remainder = total - people.length;

  return (
    <div className="flex flex-col justify-between gap-4 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5 xl:col-span-12 xl:group-has-[[data-alerts-banner]]/row:col-span-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600">Needs attention</h2>
          <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
            {total === 0
              ? "Nobody is behind, over utilised, or carrying over this period."
              : `${total} ${total === 1 ? "person" : "people"} to talk to today`}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {onFilterRed && counts.red_kpi > 0 ? (
            <button
              type="button"
              onClick={onFilterRed}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50/80 px-2.5 py-1 font-medium text-red-700 transition-colors hover:bg-red-100/80"
            >
              <strong className="tabular-nums">{counts.red_kpi}</strong>
              <span>Behind</span>
            </button>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50/80 px-2.5 py-1 font-medium text-red-700">
              <strong className="tabular-nums">{counts.red_kpi}</strong>
              <span>Behind</span>
            </span>
          )}
          <span className="inline-flex items-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50/80 px-2.5 py-1 font-medium text-orange-700">
            <strong className="tabular-nums">{counts.over_utilized}</strong>
            <span>Over utilised</span>
          </span>
          <span
            className="inline-flex items-center gap-1.5 rounded-lg border border-violet-200 bg-violet-50/60 px-2.5 py-1 font-medium text-violet-700"
            title={`Carry-over at or above ${pct(attention.high_carry_over_min_rate)} of a person's issues (Settings → Thresholds).`}
          >
            <strong className="tabular-nums">{counts.high_carry_over}</strong>
            <span>High carry-over</span>
          </span>
        </div>
      </div>

      {people.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {people.map((p) => {
            const tone = p.reasons.includes("red_kpi")
              ? { avatar: "bg-red-100 text-red-700", hover: "hover:border-red-300 hover:bg-red-50/30", name: "group-hover:text-red-700", stat: "text-red-600" }
              : { avatar: "bg-orange-100 text-orange-700", hover: "hover:border-orange-300 hover:bg-orange-50/30", name: "group-hover:text-orange-700", stat: "text-slate-700" };
            return (
              <Link
                key={p.user_id}
                href={`/users/${p.user_id}/performance`}
                className={`group flex flex-col justify-between gap-2 rounded-xl border border-slate-200/90 bg-slate-50/40 p-3 transition-all ${tone.hover}`}
                title={`${pct(p.completion_rate)} completion · ${pct(p.carry_over_rate)} carry-over${p.squad ? ` · ${p.squad}` : ""}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${tone.avatar}`}>
                      {p.name
                        .split(/\s+/)
                        .slice(0, 2)
                        .map((w) => w[0]?.toUpperCase() ?? "")
                        .join("")}
                    </span>
                    <span className={`truncate text-sm font-semibold text-slate-900 ${tone.name}`}>{p.name}</span>
                  </div>
                  <span className="flex shrink-0 items-center gap-1">
                    {p.reasons.map((reason) => (
                      <span
                        key={reason}
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${REASON_BADGE[reason].className}`}
                      >
                        {REASON_BADGE[reason].label}
                      </span>
                    ))}
                  </span>
                </div>
                <div className="flex items-center justify-between border-t border-slate-200/60 pt-1 text-[11px] text-slate-500">
                  <span className="truncate">{p.squad ?? "—"}</span>
                  <span className={`font-mono font-semibold tabular-nums ${tone.stat}`}>
                    {pct(p.completion_rate)} · {pct(p.carry_over_rate)} CO
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
      {remainder > 0 && <p className="text-xs text-slate-500">and {remainder} more</p>}
    </div>
  );
}
