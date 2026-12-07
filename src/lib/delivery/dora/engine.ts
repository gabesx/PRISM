import { classifyEnvironment, type EnvironmentConfig } from "@/lib/delivery/environments";
import { hoursBetween, median, ok, percentile, unknown, type DateRange, type EnvClass, type Evidence, type Measured } from "@/lib/delivery/types";
import { DEFINITIONS, REWORK_UNAVAILABLE } from "./definitions";

export { DEFINITIONS, REWORK_UNAVAILABLE };

// Pure DORA engine: plain arrays in, Measured values with evidence and counts out. No database, clock or randomness; the period [from, to)
// (half-open, UTC) and the as-of instant are inputs. Missing evidence is Unknown with a reason, never zero.

export type Bucket = "day" | "week" | "month";
export type Support = "full" | "partial" | "none";
export const NO_PRODUCTION_REASON = "No environment is configured as production";
export const NO_INCIDENT_REASON = "Incident attribution evidence is not available";

export type RepoInput = {
  id: number;
  name: string;
  squad: string | null;
  deployments: Support;
  incidents: Support;
  commits: Support;
  pullRequests: Support;
  /** The window the deployments dataset covers for this repository (for the "covered window" statement). */
  deploymentsWindow: { from: Date | null; to: Date | null };
};
export type DeploymentInput = {
  id: number;
  repositoryId: number;
  externalId: string;
  service: string | null;
  environmentRaw: string;
  sha: string;
  createdAt: Date;
  rollbackOfExternalId: string | null;
  statuses: { state: string; at: Date }[];
  commits: { sha: string; evidence: string }[];
};
export type CommitInput = { repositoryId: number; sha: string; committedAt: Date; subject: string | null; authorHandle: string | null };
export type PullRequestInput = { id: number; repositoryId: number; number: number; title: string | null; authorHandle: string | null; mergeCommitSha: string | null; commitShas: string[] };
export type IncidentInput = { id: number; title: string | null; severity: string | null; status: string; openedAt: Date; resolvedAt: Date | null };
export type IncidentLinkInput = { incidentId: number; deploymentId: number; evidence: string; qualifying: boolean };

export type DoraInput = {
  period: DateRange;
  asOf: Date;
  bucket: Bucket;
  env: EnvironmentConfig;
  repos: RepoInput[];
  deployments: DeploymentInput[];
  commits: CommitInput[];
  pullRequests: PullRequestInput[];
  incidents: IncidentInput[];
  links: IncidentLinkInput[];
  /** True when a row cap cut the data: every evidence class is downgraded to incomplete. */
  truncated: boolean;
  /** A service filter is applied: changes that were never deployed cannot be attributed to a service, so they are not counted. */
  serviceFiltered?: boolean;
};

export type CoverageNote = { full: number; partial: number; none: number; windows: { repository: string; from: Date | null; to: Date | null }[] };
export type MetricResult<V> = { value: Measured<V>; evidence: Evidence; coverage: CoverageNote; counts: Record<string, number>; notes: string[] };

// ---------------------------------------------------------------------------------------------------------------------------------
// Buckets (UTC)

const DAY = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export function bucketStart(d: Date, b: Bucket): string {
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (b === "day") return ymd(day);
  if (b === "week") return ymd(day - ((d.getUTCDay() + 6) % 7) * DAY);
  return ymd(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}
const nextBucket = (startYmd: string, b: Bucket): number => {
  const s = new Date(`${startYmd}T00:00:00.000Z`);
  return b === "day" ? s.getTime() + DAY : b === "week" ? s.getTime() + 7 * DAY : Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 1);
};
export type BucketSlot = { start: string; partial: boolean };
/** Every bucket touching [from, to), in order. A bucket that sticks out of the period on either side is partial. */
export function bucketSlots(period: DateRange, b: Bucket): BucketSlot[] {
  const out: BucketSlot[] = [];
  let start = bucketStart(period.from, b);
  while (new Date(`${start}T00:00:00.000Z`).getTime() < period.to.getTime() && out.length < 400) {
    const s = new Date(`${start}T00:00:00.000Z`).getTime();
    const n = nextBucket(start, b);
    out.push({ start, partial: s < period.from.getTime() || n > period.to.getTime() });
    start = ymd(n);
  }
  return out;
}
const inPeriod = (t: Date | null, p: DateRange): boolean => !!t && t.getTime() >= p.from.getTime() && t.getTime() < p.to.getTime();

// ---------------------------------------------------------------------------------------------------------------------------------
// Deployment facts

const TERMINAL = new Set(["success", "failure", "error"]);
export type Outcome = "success" | "failed" | "incomplete";
export type DeployFacts = {
  d: DeploymentInput;
  repo: RepoInput;
  envClass: EnvClass;
  outcome: Outcome;
  firstSuccessAt: Date | null;
  /** When the deployment reached its outcome: the first success, or the latest failure/error. Null while incomplete. */
  terminalAt: Date | null;
  failureState: "failure" | "error" | null;
  rollback: boolean;
  /** The instant the deployment is attributed to for period and bucket purposes. */
  anchor: Date;
  covered: boolean;
};

