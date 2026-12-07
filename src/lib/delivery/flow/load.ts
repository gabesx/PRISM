import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { DATASETS, type Coverage, type Dataset } from "../types";
import { coverageFor, visibleRepositories, type VisibleRepository } from "../coverage";
import { DEFAULT_ENVIRONMENTS, parseEnvironmentConfig, type EnvironmentConfig } from "../environments";
import { repoWhere, type DeliveryScope } from "../scope";
import { linkChange, type Avail, type Change, type FlowAvailability, type FlowDeployment, type FlowEvent, type FlowIncident, type FlowRun } from "./link";

// Database side of the delivery flow. Every query is limited by the viewer's scope (repoWhere) so a hidden repository contributes nothing, and the
// cohort is capped: when the cap is reached `truncated` is true and aggregates say so.

export const ENVIRONMENTS_KEY = "delivery.environments.config";
export const COHORT_CAP = 5000;

export async function loadEnvironments(): Promise<{ env: EnvironmentConfig; configured: boolean }> {
  try {
    const raw = await getSetting<unknown>(ENVIRONMENTS_KEY);
    if (raw === undefined || raw === null) return { env: DEFAULT_ENVIRONMENTS, configured: false };
    const p = parseEnvironmentConfig(raw);
    return p.ok ? { env: p.config, configured: p.config.production.length > 0 } : { env: DEFAULT_ENVIRONMENTS, configured: false };
  } catch {
    return { env: DEFAULT_ENVIRONMENTS, configured: false };
  }
}

