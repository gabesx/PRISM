import Link from "next/link";
import { duration, WEEK_CHOICES, type Figure, type Insights, type Spread } from "@/lib/prism/pulls/insights";
import { timeAgo } from "@/lib/prism/time";

// The Insights page. Numbers first; a chart only where a comparison or a course over time is the point. One hue (one kind of thing is counted everywhere, so no
// legend), and every value is also written as text. Everything that counts pull requests is a link to exactly those pull requests. Server-rendered.

const focus = "focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500";
const n = (v: number) => v.toLocaleString("en-US");
const card = "rounded-xl bg-white p-4 shadow-sm";

function Tile({ figure }: { figure: Figure }) {
  return (
    <Link href={figure.href ?? "/prism"} className={`${card} block hover:bg-slate-50 ${focus}`}>
      <span className="block text-sm text-slate-600">{figure.label}</span>
      <span className="mt-1 block text-3xl font-semibold text-slate-900">{n(figure.count)}</span>
    </Link>
  );
}

function TimeTile({ label, spread, of, href, note }: { label: string; spread: Spread | null; of: string; href: string | null; note: string }) {
  return (
    <div className={card}>
      <h3 className="text-sm text-slate-600">{label}</h3>
      <p className="mt-1 text-3xl font-semibold text-slate-900">{spread ? duration(spread.median) : "No data"}</p>
      {spread && <p className="mt-1 text-sm text-slate-600">Median. The slowest tenth took {duration(spread.slowTenth)} or longer.</p>}
      <p className="mt-1 text-xs text-slate-500">
        {href ? <Link href={href} className={`rounded text-indigo-700 underline hover:text-indigo-900 ${focus}`}>{of}</Link> : of}. {note}
      </p>
    </div>
  );
}

/** Horizontal bars on one baseline, each with its name and number as text. */
function Bars({ figures, limit = figures.length }: { figures: Figure[]; limit?: number }) {
  const max = Math.max(1, ...figures.map((f) => f.count));
  const row = (f: Figure) => {
    const inner = (
      <>
        <span className="min-w-0 break-words text-sm text-slate-800">{f.label}</span>
        <span aria-hidden="true" className="col-span-2 row-start-2 h-3 sm:col-span-1 sm:col-start-2 sm:row-start-1">
          {f.count > 0 && <span className="block h-3 rounded-r bg-indigo-600" style={{ width: `${(f.count / max) * 100}%`, minWidth: 2 }} />}
        </span>
        <span className="text-right text-sm tabular-nums text-slate-900">{n(f.count)}</span>
      </>
    );
    const cls = "grid grid-cols-[minmax(0,1fr)_3.5rem] items-center gap-x-3 gap-y-1 rounded px-2 py-1.5 sm:grid-cols-[12rem_minmax(0,1fr)_3.5rem]";
    return <li key={f.label}>{f.href ? <Link href={f.href} className={`${cls} hover:bg-slate-50 ${focus}`}>{inner}</Link> : <div className={cls}>{inner}</div>}</li>;
  };
  return (
    <>
      <ul className="space-y-0.5">{figures.slice(0, limit).map(row)}</ul>
      {figures.length > limit && (
        <details className="mt-1">
          <summary className={`cursor-pointer rounded px-2 text-sm text-indigo-700 ${focus}`}>Show the other {figures.length - limit}</summary>
          <ul className="mt-1 space-y-0.5">{figures.slice(limit).map(row)}</ul>
        </details>
      )}
    </>
  );
}