export function deploymentFacts(input: DoraInput): DeployFacts[] {
  const repos = new Map(input.repos.map((r) => [r.id, r]));
  const out: DeployFacts[] = [];
  for (const d of [...input.deployments].sort((a, b) => a.id - b.id)) {
    const repo = repos.get(d.repositoryId);
    if (!repo) continue; // not in view
    const terms = d.statuses.filter((s) => TERMINAL.has(s.state)).sort((a, b) => a.at.getTime() - b.at.getTime() || (a.state === "success" ? 0 : 1) - (b.state === "success" ? 0 : 1));
    const firstSuccess = terms.find((s) => s.state === "success")?.at ?? null;
    const last = terms[terms.length - 1];
    // The latest terminal status decides; on an exact tie the failure sorts last and so wins (the conservative reading).
    const outcome: Outcome = !last ? "incomplete" : last.state === "success" ? "success" : "failed";
    const terminalAt = !last ? null : outcome === "success" ? firstSuccess : last.at;
    out.push({
      d, repo, envClass: classifyEnvironment(d.environmentRaw, input.env), outcome, firstSuccessAt: firstSuccess, terminalAt,
      failureState: outcome === "failed" ? (last.state as "failure" | "error") : null,
      rollback: !!d.rollbackOfExternalId, anchor: terminalAt ?? d.createdAt, covered: repo.deployments !== "none",
    });
  }
  return out;
}

function coverageNote(repos: RepoInput[], pick: (r: RepoInput) => Support, withWindow: boolean): CoverageNote {
  const note: CoverageNote = { full: 0, partial: 0, none: 0, windows: [] };
  for (const r of repos) {
    const s = pick(r);
    note[s]++;
    if (withWindow && s === "partial" && note.windows.length < 20) note.windows.push({ repository: r.name, from: r.deploymentsWindow.from, to: r.deploymentsWindow.to });
  }
  return note;
}
const fmtWindow = (w: { from: Date | null; to: Date | null }) => `${w.from ? w.from.toISOString().slice(0, 10) : "?"} to ${w.to ? w.to.toISOString().slice(0, 10) : "?"}`;
const windowNotes = (c: CoverageNote) => c.windows.map((w) => `Deployment data for ${w.repository} covers only ${fmtWindow(w)}.`);

function unavailable<V>(reason: string, coverage: CoverageNote, counts: Record<string, number> = {}, notes: string[] = []): MetricResult<V> {
  return { value: unknown(reason), evidence: "unavailable", coverage, counts, notes };
}
const downgrade = (e: Evidence, input: DoraInput, notes: string[]): Evidence => {
  if (input.truncated) { notes.push("The row limit was reached, so older records are missing: treat this value as incomplete."); return e === "unavailable" ? e : "incomplete"; }
  return e;
};

// ---------------------------------------------------------------------------------------------------------------------------------
// Deployment frequency

export type FrequencyValue = {
  count: number;
  rollbacks: number;
  perBucket: { bucket: string; partial: boolean; count: number; rollbacks: number }[];
  byRepository: { repositoryId: number; repository: string; service: string | null; count: number; rollbacks: number }[];
};

export function deploymentFrequency(input: DoraInput, facts: DeployFacts[] = deploymentFacts(input)): MetricResult<FrequencyValue> {
  const coverage = coverageNote(input.repos, (r) => r.deployments, true);
  const hasProd = input.env.production.length > 0;
  if (!hasProd) return unavailable(NO_PRODUCTION_REASON, coverage);
  const counts = countDeploymentBuckets(facts, input.period);
  if (input.repos.every((r) => r.deployments === "none")) return unavailable("Deployment data has not been collected for the repositories in view", coverage, counts);
  const notes: string[] = [];
  const mine = facts.filter((f) => f.covered && f.envClass === "production" && inPeriod(f.anchor, input.period));
  const successes = mine.filter((f) => f.outcome === "success");
  const slots = bucketSlots(input.period, input.bucket);
  const perBucket = slots.map((s) => ({ bucket: s.start, partial: s.partial, count: 0, rollbacks: 0 }));
  const idx = new Map(perBucket.map((b, i) => [b.bucket, i]));
  const repoMap = new Map<string, FrequencyValue["byRepository"][number]>();
  for (const f of successes) {
    const b = perBucket[idx.get(bucketStart(f.firstSuccessAt as Date, input.bucket)) ?? -1];
    if (b) { b.count++; if (f.rollback) b.rollbacks++; }
    const key = `${f.repo.id}|${f.d.service ?? ""}`;
    const row = repoMap.get(key) ?? { repositoryId: f.repo.id, repository: f.repo.name, service: f.d.service, count: 0, rollbacks: 0 };
    row.count++;
    if (f.rollback) row.rollbacks++;
    repoMap.set(key, row);
  }
  const byRepository = [...repoMap.values()].sort((a, b) => b.count - a.count || a.repository.localeCompare(b.repository) || (a.service ?? "").localeCompare(b.service ?? ""));
  let evidence: Evidence = coverage.partial > 0 || coverage.none > 0 ? "incomplete" : "observed";
  if (coverage.none > 0) notes.push(`${coverage.none} repositories have no deployment coverage and are not included.`);
  notes.push(...windowNotes(coverage));
  if (counts.unknownEnvironment > 0) notes.push(`Excluded: ${counts.unknownEnvironment} deployments in environments not classified.`);
  evidence = downgrade(evidence, input, notes);
  return {
    value: ok({ count: successes.length, rollbacks: successes.filter((f) => f.rollback).length, perBucket, byRepository }),
    evidence, coverage, counts, notes,
  };
}