export function chunk<T>(xs: T[], n = 1000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

const WHY: Record<Dataset, string> = {
  pull_requests: "Pull request data was never fetched for this repository",
  commits: "Commit data was never fetched for this repository",
  pipelines: "No pipeline data has been fetched for this repository",
  deployments: "No deployment data has been fetched for this repository",
  incidents: "No incident source is connected",
};
/** A coverage row supports a claim only when a fetch succeeded (complete or partial). Missing, failed and unavailable coverage supports none. */
export function availOf(c: Coverage | undefined, dataset: Dataset): Avail {
  if (!c || c.status === "none") return { ok: false, reason: `${WHY[dataset]}, so this is Unknown.` };
  if (c.status === "failed" || c.status === "unavailable") return { ok: false, reason: `The last ${dataset.replace("_", " ")} fetch ${c.status === "failed" ? "failed" : "was unavailable"}, so this is Unknown.` };
  return { ok: true };
}

/** Incident coverage is often per source (source:<name>) rather than per repository; a repository row wins, else the best source row. */
export async function incidentCoverage(repositoryIds: number[], cov: Map<number, Map<Dataset, Coverage>>): Promise<Map<number, Coverage>> {
  const rows = await prisma.deliverySourceCoverage.findMany({ where: { dataset: "incidents", scopeKey: { startsWith: "source:" } } });
  const toCov = (r: (typeof rows)[number]): Coverage => ({ dataset: "incidents", status: r.status as Coverage["status"], coveredFrom: r.coveredFrom, coveredTo: r.coveredTo, lastSuccessAt: r.lastSuccessAt, itemCount: r.itemCount });
  const rank = (c: Coverage) => (c.status === "complete" ? 2 : c.status === "partial" ? 1 : 0);
  const best = rows.map(toCov).sort((a, b) => rank(b) - rank(a) || (b.lastSuccessAt?.getTime() ?? 0) - (a.lastSuccessAt?.getTime() ?? 0))[0];
  const out = new Map<number, Coverage>();
  for (const id of repositoryIds) {
    const own = cov.get(id)?.get("incidents");
    const c = own && own.status !== "none" ? own : best ?? own;
    if (c) out.set(id, c);
  }
  return out;
}

export type FlowLoad = {
  repositories: VisibleRepository[];
  env: EnvironmentConfig;
  productionConfigured: boolean;
  coverage: Map<number, Map<Dataset, Coverage>>;
  incidentCov: Map<number, Coverage>;
  availability: Map<number, FlowAvailability>;
  changes: Change[];
  truncated: boolean;
};

export type FlowOptions = { from: Date; to: Date; cohort: "created" | "merged"; repositoryId?: number | null };

export async function loadFlow(scope: DeliveryScope, o: FlowOptions, now = new Date()): Promise<FlowLoad> {
  const all = await visibleRepositories(scope, now);
  const repositories = o.repositoryId ? all.filter((r) => r.id === o.repositoryId) : all;
  const ids = repositories.map((r) => r.id);
  const [{ env, configured }, coverage] = await Promise.all([loadEnvironments(), coverageFor(ids, DATASETS)]);
  const incidentCov = await incidentCoverage(ids, coverage);
  const availability = new Map<number, FlowAvailability>();
  for (const r of repositories) {
    const c = coverage.get(r.id);
    availability.set(r.id, { events: availOf(c?.get("pull_requests"), "pull_requests"), pipelines: availOf(c?.get("pipelines"), "pipelines"), deployments: availOf(c?.get("deployments"), "deployments"), incidents: availOf(incidentCov.get(r.id), "incidents") });
  }
  const base: FlowLoad = { repositories, env, productionConfigured: configured, coverage, incidentCov, availability, changes: [], truncated: false };
  if (ids.length === 0) return base;

  const field = o.cohort === "created" ? "createdAtSrc" : "mergedAt";
  const prs = await prisma.deliveryPullRequest.findMany({
    where: { ...repoWhere(scope), repositoryId: { in: ids }, [field]: { gte: o.from, lt: o.to } },
    orderBy: [{ [field]: "desc" }, { id: "desc" }], take: COHORT_CAP + 1,
    include: {
      events: { where: { kind: { in: ["opened", "review_submitted", "commented"] } }, select: { kind: true, actorHandle: true, actorIsBot: true, reviewState: true, occurredAt: true } },
      commits: { select: { commit: { select: { sha: true } } } },
      issues: { select: { issueKey: true, jiraKnown: true, evidence: true } },
    },
  });
  const truncated = prs.length > COHORT_CAP;
  const cohort = prs.slice(0, COHORT_CAP);
  const names = new Map(repositories.map((r) => [r.id, r.fullName]));

  const shas = [...new Set(cohort.flatMap((p) => [p.headSha, p.mergeCommitSha, ...p.commits.map((c) => c.commit.sha)]).filter((s): s is string => !!s))];
  const runsByRepo = new Map<number, FlowRun[]>();
  for (const part of chunk(shas)) {
    const rows = await prisma.deliveryPipelineRun.findMany({ where: { repositoryId: { in: ids }, headSha: { in: part } }, select: { repositoryId: true, externalId: true, runAttempt: true, workflowName: true, headSha: true, status: true, conclusion: true, completedAt: true } });
    for (const r of rows) runsByRepo.set(r.repositoryId, [...(runsByRepo.get(r.repositoryId) ?? []), r]);
  }

  const depCommits: { deploymentId: number; sha: string; evidence: string; repositoryId: number }[] = [];
  for (const part of chunk(shas)) {
    const rows = await prisma.deliveryDeploymentCommit.findMany({ where: { sha: { in: part }, deployment: { repositoryId: { in: ids } } }, select: { deploymentId: true, sha: true, evidence: true, deployment: { select: { repositoryId: true } } } });
    for (const r of rows) depCommits.push({ deploymentId: r.deploymentId, sha: r.sha, evidence: r.evidence, repositoryId: r.deployment.repositoryId });
  }
  const depIds = [...new Set(depCommits.map((d) => d.deploymentId))];
  const depsByRepo = new Map<number, FlowDeployment[]>();
  const incidentIds = new Set<number>();
  for (const part of chunk(depIds)) {
    const rows = await prisma.deliveryDeployment.findMany({ where: { id: { in: part } }, select: { id: true, repositoryId: true, environmentRaw: true, createdAtSrc: true, statuses: { select: { state: true, occurredAt: true } }, incidents: { select: { incidentId: true, evidence: true, qualifying: true } } } });
    for (const d of rows) {
      for (const l of d.incidents) incidentIds.add(l.incidentId);
      const fd: FlowDeployment = { id: d.id, environmentRaw: d.environmentRaw, createdAt: d.createdAtSrc, statuses: d.statuses, commits: depCommits.filter((c) => c.deploymentId === d.id).map((c) => ({ sha: c.sha, evidence: c.evidence })), incidentLinks: d.incidents };
      depsByRepo.set(d.repositoryId, [...(depsByRepo.get(d.repositoryId) ?? []), fd]);
    }
  }
  const incidents = new Map<number, FlowIncident>();
  for (const part of chunk([...incidentIds])) {
    for (const i of await prisma.deliveryIncident.findMany({ where: { id: { in: part } }, select: { id: true, source: true, externalId: true, openedAt: true, resolvedAt: true } })) incidents.set(i.id, i);
  }

  const changes = cohort.map((p) =>
    linkChange({
      pr: { id: p.id, repositoryId: p.repositoryId, repository: names.get(p.repositoryId) ?? String(p.repositoryId), number: p.number, title: p.title, authorHandle: p.authorHandle, state: p.state, headSha: p.headSha, mergeCommitSha: p.mergeCommitSha, createdAt: p.createdAtSrc, mergedAt: p.mergedAt, evidence: p.evidence },
      events: p.events as FlowEvent[], commitShas: p.commits.map((c) => c.commit.sha), issueLinks: p.issues,
      runs: runsByRepo.get(p.repositoryId) ?? [], deployments: depsByRepo.get(p.repositoryId) ?? [], incidents,
      availability: availability.get(p.repositoryId) as FlowAvailability, env,
    }),
  );
  return { ...base, changes, truncated };
}
