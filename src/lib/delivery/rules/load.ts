import { prisma } from "@/lib/db";
import { coverageFor, visibleRepositories } from "../coverage";
import { classifyEnvironment } from "../environments";
import { availOf, COHORT_CAP, incidentCoverage, loadEnvironments, loadFlow } from "../flow/load";
import { firstQualifyingReview, type FlowEvent } from "../flow/link";
import { repoWhere, type DeliveryScope } from "../scope";
import { DATASETS, type Dataset } from "../types";
import {
  lookbackDays, type CoverageFact, type DeliveryRuleInputs, type DeliveryRulesConfig, type DeploymentFact, type IncidentFact, type MergedChangeFact, type PrFact, type RepoInputs, type RunFact,
} from "./engine";

// Builds the pure engine's inputs from the tables, limited to the viewer's repositories (repoWhere on every query). Only data the ENABLED rules need
// is read; with every rule off nothing is read at all. These helpers compute what the rules need privately: they do not import the metric engines.

const DAY = 86_400_000;
const enabled = (c: DeliveryRulesConfig, ...ids: (keyof DeliveryRulesConfig["rules"])[]) => ids.some((i) => c.rules[i].enabled);

export async function loadRuleInputs(scope: DeliveryScope, config: DeliveryRulesConfig, asOf: Date): Promise<DeliveryRuleInputs> {
  if (!enabled(config, ...(Object.keys(config.rules) as (keyof DeliveryRulesConfig["rules"])[]))) return { repos: [] };
  const repositories = await visibleRepositories(scope, asOf);
  const ids = repositories.map((r) => r.id);
  if (ids.length === 0) return { repos: [] };
  const lookback = Math.max(lookbackDays(config), 1);
  const start = new Date(asOf.getTime() - lookback * DAY);
  const [{ env, configured }, coverage, repoRows] = await Promise.all([
    loadEnvironments(), coverageFor(ids, DATASETS),
    prisma.scmRepository.findMany({ where: { id: { in: ids } }, select: { id: true, defaultBranch: true } }),
  ]);
  const incCov = await incidentCoverage(ids, coverage);
  const defaultBranch = new Map(repoRows.map((r) => [r.id, r.defaultBranch]));
  const covOf = (id: number, d: Dataset): CoverageFact | null => {
    const c = d === "incidents" ? incCov.get(id) : coverage.get(id)?.get(d);
    return c ? { status: c.status, lastSuccessAt: c.lastSuccessAt } : null;
  };

  // pull requests: created or merged in the look-back, plus every open one
  const prsBy = new Map<number, PrFact[]>();
  if (enabled(config, "delivery_long_review_wait", "delivery_aging_unmerged_prs", "delivery_throughput_decline")) {
    const rows = await prisma.deliveryPullRequest.findMany({
      where: { ...repoWhere(scope), repositoryId: { in: ids }, OR: [{ state: "open" }, { createdAtSrc: { gte: start, lt: asOf } }, { mergedAt: { gte: start, lt: asOf } }] },
      orderBy: [{ createdAtSrc: "desc" }, { id: "desc" }], take: COHORT_CAP,
      select: { repositoryId: true, number: true, state: true, isDraft: true, authorHandle: true, createdAtSrc: true, mergedAt: true, events: { where: { kind: { in: ["review_submitted", "commented"] } }, select: { kind: true, actorHandle: true, actorIsBot: true, reviewState: true, occurredAt: true } }, issues: { where: { jiraKnown: true }, select: { issueKey: true } } },
    });
    for (const p of rows) {
      const review = firstQualifyingReview({ authorHandle: p.authorHandle, createdAt: p.createdAtSrc }, p.events as FlowEvent[]);
      const fact: PrFact = { number: p.number, state: p.state as PrFact["state"], isDraft: p.isDraft, createdAt: p.createdAtSrc, mergedAt: p.mergedAt, firstReviewAt: review?.occurredAt ?? null, issueKeys: p.issues.map((i) => i.issueKey) };
      prsBy.set(p.repositoryId, [...(prsBy.get(p.repositoryId) ?? []), fact]);
    }
  }

  // pipelines: all attempts completed in the look-back
  const runsBy = new Map<number, RunFact[]>();
  if (enabled(config, "delivery_repeated_pipeline_failures", "delivery_pipeline_duration_increase")) {
    const rows = await prisma.deliveryPipelineRun.findMany({
      where: { ...repoWhere(scope), repositoryId: { in: ids }, createdAtSrc: { gte: start, lt: asOf } },
      orderBy: [{ createdAtSrc: "desc" }, { id: "desc" }], take: COHORT_CAP * 4,
      select: { repositoryId: true, workflowName: true, branch: true, status: true, conclusion: true, startedAt: true, completedAt: true },
    });
    for (const r of rows) runsBy.set(r.repositoryId, [...(runsBy.get(r.repositoryId) ?? []), { workflow: r.workflowName ?? "(unnamed workflow)", branch: r.branch, status: r.status, conclusion: r.conclusion, startedAt: r.startedAt, completedAt: r.completedAt }]);
  }

  // merge -> production evidence: the same linking as the Flow view (own helper), cohort = merged in the deployment-delay window
  const mergesBy = new Map<number, MergedChangeFact[]>();
  if (enabled(config, "delivery_deployment_delay")) {
    const W = config.rules.delivery_deployment_delay.windowDays ?? 30;
    const flow = await loadFlow(scope, { from: new Date(asOf.getTime() - W * DAY), to: asOf, cohort: "merged" }, asOf);
    for (const c of flow.changes) {
      const d = c.durations.mergeToProduction;
      mergesBy.set(c.repositoryId, [...(mergesBy.get(c.repositoryId) ?? []), { number: c.number, mergedAt: new Date(c.mergedAt as string), deployDelayHours: d.status === "ok" ? d.value : null, excludedCode: d.status === "ok" ? null : d.code }]);
    }
  }

  // production deployments and their outcome
  const depsBy = new Map<number, DeploymentFact[]>();
  if (enabled(config, "delivery_high_change_failure_rate")) {
    const rows = await prisma.deliveryDeployment.findMany({
      where: { ...repoWhere(scope), repositoryId: { in: ids }, createdAtSrc: { gte: start, lt: asOf } },
      orderBy: [{ createdAtSrc: "desc" }, { id: "desc" }], take: COHORT_CAP,
      select: { id: true, repositoryId: true, environmentRaw: true, createdAtSrc: true, statuses: { select: { state: true, occurredAt: true } }, incidents: { select: { qualifying: true } } },
    });
    for (const d of rows) {
      if (classifyEnvironment(d.environmentRaw, env) !== "production") continue;
      const last = d.statuses.filter((s) => ["success", "failure", "error"].includes(s.state) && s.occurredAt < asOf).sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())[0];
      depsBy.set(d.repositoryId, [...(depsBy.get(d.repositoryId) ?? []), { id: d.id, at: d.createdAtSrc, terminal: (last?.state as DeploymentFact["terminal"]) ?? null, qualifyingIncident: d.incidents.some((i) => i.qualifying) }]);
    }
  }

  // incidents attributed to a repository: its own repository id, or a qualifying link to one of its production deployments
  const incBy = new Map<number, Map<number, IncidentFact>>();
  if (enabled(config, "delivery_long_recovery")) {
    const open = { OR: [{ openedAt: { gte: start, lt: asOf } }, { resolvedAt: null }] };
    const direct = await prisma.deliveryIncident.findMany({ where: { repositoryId: { in: ids }, ...open }, take: COHORT_CAP, orderBy: { id: "asc" }, select: { id: true, repositoryId: true, source: true, externalId: true, openedAt: true, resolvedAt: true } });
    const links = await prisma.deliveryIncidentDeployment.findMany({ where: { qualifying: true, deployment: { repositoryId: { in: ids } }, incident: open }, take: COHORT_CAP, orderBy: [{ incidentId: "asc" }, { deploymentId: "asc" }], select: { deployment: { select: { repositoryId: true, environmentRaw: true } }, incident: { select: { id: true, source: true, externalId: true, openedAt: true, resolvedAt: true } } } });
    const put = (repoId: number, i: { id: number; source: string; externalId: string; openedAt: Date; resolvedAt: Date | null }) => {
      const m = incBy.get(repoId) ?? new Map<number, IncidentFact>();
      m.set(i.id, { ref: `${i.source}/${i.externalId}`, openedAt: i.openedAt, resolvedAt: i.resolvedAt });
      incBy.set(repoId, m);
    };
    for (const i of direct) if (i.repositoryId !== null) put(i.repositoryId, i);
    for (const l of links) if (classifyEnvironment(l.deployment.environmentRaw, env) === "production") put(l.deployment.repositoryId, l.incident);
  }

  const repos: RepoInputs[] = repositories.map((r) => {
    const av = (d: Dataset) => availOf(d === "incidents" ? incCov.get(r.id) : coverage.get(r.id)?.get(d), d);
    return {
      repositoryId: r.id, repository: r.fullName,
      coverage: Object.fromEntries(DATASETS.map((d) => [d, covOf(r.id, d)])) as RepoInputs["coverage"],
      pullRequests: { avail: av("pull_requests"), items: prsBy.get(r.id) ?? [] },
      pipelines: { avail: av("pipelines"), defaultBranch: defaultBranch.get(r.id) ?? null, runs: runsBy.get(r.id) ?? [] },
      merges: { avail: av("deployments"), productionConfigured: configured, items: mergesBy.get(r.id) ?? [] },
      deployments: { avail: av("deployments"), productionConfigured: configured, items: depsBy.get(r.id) ?? [] },
      incidents: { avail: av("incidents"), items: [...(incBy.get(r.id)?.values() ?? [])] },
    };
  });
  return { repos };
}
