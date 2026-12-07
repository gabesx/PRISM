import { classifyEnvironment, type EnvironmentConfig } from "../environments";
import { hoursBetween, median, percentile, type Evidence } from "../types";

// Phase 5D delivery flow: links ONE change through the stages that evidence supports. Pure and deterministic (no database, clock or randomness).
// A stage that has no evidence is shown as missing / disconnected / unavailable, never filled in. In particular the merge time is NEVER used as a
// deployment time, and a CI failure is never read as an incident.

export const STAGES = ["issue", "pr", "review", "merge", "ci", "deployment", "incident"] as const;
export type StageName = (typeof STAGES)[number];
export const STAGE_STATUSES = ["present", "missing", "disconnected", "unavailable"] as const;
export type StageStatus = (typeof STAGE_STATUSES)[number];

export type StageResult = { status: StageStatus; evidence: Evidence; at: string | null; source: string | null; note: string | null; conclusion?: string };

export type Avail = { ok: true } | { ok: false; reason: string };
export type FlowAvailability = { events: Avail; pipelines: Avail; deployments: Avail; incidents: Avail };

export type FlowPr = {
  id: number; repositoryId: number; repository: string; number: number; title: string | null; authorHandle: string | null; state: string;
  headSha: string | null; mergeCommitSha: string | null; createdAt: Date; mergedAt: Date | null; evidence: string;
};
export type FlowEvent = { kind: string; actorHandle: string | null; actorIsBot: boolean; reviewState: string | null; occurredAt: Date };
export type FlowRun = { externalId: string; runAttempt: number; workflowName: string | null; headSha: string | null; status: string; conclusion: string | null; completedAt: Date | null };
export type FlowDeployment = {
  id: number; environmentRaw: string; createdAt: Date;
  statuses: { state: string; occurredAt: Date }[];
  commits: { sha: string; evidence: string }[];
  incidentLinks: { incidentId: number; evidence: string; qualifying: boolean }[];
};
export type FlowIncident = { id: number; source: string; externalId: string; openedAt: Date; resolvedAt: Date | null };
export type FlowIssueLink = { issueKey: string; jiraKnown: boolean; evidence: string };

export type ChangeInput = {
  pr: FlowPr;
  events: FlowEvent[];
  /** Shas of the commits recorded for this PR (delivery_pr_commits). */
  commitShas: string[];
  issueLinks: FlowIssueLink[];
  /** Pipeline runs of the same repository (all attempts); matched here by head sha. */
  runs: FlowRun[];
  /** Deployments of the same repository that carry any of the PR's shas (or any: they are matched here). */
  deployments: FlowDeployment[];
  incidents: Map<number, FlowIncident>;
  availability: FlowAvailability;
  env: EnvironmentConfig;
};

export const DURATIONS = ["openToReview", "reviewToMerge", "mergeToCi", "mergeToProduction"] as const;
export type DurationName = (typeof DURATIONS)[number];
export type Duration = { status: "ok"; value: number } | { status: "unknown"; reason: string; code: string };

