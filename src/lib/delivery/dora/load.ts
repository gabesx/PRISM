import { prisma } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import { coverageFor, coverageSupports, visibleRepositories } from "@/lib/delivery/coverage";
import { DEFAULT_ENVIRONMENTS, parseEnvironmentConfig, type EnvironmentConfig } from "@/lib/delivery/environments";
import { canSeeRepo, repoWhere, showAuthor, type DeliveryScope } from "@/lib/delivery/scope";
import type { Coverage, Dataset, DateRange } from "@/lib/delivery/types";
import {
  analyzeDora, type Bucket, type CommitInput, type DeploymentInput, type DoraAnalysis, type DoraInput, type IncidentInput, type IncidentLinkInput, type PullRequestInput, type RepoInput, type Support,
} from "./engine";

// Bounded, scoped loader for the DORA page. Every query carries the viewer's repository scope AND the explicit id list of the repositories in
// view (after the repository/squad filters); nothing outside the scope is read, so totals, buckets, filter options and exclusion counts cannot
// reveal hidden repositories. Row caps set `truncated`, which the engine turns into an incomplete evidence class.

export const LIMITS = { deployments: 5000, commitsPerDeployment: 1000, commits: 20_000, pullRequests: 5000, shas: 10_000, prCommits: 500, services: 200 } as const;
export const MAX_DAYS = 366;
export const UNMAPPED = "__unmapped__";

export class DoraFilterError extends Error {
  readonly status = 404;
}

export type DoraQuery = { period: DateRange; bucket: Bucket; repositoryId: number | null; squad: string | null; service: string | null };
export type DoraOptions = {
  repositories: { id: number; name: string; squad: string | null }[];
  squads: string[];
  hasUnmapped: boolean;
  services: string[];
};
export type DoraLoad = { analysis: DoraAnalysis; options: DoraOptions; repositoryCount: number };

export async function loadEnvironmentConfig(): Promise<EnvironmentConfig> {
  try {
    const parsed = parseEnvironmentConfig(await getSetting<unknown>("delivery.environments.config"));
    return parsed.ok ? parsed.config : DEFAULT_ENVIRONMENTS;
  } catch {
    return DEFAULT_ENVIRONMENTS; // unreadable setting: nothing is production
  }
}

const SUPPORT_DATASETS: Dataset[] = ["deployments", "incidents", "commits", "pull_requests"];
const sup = (c: Coverage | undefined, p: DateRange): Support => coverageSupports(c, p);