/** A whole number at or above `max` that divides into clean steps. */
export function axisTop(max: number): number {
  if (max <= 2) return 2;
  const p = 10 ** Math.floor(Math.log10(max));
  const top = [1, 2, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((v) => v >= max && v % 2 === 0) ?? 10 * p;
  return top;
}

const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** Merged per week: columns, oldest first. Each column's whole height is its link, with the value shown on hover and on keyboard focus. */
function Weekly({ figures }: { figures: Figure[] }) {
  const top = axisTop(Math.max(...figures.map((f) => f.count)));
  const every = Math.ceil(figures.length / 6);
  return (
    <>
      <div className="flex gap-2">
        <div aria-hidden="true" className="flex h-40 w-8 flex-col justify-between text-right text-xs leading-none tabular-nums text-slate-500">
          <span>{n(top)}</span><span>{n(top / 2)}</span><span>0</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="relative h-40">
            <div aria-hidden="true" className="absolute inset-0 flex flex-col justify-between">
              <span className="border-t border-slate-200" /><span className="border-t border-slate-200" /><span className="border-t border-slate-300" />
            </div>
            <ol aria-label="Merged per week" className="absolute inset-0 flex gap-0.5">
              {figures.map((f, i) => (
                <li key={f.label} className="group relative flex-1">
                  <Link href={f.href ?? "/prism"} aria-label={`Week from ${shortDay(f.label)}: ${n(f.count)} merged`} className={`flex h-full items-end justify-center rounded hover:bg-slate-100/60 ${focus}`}>
                    <span className="block w-full max-w-6 rounded-t bg-indigo-600" style={{ height: `${(f.count / top) * 100}%` }} />
                  </Link>
                  <span aria-hidden="true" className={`pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 shadow-sm group-focus-within:block group-hover:block ${i < figures.length / 2 ? "left-0" : "right-0"}`}>
                    <span className="font-semibold text-slate-900">{n(f.count)}</span> merged, week from {shortDay(f.label)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <div aria-hidden="true" className="mt-1 flex gap-0.5 text-xs text-slate-500">
            {figures.map((f, i) => <span key={f.label} className="relative h-4 flex-1">{i % every === 0 && <span className="absolute left-0 whitespace-nowrap">{shortDay(f.label)}</span>}</span>)}
          </div>
        </div>
      </div>
      <details className="mt-2">
        <summary className={`cursor-pointer rounded text-sm text-indigo-700 ${focus}`}>Show as a table</summary>
        <table className="mt-2 text-sm text-slate-700">
          <thead><tr><th scope="col" className="pr-8 text-left font-medium">Week from</th><th scope="col" className="text-right font-medium">Merged</th></tr></thead>
          <tbody>{figures.map((f) => <tr key={f.label}><td className="pr-8">{f.label}</td><td className="text-right tabular-nums">{n(f.count)}</td></tr>)}</tbody>
        </table>
      </details>
    </>
  );
}

function Coverage({ data, now }: { data: Insights; now: number }) {
  const unfinished = data.coverage.filter((c) => c.state === "unfinished");
  const partial = data.coverage.filter((c) => c.state === "partial");
  return (
    <section aria-labelledby="insights-coverage" className="space-y-2">
      <h2 id="insights-coverage" className="sr-only">What the figures cover</h2>
      {unfinished.length > 0 && (
        <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Incomplete: the first synchronisation of {unfinished.map((c) => c.fullName).join(", ")} has not finished, so every figure here can be too low.
        </p>
      )}
      {partial.length > 0 && (
        <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          Partly complete: merged pull requests are only all held from {partial.map((c) => `${c.from!.slice(0, 10)} for ${c.fullName}`).join(", ")}. Before that, some are missing.
        </p>
      )}
      <details className="text-sm text-slate-600">
        <summary className={`cursor-pointer rounded ${focus}`}>
          {unfinished.length + partial.length === 0 ? "Complete for this period" : "Details"}: {data.coverage.length} {data.coverage.length === 1 ? "repository" : "repositories"}
        </summary>
        <ul className="mt-2 space-y-1">
          {data.coverage.map((c) => (
            <li key={c.fullName}>{c.fullName}: {c.from ? `closed pull requests complete from ${c.from.slice(0, 10)}` : "first synchronisation not finished"}, {c.lastSuccessAt ? `refreshed ${timeAgo(c.lastSuccessAt, now)}` : "never refreshed"}</li>
          ))}
        </ul>
      </details>
    </section>
  );
}

export default function InsightsView({ data, now }: { data: Insights; now: number }) {
  const heading = "text-lg font-semibold text-slate-900";
  const control = `rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-700 ${focus}`;
  return (
    <div className="space-y-6">
      <form method="get" aria-label="Insights filters" className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-0.5 text-xs text-slate-500">
          <span>Period</span>
          <select key={data.weeks} name="weeks" defaultValue={data.weeks} className={control}>
            {WEEK_CHOICES.map((w) => <option key={w} value={w}>Last {w} weeks</option>)}
          </select>
        </label>
        {data.repositories.length > 1 && (
          <label className="flex flex-col gap-0.5 text-xs text-slate-500">
            <span>Repository</span>
            <select key={data.repo ?? ""} name="repo" defaultValue={data.repo ?? ""} className={control}>
              <option value="">All repositories</option>
              {data.repositories.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          </label>
        )}
        <button type="submit" className={`${control} font-medium hover:bg-slate-50`}>Apply</button>
      </form>
      <Coverage data={data} now={now} />

      <section aria-labelledby="insights-now" className="space-y-3">
        <h2 id="insights-now" className={heading}>Open now</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">{Object.values(data.now).map((f) => <Tile key={f.label} figure={f} />)}</div>
        <div className={card}>
          <h3 className="mb-2 text-sm font-semibold text-slate-800">Age of open pull requests</h3>
          <Bars figures={data.ages} />
        </div>
      </section>

      <section aria-labelledby="insights-merged" className="space-y-3">
        <div>
          <h2 id="insights-merged" className={heading}>Merged in the last {data.weeks} weeks</h2>
          <p className="text-sm text-slate-500">Since {data.since}, in UTC days.</p>
        </div>
        {data.capped && <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">More were merged than this page reads. The times and the lists per week, repository and person cover only the newest ones.</p>}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Tile figure={data.merged} />
          <Tile figure={data.unreviewed} />
          <TimeTile label="Time to first review" spread={data.toFirstReview} of={`${n(data.toFirstReview?.count ?? 0)} of ${n(data.merged.count)} merged were reviewed by someone else`} href={data.merged.href} note="From creation, so time as a draft counts. Bots and the author are left out." />
          <TimeTile label="Time to merge" spread={data.toMerge} of={`${n(data.toMerge?.count ?? 0)} merged`} href={data.merged.href} note="From creation, so time as a draft counts." />
        </div>
        {data.merged.count === 0 ? (
          <p className={`${card} text-sm text-slate-500`}>Nothing was merged in this period.</p>
        ) : (
          <>
            <div className={card}>
              <h3 className="mb-6 text-sm font-semibold text-slate-800">Merged per week</h3>
              <Weekly figures={data.perWeek} />
            </div>
            <div className="grid items-start gap-3 lg:grid-cols-2">
              <div className={card}>
                <h3 className="mb-2 text-sm font-semibold text-slate-800">Merged by repository</h3>
                <Bars figures={data.perRepository} limit={10} />
              </div>
              <div className={card}>
                <h3 className="text-sm font-semibold text-slate-800">Merged by who did the work</h3>
                <p className="mb-2 text-xs text-slate-500">The person set in the dashboard, or the GitHub author when nobody is set. These count pull requests, not effort.</p>
                <Bars figures={data.perPerson} limit={10} />
              </div>
            </div>
          </>
        )}
      </section>
    </div>
  );
}