export type Change = {
  id: number; repositoryId: number; repository: string; number: number; title: string | null; authorHandle: string | null; state: string;
  createdAt: string; mergedAt: string | null;
  stages: Record<StageName, StageResult>;
  durations: Record<DurationName, Duration>;
  /** Recovery of the qualifying incident(s), censored when unresolved (never zero). */
  recovery: { incidentRef: string | null; hours: number | null; censored: boolean } | null;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const lc = (s: string | null) => (s ?? "").toLowerCase();
const linkEvidence = (e: string): Evidence => (e === "direct_sha" || e === "explicit" || e === "explicit_link" || e === "source_reference" ? "observed" : e === "compare_range" ? "reconstructed" : "inferred");

/** First qualifying review: a non-bot, non-author review_submitted/commented event with a known actor, on or after the PR opened. Dismissed reviews do not count. */
export function firstQualifyingReview(pr: Pick<FlowPr, "authorHandle" | "createdAt">, events: FlowEvent[]): FlowEvent | null {
  const author = lc(pr.authorHandle);
  const hits = events
    .filter((e) => (e.kind === "review_submitted" || e.kind === "commented") && !e.actorIsBot && !!e.actorHandle && lc(e.actorHandle) !== author && e.reviewState !== "dismissed" && e.occurredAt >= pr.createdAt)
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  return hits[0] ?? null;
}

const stage = (status: StageStatus, evidence: Evidence, at: Date | null, source: string | null, note: string | null, conclusion?: string): StageResult => ({ status, evidence, at: iso(at), source, note, ...(conclusion ? { conclusion } : {}) });
const unk = (code: string, reason: string): Duration => ({ status: "unknown", reason, code });
function dur(a: Date | null, b: Date | null, missing: () => [string, string], impossible: [string, string]): Duration {
  if (!a || !b) return unk(...missing());
  const h = hoursBetween(a, b);
  return h === null ? unk(...impossible) : { status: "ok", value: h };
}

/** Latest attempt per (workflow, run) among runs matching the shas. */
export function latestAttempts(runs: FlowRun[], shas: string[]): FlowRun[] {
  const want = new Set(shas.filter(Boolean));
  const by = new Map<string, FlowRun>();
  for (const r of runs) {
    if (!r.headSha || !want.has(r.headSha)) continue;
    const k = `${r.workflowName ?? ""}|${r.externalId}`;
    const cur = by.get(k);
    if (!cur || r.runAttempt > cur.runAttempt) by.set(k, r);
  }
  return [...by.values()].sort((a, b) => (a.externalId < b.externalId ? -1 : a.externalId > b.externalId ? 1 : a.runAttempt - b.runAttempt));
}

export function linkChange(c: ChangeInput): Change {
  const { pr, availability: av } = c;
  const ref = `${pr.repository}#${pr.number}`;
  const stages = {} as Record<StageName, StageResult>;

  // Issue
  const known = c.issueLinks.filter((l) => l.jiraKnown).sort((a, b) => a.issueKey.localeCompare(b.issueKey));
  if (known.length) stages.issue = stage("present", linkEvidence(known[0].evidence) === "observed" ? "observed" : "inferred", null, `issue:${known[0].issueKey}`, known.length > 1 ? `${known.length} known Jira issues are linked.` : null);
  else if (c.issueLinks.length) stages.issue = stage("disconnected", "inferred", null, `issue:${c.issueLinks[0].issueKey}`, `${[...c.issueLinks].map((l) => l.issueKey).sort().join(", ")} ${c.issueLinks.length > 1 ? "are" : "is"} not a known Jira issue.`);
  else stages.issue = stage("missing", "unavailable", null, null, "No Jira issue key was found in the branch name, title or commits.");

  stages.pr = stage("present", pr.evidence === "reconstructed" ? "reconstructed" : "observed", pr.createdAt, `pr:${ref}`, null);

  // Review
  const review = firstQualifyingReview(pr, c.events);
  if (review) stages.review = stage("present", "observed", review.occurredAt, `pr:${ref}`, null);
  else if (!av.events.ok) stages.review = stage("unavailable", "unavailable", null, null, av.events.reason);
  else if (c.events.length === 0) stages.review = stage("unavailable", "unavailable", null, null, "No pull request events were captured for this PR, so review cannot be judged.");
  else stages.review = stage("missing", "observed", null, null, "No review or comment by someone other than the author (bots excluded) was recorded.");

  // Merge
  stages.merge = pr.mergedAt ? stage("present", "observed", pr.mergedAt, `pr:${ref}`, null) : stage("missing", "observed", null, null, `Not merged (${pr.state}).`);

  // CI
  const shas = [pr.headSha, pr.mergeCommitSha].filter((s): s is string => !!s);
  const runs = latestAttempts(c.runs, shas);
  const done = runs.filter((r) => r.status === "completed" && r.conclusion && r.completedAt);
  let postMergeCiAt: Date | null = null;
  if (done.length) {
    const last = done.reduce((a, b) => (a.completedAt! >= b.completedAt! ? a : b));
    const failed = done.some((r) => r.conclusion === "failure" || r.conclusion === "timed_out");
    const allOk = done.every((r) => r.conclusion === "success");
    stages.ci = stage("present", "observed", last.completedAt, `run:${last.externalId}#${last.runAttempt}`, `${done.length} workflow run(s), latest attempt of each.`, failed ? "failure" : allOk ? "success" : "other");
    const post = done.filter((r) => !!pr.mergeCommitSha && r.headSha === pr.mergeCommitSha);
    if (post.length) postMergeCiAt = post.reduce((a, b) => (a.completedAt! >= b.completedAt! ? a : b)).completedAt;
  } else if (runs.length) stages.ci = stage("missing", "incomplete", null, `run:${runs[0].externalId}#${runs[0].runAttempt}`, "Matching pipeline runs exist but none has completed.");
  else if (!av.pipelines.ok) stages.ci = stage("unavailable", "unavailable", null, null, av.pipelines.reason);
  else stages.ci = stage("missing", "observed", null, null, "No pipeline run was found for this PR's head or merge commit.");

  // Deployment: only deployments that carry one of the change's shas; production only through classifyEnvironment.
  const mine = new Set([...c.commitShas, ...shas]);
  const matched = c.deployments.filter((d) => d.commits.some((k) => mine.has(k.sha)));
  const prod = matched.filter((d) => classifyEnvironment(d.environmentRaw, c.env) === "production");
  const succ = (d: FlowDeployment) => d.statuses.filter((s) => s.state === "success").map((s) => s.occurredAt).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  const withSuccess = prod.map((d) => ({ d, at: succ(d) })).filter((x): x is { d: FlowDeployment; at: Date } => x.at !== null).sort((a, b) => a.at.getTime() - b.at.getTime() || a.d.id - b.d.id);
  let deployedAt: Date | null = null;
  if (!av.deployments.ok) stages.deployment = stage("unavailable", "unavailable", null, null, av.deployments.reason);
  else if (c.env.production.length === 0) stages.deployment = stage("unavailable", "unavailable", null, null, "No production environment is configured, so no deployment can be called a production deployment.");
  else if (withSuccess.length) {
    const first = withSuccess[0];
    deployedAt = first.at;
    const link = first.d.commits.find((k) => mine.has(k.sha));
    stages.deployment = stage("present", linkEvidence(link?.evidence ?? ""), first.at, `deployment:${first.d.id}`, prod.length > 1 ? `${prod.length} production deployments carry this change; the first success is shown.` : null);
  } else if (prod.length) stages.deployment = stage("disconnected", "incomplete", null, `deployment:${prod[0].id}`, "A production deployment references this change but has no success status, so its deployment time is unknown.");
  else if (matched.length) stages.deployment = stage("missing", "observed", null, null, "Only non-production or unclassified deployments reference this change; they are ignored.");
  else stages.deployment = stage("missing", "observed", null, null, "No deployment records reference this change's commits.");

  // Incident / recovery: only qualifying links of production deployments that carry this change.
  const linkRows = prod.flatMap((d) => d.incidentLinks);
  const qual = [...new Set(linkRows.filter((l) => l.qualifying).map((l) => l.incidentId))].map((id) => c.incidents.get(id)).filter((i): i is FlowIncident => !!i).sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime() || a.id - b.id);
  let recovery: Change["recovery"] = null;
  if (!av.incidents.ok) stages.incident = stage("unavailable", "unavailable", null, null, av.incidents.reason);
  else if (qual.length) {
    const first = qual[0];
    const hours = first.resolvedAt ? hoursBetween(first.openedAt, first.resolvedAt) : null;
    recovery = { incidentRef: `incident:${first.source}/${first.externalId}`, hours, censored: !first.resolvedAt };
    stages.incident = stage("present", "observed", first.openedAt, recovery.incidentRef, first.resolvedAt ? `Resolved ${first.resolvedAt.toISOString()}.` : "Unresolved: recovery time is censored, not zero.");
  } else if (linkRows.length) stages.incident = stage("missing", "inferred", null, null, `${linkRows.length} time-window candidate(s) exist; they are shown but not counted as caused by this change.`);
  else if (prod.length === 0) stages.incident = stage("missing", "observed", null, null, "No production deployment is linked to this change, so no incident can be associated.");
  else stages.incident = stage("missing", "observed", null, null, "No qualifying incident is linked to the production deployment.");

  const rv = stages.review.status === "present" ? new Date(stages.review.at as string) : null;
  const durations: Record<DurationName, Duration> = {
    openToReview: dur(pr.createdAt, rv, () => ["no_qualifying_review", stages.review.note ?? "No qualifying review."], ["review_before_open", "The review predates the PR opening."]),
    reviewToMerge: !pr.mergedAt ? unk("not_merged", "Not merged.") : dur(rv, pr.mergedAt, () => ["no_qualifying_review", stages.review.note ?? "No qualifying review."], ["merge_before_review", "The PR merged before the first qualifying review."]),
    mergeToCi: !pr.mergedAt ? unk("not_merged", "Not merged.") : dur(pr.mergedAt, postMergeCiAt, () => [stages.ci.status === "unavailable" ? "ci_unavailable" : "no_post_merge_ci", stages.ci.status === "present" ? "CI ran only on the PR head, not on the merge commit." : stages.ci.note ?? "No CI after merge."], ["ci_before_merge", "CI completed before the merge."]),
    mergeToProduction: !pr.mergedAt ? unk("not_merged", "Not merged.") : dur(pr.mergedAt, deployedAt, () => [stages.deployment.status === "unavailable" ? "deployment_unavailable" : stages.deployment.status === "disconnected" ? "deployment_time_unknown" : "no_production_deployment", stages.deployment.note ?? "No production deployment."], ["deployment_before_merge", "The deployment predates the merge, so it is not a deployment of the merged change."]),
  };
  return { id: pr.id, repositoryId: pr.repositoryId, repository: pr.repository, number: pr.number, title: pr.title, authorHandle: pr.authorHandle, state: pr.state, createdAt: pr.createdAt.toISOString(), mergedAt: iso(pr.mergedAt), stages, durations, recovery };
}

