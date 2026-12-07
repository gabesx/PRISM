import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { Dataset } from "../types";
import type { NormalizedCommit, NormalizedDeployment, NormalizedPipelineRun, NormalizedPullRequest } from "./contracts";
import { extractLinks } from "./links";

// Idempotent persistence of normalized delivery records. Rules:
//  * Every write is keyed by the schema's unique constraints, so a replay finds the same rows. A replay changes nothing except ingested_at
//    (and last_run_id on PRs): immutable children (events, statuses, commits, links) are inserted with skipDuplicates and never touched again.
//  * Events and statuses are NEVER deleted and never rewritten from the current state of the PR/deployment. A PR that is reopened gains a
//    `reopened` event; its earlier `closed` event stays.
//  * A PR/run row is only overwritten by data that is at least as new (PR: source_updated_at; run/job: a completed row never regresses to
//    queued/in_progress), so replaying a stale page cannot move state backwards.
//  * Source timestamps (created_at_src, merged_at, occurred_at, ...) are stored as the source gave them; ingested_at is set by us.
//  * Jira keys are linked only when they match the exact key pattern; jira_known = the key exists in jira_issue_identity right now.

export type StoreCtx = { runId: number | null; now: Date };
type Tx = Prisma.TransactionClient;
export type PrStoreResult = { created: boolean; eventsNew: number; commitsNew: number; linksNew: number };

async function ensureCommits(tx: Tx, repositoryId: number, commits: NormalizedCommit[], now: Date): Promise<{ ids: Map<string, number>; created: number }> {
  if (commits.length === 0) return { ids: new Map(), created: 0 };
  const uniq = [...new Map(commits.map((c) => [c.sha, c])).values()];
  const r = await tx.deliveryCommit.createMany({
    data: uniq.map((c) => ({ repositoryId, sha: c.sha, authoredAt: c.authoredAt, committedAt: c.committedAt, authorHandle: c.authorHandle, subject: c.subject, ingestedAt: now })),
    skipDuplicates: true,
  });
  const rows = await tx.deliveryCommit.findMany({ where: { repositoryId, sha: { in: uniq.map((c) => c.sha) } }, select: { id: true, sha: true } });
  return { ids: new Map(rows.map((x) => [x.sha, x.id])), created: r.count };
}

export async function storePullRequest(repositoryId: number, pr: NormalizedPullRequest, ctx: StoreCtx): Promise<PrStoreResult> {
  return prisma.$transaction(async (tx) => {
    const data = {
      externalId: pr.externalId, title: pr.title?.slice(0, 500) ?? null, authorHandle: pr.authorHandle?.slice(0, 100) ?? null, state: pr.state, isDraft: pr.isDraft,
      baseBranch: pr.baseBranch?.slice(0, 200) ?? null, headSha: pr.headSha, mergeCommitSha: pr.mergeCommitSha, additions: pr.additions, deletions: pr.deletions,
      changedFiles: pr.changedFiles, createdAtSrc: pr.createdAt, mergedAt: pr.mergedAt, closedAt: pr.closedAt, sourceUpdatedAt: pr.sourceUpdatedAt, evidence: pr.evidence,
    };
    const existing = await tx.deliveryPullRequest.findUnique({ where: { repositoryId_number: { repositoryId, number: pr.number } }, select: { id: true, sourceUpdatedAt: true } });
    let id: number;
    if (!existing) {
      id = (await tx.deliveryPullRequest.create({ data: { repositoryId, number: pr.number, ...data, firstIngestedAt: ctx.now, ingestedAt: ctx.now, lastRunId: ctx.runId }, select: { id: true } })).id;
    } else {
      id = existing.id;
      const newer = pr.sourceUpdatedAt >= existing.sourceUpdatedAt;
      await tx.deliveryPullRequest.update({ where: { id }, data: { ...(newer ? data : {}), ingestedAt: ctx.now, lastRunId: ctx.runId } });
    }
    const ev = await tx.deliveryPrEvent.createMany({
      data: pr.events.map((e) => ({ pullRequestId: id, kind: e.kind, externalId: e.externalId.slice(0, 100), actorHandle: e.actorHandle?.slice(0, 100) ?? null, actorIsBot: e.actorIsBot, reviewState: e.reviewState, occurredAt: e.occurredAt, ingestedAt: ctx.now })),
      skipDuplicates: true,
    });
    // PR commits (never the merge commit itself: with squash/rebase merges that sha is the target branch's commit, not one of the PR's own).
    const own = pr.commits.filter((c) => c.sha !== pr.mergeCommitSha);
    const { ids, created: commitsNew } = await ensureCommits(tx, repositoryId, own, ctx.now);
    if (ids.size > 0) await tx.deliveryPrCommit.createMany({ data: [...ids.values()].map((commitId) => ({ pullRequestId: id, commitId })), skipDuplicates: true });
    // Jira links, from branch / title / commit subjects.
    const links = extractLinks({ branch: pr.headBranch, title: pr.title, commitSubjects: own.map((c) => c.subject) });
    let linksNew = 0;
    if (links.length > 0) {
      const known = new Set((await tx.jiraIssueIdentity.findMany({ where: { issueKey: { in: links.map((l) => l.issueKey) } }, select: { issueKey: true } })).map((k) => k.issueKey));
      linksNew = (await tx.deliveryIssueLink.createMany({ data: links.map((l) => ({ pullRequestId: id, issueKey: l.issueKey, evidence: l.evidence, jiraKnown: known.has(l.issueKey) })), skipDuplicates: true })).count;
      // A key can become known later (Jira synced after the PR). Only ever upgrades false -> true.
      if (known.size > 0) await tx.deliveryIssueLink.updateMany({ where: { pullRequestId: id, issueKey: { in: [...known] }, jiraKnown: false }, data: { jiraKnown: true } });
    }
    return { created: !existing, eventsNew: ev.count, commitsNew, linksNew };
  });
}

