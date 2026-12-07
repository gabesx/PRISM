"use client";

import { useMemo, useState } from "react";

export type DaySeries = Record<string, number>;
export type ActivitySeries = { github: DaySeries; jira: DaySeries; confluence: DaySeries };
type Source = "all" | "github" | "jira" | "confluence";
type Gran = "day" | "week" | "month";
type Breakdown = { github: number; jira: number; confluence: number };

const SOURCES: { key: Source; label: string }[] = [
  { key: "all", label: "all" },
  { key: "github", label: "github" },
  { key: "jira", label: "jira" },
  { key: "confluence", label: "confluence" },
];
const GRANS: { key: Gran; label: string }[] = [
  { key: "day", label: "Day" },
  { key: "week", label: "Week" },
  { key: "month", label: "Month" },
];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const LEVELS = ["bg-slate-100", "bg-emerald-200", "bg-emerald-300", "bg-emerald-400", "bg-emerald-500"];

const isoDate = (d: Date) => d.toISOString().slice(0, 10);

// Monday of the week containing `iso` (buckets weeks Mon–Sun).
function mondayOf(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return isoDate(d);
}

function bucketKeyOf(iso: string, gran: Gran): string {
  if (gran === "month") return iso.slice(0, 7);
  if (gran === "week") return mondayOf(iso);
  return iso;
}

function levelFromValue(value: number, max: number): number {
  if (value <= 0 || max <= 0) return 0;
  const r = value / max;
  if (r > 0.75) return 4;
  if (r > 0.5) return 3;
  if (r > 0.25) return 2;
  return 1;
}