export async function loadDora(scope: DeliveryScope, q: DoraQuery, now: Date = new Date()): Promise<DoraLoad> {
  const days = (q.period.to.getTime() - q.period.from.getTime()) / 86_400_000;
  if (!(days > 0) || days > MAX_DAYS) throw new Error("The period must be between 1 and 366 days.");
  const visible = await visibleRepositories(scope, now);
  const squads = [...new Set(visible.map((r) => r.squad).filter((s): s is string => !!s))].sort((a, b) => a.localeCompare(b));
  const options: DoraOptions = {
    repositories: visible.map((r) => ({ id: r.id, name: r.fullName, squad: r.squad })),
    squads,
    hasUnmapped: visible.some((r) => !r.squad),
    services: [],
  };
  // A repository, squad or service the viewer cannot see is indistinguishable from one that does not exist.
  if (q.repositoryId !== null && !visible.some((r) => r.id === q.repositoryId)) throw new DoraFilterError("Repository not found.");
  if (q.squad !== null && q.squad !== UNMAPPED && !squads.includes(q.squad)) throw new DoraFilterError("Squad not found.");
  if (q.squad === UNMAPPED && !options.hasUnmapped) throw new DoraFilterError("Squad not found.");
  const inView = visible.filter((r) => (q.repositoryId === null || r.id === q.repositoryId) && (q.squad === null || (q.squad === UNMAPPED ? !r.squad : r.squad === q.squad)));
  const ids = inView.map((r) => r.id);
  const env = await loadEnvironmentConfig();
  const scoped = { AND: [repoWhere(scope), { repositoryId: { in: ids } }] };
  const cov = await coverageFor(ids, SUPPORT_DATASETS);
  const repos: RepoInput[] = inView.map((r) => {
    const c = cov.get(r.id);
    return {
      id: r.id, name: r.fullName, squad: r.squad,
      deployments: sup(c?.get("deployments"), q.period), incidents: sup(c?.get("incidents"), q.period), commits: sup(c?.get("commits"), q.period), pullRequests: sup(c?.get("pull_requests"), q.period),
      deploymentsWindow: { from: c?.get("deployments")?.coveredFrom ?? null, to: c?.get("deployments")?.coveredTo ?? null },
    };
  });
  const base = { period: q.period, asOf: now, bucket: q.bucket, env, repos, serviceFiltered: q.service !== null };
  if (ids.length === 0) return { analysis: analyzeDora({ ...base, deployments: [], commits: [], pullRequests: [], incidents: [], links: [], truncated: false }), options, repositoryCount: 0 };

  let truncated = false;
  const { from, to } = q.period;
  const serviceWhere = q.service !== null ? { service: q.service } : {};
  const depSelect = {
    id: true, repositoryId: true, externalId: true, service: true, environmentRaw: true, sha: true, createdAtSrc: true, rollbackOfExternalId: true,
    statuses: { select: { state: true, occurredAt: true } },
  } as const;
  const rows = await prisma.deliveryDeployment.findMany({
    where: { AND: [scoped, serviceWhere, { OR: [{ createdAtSrc: { gte: from, lt: to } }, { statuses: { some: { occurredAt: { gte: from, lt: to } } } }] }] },
    select: { ...depSelect, commits: { select: { sha: true, evidence: true }, orderBy: { sha: "asc" }, take: LIMITS.commitsPerDeployment } },
    orderBy: [{ createdAtSrc: "desc" }, { id: "desc" }],
    take: LIMITS.deployments + 1,
  });
  if (rows.length > LIMITS.deployments) { truncated = true; rows.pop(); }
  if (rows.some((r) => r.commits.length >= LIMITS.commitsPerDeployment)) truncated = true;

  // Earlier deployments that carried the same commits decide where a change really entered production.
  let shas = [...new Set(rows.flatMap((r) => r.commits.map((c) => c.sha)))];
  if (shas.length > LIMITS.shas) { truncated = true; shas = shas.slice(0, LIMITS.shas); }
  const prior = shas.length === 0 ? [] : await prisma.deliveryDeployment.findMany({
    where: { AND: [scoped, serviceWhere, { id: { notIn: rows.map((r) => r.id) } }, { createdAtSrc: { lt: to } }, { commits: { some: { sha: { in: shas } } } }] },
    select: { ...depSelect, commits: { where: { sha: { in: shas } }, select: { sha: true, evidence: true } } },
    orderBy: { id: "asc" },
    take: LIMITS.deployments + 1,
  });
  if (prior.length > LIMITS.deployments) { truncated = true; prior.pop(); }
  const allDeps = [...rows, ...prior];
  const depIds = allDeps.map((d) => d.id);

  const deployments: DeploymentInput[] = allDeps.map((d) => ({
    id: d.id, repositoryId: d.repositoryId, externalId: d.externalId, service: d.service, environmentRaw: d.environmentRaw, sha: d.sha, createdAt: d.createdAtSrc,
    rollbackOfExternalId: d.rollbackOfExternalId, statuses: d.statuses.map((s) => ({ state: s.state, at: s.occurredAt })), commits: d.commits,
  }));

  const allShas = [...new Set([...shas, ...prior.flatMap((p) => p.commits.map((c) => c.sha))])].slice(0, LIMITS.shas);
  const periodCommitsWhere = q.service === null ? [{ committedAt: { gte: from, lt: to } }] : [];
  const commitRows = await prisma.deliveryCommit.findMany({
    where: { AND: [scoped, { OR: [...(allShas.length ? [{ sha: { in: allShas } }] : []), ...periodCommitsWhere] }] },
    select: { repositoryId: true, sha: true, committedAt: true, subject: true, authorHandle: true },
    orderBy: [{ repositoryId: "asc" }, { sha: "asc" }],
    take: LIMITS.commits + 1,
  });
  if (commitRows.length > LIMITS.commits) { truncated = true; commitRows.pop(); }

  const prWhere = [...(q.service === null ? [{ mergedAt: { gte: from, lt: to } }] : []), ...(allShas.length ? [{ mergeCommitSha: { in: allShas } }, { commits: { some: { commit: { sha: { in: allShas } } } } }] : [])];
  const prRows = prWhere.length === 0 ? [] : await prisma.deliveryPullRequest.findMany({
    where: { AND: [scoped, { OR: prWhere }] },
    select: { id: true, repositoryId: true, number: true, title: true, authorHandle: true, mergeCommitSha: true, commits: { select: { commit: { select: { repositoryId: true, sha: true, committedAt: true, subject: true, authorHandle: true } } }, take: LIMITS.prCommits } },
    orderBy: [{ repositoryId: "asc" }, { number: "asc" }],
    take: LIMITS.pullRequests + 1,
  });
  if (prRows.length > LIMITS.pullRequests) { truncated = true; prRows.pop(); }
  if (prRows.some((p) => p.commits.length >= LIMITS.prCommits)) truncated = true;

  const commitMap = new Map<string, CommitInput>();
  const addCommit = (c: CommitInput) => commitMap.set(`${c.repositoryId}:${c.sha}`, c);
  for (const c of commitRows) addCommit(c);
  for (const p of prRows) for (const l of p.commits) addCommit(l.commit);
  // Merge commits of the PRs found may not be among the rows above.
  const missingMerge = prRows.filter((p) => p.mergeCommitSha && !commitMap.has(`${p.repositoryId}:${p.mergeCommitSha}`));
  if (missingMerge.length > 0) {
    const extra = await prisma.deliveryCommit.findMany({
      where: { AND: [scoped, { sha: { in: missingMerge.map((p) => p.mergeCommitSha as string) } }] },
      select: { repositoryId: true, sha: true, committedAt: true, subject: true, authorHandle: true },
      take: LIMITS.pullRequests,
    });
    for (const c of extra) addCommit(c);
  }
  const pullRequests: PullRequestInput[] = prRows.map((p) => ({ id: p.id, repositoryId: p.repositoryId, number: p.number, title: p.title, authorHandle: p.authorHandle, mergeCommitSha: p.mergeCommitSha, commitShas: p.commits.map((l) => l.commit.sha) }));

  // Incident links of the deployments in view. An incident whose own repository is hidden keeps its existence (it is linked to a visible
  // deployment) but loses its title.
  const linkRows = depIds.length === 0 ? [] : await prisma.deliveryIncidentDeployment.findMany({
    where: { deploymentId: { in: depIds } },
    select: { incidentId: true, deploymentId: true, evidence: true, qualifying: true, incident: { select: { id: true, title: true, severity: true, status: true, openedAt: true, resolvedAt: true, repositoryId: true } } },
    orderBy: [{ deploymentId: "asc" }, { incidentId: "asc" }],
    take: 20_000,
  });
  const incidents = new Map<number, IncidentInput>();
  for (const l of linkRows) {
    const i = l.incident;
    const hidden = i.repositoryId !== null && !canSeeRepo(scope, i.repositoryId);
    incidents.set(i.id, { id: i.id, title: hidden ? null : i.title, severity: i.severity, status: i.status, openedAt: i.openedAt, resolvedAt: i.resolvedAt });
  }
  const links: IncidentLinkInput[] = linkRows.map((l) => ({ incidentId: l.incidentId, deploymentId: l.deploymentId, evidence: l.evidence, qualifying: l.qualifying }));

  const input: DoraInput = { ...base, deployments, commits: [...commitMap.values()], pullRequests, incidents: [...incidents.values()], links, truncated };
  const analysis = analyzeDora(input);

  // Service filter options: only services seen in the repositories in view (never from the viewer's hidden ones).
  const svc = await prisma.deliveryDeployment.findMany({
    where: { AND: [repoWhere(scope), { repositoryId: { in: visible.map((r) => r.id) } }, { service: { not: null } }, { createdAtSrc: { gte: from, lt: to } }] },
    select: { service: true }, distinct: ["service"], orderBy: { service: "asc" }, take: LIMITS.services,
  });
  options.services = svc.map((s) => s.service as string);
  return { analysis, options, repositoryCount: ids.length };
}

/** Applies author visibility to evidence rows: a handle only the viewer may see by name is shown, every other becomes null. */
export function withVisibleAuthors<T extends { author: string | null }>(scope: DeliveryScope, rows: T[]): T[] {
  return rows.map((r) => ({ ...r, author: showAuthor(scope, r.author) }));
}
