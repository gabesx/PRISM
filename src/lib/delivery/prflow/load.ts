import { prisma } from "@/lib/db";
import { repoWhere, type DeliveryScope } from "../scope";
import { coverageFor } from "../coverage";
import { analyzePrs, summarizePrFlow, type PrAnalysis, type PrCommitInput, type PrEventInput, type PrFlowParams, type PrFlowSummary, type PrInput, type RepoCoverage } from "./engine";
import { chunks, type ViewFilters, type Resolved } from "./params";

// Database layer for PR & Review Flow. Every query is limited by the viewer's repository scope AND the resolved filters; row counts are capped.

export const MAX_PRS = 10_000;

export type LoadedPrs = { prs: PrInput[]; events: PrEventInput[]; commits: PrCommitInput[]; coverage: Map<number, RepoCoverage>; truncated: boolean };

export async function loadPrData(scope: DeliveryScope, resolved: Resolved, f: ViewFilters, asOf: Date): Promise<LoadedPrs> {
  const ids = resolved.repos.map((r) => r.id);
  const cov = await coverageFor(ids, ["pull_requests", "commits"]);
  const coverage = new Map<number, RepoCoverage>(ids.map((id) => [id, { pullRequests: cov.get(id)?.get("pull_requests"), commits: cov.get(id)?.get("commits") }]));
  if (ids.length === 0) return { prs: [], events: [], commits: [], coverage, truncated: false };
  const names = new Map(resolved.repos.map((r) => [r.id, r.fullName]));
  const rows = await prisma.deliveryPullRequest.findMany({
    where: {
      AND: [repoWhere(scope), { repositoryId: { in: ids } }],
      OR: [{ createdAtSrc: { gte: f.range.from, lt: f.range.to } }, { mergedAt: { gte: f.range.from, lt: f.range.to } }, { closedAt: { gte: f.range.from, lt: f.range.to } }, { state: "open", createdAtSrc: { lt: asOf } }],
    },
    orderBy: [{ repositoryId: "asc" }, { number: "asc" }],
    take: MAX_PRS + 1,
  });
  const truncated = rows.length > MAX_PRS;
  const kept = rows.slice(0, MAX_PRS);
  const prs: PrInput[] = kept.map((p) => ({
    id: p.id, repositoryId: p.repositoryId, repository: names.get(p.repositoryId) ?? "", number: p.number, title: p.title, authorHandle: p.authorHandle, state: p.state,
    isDraft: p.isDraft, mergeCommitSha: p.mergeCommitSha, createdAt: p.createdAtSrc, mergedAt: p.mergedAt, closedAt: p.closedAt, additions: p.additions, deletions: p.deletions,
  }));
  const events: PrEventInput[] = [];
  const commits: PrCommitInput[] = [];
  for (const part of chunks(kept.map((p) => p.id))) {
    const ev = await prisma.deliveryPrEvent.findMany({ where: { pullRequestId: { in: part } }, select: { pullRequestId: true, kind: true, actorHandle: true, actorIsBot: true, reviewState: true, occurredAt: true } });
    for (const e of ev) events.push(e);
    const links = await prisma.deliveryPrCommit.findMany({ where: { pullRequestId: { in: part } }, select: { pullRequestId: true, commit: { select: { sha: true, committedAt: true } } } });
    for (const l of links) commits.push({ pullRequestId: l.pullRequestId, sha: l.commit.sha, committedAt: l.commit.committedAt });
  }
  return { prs, events, commits, coverage, truncated };
}

export async function loadPrSummary(scope: DeliveryScope, resolved: Resolved, f: ViewFilters, asOf: Date, params: Partial<PrFlowParams>): Promise<{ summary: PrFlowSummary; truncated: boolean }> {
  const data = await loadPrData(scope, resolved, f, asOf);
  const summary = summarizePrFlow({ prs: data.prs, events: data.events, commits: data.commits, repositories: resolved.repos.map((r) => ({ id: r.id, fullName: r.fullName })), coverage: data.coverage, range: f.range, asOf, params });
  return { summary, truncated: data.truncated };
}

export async function loadPrAnalyses(scope: DeliveryScope, resolved: Resolved, f: ViewFilters, asOf: Date): Promise<{ analyses: PrAnalysis[]; truncated: boolean }> {
  const data = await loadPrData(scope, resolved, f, asOf);
  return { analyses: analyzePrs({ prs: data.prs, events: data.events, commits: data.commits, repositories: resolved.repos.map((r) => ({ id: r.id, fullName: r.fullName })), coverage: data.coverage, asOf }), truncated: data.truncated };
}