export async function storeCommits(repositoryId: number, commits: NormalizedCommit[], ctx: StoreCtx): Promise<{ created: number }> {
  return prisma.$transaction(async (tx) => ({ created: (await ensureCommits(tx, repositoryId, commits, ctx.now)).created }));
}

const rank = (s: string) => (s === "completed" ? 2 : s === "in_progress" ? 1 : 0);

export async function storePipelineRun(repositoryId: number, run: NormalizedPipelineRun, ctx: StoreCtx): Promise<{ created: boolean; jobsNew: number }> {
  return prisma.$transaction(async (tx) => {
    const data = { workflowName: run.workflowName?.slice(0, 200) ?? null, event: run.event?.slice(0, 40) ?? null, branch: run.branch?.slice(0, 200) ?? null, headSha: run.headSha, status: run.status, conclusion: run.conclusion, createdAtSrc: run.createdAt, startedAt: run.startedAt, completedAt: run.completedAt };
    const key = { repositoryId_externalId_runAttempt: { repositoryId, externalId: run.externalId, runAttempt: run.runAttempt } };
    const existing = await tx.deliveryPipelineRun.findUnique({ where: key, select: { id: true, status: true } });
    let id: number;
    if (!existing) id = (await tx.deliveryPipelineRun.create({ data: { repositoryId, externalId: run.externalId, runAttempt: run.runAttempt, ...data, ingestedAt: ctx.now }, select: { id: true } })).id;
    else {
      id = existing.id;
      await tx.deliveryPipelineRun.update({ where: { id }, data: { ...(rank(run.status) >= rank(existing.status) ? data : {}), ingestedAt: ctx.now } });
    }
    const have = new Map((await tx.deliveryPipelineJob.findMany({ where: { runId: id }, select: { externalId: true, status: true } })).map((j) => [j.externalId, j.status]));
    let jobsNew = 0;
    for (const j of run.jobs) {
      const d = { name: j.name, status: j.status, conclusion: j.conclusion, createdAtSrc: j.createdAt, startedAt: j.startedAt, completedAt: j.completedAt };
      const prev = have.get(j.externalId);
      if (prev === undefined) { await tx.deliveryPipelineJob.create({ data: { runId: id, externalId: j.externalId, ...d } }); jobsNew++; }
      else if (rank(j.status) >= rank(prev)) await tx.deliveryPipelineJob.update({ where: { runId_externalId: { runId: id, externalId: j.externalId } }, data: d });
    }
    return { created: !existing, jobsNew };
  });
}

/** A deployment never changes after creation; statuses are append-only. direct_sha (the deployed sha) is recorded for every deployment. */
export async function storeDeployment(repositoryId: number, dep: NormalizedDeployment, ctx: StoreCtx): Promise<{ id: number; created: boolean; statusesNew: number }> {
  return prisma.$transaction(async (tx) => {
    const key = { repositoryId_provider_externalId: { repositoryId, provider: dep.provider, externalId: dep.externalId } };
    const existing = await tx.deliveryDeployment.findUnique({ where: key, select: { id: true } });
    let id: number;
    if (!existing) id = (await tx.deliveryDeployment.create({ data: { repositoryId, provider: dep.provider, externalId: dep.externalId, environmentRaw: dep.environmentRaw, sha: dep.sha, ref: dep.ref, createdAtSrc: dep.createdAt, ingestedAt: ctx.now }, select: { id: true } })).id;
    else { id = existing.id; await tx.deliveryDeployment.update({ where: { id }, data: { ingestedAt: ctx.now } }); }
    const st = await tx.deliveryDeploymentStatus.createMany({ data: dep.statuses.map((s) => ({ deploymentId: id, externalId: s.externalId, state: s.state, occurredAt: s.occurredAt, ingestedAt: ctx.now })), skipDuplicates: true });
    await tx.deliveryDeploymentCommit.createMany({ data: [{ deploymentId: id, sha: dep.sha, evidence: "direct_sha" }], skipDuplicates: true });
    return { id, created: !existing, statusesNew: st.count };
  });
}

