"use client";

import { useState } from "react";
import Link from "next/link";
import type { CoverageStripData, Setup } from "@/lib/delivery/overview/headline";
import { COVERAGE_LABEL, defaultFilters, fmtDateTime, queryOf, validPeriod, type Filters } from "../prs/shared";
import { card, ErrorBox, EvidenceBadge, FilterBar, Section, Skeleton, Unavailable, useRemote, type Options } from "../prs/ui";
import { buildHeadlineCards, NAV_CARDS, type OverviewCard, type OverviewPayload } from "./cards";

export type OverviewData = OverviewPayload & {
  options: Options;
  restricted: boolean;
  repositoryCount: number;
  capabilities: { configure: boolean };
  coverage: CoverageStripData;
  setup: Setup;
};

const DATASET_LABEL: Record<string, string> = { pull_requests: "Pull requests", commits: "Commits", pipelines: "Pipelines", deployments: "Deployments", incidents: "Incidents" };
const HATCH = { backgroundImage: "repeating-linear-gradient(45deg, #e2e8f0 0, #e2e8f0 4px, #ffffff 4px, #ffffff 8px)" };

export function HeadlineCard({ c }: { c: OverviewCard }) {
  const unknown = c.state !== "value";
  return (
    <div className={`${card} p-4 ${unknown ? "border-dashed border-slate-400" : ""}`} data-card={c.key} data-state={c.state}>
      <div className="flex items-start justify-between gap-2">
        <h3 className="text-xs font-medium uppercase tracking-wide text-slate-500">{c.label}</h3>
        {c.evidence ? <EvidenceBadge evidence={c.evidence} /> : null}
      </div>
      {c.state === "value" ? (
        <p className="mt-2 text-2xl font-semibold text-slate-900"><span data-kind="value">{c.value}</span>{c.unit ? <span className="ml-1 text-sm font-normal text-slate-600">{c.unit}</span> : null}</p>
      ) : (
        <p className="mt-2 text-xl font-semibold text-slate-700"><span data-kind={c.state === "error" ? "error" : "unknown"} className="rounded border border-dashed border-slate-400 px-1.5" style={HATCH}>{c.state === "error" ? "Not loaded" : "Unknown"}</span></p>
      )}
      {c.state === "value" && c.secondary ? <p className="mt-1 text-xs text-slate-500">{c.secondary}</p> : null}
      {unknown && c.reason ? <p className="mt-1 text-xs text-slate-600">{c.reason}</p> : null}
      <Link href={c.href} className="mt-2 inline-block text-xs text-slate-700 underline focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500">Details</Link>
    </div>
  );
}

export function HeadlineGrid({ o }: { o: OverviewPayload }) {
  const cards = buildHeadlineCards(o);
  const groups = [...new Set(cards.map((c) => c.group))];
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <section key={g} aria-label={g}>
          <h2 className="mb-2 text-sm font-semibold text-slate-800">{g}</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">{cards.filter((c) => c.group === g).map((c) => <HeadlineCard key={c.key} c={c} />)}</div>
        </section>
      ))}
    </div>
  );
}

export function CoverageTable({ data }: { data: CoverageStripData }) {
  return (
    <Section title="Source coverage and freshness" id="coverage" note={`Repositories in view: ${data.repositoriesInView}. Counts are repositories by fetch status; the oldest successful fetch shows how stale the least recent repository is.`}>
      <div className="relative overflow-x-auto">
        <table className="min-w-full text-left text-sm" data-testid="coverage-table">
          <caption className="sr-only">Source coverage per dataset</caption>
          <thead><tr>{["Dataset", "Complete", "Partial", "Fetch failed", "Unavailable", "Not fetched", "Oldest successful fetch"].map((h) => <th key={h} scope="col" className="whitespace-nowrap px-3 py-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{h}</th>)}</tr></thead>
          <tbody>
            {data.datasets.map((d) => (
              <tr key={d.dataset} className="border-t border-slate-100">
                <th scope="row" className="whitespace-nowrap px-3 py-2 font-medium text-slate-800">{DATASET_LABEL[d.dataset] ?? d.dataset}</th>
                {(["complete", "partial", "failed", "unavailable", "none"] as const).map((s) => <td key={s} className="px-3 py-2 tabular-nums text-slate-700" aria-label={`${COVERAGE_LABEL[s]}: ${d.counts[s]}`}>{d.counts[s]}</td>)}
                <td className="whitespace-nowrap px-3 py-2 text-slate-700">{d.oldestSuccessAt ? fmtDateTime(d.oldestSuccessAt) : "Never fetched"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

export function SetupChecklist({ setup, canConfigure }: { setup: Setup; canConfigure: boolean }) {
  return (
    <Section title="Setup checklist" id="setup" note={setup.complete ? "Everything needed for delivery metrics is in place." : `${setup.missing} of ${setup.items.length} steps still missing, based on what you can see.`}>
      <ul className="space-y-2">
        {setup.items.map((i) => (
          <li key={i.key} data-setup={i.key} data-done={i.done} className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-medium ${i.done ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-dashed border-amber-400 bg-amber-50 text-amber-900"}`}>{i.done ? "Done" : "Missing"}</span>
            <span className="font-medium text-slate-800">{i.label}</span>
            <span className="text-slate-600">{i.detail}</span>
            {!i.done ? (canConfigure ? <Link href="/performance/delivery/sources" className="text-slate-800 underline">Open Data sources</Link> : <span className="text-xs text-slate-500">Ask an administrator to set this up.</span>) : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}

export function NavCards() {
  return (
    <nav aria-label="Delivery pages" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {NAV_CARDS.map((n) => (
        <Link key={n.href} href={n.href} className={`${card} block p-4 hover:bg-slate-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-500`}>
          <span className="text-sm font-semibold text-slate-900">{n.title}</span>
          <span className="mt-1 block text-xs text-slate-600">{n.text}</span>
        </Link>
      ))}
    </nav>
  );
}

export function Body({ d }: { d: OverviewData }) {
  const empty = d.options.repositories.length === 0;
  return (
    <div className="space-y-4">
      {empty ? <Unavailable title="No repositories to show">No repositories are visible to you yet, so every figure below is Unknown. The setup checklist shows what is missing.</Unavailable> : null}
      <HeadlineGrid o={d} />
      <CoverageTable data={d.coverage} />
      <SetupChecklist setup={d.setup} canConfigure={d.capabilities.configure} />
    </div>
  );
}

export default function OverviewView() {
  const [filters, setFilters] = useState<Filters>(() => defaultFilters());
  const [nonce, setNonce] = useState(0);
  const error = validPeriod(filters);
  const r = useRemote<OverviewData>(error ? null : `/api/performance/delivery/overview?${queryOf(filters)}`, nonce);
  return (
    <div className="mx-auto max-w-7xl min-w-0 space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-xl font-semibold text-slate-900">Delivery Overview</h1>
        <p className="mt-1 text-sm text-slate-600">A summary of delivery metrics for the repositories you can see. Values that cannot be measured are shown as Unknown with the reason, never as zero.</p>
      </header>
      <FilterBar value={filters} onChange={setFilters} options={r.status === "ok" ? r.data.options : null} error={error} />
      <NavCards />
      {error ? null : r.status === "loading" ? <Skeleton label="Loading the delivery overview" /> : r.status === "error" ? (
        r.code === 404 ? <Unavailable title="The delivery overview is not available">This feature is switched off or the selection no longer exists. An administrator can turn delivery metrics on in Settings.</Unavailable> : <ErrorBox message={r.message} onRetry={() => setNonce((n) => n + 1)} />
      ) : <Body d={r.data} />}
    </div>
  );
}