// ---------- aggregation ----------

export type DurationSummary = { n: number; median: number | null; p90: number | null; excluded: Record<string, number>; excludedTotal: number; reason: string | null };
export type FlowAggregate = {
  changes: number;
  stages: Record<StageName, Record<StageStatus, number>>;
  leadTime: Record<DurationName, DurationSummary>;
  recovery: { resolved: number; censored: number };
};
const r2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

export function aggregateFlow(changes: Change[]): FlowAggregate {
  const stages = Object.fromEntries(STAGES.map((s) => [s, Object.fromEntries(STAGE_STATUSES.map((t) => [t, 0]))])) as FlowAggregate["stages"];
  const leadTime = {} as FlowAggregate["leadTime"];
  for (const d of DURATIONS) leadTime[d] = { n: 0, median: null, p90: null, excluded: {}, excludedTotal: 0, reason: null };
  const vals = Object.fromEntries(DURATIONS.map((d) => [d, [] as number[]])) as Record<DurationName, number[]>;
  let resolved = 0, censored = 0;
  for (const ch of changes) {
    for (const s of STAGES) stages[s][ch.stages[s].status]++;
    for (const d of DURATIONS) {
      const v = ch.durations[d];
      if (v.status === "ok") vals[d].push(v.value);
      else { leadTime[d].excluded[v.code] = (leadTime[d].excluded[v.code] ?? 0) + 1; leadTime[d].excludedTotal++; }
    }
    if (ch.recovery) { if (ch.recovery.censored) censored++; else resolved++; }
  }
  for (const d of DURATIONS) {
    leadTime[d].n = vals[d].length;
    leadTime[d].median = r2(median(vals[d]));
    leadTime[d].p90 = r2(percentile(vals[d], 90));
    if (vals[d].length === 0) leadTime[d].reason = changes.length === 0 ? "No changes in this period." : "No change has evidence for both endpoints of this duration.";
  }
  return { changes: changes.length, stages, leadTime, recovery: { resolved, censored } };
}

