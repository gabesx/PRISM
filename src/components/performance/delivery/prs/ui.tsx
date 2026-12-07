"use client";

import { useEffect, useState, type ReactNode } from "react";
import { api, COVERAGE_LABEL, EVIDENCE_HELP, EVIDENCE_LABEL, fmtDay, measuredReason, measuredText, type Filters } from "./shared";
import type { Evidence, Measured } from "@/lib/delivery/types";

// Presentational pieces shared by the PR & Review Flow and CI/CD Health screens. Charts have text alternatives and never rely on colour alone.

export const card = "min-w-0 max-w-full rounded-xl border border-slate-200 bg-white shadow-sm";
export const field = "rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500";
export const btn = "rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500 disabled:cursor-not-allowed disabled:opacity-50";
export const th = "whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-slate-500";
export const td = "px-3 py-2 text-sm text-slate-700";

export type Remote<T> = { status: "loading" } | { status: "error"; message: string; code: number } | { status: "ok"; data: T };

/** The result is stored with the url + nonce it answers, so a different request simply reads as "loading". */
export function useRemote<T>(url: string | null, nonce = 0): Remote<T> {
  const key = url === null ? null : `${nonce}|${url}`;
  const [done, setDone] = useState<{ key: string; result: Remote<T> } | null>(null);
  useEffect(() => {
    if (url === null || key === null) return;
    let cancelled = false;
    api<T>(url).then((r) => {
      if (cancelled) return;
      setDone({ key, result: r.ok ? { status: "ok", data: r.data } : { status: "error", message: r.message, code: r.status } });
    });
    return () => { cancelled = true; };
  }, [url, key]);
  return key !== null && done?.key === key ? done.result : { status: "loading" };
}