function labelFor(key: string, gran: Gran): string {
  if (gran === "month") {
    const [y, m] = key.split("-");
    return `${MONTHS[Number(m) - 1]} ${y}`;
  }
  const d = new Date(`${key}T00:00:00Z`);
  const base = `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  return gran === "week" ? `Week of ${base}` : base;
}

export default function PersonActivityHeatmap({
  series,
  startDate,
  endDate,
  warning,
}: {
  series: ActivitySeries;
  startDate: string;
  endDate: string;
  warning?: string | null;
}) {
  const [source, setSource] = useState<Source>("all");
  // Day by default now that the range is user-driven (often a week); Week/Month
  // stay available for longer ranges.
  const [gran, setGran] = useState<Gran>("day");
  const [hover, setHover] = useState<{ key: string; x: number; y: number } | null>(null);

  // Per-bucket per-source counts for the chosen granularity.
  const byBucket = useMemo(() => {
    const map = new Map<string, Breakdown>();
    const ensure = (k: string) => {
      let r = map.get(k);
      if (!r) {
        r = { github: 0, jira: 0, confluence: 0 };
        map.set(k, r);
      }
      return r;
    };
    (["github", "jira", "confluence"] as const).forEach((src) => {
      for (const [d, n] of Object.entries(series[src] ?? {})) {
        if (d < startDate || d > endDate) continue;
        ensure(bucketKeyOf(d, gran))[src] += n;
      }
    });
    return map;
  }, [series, startDate, endDate, gran]);

  const valueOf = (key: string): number => {
    const b = byBucket.get(key);
    if (!b) return 0;
    return source === "all" ? b.github + b.jira + b.confluence : b[source];
  };

  // The full ordered list of buckets across the window (incl. empty ones).
  const keys = useMemo(() => {
    const out: string[] = [];
    const end = new Date(`${endDate}T00:00:00Z`);
    if (gran === "month") {
      const cur = new Date(`${startDate.slice(0, 7)}-01T00:00:00Z`);
      while (cur <= end) {
        out.push(isoDate(cur).slice(0, 7));
        cur.setUTCMonth(cur.getUTCMonth() + 1);
      }
    } else if (gran === "week") {
      const cur = new Date(`${mondayOf(startDate)}T00:00:00Z`);
      while (cur <= end) {
        out.push(isoDate(cur));
        cur.setUTCDate(cur.getUTCDate() + 7);
      }
    } else {
      const cur = new Date(`${startDate}T00:00:00Z`);
      while (cur <= end) {
        out.push(isoDate(cur));
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
    }
    return out;
  }, [startDate, endDate, gran]);

  const max = useMemo(() => Math.max(0, ...keys.map(valueOf)), [keys, byBucket, source]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = useMemo(() => keys.reduce((a, k) => a + valueOf(k), 0), [keys, byBucket, source]); // eslint-disable-line react-hooks/exhaustive-deps
  const unit = gran === "day" ? "day" : gran === "week" ? "week" : "month";

  const onEnter = (key: string) => (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setHover({ key, x: r.left + r.width / 2, y: r.top });
  };

  const hovered = hover ? byBucket.get(hover.key) ?? { github: 0, jira: 0, confluence: 0 } : null;

  return (
    <div onMouseLeave={() => setHover(null)}>
      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <span className="flex items-center gap-2">
          <span className="text-slate-400">Source</span>
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5">
            {SOURCES.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => setSource(s.key)}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  source === s.key ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </span>
        <span className="flex items-center gap-2">
          <span className="text-slate-400">By</span>
          <div className="inline-flex rounded-lg border border-slate-200 p-0.5">
            {GRANS.map((g) => (
              <button
                key={g.key}
                type="button"
                onClick={() => setGran(g.key)}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  gran === g.key ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                {g.label}
              </button>
            ))}
          </div>
        </span>
        <span className="text-slate-500">{total.toLocaleString()} events in range</span>
      </div>

      {gran === "day" ? (
        <DayGrid keys={keys} valueOf={valueOf} max={max} onEnter={onEnter} />
      ) : (
        <BucketRow keys={keys} valueOf={valueOf} max={max} gran={gran} onEnter={onEnter} />
      )}

      <div className="mt-3 flex items-center justify-between text-[11px] text-slate-500">
        <span>Peak {unit}: {max} events</span>
        <span className="flex items-center gap-1.5">
          Less
          {LEVELS.map((c) => (
            <span key={c} className={`h-3 w-3 rounded-[3px] ${c}`} />
          ))}
          More
        </span>
      </div>

      {warning && <p className="mt-2 text-[11px] text-amber-700">{warning}</p>}

      {/* Hover infobar */}
      {hover && hovered && (
        <div
          className="pointer-events-none fixed z-50 -translate-x-1/2 -translate-y-full rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-lg"
          style={{ left: hover.x, top: hover.y - 8 }}
        >
          <div className="font-semibold">{labelFor(hover.key, gran)}</div>
          <div className="mt-0.5 tabular-nums text-slate-200">
            {hovered.github + hovered.jira + hovered.confluence} events
          </div>
          <div className="mt-1 space-y-0.5 tabular-nums text-[11px] text-slate-300">
            <div>GitHub: {hovered.github}</div>
            <div>Jira: {hovered.jira}</div>
            <div>Confluence: {hovered.confluence}</div>
          </div>
        </div>
      )}
    </div>
  );
}

// Classic 7-row calendar grid, one tile per day.
function DayGrid({
  keys,
  valueOf,
  max,
  onEnter,
}: {
  keys: string[];
  valueOf: (k: string) => number;
  max: number;
  onEnter: (k: string) => (e: React.MouseEvent) => void;
}) {
  const first = new Date(`${keys[0]}T00:00:00Z`);
  const last = new Date(`${keys[keys.length - 1]}T00:00:00Z`);
  const alignedStart = new Date(first);
  alignedStart.setUTCDate(alignedStart.getUTCDate() - alignedStart.getUTCDay());
  const alignedEnd = new Date(last);
  alignedEnd.setUTCDate(alignedEnd.getUTCDate() + (6 - alignedEnd.getUTCDay()));

  const inRange = new Set(keys);
  const cells: { date: string; inRange: boolean }[] = [];
  for (let d = new Date(alignedStart); d <= alignedEnd; d.setUTCDate(d.getUTCDate() + 1)) {
    const key = isoDate(d);
    cells.push({ date: key, inRange: inRange.has(key) });
  }
  const weeks: (typeof cells)[] = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));

  const markers: { label: string; weekIdx: number }[] = [];
  let lastMonth = -1;
  weeks.forEach((w, i) => {
    const dt = new Date(`${w[0].date}T00:00:00Z`);
    if (dt.getUTCMonth() !== lastMonth && dt.getUTCDate() <= 7) {
      markers.push({ label: MONTHS[dt.getUTCMonth()], weekIdx: i });
      lastMonth = dt.getUTCMonth();
    }
  });

  return (
    <div className="overflow-x-auto">
      <div className="min-w-[760px]">
        <div className="mb-1 flex h-4 text-[11px] text-slate-500">
          <div className="w-8" />
          <div className="relative flex-1">
            {markers.map((m) => (
              <span key={`${m.label}-${m.weekIdx}`} className="absolute top-0" style={{ left: `${m.weekIdx * 14}px` }}>
                {m.label}
              </span>
            ))}
          </div>
        </div>
        <div className="flex gap-2">
          <div className="w-8 shrink-0 space-y-[6px] pt-0.5 text-[11px] text-slate-500">
            <div className="h-3.5" />
            <div className="h-3.5">Mon</div>
            <div className="h-3.5" />
            <div className="h-3.5">Wed</div>
            <div className="h-3.5" />
            <div className="h-3.5">Fri</div>
            <div className="h-3.5" />
          </div>
          <div className="flex gap-[3px]">
            {weeks.map((week, wi) => (
              <div key={wi} className="grid grid-rows-7 gap-[3px]">
                {week.map((cell) => (
                  <div
                    key={cell.date}
                    onMouseEnter={cell.inRange ? onEnter(cell.date) : undefined}
                    className={`h-3.5 w-3.5 rounded-[3px] ${
                      cell.inRange ? LEVELS[levelFromValue(valueOf(cell.date), max)] : "bg-transparent"
                    }`}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// A single row of tiles — one per week or per month.
function BucketRow({
  keys,
  valueOf,
  max,
  gran,
  onEnter,
}: {
  keys: string[];
  valueOf: (k: string) => number;
  max: number;
  gran: Gran;
  onEnter: (k: string) => (e: React.MouseEvent) => void;
}) {
  // Month markers for the weekly row (first week whose month changes).
  const markers: { label: string; idx: number }[] = [];
  if (gran === "week") {
    let lastMonth = -1;
    keys.forEach((k, i) => {
      const m = new Date(`${k}T00:00:00Z`).getUTCMonth();
      if (m !== lastMonth) {
        markers.push({ label: MONTHS[m], idx: i });
        lastMonth = m;
      }
    });
  }
  const tileW = gran === "week" ? 14 : 0; // week tiles fixed; month tiles flex

  return (
    <div className="overflow-x-auto">
      <div className={gran === "week" ? "min-w-[760px]" : ""}>
        {gran === "week" && (
          <div className="relative mb-1 h-4 text-[11px] text-slate-500">
            {markers.map((m) => (
              <span key={`${m.label}-${m.idx}`} className="absolute top-0" style={{ left: `${m.idx * tileW}px` }}>
                {m.label}
              </span>
            ))}
          </div>
        )}
        <div className={`flex ${gran === "week" ? "gap-[3px]" : "gap-1.5"}`}>
          {keys.map((k) => (
            <div
              key={k}
              onMouseEnter={onEnter(k)}
              className={`rounded-[3px] ${LEVELS[levelFromValue(valueOf(k), max)]} ${
                gran === "week" ? "h-9 w-3.5" : "h-12 flex-1"
              }`}
            />
          ))}
        </div>
        {gran === "month" && (
          <div className="mt-1 flex gap-1.5 text-[11px] text-slate-500">
            {keys.map((k) => (
              <div key={k} className="flex-1 text-center">
                {MONTHS[Number(k.split("-")[1]) - 1]}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
