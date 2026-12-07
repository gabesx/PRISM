"use client";

import Link from "next/link";
import { useState } from "react";
import { headlineCards, type Card } from "@/lib/quality/overview/cards";
import { DEFINITIONS } from "@/lib/quality/overview/definitions";
import type { FreshnessRow, Overview, OverviewOptions, SetupItem, SetupState } from "@/lib/quality/overview/types";
import { btn, card, ErrorBox, field, Section, Skeleton, td, th, useRemote } from "@/components/performance/delivery/prs/ui";
import { QBadge } from "@/components/performance/quality/coverage/CoverageView";
import { carryHref, defaultFilters, fmtDateTime, NAV_TARGETS, queryOf, SOURCES_HREF, validPeriod, type OverviewFilters } from "./shared";

const HATCH = { backgroundImage: "repeating-linear-gradient(45deg, transparent 0 4px, rgb(226 232 240) 4px 5px)" };
const STATE_TEXT: Record<Card["state"], string> = { value: "", unknown: "Unknown", unavailable: "Unavailable", restricted: "Restricted", error: "Could not load" };

export const fmtCardValue = (c: Card): string => (c.value === null ? "" : c.unit === "percent" ? `${(c.value * 100).toFixed(c.value > 0 && c.value < 0.1 ? 1 : 0)}%` : String(c.value));

/** One headline figure. A figure that is not known is spelled out, dashed and hatched with its reason: never 0, never a success colour. */
export function HeadlineCard({ c, filters }: { c: Card; filters?: OverviewFilters }) {
  const known = c.state === "value";
  return (
    <article data-card={c.id} data-state={c.state} aria-label={c.label} className={`${card} p-4 ${known ? "" : "border-dashed border-slate-400"}`} style={known ? undefined : HATCH}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-xs font-medium uppercase tracking-wide text-slate-600">{c.label}</h3>
        <QBadge evidence={c.evidence} />
      </div>
      <p className="mt-2 text-2xl font-semibold text-slate-900">{known ? fmtCardValue(c) : STATE_TEXT[c.state]}</p>
      {known ? (c.detail ? <p className="mt-1 text-xs text-slate-600">{c.detail}</p> : null) : <p className="mt-1 text-xs text-slate-700">{c.reason}</p>}
      <Link href={carryHref(c.href, filters)} className="mt-2 inline-block text-xs font-medium text-slate-700 underline focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">Open details</Link>
    </article>
  );
}

export function HeadlineCards({ cards, filters }: { cards: Card[]; filters?: OverviewFilters }) {
  const groups: { id: Card["group"]; title: string }[] = [{ id: "coverage", title: "Test coverage" }, { id: "defects", title: "Defects" }];
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g.id} aria-labelledby={`ov-${g.id}`}>
          <h2 id={`ov-${g.id}`} className="mb-2 text-base font-semibold text-slate-900">{g.title}</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{cards.filter((c) => c.group === g.id).map((c) => <HeadlineCard key={c.id} c={c} filters={filters} />)}</div>
        </section>
      ))}
    </div>
  );
}