export function aggregateByRepository(changes: Change[]): { repositoryId: number; repository: string; aggregate: FlowAggregate }[] {
  const by = new Map<number, Change[]>();
  for (const c of changes) by.set(c.repositoryId, [...(by.get(c.repositoryId) ?? []), c]);
  return [...by.entries()].map(([repositoryId, cs]) => ({ repositoryId, repository: cs[0].repository, aggregate: aggregateFlow(cs) })).sort((a, b) => a.repository.localeCompare(b.repository));
}

// ---------- paging ----------

export const PAGE = { default: 50, max: 100 } as const;
export function pageParams(q: URLSearchParams): { page: number; pageSize: number } {
  const p = Number(q.get("page")), s = Number(q.get("pageSize"));
  return { page: Number.isInteger(p) && p >= 1 ? Math.min(p, 100000) : 1, pageSize: Number.isInteger(s) && s >= 1 ? Math.min(s, PAGE.max) : PAGE.default };
}
export function paginate<T>(rows: T[], page: number, pageSize: number): { rows: T[]; page: number; pageSize: number; total: number } {
  return { rows: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: rows.length };
}
/** Deterministic evidence order: newest PR first, ties by id. */
export const sortChanges = (cs: Change[]): Change[] => [...cs].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.id - a.id));
export function filterChanges(cs: Change[], f: { stage?: StageName; status?: StageStatus }): Change[] {
  return f.stage && f.status ? cs.filter((c) => c.stages[f.stage as StageName].status === f.status) : f.stage ? cs.filter((c) => c.stages[f.stage as StageName].status !== "present") : cs;
}