const EVIDENCE_CLS: Record<Evidence, string> = {
  observed: "border-emerald-300 bg-emerald-50 text-emerald-900", reconstructed: "border-sky-300 bg-sky-50 text-sky-900", inferred: "border-violet-300 bg-violet-50 text-violet-900",
  incomplete: "border-amber-300 bg-amber-50 text-amber-900", unavailable: "border-dashed border-slate-400 bg-white text-slate-700",
};
export function EvidenceBadge({ evidence }: { evidence: Evidence }) {
  return <span title={EVIDENCE_HELP[evidence]} data-evidence={evidence} className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${EVIDENCE_CLS[evidence]}`}>{EVIDENCE_LABEL[evidence]}</span>;
}

/** A value that may be Unknown: Unknown is spelled out, hatched and carries its reason; it is never shown as 0 or as a dash. */
export function MeasuredValue<T>({ m, fmt, evidence }: { m: Measured<T>; fmt: (v: T) => string; evidence?: Evidence }) {
  const reason = measuredReason(m);
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      {reason === null ? <span data-kind="value">{measuredText(m, fmt)}</span> : <span data-kind="unknown" title={reason} className="rounded border border-dashed border-slate-400 px-1.5 text-slate-700" style={{ backgroundImage: "repeating-linear-gradient(45deg, transparent 0 4px, rgb(226 232 240) 4px 5px)" }}>Unknown</span>}
      {evidence && evidence !== "observed" && reason === null ? <EvidenceBadge evidence={evidence} /> : null}
    </span>
  );
}

export function Tile({ label, value, sub, evidence }: { label: string; value: ReactNode; sub?: ReactNode; evidence?: Evidence }) {
  return (
    <div className={`${card} p-4`}>
      <div className="flex items-center justify-between gap-2"><h3 className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</h3>{evidence ? <EvidenceBadge evidence={evidence} /> : null}</div>
      <div className="mt-2 text-2xl font-semibold text-slate-900">{value}</div>
      {sub ? <div className="mt-1 text-xs text-slate-500">{sub}</div> : null}
    </div>
  );
}

export function Section({ title, note, children, id }: { title: string; note?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section aria-labelledby={id} className={`${card} p-4`}>
      <h2 id={id} className="text-base font-semibold text-slate-900">{title}</h2>
      {note ? <p className="mt-1 text-xs text-slate-500">{note}</p> : null}
      <div className="mt-3 min-w-0">{children}</div>
    </section>
  );
}

export function Skeleton({ label }: { label: string }) {
  return (
    <div className="space-y-3" role="status" aria-label={label}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="h-24 animate-pulse rounded-xl bg-slate-100" />)}</div>
      <div className="h-48 animate-pulse rounded-xl bg-slate-100" />
    </div>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-900">
      <p className="font-medium">Could not load this view.</p>
      <p className="mt-1">{message}</p>
      {onRetry ? <button type="button" onClick={onRetry} className={`${btn} mt-3`}>Try again</button> : null}
    </div>
  );
}

export function Unavailable({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div role="status" className="rounded-xl border border-dashed border-slate-400 bg-white p-6 text-center">
      <h2 className="text-base font-semibold text-slate-900">{title}</h2>
      <p className="mx-auto mt-2 max-w-xl text-sm text-slate-600">{children}</p>
    </div>
  );
}

/** Horizontal bars with the count printed beside each: readable without colour, with a real list as the text alternative. */
export function Histogram({ title, buckets, empty = "Nothing to show for this period." }: { title: string; buckets: { label: string; count: number }[]; empty?: string }) {
  const max = Math.max(1, ...buckets.map((b) => b.count));
  const total = buckets.reduce((s, b) => s + b.count, 0);
  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-medium text-slate-800">{title}</figcaption>
      {total === 0 ? <p className="mt-2 text-sm text-slate-500">{empty}</p> : (
        <ul className="mt-2 space-y-1.5" aria-label={`${title}: ${buckets.map((b) => `${b.label} ${b.count}`).join(", ")}`}>
          {buckets.map((b) => (
            <li key={b.label} className="grid grid-cols-[6.5rem_1fr_3rem] items-center gap-2 text-xs sm:grid-cols-[8rem_1fr_3rem]">
              <span className="truncate text-slate-600">{b.label}</span>
              <span className="h-3 rounded bg-slate-100" aria-hidden="true"><span className="block h-3 rounded border border-slate-600 bg-slate-400" style={{ width: `${(b.count / max) * 100}%` }} /></span>
              <span className="text-right font-medium tabular-nums text-slate-800">{b.count}</span>
            </li>
          ))}
        </ul>
      )}
    </figure>
  );
}

export type TrendSeries = { name: string; values: (number | null)[]; dash?: boolean };
const W = 640, H = 220, M = { l: 44, r: 12, t: 12, b: 30 };

/** Inline SVG line chart (solid vs dashed lines and distinct markers), with a data table as the text alternative. Null points are gaps, listed as Unknown. */
export function TrendLines({ title, labels, series, format }: { title: string; labels: string[]; series: TrendSeries[]; format: (v: number) => string }) {
  const nums = series.flatMap((s) => s.values).filter((v): v is number => v !== null);
  const known = nums.length;
  const yMax = Math.max(1e-9, ...nums);
  const pw = W - M.l - M.r, ph = H - M.t - M.b;
  const x = (i: number) => M.l + (labels.length <= 1 ? pw / 2 : (i / (labels.length - 1)) * pw);
  const y = (v: number) => M.t + ph - (v / yMax) * ph;
  const summary = `${title}: ${series.map((s) => { const k = s.values.filter((v) => v !== null) as number[]; return k.length ? `${s.name} from ${format(k[0])} to ${format(k[k.length - 1])}` : `${s.name} unknown`; }).join("; ")}.`;
  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-medium text-slate-800">{title}</figcaption>
      {known === 0 ? <p className="mt-2 text-sm text-slate-500">Unknown for every point in this period: not enough measured data.</p> : (
        <>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} className="mt-2 h-auto w-full max-w-full">
            {[0, 0.5, 1].map((t) => <g key={t}><line x1={M.l} x2={W - M.r} y1={y(yMax * t)} y2={y(yMax * t)} stroke="#e2e8f0" /><text x={M.l - 6} y={y(yMax * t) + 4} textAnchor="end" fontSize="11" fill="#475569">{format(yMax * t)}</text></g>)}
            {[0, Math.floor((labels.length - 1) / 2), labels.length - 1].filter((v, i, a) => a.indexOf(v) === i && labels[v]).map((i) => <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="11" fill="#475569">{fmtDay(labels[i])}</text>)}
            {series.map((s, si) => {
              let d = "";
              s.values.forEach((v, i) => { if (v !== null) d += `${d && s.values[i - 1] !== null && i > 0 ? "L" : "M"}${x(i)},${y(v)} `; });
              return (
                <g key={s.name} stroke={si === 0 ? "#0f172a" : "#475569"} fill={si === 0 ? "#0f172a" : "#ffffff"}>
                  <path d={d} fill="none" strokeWidth="2" strokeDasharray={s.dash ? "6 4" : undefined} />
                  {labels.length <= 40 ? s.values.map((v, i) => (v === null ? null : si === 0 ? <circle key={i} cx={x(i)} cy={y(v)} r="3" /> : <rect key={i} x={x(i) - 3} y={y(v) - 3} width="6" height="6" strokeWidth="1.5" />)) : null}
                </g>
              );
            })}
          </svg>
          <p className="mt-1 flex flex-wrap gap-x-4 text-xs text-slate-600">{series.map((s, si) => <span key={s.name}>{si === 0 ? "● solid" : "■ dashed"}: {s.name}</span>)}</p>
        </>
      )}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-slate-600">Show the data as a table</summary>
        <div className="relative mt-2 max-h-64 overflow-auto"><table className="min-w-full text-left">
          <caption className="sr-only">{title}</caption>
          <thead><tr><th scope="col" className={th}>Period starting</th>{series.map((s) => <th key={s.name} scope="col" className={th}>{s.name}</th>)}</tr></thead>
          <tbody>{labels.map((l, i) => <tr key={l} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>{l}</th>{series.map((s) => <td key={s.name} className={td}>{s.values[i] === null ? "Unknown" : format(s.values[i] as number)}</td>)}</tr>)}</tbody>
        </table></div>
      </details>
    </figure>
  );
}

/** Vertical bars with the value printed above each bar (count series such as throughput or failures). */
export function TrendBars({ title, labels, values, partial = [], unit = "" }: { title: string; labels: string[]; values: number[]; partial?: boolean[]; unit?: string }) {
  const max = Math.max(1, ...values);
  const pw = W - M.l - M.r, ph = H - M.t - M.b;
  const bw = Math.max(2, Math.min(28, pw / Math.max(1, labels.length) - 3));
  const summary = `${title}: ${labels.map((l, i) => `${l} ${values[i]}${unit}`).join(", ")}.`;
  const showValues = labels.length <= 16;
  return (
    <figure className="min-w-0">
      <figcaption className="text-sm font-medium text-slate-800">{title}</figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} className="mt-2 h-auto w-full max-w-full">
        <line x1={M.l} x2={W - M.r} y1={M.t + ph} y2={M.t + ph} stroke="#94a3b8" />
        <text x={M.l - 6} y={M.t + 10} textAnchor="end" fontSize="11" fill="#475569">{max}</text>
        <text x={M.l - 6} y={M.t + ph} textAnchor="end" fontSize="11" fill="#475569">0</text>
        {labels.map((l, i) => {
          const cx = M.l + ((i + 0.5) / labels.length) * pw, h = (values[i] / max) * ph;
          return (
            <g key={l}>
              <rect x={cx - bw / 2} y={M.t + ph - h} width={bw} height={h} fill={partial[i] ? "#ffffff" : "#94a3b8"} stroke="#334155" strokeWidth="1.5" strokeDasharray={partial[i] ? "3 2" : undefined} />
              {showValues ? <text x={cx} y={M.t + ph - h - 4} textAnchor="middle" fontSize="11" fill="#0f172a">{values[i]}</text> : null}
              {i === 0 || i === labels.length - 1 || (labels.length <= 8) ? <text x={cx} y={H - 8} textAnchor="middle" fontSize="10" fill="#475569">{fmtDay(l)}</text> : null}
            </g>
          );
        })}
      </svg>
      {partial.some(Boolean) ? <p className="mt-1 text-xs text-slate-600">Dashed outline: a partial period (it starts before or ends after the selected dates).</p> : null}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-slate-600">Show the data as a table</summary>
        <div className="relative mt-2 max-h-64 overflow-auto"><table className="min-w-full text-left">
          <caption className="sr-only">{title}</caption>
          <thead><tr><th scope="col" className={th}>Period starting</th><th scope="col" className={th}>Count</th></tr></thead>
          <tbody>{labels.map((l, i) => <tr key={l} className="border-t border-slate-100"><th scope="row" className={`${td} font-normal`}>{l}{partial[i] ? " (partial)" : ""}</th><td className={td}>{values[i]}</td></tr>)}</tbody>
        </table></div>
      </details>
    </figure>
  );
}

export type Options = { repositories: { id: number; fullName: string; squad: string | null }[]; squads: string[] };

export function FilterBar({ value, onChange, options, error }: { value: Filters; onChange: (f: Filters) => void; options: Options | null; error: string | null }) {
  const [draft, setDraft] = useState(value);
  const set = (p: Partial<Filters>) => { const n = { ...draft, ...p }; setDraft(n); if (!error || p.from || p.to) onChange(n); };
  return (
    <form className="flex flex-wrap items-end gap-3" aria-label="Filters" onSubmit={(e) => e.preventDefault()}>
      <label className="text-xs font-medium text-slate-600">From<input type="date" className={`${field} mt-1 block`} value={draft.from} onChange={(e) => set({ from: e.target.value })} /></label>
      <label className="text-xs font-medium text-slate-600">To<input type="date" className={`${field} mt-1 block`} value={draft.to} onChange={(e) => set({ to: e.target.value })} /></label>
      <label className="text-xs font-medium text-slate-600">Repository
        <select className={`${field} mt-1 block max-w-[14rem]`} value={draft.repository} onChange={(e) => set({ repository: e.target.value })}>
          <option value="">All visible repositories</option>
          {(options?.repositories ?? []).map((r) => <option key={r.id} value={r.id}>{r.fullName}</option>)}
        </select>
      </label>
      <label className="text-xs font-medium text-slate-600">Squad (by repository mapping)
        <select className={`${field} mt-1 block max-w-[14rem]`} value={draft.squad} onChange={(e) => set({ squad: e.target.value })}>
          <option value="">All squads</option>
          {(options?.squads ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </label>
      {error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : null}
    </form>
  );
}

export function CoverageStrip({ evidence, counts, label, excluded }: { evidence: Evidence; counts: Record<string, number>; label: string; excluded: number }) {
  return (
    <div className={`${card} flex flex-wrap items-center gap-x-4 gap-y-2 p-3 text-sm`} data-testid="coverage-strip">
      <span className="font-medium text-slate-800">{label}</span>
      <EvidenceBadge evidence={evidence} />
      <ul className="flex flex-wrap gap-x-3 text-xs text-slate-600">
        {Object.entries(counts).filter(([, n]) => n > 0).map(([k, n]) => <li key={k}>{COVERAGE_LABEL[k] ?? k}: {n} {n === 1 ? "repository" : "repositories"}</li>)}
      </ul>
      {excluded > 0 ? <span className="text-xs text-amber-800">{excluded} {excluded === 1 ? "repository is" : "repositories are"} left out of the figures because its data is unavailable.</span> : null}
    </div>
  );
}

export function Pager({ page, pages, total, pageSize, onPage }: { page: number; pages: number; total: number; pageSize: number; onPage: (p: number) => void }) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1, to = Math.min(total, page * pageSize);
  return (
    <nav className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600" aria-label="Pagination">
      <span>{total === 0 ? "No rows" : `Rows ${from}-${to} of ${total}`}</span>
      <span className="flex gap-2">
        <button type="button" className={btn} disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <span className="self-center">Page {page} of {pages}</span>
        <button type="button" className={btn} disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
      </span>
    </nav>
  );
}

export function Explanations({ items }: { items: { key: string; label: string; formula: string; evidence: string; limitation: string }[] }) {
  return (
    <Section title="How these numbers are made" id="explanations" note="Every figure on this page is defined here. Thresholds and minimum samples are parameters you can inspect, not benchmarks.">
      <div className="space-y-2">
        {items.map((d) => (
          <details key={d.key} className="rounded-lg border border-slate-200 p-3 text-sm">
            <summary className="cursor-pointer font-medium text-slate-800">{d.label}</summary>
            <dl className="mt-2 space-y-1 text-slate-700">
              <div><dt className="inline font-medium">Formula: </dt><dd className="inline">{d.formula}</dd></div>
              <div><dt className="inline font-medium">Evidence: </dt><dd className="inline">{d.evidence}</dd></div>
              <div><dt className="inline font-medium">Limitation: </dt><dd className="inline">{d.limitation}</dd></div>
            </dl>
          </details>
        ))}
      </div>
    </Section>
  );
}