export function FreshnessStrip({ rows }: { rows: FreshnessRow[] }) {
  return (
    <div className="relative overflow-x-auto">
      <table className="min-w-full text-left">
        <caption className="sr-only">Data coverage and freshness by dataset</caption>
        <thead><tr><th scope="col" className={th}>Dataset</th><th scope="col" className={th}>Status</th><th scope="col" className={th}>Freshness</th><th scope="col" className={th}>Covered</th></tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.dataset} data-dataset={r.dataset} data-status={r.status} className="border-t border-slate-100">
              <th scope="row" className={`${td} font-medium`}>{r.label}</th>
              <td className={td}><span className={`rounded border px-1.5 py-0.5 text-xs ${r.status === "complete" ? "border-slate-400 bg-white" : "border-dashed border-slate-400"}`} style={r.status === "complete" ? undefined : HATCH}>{r.statusText}</span></td>
              <td className={td}><span data-stale={r.stale ? "true" : "false"}>{r.stalenessText}</span></td>
              <td className={`${td} text-xs text-slate-600`}>{r.coveredFrom && r.coveredTo ? `${fmtDateTime(r.coveredFrom)} to ${fmtDateTime(r.coveredTo)}` : "Not stated"}{r.itemCount !== null && r.itemCount > 0 ? `, ${r.itemCount} items` : ""}{r.note ? `. ${r.note}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const SETUP_TEXT: Record<SetupState, string> = { done: "Done", partial: "Partly done", todo: "Not done", restricted: "Restricted", unavailable: "Not available" };

export function SetupChecklist({ items, canConfigure }: { items: SetupItem[]; canConfigure: boolean }) {
  return (
    <ol className="space-y-2">
      {items.map((i) => (
        <li key={i.id} data-setup={i.id} data-state={i.state} className="min-w-0 rounded-lg border border-slate-200 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${i.state === "done" ? "border-slate-500 bg-slate-100 text-slate-900" : "border-dashed border-slate-400 text-slate-800"}`}>{SETUP_TEXT[i.state]}</span>
            <h3 className="text-sm font-medium text-slate-900">{i.label}</h3>
          </div>
          <p className="mt-1 text-sm text-slate-600">{i.detail}</p>
          {i.href && i.state !== "done" ? (
            i.needsConfigure && !canConfigure
              ? <p className="mt-1 text-xs text-slate-500">An administrator can complete this step.</p>
              : <Link href={i.href} className="mt-1 inline-block text-xs font-medium text-slate-700 underline focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">{i.href === SOURCES_HREF ? "Open Quality sources" : "Open"}</Link>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

export function NavCards({ filters }: { filters?: OverviewFilters }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {NAV_TARGETS.map((n) => (
        <li key={n.href} className={`${card} p-4`}>
          <Link href={carryHref(n.href, filters)} className="text-sm font-semibold text-slate-900 underline focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">{n.title}</Link>
          <p className="mt-1 text-xs text-slate-600">{n.text}</p>
        </li>
      ))}
    </ul>
  );
}

export function DefinitionsPanel({ ids }: { ids: string[] }) {
  return (
    <details className={`${card} p-4`}>
      <summary className="cursor-pointer text-sm font-semibold text-slate-900">How these figures are calculated</summary>
      <dl className="mt-3 space-y-3 text-sm">
        {ids.map((id) => {
          const d = DEFINITIONS[id];
          return d ? (
            <div key={id} data-definition={id}>
              <dt className="font-medium text-slate-900">{d.label}</dt>
              <dd className="text-slate-600">
                <p>Formula: {d.formula}</p><p>Numerator: {d.numerator} Denominator: {d.denominator}</p><p>Eligibility: {d.eligibility}</p>
                <p>Exclusions: {d.exclusions}</p><p>Evidence: {d.evidence}</p><p>Limitation: {d.limitation}</p>
              </dd>
            </div>
          ) : null;
        })}
      </dl>
    </details>
  );
}

function SectionNote({ title, s }: { title: string; s: { status: string; message?: string } }) {
  return s.status === "error" ? <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">{title}: {s.message}</p> : null;
}

export function Body({ d, filters }: { d: Overview; filters?: OverviewFilters }) {
  const cards = headlineCards(d);
  const sections = [d.requirements, d.reports, d.regression, d.automation, d.defects] as const;
  const empty = d.requirements.status === "ok" && d.requirements.state === "unavailable" && d.defects.status === "ok" && !d.defects.available && d.defects.scope !== "none";
  return (
    <div className="space-y-4">
      {d.hiddenEvidence ? <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">Part of this evidence is outside your visibility.</p> : null}
      {empty ? <p role="status" className="rounded-lg border border-dashed border-slate-400 p-3 text-sm text-slate-700">Nothing can be measured yet: no requirement or defect type is mapped. Every figure below is Unknown until the setup steps are done.</p> : null}
      {sections.map((s, i) => <SectionNote key={i} title="A part of this page" s={s} />)}
      <HeadlineCards cards={cards} filters={filters} />
      <Section id="ov-fresh" title="Data coverage and freshness" note="No row means the dataset was never materialised: that is Unknown, not 'nothing exists'.">
        {d.freshness.status === "error" ? <ErrorBox message={d.freshness.message} /> : <FreshnessStrip rows={d.freshness.rows} />}
      </Section>
      <Section id="ov-setup" title="Setup checklist" note="Computed over the data you can see.">
        {d.setup.status === "error" ? <ErrorBox message={d.setup.message} /> : <SetupChecklist items={d.setup.items} canConfigure={d.capabilities.configure} />}
      </Section>
      <Section id="ov-nav" title="Go deeper"><NavCards filters={filters} /></Section>
      <DefinitionsPanel ids={cards.map((c) => c.id)} />
    </div>
  );
}

export function FilterBar({ value, onChange, options, error }: { value: OverviewFilters; onChange: (f: OverviewFilters) => void; options: OverviewOptions | null; error: string | null }) {
  const releases = (options?.releases ?? []).filter((r) => !value.project || r.projectKey === value.project);
  const label = "flex min-w-0 flex-col gap-1 text-xs font-medium text-slate-600";
  return (
    <form aria-label="Filters" className="flex flex-wrap items-end gap-3" onSubmit={(e) => e.preventDefault()}>
      <label className={label}>From<input type="date" className={field} value={value.from} onChange={(e) => onChange({ ...value, from: e.target.value })} /></label>
      <label className={label}>To<input type="date" className={field} value={value.to} onChange={(e) => onChange({ ...value, to: e.target.value })} /></label>
      <label className={label}>Project
        <select className={field} value={value.project} onChange={(e) => onChange({ ...value, project: e.target.value, release: "" })}><option value="">All projects</option>{(options?.projects ?? []).map((p) => <option key={p} value={p}>{p}</option>)}</select>
      </label>
      <label className={label}>Squad
        <select className={field} value={value.squad} onChange={(e) => onChange({ ...value, squad: e.target.value })}><option value="">All squads</option>{(options?.squads ?? []).map((s) => <option key={s} value={s}>{s}</option>)}</select>
      </label>
      <label className={label}>Release
        <select className={field} value={value.release} onChange={(e) => onChange({ ...value, release: e.target.value })}><option value="">All releases</option>{releases.map((r) => <option key={r.versionId} value={String(r.versionId)}>{r.name}</option>)}</select>
      </label>
      <button type="button" className={btn} onClick={() => onChange(defaultFilters())}>Reset</button>
      {error ? <p role="alert" className="w-full text-sm text-rose-700">{error}</p> : null}
    </form>
  );
}

export default function OverviewView() {
  const [filters, setFilters] = useState<OverviewFilters>(() => defaultFilters());
  const [nonce, setNonce] = useState(0);
  const [opts, setOpts] = useState<OverviewOptions | null>(null);
  const periodError = validPeriod(filters);
  const r = useRemote<Overview>(periodError ? null : `/api/performance/quality/overview?${queryOf(filters)}`, nonce);
  if (r.status === "ok" && r.data.options !== opts) setOpts(r.data.options);
  return (
    <div className="relative mx-auto max-w-7xl min-w-0 space-y-4 overflow-x-auto p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Quality Overview</h1>
        <p className="mt-1 text-sm text-slate-600">Test coverage, defects, data freshness and setup in one place. A figure that cannot be known is shown as Unknown, with the reason.</p>
      </header>
      <FilterBar value={filters} onChange={setFilters} options={opts} error={periodError} />
      {periodError ? null : r.status === "loading" ? <Skeleton label="Loading the quality overview" />
        : r.status === "error" ? <ErrorBox message={r.message} onRetry={() => setNonce((n) => n + 1)} />
        : <Body d={r.data} filters={filters} />}
    </div>
  );
}
