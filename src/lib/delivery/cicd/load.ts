import { prisma } from "@/lib/db";
import { repoWhere, type DeliveryScope } from "../scope";
import { chunks, datasetCoverage, type Resolved, type ViewFilters } from "../prflow/params";
import { summarizeCi, type CiParams, type CiSummary, type JobInput, type RunInput, runRows, type Attempt } from "./engine";

// Database layer for CI/CD Health. Scope + filters are applied in every query; row counts are capped.

export const MAX_RUNS = 20_000;

export async function loadCiData(scope: DeliveryScope, resolved: Resolved, f: ViewFilters, workflow: string | null = null) {
  const ids = resolved.repos.map((r) => r.id);
  const coverage = await datasetCoverage(ids, "pipelines");
  const latestRunAt = new Map<number, Date | null>();
  if (ids.length === 0) return { runs: [] as RunInput[], jobs: [] as JobInput[], coverage, latestRunAt, truncated: false };
  const latest = await prisma.deliveryPipelineRun.groupBy({ by: ["repositoryId"], where: { AND: [repoWhere(scope), { repositoryId: { in: ids } }] }, _max: { createdAtSrc: true } });
  for (const l of latest) latestRunAt.set(l.repositoryId, l._max.createdAtSrc);
  const names = new Map(resolved.repos.map((r) => [r.id, r.fullName]));
  const rows = await prisma.deliveryPipelineRun.findMany({
    where: { AND: [repoWhere(scope), { repositoryId: { in: ids } }, { createdAtSrc: { gte: f.range.from, lt: f.range.to } }, workflow === null ? {} : { workflowName: workflow === "(unnamed workflow)" ? null : workflow }] },
    orderBy: [{ repositoryId: "asc" }, { createdAtSrc: "asc" }, { id: "asc" }],
    take: MAX_RUNS + 1,
  });
  const truncated = rows.length > MAX_RUNS;
  const kept = rows.slice(0, MAX_RUNS);
  const runs: RunInput[] = kept.map((r) => ({
    id: r.id, repositoryId: r.repositoryId, repository: names.get(r.repositoryId) ?? "", externalId: r.externalId, attempt: r.runAttempt, workflow: r.workflowName, headSha: r.headSha,
    branch: r.branch, event: r.event, status: r.status, conclusion: r.conclusion, createdAt: r.createdAtSrc, startedAt: r.startedAt, completedAt: r.completedAt,
  }));
  const jobs: JobInput[] = [];
  for (const part of chunks(kept.map((r) => r.id))) {
    const js = await prisma.deliveryPipelineJob.findMany({ where: { runId: { in: part } }, select: { runId: true, name: true, status: true, conclusion: true, createdAtSrc: true, startedAt: true, completedAt: true } });
    for (const j of js) jobs.push({ runId: j.runId, name: j.name, status: j.status, conclusion: j.conclusion, createdAt: j.createdAtSrc, startedAt: j.startedAt, completedAt: j.completedAt });
  }
  return { runs, jobs, coverage, latestRunAt, truncated };
}

export async function loadCiSummary(scope: DeliveryScope, resolved: Resolved, f: ViewFilters, asOf: Date, params: Partial<CiParams>): Promise<{ summary: CiSummary; truncated: boolean }> {
  const d = await loadCiData(scope, resolved, f);
  const summary = summarizeCi({ runs: d.runs, jobs: d.jobs, repositories: resolved.repos.map((r) => ({ id: r.id, fullName: r.fullName })), coverage: d.coverage, latestRunAt: d.latestRunAt, range: f.range, asOf, params });
  return { summary, truncated: d.truncated };
}

export async function loadCiAttempts(scope: DeliveryScope, resolved: Resolved, f: ViewFilters, asOf: Date, workflow: string | null): Promise<{ attempts: Attempt[]; truncated: boolean }> {
  const d = await loadCiData(scope, resolved, f, workflow);
  return { attempts: runRows({ runs: d.runs, jobs: d.jobs, repositories: resolved.repos.map((r) => ({ id: r.id, fullName: r.fullName })), coverage: d.coverage, range: f.range, asOf }), truncated: d.truncated };
}