export type SuccessPair = { base: { id: number; sha: string }; head: { id: number; sha: string; environmentRaw: string } };

/**
 * Pairs of CONSECUTIVE SUCCESSFUL deployments of the same repository + environment (raw name), both present in the database. A deployment is
 * successful when it has a `success` status (later `inactive` statuses, set when a newer deployment supersedes it, do not undo that). Only
 * pairs whose newer deployment was created inside the window are returned, and pairs whose newer deployment already has compare_range commits
 * or whose two shas are equal (a redeploy of the same commit) are skipped. At most 5000 successful deployments are considered.
 */
export async function successPairs(repositoryId: number, window: { from: Date; to: Date }): Promise<SuccessPair[]> {
  const rows = await prisma.deliveryDeployment.findMany({
    where: { repositoryId, createdAtSrc: { lt: window.to }, statuses: { some: { state: "success" } } },
    orderBy: [{ createdAtSrc: "desc" }, { id: "desc" }],
    take: 5000,
    select: { id: true, sha: true, environmentRaw: true, createdAtSrc: true },
  });
  const byEnv = new Map<string, typeof rows>();
  for (const r of rows.reverse()) byEnv.set(r.environmentRaw, [...(byEnv.get(r.environmentRaw) ?? []), r]);
  const cand: SuccessPair[] = [];
  for (const list of byEnv.values()) {
    for (let i = 1; i < list.length; i++) {
      const head = list[i], base = list[i - 1];
      if (head.createdAtSrc < window.from || head.sha === base.sha) continue;
      cand.push({ base: { id: base.id, sha: base.sha }, head: { id: head.id, sha: head.sha, environmentRaw: head.environmentRaw } });
    }
  }
  if (cand.length === 0) return [];
  const done = new Set((await prisma.deliveryDeploymentCommit.findMany({ where: { deploymentId: { in: cand.map((c) => c.head.id) }, evidence: "compare_range" }, select: { deploymentId: true }, distinct: ["deploymentId"] })).map((d) => d.deploymentId));
  return cand.filter((c) => !done.has(c.head.id)).sort((a, b) => a.head.id - b.head.id);
}

/** compare_range evidence (reconstructed): commits between two consecutive successful deployments. direct_sha rows are never downgraded. */
export async function storeCompareRange(repositoryId: number, deploymentId: number, commits: NormalizedCommit[], ctx: StoreCtx): Promise<{ linked: number }> {
  return prisma.$transaction(async (tx) => {
    const { ids } = await ensureCommits(tx, repositoryId, commits, ctx.now);
    const r = await tx.deliveryDeploymentCommit.createMany({ data: [...ids.keys()].map((sha) => ({ deploymentId, sha, evidence: "compare_range" })), skipDuplicates: true });
    return { linked: r.count };
  });
}

export type CoveragePatch = {
  status: "complete" | "partial" | "failed" | "unavailable";
  coveredFrom?: Date | null;
  coveredTo?: Date | null;
  /** Set only when the run fetched the whole window. */
  lastSuccessAt?: Date | null;
  lastAttemptAt: Date;
  itemCount?: number;
  note: string | null;
};

/** One coverage row per (repo:<id>, dataset). Fields the patch omits keep their previous value (a failed run does not erase an earlier range). */
export async function upsertCoverage(repositoryId: number, dataset: Dataset, p: CoveragePatch): Promise<void> {
  const scopeKey = `repo:${repositoryId}`;
  const set = { status: p.status, lastAttemptAt: p.lastAttemptAt, note: p.note?.slice(0, 300) ?? null, ...(p.coveredFrom !== undefined ? { coveredFrom: p.coveredFrom } : {}), ...(p.coveredTo !== undefined ? { coveredTo: p.coveredTo } : {}), ...(p.lastSuccessAt !== undefined ? { lastSuccessAt: p.lastSuccessAt } : {}), ...(p.itemCount !== undefined ? { itemCount: p.itemCount } : {}) };
  await prisma.deliverySourceCoverage.upsert({
    where: { scopeKey_dataset: { scopeKey, dataset } },
    create: { scopeKey, dataset, status: p.status, coveredFrom: p.coveredFrom ?? null, coveredTo: p.coveredTo ?? null, lastSuccessAt: p.lastSuccessAt ?? null, lastAttemptAt: p.lastAttemptAt, itemCount: p.itemCount ?? 0, note: set.note },
    update: set,
  });
}
export const getCoverage = (repositoryId: number, dataset: Dataset) => prisma.deliverySourceCoverage.findUnique({ where: { scopeKey_dataset: { scopeKey: `repo:${repositoryId}`, dataset } } });
