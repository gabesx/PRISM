import { coverageFor, visibleRepositories } from "@/lib/delivery/coverage";
import { loadCiSummary } from "@/lib/delivery/cicd/load";
import { summaryOf } from "@/lib/delivery/dora/engine";
import { loadDora, loadEnvironmentConfig } from "@/lib/delivery/dora/load";
import { loadPrSummary } from "@/lib/delivery/prflow/load";
import { resolveRepositories, type Resolved, type ViewFilters } from "@/lib/delivery/prflow/params";
import type { DeliveryScope } from "@/lib/delivery/scope";
import { DATASETS } from "@/lib/delivery/types";
import { buildSetup, ciHeadline, coverageStrip, doraHeadline, prHeadline, type CiHeadline, type CoverageStripData, type DoraHeadline, type PrHeadline, type Section, type Setup } from "./headline";

// Composes the existing DORA, PR flow and CI loaders for the landing page. Nothing is recomputed. The three loads run concurrently and a failure
// in one becomes `{status:"error"}` for that section only. Everything is limited to the repositories the viewer may see.

export type Overview = {
  options: Resolved["options"];
  repositoryCount: number;
  dora: Section<DoraHeadline>;
  prs: Section<PrHeadline>;
  ci: Section<CiHeadline>;
  coverage: CoverageStripData;
  setup: Setup;
};
export type OverviewResult = { notFound: true } | { notFound: false; overview: Overview };

const fail = (what: string, e: unknown) => { console.error(`overview ${what} failed`, e); return { status: "error" as const, message: `Could not load ${what}.` }; };

export async function loadOverview(scope: DeliveryScope, f: ViewFilters, opts: { ingestionEnabled: boolean }, now: Date = new Date()): Promise<OverviewResult> {
  const resolved = await resolveRepositories(scope, f, now);
  // A repository or squad outside the viewer's scope is indistinguishable from one that does not exist.
  if (resolved.notFound || (f.squad !== null && !resolved.options.squads.includes(f.squad))) return { notFound: true };
  const ids = resolved.repos.map((r) => r.id);
  const visible = await visibleRepositories(scope, now);
  const visibleIds = visible.map((r) => r.id);
  const [dora, prs, ci, cov, env] = await Promise.all([
    loadDora(scope, { period: f.range, bucket: "week", repositoryId: f.repositoryId, squad: f.squad, service: null }, now).then((r) => doraHeadline(summaryOf(r.analysis) as Parameters<typeof doraHeadline>[0]), (e) => fail("DORA metrics", e)),
    loadPrSummary(scope, resolved, f, now, { bucket: "week" }).then((r) => prHeadline(r.summary), (e) => fail("pull request flow", e)),
    loadCiSummary(scope, resolved, f, now, { bucket: "week" }).then((r) => ciHeadline(r.summary), (e) => fail("CI health", e)),
    coverageFor(visibleIds, DATASETS),
    loadEnvironmentConfig(),
  ]);
  return {
    notFound: false,
    overview: {
      options: resolved.options, repositoryCount: ids.length, dora, prs, ci,
      coverage: coverageStrip(ids, cov),
      setup: buildSetup({ repositories: visible.map((r) => ({ id: r.id, squad: r.squad })), productionEnvironments: env.production, coverage: cov, ingestionEnabled: opts.ingestionEnabled }),
    },
  };
}
