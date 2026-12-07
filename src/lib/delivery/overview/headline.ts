import type { CiSummary } from "@/lib/delivery/cicd/engine";
import type { DoraAnalysis, MetricResult } from "@/lib/delivery/dora/engine";
import type { PrFlowSummary } from "@/lib/delivery/prflow/engine";
import { DATASETS, ok, unknown, type Coverage, type Dataset, type Evidence, type Measured } from "@/lib/delivery/types";

// Pure shaping for the Delivery Overview: compact headline sets taken from the already-computed DORA, PR flow and CI summaries (nothing is
// recomputed here), the per-dataset coverage strip and the setup checklist. No database, no clock.

export type DoraHeadline = {
  status: "ok";
  hasProduction: boolean;
  truncated: boolean;
  frequency: MetricResult<{ count: number; rollbacks: number }>;
  leadTime: MetricResult<{ n: number; medianHours: number; p90Hours: number }>;
  changeFailureRate: MetricResult<{ rate: number; failures: number; eligible: number }>;
  recovery: MetricResult<{ completed: number; medianHours: number; p90Hours: number; unresolved: number }>;
};
export type PrHeadline = {
  status: "ok";
  evidence: Evidence;
  repositoriesInView: number;
  excludedRepositories: number;
  opened: Measured<number>;
  merged: Measured<number>;
  stillOpen: Measured<number>;
  firstReview: { value: Measured<number>; n: number; evidence: Evidence };
  awaitingNow: Measured<number>;
};
export type CiHeadline = {
  status: "ok";
  evidence: Evidence;
  repositoriesInView: number;
  excludedRepositories: number;
  successRate: { value: Measured<number>; n: number; evidence: Evidence; success: number; denominator: number };
  duration: { value: Measured<number>; n: number; evidence: Evidence };
};
export type SectionError = { status: "error"; message: string };
export type Section<T> = T | SectionError;

const slim = <V, W>(m: MetricResult<V>, f: (v: V) => W): MetricResult<W> => ({ ...m, coverage: { ...m.coverage, windows: [] }, value: m.value.status === "ok" ? ok(f(m.value.value)) : m.value });

export function doraHeadline(a: Pick<DoraAnalysis, "hasProduction" | "truncated" | "frequency" | "leadTime" | "changeFailureRate" | "recovery">): DoraHeadline {
  return {
    status: "ok", hasProduction: a.hasProduction, truncated: a.truncated,
    frequency: slim(a.frequency, (v) => ({ count: v.count, rollbacks: v.rollbacks })),
    leadTime: slim(a.leadTime, (v) => ({ n: v.n, medianHours: v.medianHours, p90Hours: v.p90Hours })),
    changeFailureRate: slim(a.changeFailureRate, (v) => ({ rate: v.rate, failures: v.failures, eligible: v.eligible })),
    recovery: slim(a.recovery, (v) => ({ completed: v.completed, medianHours: v.medianHours, p90Hours: v.p90Hours, unresolved: v.unresolved })),
  };
}

export function prHeadline(s: PrFlowSummary): PrHeadline {
  const why = s.repositoriesInView === 0 ? "No repositories are in view." : s.coverage.overall === "unavailable" ? "Pull request data has not been fetched for the repositories in view." : null;
  const count = (n: number): Measured<number> => (why ? unknown(why) : ok(n));
  const fr = s.firstReview.value;
  return {
    status: "ok", evidence: why ? "unavailable" : s.coverage.overall, repositoriesInView: s.repositoriesInView, excludedRepositories: s.excludedRepositories,
    opened: count(s.funnel.opened), merged: count(s.funnel.merged), stillOpen: count(s.funnel.stillOpen), awaitingNow: count(s.awaitingNow),
    firstReview: { value: why ? unknown(why) : fr.status === "ok" ? ok(fr.value.p50) : fr, n: s.firstReview.n, evidence: why ? "unavailable" : s.firstReview.evidence },
  };
}