function countDeploymentBuckets(facts: DeployFacts[], period: DateRange): Record<string, number> {
  const c = { failed: 0, incomplete: 0, nonProduction: 0, unknownEnvironment: 0, noCoverage: 0, rollbacks: 0, successProduction: 0 };
  for (const f of facts) {
    if (!inPeriod(f.anchor, period)) continue;
    if (!f.covered) { c.noCoverage++; continue; }
    if (f.envClass === "unknown") { c.unknownEnvironment++; continue; }
    if (f.envClass === "non_production") { c.nonProduction++; continue; }
    if (f.outcome === "incomplete") c.incomplete++;
    else if (f.outcome === "failed") c.failed++;
    else { c.successProduction++; if (f.rollback) c.rollbacks++; }
  }
  return c;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Change lead time

export type ChangeStatus = "included" | "reverted" | "not_deployed" | "no_start" | "invalid_order" | "deployed_later";
export type ChangeRow = {
  key: string;
  kind: "pull_request" | "commit";
  repositoryId: number;
  repository: string;
  ref: string;
  title: string | null;
  author: string | null;
  startAt: Date | null;
  startEvidence: Evidence | null;
  endAt: Date | null;
  endEvidence: Evidence | null;
  endDeploymentId: number | null;
  evidence: Evidence;
  hours: number | null;
  status: ChangeStatus;
  note: string | null;
  commitShas: string[];
};
export const HISTOGRAM_BINS: { label: string; from: number; to: number | null }[] = [
  { label: "< 1 h", from: 0, to: 1 }, { label: "1-4 h", from: 1, to: 4 }, { label: "4-24 h", from: 4, to: 24 }, { label: "1-3 days", from: 24, to: 72 },
  { label: "3-7 days", from: 72, to: 168 }, { label: "7-14 days", from: 168, to: 336 }, { label: "14+ days", from: 336, to: null },
];
export type LeadTimeValue = {
  n: number;
  medianHours: number;
  p90Hours: number;
  histogram: { label: string; fromHours: number; toHours: number | null; count: number }[];
  perBucket: { bucket: string; partial: boolean; n: number; medianHours: number | null }[];
  evidenceMix: { observed: number; reconstructed: number };
};

const REVERT = /^Revert "/;
const sha7 = (s: string) => s.slice(0, 7);

export function buildChanges(input: DoraInput, facts: DeployFacts[] = deploymentFacts(input)): ChangeRow[] {
  const repos = new Map(input.repos.map((r) => [r.id, r]));
  const commitIdx = new Map<string, CommitInput>();
  for (const c of input.commits) commitIdx.set(`${c.repositoryId}:${c.sha}`, c);
  // sha -> earliest production success of a deployment carrying it (observed beats reconstructed on a tie)
  const assoc = new Map<string, { at: Date; evidence: Evidence; deploymentId: number }>();
  for (const f of facts) {
    if (!f.covered || f.envClass !== "production" || !f.firstSuccessAt) continue;
    for (const c of f.d.commits) {
      const key = `${f.repo.id}:${c.sha}`;
      const ev: Evidence = c.evidence === "compare_range" ? "reconstructed" : "observed";
      const cur = assoc.get(key);
      const better = !cur || f.firstSuccessAt.getTime() < cur.at.getTime() || (f.firstSuccessAt.getTime() === cur.at.getTime() && ((ev === "observed" && cur.evidence !== "observed") || (ev === cur.evidence && f.d.id < cur.deploymentId)));
      if (better) assoc.set(key, { at: f.firstSuccessAt, evidence: ev, deploymentId: f.d.id });
    }
  }
  const rows: ChangeRow[] = [];
  const linked = new Set<string>();
  const finish = (base: Omit<ChangeRow, "endAt" | "endEvidence" | "endDeploymentId" | "evidence" | "hours" | "status" | "note">, start: Date | null, startEvidence: Evidence | null, shas: string[], reverted: boolean, startNote: string | null) => {
    const ends = shas.map((s) => assoc.get(`${base.repositoryId}:${s}`)).filter((x): x is NonNullable<typeof x> => !!x).sort((a, b) => a.at.getTime() - b.at.getTime() || (a.evidence === "observed" ? 0 : 1) - (b.evidence === "observed" ? 0 : 1) || a.deploymentId - b.deploymentId);
    const end = ends[0] ?? null;
    const row: ChangeRow = { ...base, startAt: start, startEvidence, endAt: end?.at ?? null, endEvidence: end?.evidence ?? null, endDeploymentId: end?.deploymentId ?? null, evidence: "unavailable", hours: null, status: "included", note: startNote };
    const evs = [startEvidence, end?.evidence ?? null].filter((e): e is Evidence => !!e);
    row.evidence = evs.includes("reconstructed") ? "reconstructed" : evs.length === 2 ? "observed" : "unavailable";
    if (reverted) { row.status = "reverted"; row.note = "A revert commit: excluded from lead time."; }
    else if (!end) { row.status = "not_deployed"; row.note = "Not yet deployed, or the deployment association is missing."; }
    else if (!start) { row.status = "no_start"; row.note = "No stored commit time for this change."; }
    else if (end.at.getTime() >= input.period.to.getTime()) { row.status = "deployed_later"; row.note = "First production success is after the end of the period."; }
    else if (end.at.getTime() < input.period.from.getTime()) { row.status = "deployed_later"; row.note = "First production success is before the period."; }
    else {
      const h = hoursBetween(start, end.at);
      if (h === null) { row.status = "invalid_order"; row.note = "The deployment is recorded before the commit; the duration is not used."; }
      else row.hours = h;
    }
    rows.push(row);
  };

  for (const pr of [...input.pullRequests].sort((a, b) => a.repositoryId - b.repositoryId || a.number - b.number)) {
    const repo = repos.get(pr.repositoryId);
    if (!repo) continue;
    const shas = [...new Set([...pr.commitShas, ...(pr.mergeCommitSha ? [pr.mergeCommitSha] : [])])];
    for (const s of shas) linked.add(`${pr.repositoryId}:${s}`);
    const own = pr.commitShas.map((s) => commitIdx.get(`${pr.repositoryId}:${s}`)).filter((c): c is CommitInput => !!c);
    const mergeCommit = pr.mergeCommitSha ? commitIdx.get(`${pr.repositoryId}:${pr.mergeCommitSha}`) ?? null : null;
    let start: Date | null = null, startEv: Evidence | null = null, note: string | null = null;
    if (own.length > 0) { start = own.reduce((m, c) => (c.committedAt < m ? c.committedAt : m), own[0].committedAt); startEv = "observed"; }
    else if (mergeCommit) { start = mergeCommit.committedAt; startEv = "reconstructed"; note = "No original commits are stored; the merge commit time is used and a squash hides the original commit times."; }
    const reverted = !!mergeCommit?.subject && REVERT.test(mergeCommit.subject) || (own.length > 0 && own.every((c) => !!c.subject && REVERT.test(c.subject)));
    finish({ key: `pr:${pr.repositoryId}:${pr.number}`, kind: "pull_request", repositoryId: pr.repositoryId, repository: repo.name, ref: `#${pr.number}`, title: pr.title, author: pr.authorHandle, startAt: null, startEvidence: null, commitShas: shas.slice(0, 25) }, start, startEv, shas, reverted, note);
  }
  for (const c of [...input.commits].sort((a, b) => a.repositoryId - b.repositoryId || a.sha.localeCompare(b.sha))) {
    const key = `${c.repositoryId}:${c.sha}`;
    const repo = repos.get(c.repositoryId);
    if (!repo || linked.has(key)) continue;
    // A bare commit is only a change worth listing when it was deployed or committed in the period.
    if (!assoc.has(key) && !inPeriod(c.committedAt, input.period)) continue;
    finish({ key: `commit:${key}`, kind: "commit", repositoryId: c.repositoryId, repository: repo.name, ref: sha7(c.sha), title: c.subject, author: c.authorHandle, startAt: null, startEvidence: null, commitShas: [c.sha] }, c.committedAt, "observed", [c.sha], !!c.subject && REVERT.test(c.subject), null);
  }
  const order: Record<ChangeStatus, number> = { included: 0, reverted: 1, not_deployed: 2, no_start: 3, invalid_order: 4, deployed_later: 5 };
  return rows.sort((a, b) => order[a.status] - order[b.status] || (b.endAt?.getTime() ?? 0) - (a.endAt?.getTime() ?? 0) || a.key.localeCompare(b.key));
}

export function changeLeadTime(input: DoraInput, facts: DeployFacts[] = deploymentFacts(input), changes: ChangeRow[] = buildChanges(input, facts)): MetricResult<LeadTimeValue> {
  const coverage = coverageNote(input.repos, (r) => r.deployments, true);
  const hasProd = input.env.production.length > 0;
  if (!hasProd) return unavailable(NO_PRODUCTION_REASON, coverage);
  const counts: Record<string, number> = { reverts: 0, notDeployed: 0, noStartTime: 0, invalidOrder: 0, deployedOutsidePeriod: 0, included: 0, reconstructed: 0 };
  const notes: string[] = [];
  const bad = (r: RepoInput) => r.deployments === "none" || (r.commits === "none" && r.pullRequests === "none");
  if (input.repos.length === 0 || input.repos.every(bad)) return unavailable("Deployment and commit data have not been collected for the repositories in view", coverage, counts);
  const sets = changes.filter((c) => !bad({ ...(input.repos.find((r) => r.id === c.repositoryId) as RepoInput) }));
  const inc: ChangeRow[] = [];
  for (const c of sets) {
    if (c.status === "included") { inc.push(c); counts.included++; if (c.evidence === "reconstructed") counts.reconstructed++; }
    else if (c.status === "reverted") counts.reverts++;
    else if (c.status === "not_deployed") counts.notDeployed++;
    else if (c.status === "no_start") counts.noStartTime++;
    else if (c.status === "invalid_order") counts.invalidOrder++;
    else counts.deployedOutsidePeriod++;
  }
  if (input.serviceFiltered) { delete counts.notDeployed; notes.push("A service filter is applied: changes without a deployment cannot be attributed to a service and are not counted."); }
  if (counts.notDeployed > 0) notes.push(`Excluded: ${counts.notDeployed} changes not yet deployed or with the association missing.`);
  if (counts.reverts > 0) notes.push(`Excluded: ${counts.reverts} revert commits.`);
  if (counts.reconstructed > 0) notes.push(`${counts.reconstructed} changes are reconstructed (squash-merge start time or compare-range association).`);
  if (counts.noStartTime > 0) notes.push(`Excluded: ${counts.noStartTime} changes with no stored commit time.`);
  notes.push(...windowNotes(coverage));
  const hours = inc.map((c) => c.hours as number);
  const partialData = coverage.partial > 0 || coverage.none > 0 || input.repos.some((r) => r.commits !== "full" && r.pullRequests !== "full");
  let evidence: Evidence = hours.length === 0 ? "unavailable" : partialData ? "incomplete" : counts.reconstructed > 0 ? "reconstructed" : "observed";
  evidence = downgrade(evidence, input, notes);
  if (hours.length === 0) return { value: unknown("No change in the period has both a commit time and a production deployment"), evidence: "unavailable", coverage, counts, notes };
  const histogram = HISTOGRAM_BINS.map((b) => ({ label: b.label, fromHours: b.from, toHours: b.to, count: hours.filter((h) => h >= b.from && (b.to === null || h < b.to)).length }));
  const slots = bucketSlots(input.period, input.bucket);
  const perBucket = slots.map((s) => {
    const xs = inc.filter((c) => bucketStart(c.endAt as Date, input.bucket) === s.start).map((c) => c.hours as number);
    return { bucket: s.start, partial: s.partial, n: xs.length, medianHours: median(xs) };
  });
  return {
    value: ok({ n: hours.length, medianHours: median(hours) as number, p90Hours: percentile(hours, 90) as number, histogram, perBucket, evidenceMix: { observed: counts.included - counts.reconstructed, reconstructed: counts.reconstructed } }),
    evidence, coverage, counts, notes,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Failures: change failure rate and recovery

const QUALIFYING_EVIDENCE = new Set(["explicit_link", "source_reference"]);
export type FailureCause = "failed_deployment" | "incident_linked" | "both";
export type FailureIncident = { incidentId: number; title: string | null; severity: string | null; status: string; openedAt: Date; resolvedAt: Date | null; evidence: string; recoveryHours: number | null; censored: boolean };
export type FailureRow = {
  deploymentId: number;
  repositoryId: number;
  repository: string;
  service: string | null;
  terminalAt: Date;
  cause: FailureCause;
  failureState: "failure" | "error" | null;
  incidents: FailureIncident[];
  recovery: "completed" | "unresolved" | "no_evidence";
};
export type CandidateRow = { deploymentId: number; repositoryId: number; repository: string; service: string | null; terminalAt: Date | null; incidentId: number; incidentTitle: string | null; evidence: string };

type FailureCtx = { eligible: DeployFacts[]; failures: FailureRow[]; candidates: CandidateRow[]; failedAll: number; incidentUsable: boolean; usableRepos: Set<number>; counts: Record<string, number>; missingIncident: number };

function failureContext(input: DoraInput, facts: DeployFacts[]): FailureCtx {
  const incidents = new Map(input.incidents.map((i) => [i.id, i]));
  const byDep = new Map<number, IncidentLinkInput[]>();
  for (const l of [...input.links].sort((a, b) => a.deploymentId - b.deploymentId || a.incidentId - b.incidentId)) byDep.set(l.deploymentId, [...(byDep.get(l.deploymentId) ?? []), l]);
  const elig = facts.filter((f) => f.covered && f.envClass === "production" && f.outcome !== "incomplete" && inPeriod(f.terminalAt, input.period));
  const failedAll = elig.filter((f) => f.outcome === "failed").length;
  const usableRepos = new Set(input.repos.filter((r) => r.deployments !== "none" && r.incidents !== "none").map((r) => r.id));
  const eligible = elig.filter((f) => usableRepos.has(f.repo.id));
  const failures: FailureRow[] = [];
  const candidates: CandidateRow[] = [];
  let missingIncident = 0;
  for (const f of eligible) {
    const links = byDep.get(f.d.id) ?? [];
    const qual = links.filter((l) => l.qualifying && QUALIFYING_EVIDENCE.has(l.evidence));
    for (const l of links.filter((x) => !(x.qualifying && QUALIFYING_EVIDENCE.has(x.evidence)))) {
      candidates.push({ deploymentId: f.d.id, repositoryId: f.repo.id, repository: f.repo.name, service: f.d.service, terminalAt: f.terminalAt, incidentId: l.incidentId, incidentTitle: incidents.get(l.incidentId)?.title ?? null, evidence: l.evidence });
    }
    const failed = f.outcome === "failed";
    if (!failed && qual.length === 0) continue;
    const inc: FailureIncident[] = [];
    for (const l of qual) {
      const i = incidents.get(l.incidentId);
      if (!i) { missingIncident++; continue; }
      const rec = i.resolvedAt ? hoursBetween(i.openedAt, i.resolvedAt) : null;
      inc.push({ incidentId: i.id, title: i.title, severity: i.severity, status: i.status, openedAt: i.openedAt, resolvedAt: i.resolvedAt, evidence: l.evidence, recoveryHours: rec, censored: !i.resolvedAt });
    }
    const cause: FailureCause = failed && qual.length > 0 ? "both" : failed ? "failed_deployment" : "incident_linked";
    const recovery = inc.some((i) => i.recoveryHours !== null) ? "completed" : inc.some((i) => i.censored) ? "unresolved" : "no_evidence";
    failures.push({ deploymentId: f.d.id, repositoryId: f.repo.id, repository: f.repo.name, service: f.d.service, terminalAt: f.terminalAt as Date, cause, failureState: f.failureState, incidents: inc, recovery });
  }
  return { eligible, failures, candidates, failedAll, incidentUsable: usableRepos.size > 0, usableRepos, counts: {}, missingIncident };
}

export type CfrValue = {
  rate: number;
  failures: number;
  eligible: number;
  byCause: { failedDeployment: number; incidentLinked: number; both: number };
  byRepository: { repositoryId: number; repository: string; eligible: number; failures: number; rate: number }[];
  perBucket: { bucket: string; partial: boolean; eligible: number; failures: number; rate: number | null }[];
  incidentLinkCount: number;
  evidenceNote: string;
};
export type CfrResult = MetricResult<CfrValue> & { failedDeployments: number; eligibleAll: number };

export function changeFailureRate(input: DoraInput, facts: DeployFacts[] = deploymentFacts(input), ctx: FailureCtx = failureContext(input, facts)): CfrResult {
  const coverage = coverageNote(input.repos, (r) => r.incidents, false);
  const counts: Record<string, number> = { candidatesNotCounted: ctx.candidates.length };
  const base = { failedDeployments: ctx.failedAll, eligibleAll: facts.filter((f) => f.covered && f.envClass === "production" && f.outcome !== "incomplete" && inPeriod(f.terminalAt, input.period)).length };
  if (input.env.production.length === 0) return { ...base, ...unavailable<CfrValue>(NO_PRODUCTION_REASON, coverage, counts), failedDeployments: 0, eligibleAll: 0 };
  if (input.repos.every((r) => r.deployments === "none")) return { ...base, ...unavailable<CfrValue>("Deployment data has not been collected for the repositories in view", coverage, counts) };
  if (!ctx.incidentUsable) return { ...base, ...unavailable<CfrValue>(NO_INCIDENT_REASON, coverage, counts, [`Failed deployments are shown on their own (${ctx.failedAll}); without incident coverage they are not turned into a rate.`]) };
  const notes: string[] = [];
  counts.excludedNoIncidentCoverage = base.eligibleAll - ctx.eligible.length;
  if (counts.excludedNoIncidentCoverage > 0) notes.push(`Excluded: ${counts.excludedNoIncidentCoverage} deployments in repositories with no incident coverage.`);
  if (ctx.candidates.length > 0) notes.push(`${ctx.candidates.length} time-window incident candidates are listed separately and not counted.`);
  if (ctx.missingIncident > 0) notes.push(`${ctx.missingIncident} incident links point at incidents that are not stored.`);
  if (ctx.eligible.length === 0) return { ...base, ...unavailable<CfrValue>("No production deployment reached a terminal status in the period", coverage, counts, notes) };
  const failures = ctx.failures;
  const failedIds = new Map(failures.map((f) => [f.deploymentId, f]));
  const repoMap = new Map<number, { repositoryId: number; repository: string; eligible: number; failures: number; rate: number }>();
  const slots = bucketSlots(input.period, input.bucket);
  const perBucket = slots.map((s) => ({ bucket: s.start, partial: s.partial, eligible: 0, failures: 0, rate: null as number | null }));
  const bIdx = new Map(perBucket.map((b, i) => [b.bucket, i]));
  for (const f of ctx.eligible) {
    const r = repoMap.get(f.repo.id) ?? { repositoryId: f.repo.id, repository: f.repo.name, eligible: 0, failures: 0, rate: 0 };
    r.eligible++;
    const b = perBucket[bIdx.get(bucketStart(f.terminalAt as Date, input.bucket)) ?? -1];
    if (b) b.eligible++;
    if (failedIds.has(f.d.id)) { r.failures++; if (b) b.failures++; }
    repoMap.set(f.repo.id, r);
  }
  for (const b of perBucket) b.rate = b.eligible > 0 ? b.failures / b.eligible : null;
  const byRepository = [...repoMap.values()].map((r) => ({ ...r, rate: r.failures / r.eligible })).sort((a, b) => a.repository.localeCompare(b.repository));
  const links = failures.reduce((n, f) => n + f.incidents.length, 0);
  const evidenceNote = links === 0
    ? "Incident coverage exists and no deployment in the period is linked to an incident, so failures are failed deployments only."
    : `${failures.filter((f) => f.cause !== "failed_deployment").length} deployments are failures through a qualifying incident link (explicit link or source reference).`;
  let evidence: Evidence = coverage.partial > 0 || coverage.none > 0 || input.repos.some((r) => r.deployments === "partial") || counts.excludedNoIncidentCoverage > 0 ? "incomplete" : "observed";
  notes.push(...windowNotes(coverageNote(input.repos, (r) => r.deployments, true)));
  evidence = downgrade(evidence, input, notes);
  return {
    ...base,
    value: ok({
      rate: failures.length / ctx.eligible.length, failures: failures.length, eligible: ctx.eligible.length,
      byCause: { failedDeployment: failures.filter((f) => f.cause === "failed_deployment").length, incidentLinked: failures.filter((f) => f.cause === "incident_linked").length, both: failures.filter((f) => f.cause === "both").length },
      byRepository, perBucket, incidentLinkCount: links, evidenceNote,
    }),
    evidence, coverage, counts, notes,
  };
}

export type CensoredIncident = { incidentId: number; title: string | null; severity: string | null; openedAt: Date; openHoursSoFar: number };
export type RecoveryValue = {
  completed: number;
  medianHours: number;
  p90Hours: number;
  perBucket: { bucket: string; partial: boolean; n: number; medianHours: number | null }[];
  unresolved: number;
  oldestOpenHours: number | null;
};
export type RecoveryResult = MetricResult<RecoveryValue> & { censored: CensoredIncident[]; noRecoveryEvidence: number };

export function recoveryTime(input: DoraInput, facts: DeployFacts[] = deploymentFacts(input), ctx: FailureCtx = failureContext(input, facts)): RecoveryResult {
  const coverage = coverageNote(input.repos, (r) => r.incidents, false);
  const counts: Record<string, number> = {};
  const empty = { censored: [] as CensoredIncident[], noRecoveryEvidence: 0 };
  if (input.env.production.length === 0) return { ...empty, ...unavailable<RecoveryValue>(NO_PRODUCTION_REASON, coverage, counts) };
  if (!ctx.incidentUsable) return { ...empty, ...unavailable<RecoveryValue>(NO_INCIDENT_REASON, coverage, counts) };
  const notes: string[] = [];
  // One observation per incident, attributed to the earliest failure it is linked to.
  const seen = new Map<number, { inc: FailureIncident; at: Date }>();
  let noRecoveryEvidence = 0;
  for (const f of [...ctx.failures].sort((a, b) => a.terminalAt.getTime() - b.terminalAt.getTime() || a.deploymentId - b.deploymentId)) {
    if (f.incidents.length === 0) noRecoveryEvidence++;
    for (const i of f.incidents) if (!seen.has(i.incidentId)) seen.set(i.incidentId, { inc: i, at: f.terminalAt });
  }
  const done: { h: number; at: Date }[] = [];
  const censored: CensoredIncident[] = [];
  let invalid = 0;
  for (const { inc, at } of [...seen.values()].sort((a, b) => a.inc.incidentId - b.inc.incidentId)) {
    if (inc.resolvedAt) {
      if (inc.recoveryHours === null) invalid++;
      else done.push({ h: inc.recoveryHours, at });
    } else {
      const open = hoursBetween(inc.openedAt, input.asOf) ?? 0;
      censored.push({ incidentId: inc.incidentId, title: inc.title, severity: inc.severity, openedAt: inc.openedAt, openHoursSoFar: open });
    }
  }
  censored.sort((a, b) => b.openHoursSoFar - a.openHoursSoFar || a.incidentId - b.incidentId);
  counts.completed = done.length; counts.unresolved = censored.length; counts.noRecoveryEvidence = noRecoveryEvidence; counts.invalidTimes = invalid;
  if (noRecoveryEvidence > 0) notes.push(`${noRecoveryEvidence} failed deployments have no recovery evidence (no linked incident); recovery is not inferred from later deployments.`);
  if (censored.length > 0) notes.push(`${censored.length} unresolved, oldest open for ${Math.round(censored[0].openHoursSoFar * 10) / 10} h so far; excluded from the median.`);
  if (invalid > 0) notes.push(`${invalid} incidents have a resolved time before the opened time and are not used.`);
  if (ctx.missingIncident > 0) notes.push(`${ctx.missingIncident} incident links point at incidents that are not stored.`);
  let evidence: Evidence = coverage.partial > 0 || coverage.none > 0 ? "incomplete" : "observed";
  evidence = downgrade(evidence, input, notes);
  const res = { censored, noRecoveryEvidence };
  if (done.length === 0) return { ...res, value: unknown("No completed recoveries in the period"), evidence: "unavailable", coverage, counts, notes };
  const hs = done.map((d) => d.h);
  const perBucket = bucketSlots(input.period, input.bucket).map((s) => {
    const xs = done.filter((d) => bucketStart(d.at, input.bucket) === s.start).map((d) => d.h);
    return { bucket: s.start, partial: s.partial, n: xs.length, medianHours: median(xs) };
  });
  return {
    ...res,
    value: ok({ completed: done.length, medianHours: median(hs) as number, p90Hours: percentile(hs, 90) as number, perBucket, unresolved: censored.length, oldestOpenHours: censored[0]?.openHoursSoFar ?? null }),
    evidence, coverage, counts, notes,
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Drilldown rows and the whole analysis

export type DeploymentRow = {
  id: number;
  externalId: string;
  repositoryId: number;
  repository: string;
  service: string | null;
  environment: string;
  envClass: EnvClass;
  sha: string;
  createdAt: Date;
  outcome: Outcome;
  firstSuccessAt: Date | null;
  terminalAt: Date | null;
  rollbackOfExternalId: string | null;
  counted: "frequency" | "failed" | "incomplete" | "excluded_non_production" | "excluded_unknown_environment" | "excluded_no_coverage";
  statuses: { state: string; at: Date }[];
  commitShas: string[];
  commitCount: number;
  incidentLinks: { incidentId: number; evidence: string; qualifying: boolean }[];
};

export type DoraAnalysis = {
  period: DateRange;
  asOf: Date;
  bucket: Bucket;
  hasProduction: boolean;
  truncated: boolean;
  frequency: MetricResult<FrequencyValue>;
  leadTime: MetricResult<LeadTimeValue>;
  changeFailureRate: CfrResult;
  recovery: RecoveryResult;
  rework: typeof REWORK_UNAVAILABLE;
  rows: { deployments: DeploymentRow[]; changes: ChangeRow[]; failures: FailureRow[]; candidates: CandidateRow[] };
};

export function analyzeDora(input: DoraInput): DoraAnalysis {
  const facts = deploymentFacts(input);
  const changes = buildChanges(input, facts);
  const ctx = failureContext(input, facts);
  const linksByDep = new Map<number, IncidentLinkInput[]>();
  for (const l of input.links) linksByDep.set(l.deploymentId, [...(linksByDep.get(l.deploymentId) ?? []), l]);
  const deployments: DeploymentRow[] = facts.filter((f) => inPeriod(f.anchor, input.period)).map((f): DeploymentRow => ({
    id: f.d.id, externalId: f.d.externalId, repositoryId: f.repo.id, repository: f.repo.name, service: f.d.service, environment: f.d.environmentRaw, envClass: f.envClass, sha: f.d.sha,
    createdAt: f.d.createdAt, outcome: f.outcome, firstSuccessAt: f.firstSuccessAt, terminalAt: f.terminalAt, rollbackOfExternalId: f.d.rollbackOfExternalId,
    counted: !f.covered ? "excluded_no_coverage" : f.envClass === "unknown" ? "excluded_unknown_environment" : f.envClass === "non_production" ? "excluded_non_production" : f.outcome === "incomplete" ? "incomplete" : f.outcome === "failed" ? "failed" : "frequency",
    statuses: [...f.d.statuses].sort((a, b) => a.at.getTime() - b.at.getTime()),
    commitShas: f.d.commits.map((c) => c.sha).sort().slice(0, 25), commitCount: f.d.commits.length,
    incidentLinks: (linksByDep.get(f.d.id) ?? []).map((l) => ({ incidentId: l.incidentId, evidence: l.evidence, qualifying: l.qualifying && QUALIFYING_EVIDENCE.has(l.evidence) })),
  })).sort((a, b) => (b.terminalAt ?? b.createdAt).getTime() - (a.terminalAt ?? a.createdAt).getTime() || b.id - a.id);
  return {
    period: input.period, asOf: input.asOf, bucket: input.bucket, hasProduction: input.env.production.length > 0, truncated: input.truncated,
    frequency: deploymentFrequency(input, facts),
    leadTime: changeLeadTime(input, facts, changes),
    changeFailureRate: changeFailureRate(input, facts, ctx),
    recovery: recoveryTime(input, facts, ctx),
    rework: REWORK_UNAVAILABLE,
    rows: { deployments, changes, failures: [...ctx.failures].sort((a, b) => b.terminalAt.getTime() - a.terminalAt.getTime() || b.deploymentId - a.deploymentId), candidates: ctx.candidates.sort((a, b) => a.deploymentId - b.deploymentId || a.incidentId - b.incidentId) },
  };
}

/** The part of the analysis that is safe to send without evidence capability: aggregates only, no rows. */
export function summaryOf(a: DoraAnalysis): Omit<DoraAnalysis, "rows"> {
  const { rows: _rows, ...rest } = a;
  void _rows;
  return rest;
}