export function ciHeadline(s: CiSummary): CiHeadline {
  const why = s.repositoriesInView === 0 ? "No repositories are in view." : s.coverage.overall === "unavailable" ? "Pipeline data has not been fetched for the repositories in view." : null;
  const sr = s.successRate.value, du = s.duration.value;
  return {
    status: "ok", evidence: why ? "unavailable" : s.coverage.overall, repositoriesInView: s.repositoriesInView, excludedRepositories: s.excludedRepositories,
    successRate: { value: why ? unknown(why) : sr.status === "ok" ? ok(sr.value.rate) : sr, n: s.successRate.n, evidence: why ? "unavailable" : s.successRate.evidence, success: sr.status === "ok" ? sr.value.success : 0, denominator: sr.status === "ok" ? sr.value.denominator : 0 },
    duration: { value: why ? unknown(why) : du.status === "ok" ? ok(du.value.p50) : du, n: s.duration.n, evidence: why ? "unavailable" : s.duration.evidence },
  };
}

// ---- coverage and freshness ------------------------------------------------------------------------------------------------------------------

export const STATUSES = ["complete", "partial", "failed", "unavailable", "none"] as const;
export type CoverageStatus = (typeof STATUSES)[number];
export type DatasetStrip = { dataset: Dataset; counts: Record<CoverageStatus, number>; oldestSuccessAt: string | null };
export type CoverageStripData = { repositoriesInView: number; datasets: DatasetStrip[] };

/** Counts repositories by coverage status per dataset and finds the oldest successful fetch among repositories that have one. */
export function coverageStrip(repositoryIds: number[], cov: Map<number, Map<Dataset, Coverage>>): CoverageStripData {
  return {
    repositoriesInView: repositoryIds.length,
    datasets: DATASETS.map((dataset) => {
      const counts = { complete: 0, partial: 0, failed: 0, unavailable: 0, none: 0 } as Record<CoverageStatus, number>;
      let oldest: Date | null = null;
      for (const id of repositoryIds) {
        const c = cov.get(id)?.get(dataset);
        counts[c?.status ?? "none"]++;
        if (c?.lastSuccessAt && (!oldest || c.lastSuccessAt < oldest)) oldest = c.lastSuccessAt;
      }
      return { dataset, counts, oldestSuccessAt: oldest ? oldest.toISOString() : null };
    }),
  };
}

// ---- setup checklist -------------------------------------------------------------------------------------------------------------------------

export type SetupKey = "repositories_mapped" | "production_environment" | "deployments_data" | "incident_source" | "ingestion_enabled";
export type SetupItem = { key: SetupKey; label: string; done: boolean; detail: string };
export type Setup = { items: SetupItem[]; missing: number; complete: boolean };

export type SetupInput = {
  /** Repositories the viewer may see (not narrowed by filters), with their visible squad. */
  repositories: { id: number; squad: string | null }[];
  productionEnvironments: string[];
  /** Coverage of the visible repositories only. */
  coverage: Map<number, Map<Dataset, Coverage>>;
  ingestionEnabled: boolean;
};

const hasData = (input: SetupInput, dataset: Dataset) => input.repositories.some((r) => { const s = input.coverage.get(r.id)?.get(dataset)?.status; return s === "complete" || s === "partial"; });

/** What is still missing for the viewer, computed only from what they may see. `complete` means nothing is missing. */
export function buildSetup(input: SetupInput): Setup {
  const mapped = input.repositories.some((r) => r.squad);
  const items: SetupItem[] = [
    { key: "repositories_mapped", label: "Map repositories to squads", done: mapped, detail: mapped ? "At least one repository is mapped to a squad." : input.repositories.length === 0 ? "No repositories are visible to you yet." : "No repository you can see is mapped to a squad, so squad filters have nothing to match." },
    { key: "production_environment", label: "Configure a production environment", done: input.productionEnvironments.length > 0, detail: input.productionEnvironments.length > 0 ? "A production environment is configured." : "No environment is classified as production, so deployment metrics stay Unknown." },
    { key: "deployments_data", label: "Fetch deployments data", done: hasData(input, "deployments"), detail: hasData(input, "deployments") ? "Deployment data has been fetched." : "No deployment data has been fetched for the repositories you can see." },
    { key: "incident_source", label: "Connect an incident source", done: hasData(input, "incidents"), detail: hasData(input, "incidents") ? "Incident data has been fetched." : "No incident data has been fetched, so change failure and recovery cannot be attributed." },
    { key: "ingestion_enabled", label: "Turn data ingestion on", done: input.ingestionEnabled, detail: input.ingestionEnabled ? "Ingestion is switched on." : "Ingestion is switched off; nothing is fetched from source systems." },
  ];
  const missing = items.filter((i) => !i.done).length;
  return { items, missing, complete: missing === 0 };
}
