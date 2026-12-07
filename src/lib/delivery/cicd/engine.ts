import { median, ok, percentile, unknown, type Coverage, type Evidence, type Measured } from "../types";

// CI/CD health metrics over pipeline run ATTEMPTS (one row per attempt) and jobs. Pure and deterministic: no database, clock or randomness.
// Periods are half-open UTC instants [from, to). A CI failure is never turned into an incident, and nothing here names a person or a test.

export type RunInput = {
  id: number; repositoryId: number; repository: string; externalId: string; attempt: number; workflow: string | null; headSha: string | null;
  branch?: string | null; event?: string | null;
  status: string; conclusion: string | null; createdAt: Date; startedAt: Date | null; completedAt: Date | null;
};
export type JobInput = { runId: number; name: string; status: string; conclusion: string | null; createdAt: Date | null; startedAt: Date | null; completedAt: Date | null };
export type CiParams = { minSample: number; minBucketSample: number; repeatedFailureRuns: number; minFlakyCommits: number; bucket: "day" | "week" };
export const DEFAULT_CI_PARAMS: CiParams = { minSample: 5, minBucketSample: 3, repeatedFailureRuns: 3, minFlakyCommits: 2, bucket: "week" };

export type CiInput = {
  runs: RunInput[]; jobs: JobInput[];
  repositories: { id: number; fullName: string }[];
  /** Pipelines-dataset coverage per repository id (missing = none). */
  coverage: Map<number, Coverage | undefined>;
  /** Most recent run creation per repository, over all time (not just the window), when known. */
  latestRunAt?: Map<number, Date | null>;
  range: { from: Date; to: Date };
  asOf: Date;
  params?: Partial<CiParams>;
};

export type Metric<T> = { value: Measured<T>; n: number; evidence: Evidence };
export type Dist = { n: number; p50: number; p90: number; max: number };
export type Rate = { rate: number; success: number; denominator: number };

export type Definition = { label: string; formula: string; evidence: string; limitation: string };
export const DEFINITIONS: Record<string, Definition> = {
  success_rate: {
    label: "Pipeline success rate",
    formula: "Completed attempts that concluded success divided by completed attempts that concluded success, failure or timed out. Cancelled, skipped, neutral, stale and action-required attempts are counted separately and are not in the denominator.",
    evidence: "Observed from run attempts; incomplete when pipeline coverage is partial.",
    limitation: "Every retry is an attempt, so a run that failed and then passed counts one failure and one success. A rate says nothing about test quality.",
  },
  duration: {
    label: "Duration",
    formula: "Completed time minus started time for completed attempts that concluded success, failure or timed out. Shown as median (p50) and 90th percentile (p90).",
    evidence: "Observed.",
    limitation: "Excludes queueing and attempts still running.",
  },
  queue: {
    label: "Queue time",
    formula: "Started time minus created time. Per run attempt; per job when job data exists.",
    evidence: "Observed.",
    limitation: "Runner availability, concurrency limits and approval waits are not separated.",
  },
  retries: {
    label: "Retry frequency",
    formula: "Share of runs (by run id) that have more than one attempt, and the mean number of attempts per run.",
    evidence: "Observed.",
    limitation: "A manual re-run and an automatic retry look the same.",
  },
  repeated_failures: {
    label: "Repeated failures",
    formula: "The same repository + workflow (and job, when jobs exist) failing in at least N distinct runs in the period. N is a parameter, not a benchmark.",
    evidence: "Observed.",
    limitation: "Says the same pipeline keeps failing, not why. It is not an incident.",
  },
  flaky: {
    label: "Flaky pipeline candidates",
    formula: "A repository + workflow (and job) where the SAME commit (head sha) has a failed attempt and a LATER successful attempt, counted by the number of distinct commits affected. Listed when at least the minimum number of commits is affected.",
    evidence: "Inferred: contradictory outcomes under identical code, with the evidence count shown.",
    limitation: "Always a candidate, never a verdict, and never about a test (no test-level data). A retry alone, a failure followed by a success on a different commit, or a single occurrence is not listed.",
  },
  bottlenecks: {
    label: "CI bottlenecks",
    formula: "Workflows and jobs ranked by 90th-percentile duration, and workflows ranked by longest queue time, each with enough samples.",
    evidence: "Observed.",
    limitation: "Repository and workflow level only.",
  },
  freshness: {
    label: "Freshness",
    formula: "Hours since the last successful pipeline fetch (coverage), and since the most recent run.",
    evidence: "Observed from ingestion coverage and run times.",
    limitation: "A quiet repository can have an old last run while its data is current; compare both.",
  },
};

export const SUCCESS = new Set(["success"]);
export const FAILED = new Set(["failure", "timed_out"]);
export const EXCLUDED = ["cancelled", "skipped", "neutral", "stale", "action_required"] as const;

export type AttemptClass = "success" | "failed" | "excluded" | "incomplete";
export function classify(status: string, conclusion: string | null): AttemptClass {
  if (status !== "completed" || !conclusion) return "incomplete";
  if (SUCCESS.has(conclusion)) return "success";
  if (FAILED.has(conclusion)) return "failed";
  return "excluded";
}

const minutes = (a: Date | null, b: Date | null): number | null => (a && b && b >= a ? (b.getTime() - a.getTime()) / 60_000 : null);
const inRange = (d: Date, r: { from: Date; to: Date }) => d >= r.from && d < r.to;
const usable = (c: Coverage | undefined) => !!c && (c.status === "complete" || c.status === "partial");
const label = (w: string | null) => w ?? "(unnamed workflow)";

export function distOf(xs: number[]): Dist | null {
  return xs.length ? { n: xs.length, p50: median(xs) as number, p90: percentile(xs, 90) as number, max: Math.max(...xs) } : null;
}
function distMetric(xs: number[], min: number, evidence: Evidence, why: string): Metric<Dist> {
  if (evidence === "unavailable") return { value: unknown("Pipeline data is unavailable for the repositories in view."), n: 0, evidence };
  const d = distOf(xs);
  if (!d) return { value: unknown(why), n: 0, evidence };
  if (d.n < min) return { value: unknown(`Insufficient data: ${d.n} measured, at least ${min} needed.`), n: d.n, evidence };
  return { value: ok(d), n: d.n, evidence };
}
function rateOf(runs: { cls: AttemptClass }[], min: number): Measured<Rate> {
  const success = runs.filter((r) => r.cls === "success").length;
  const denominator = success + runs.filter((r) => r.cls === "failed").length;
  if (denominator === 0) return unknown("No completed attempts with a success or failure outcome.");
  if (denominator < min) return unknown(`Insufficient data: ${denominator} attempts, at least ${min} needed.`);
  return ok({ rate: success / denominator, success, denominator });
}

export type Attempt = RunInput & { cls: AttemptClass; queueMinutes: number | null; durationMinutes: number | null };

function prepare(input: CiInput): { attempts: Attempt[]; goodIds: Set<number>; jobsByRun: Map<number, JobInput[]> } {
  const inView = new Set(input.repositories.map((r) => r.id));
  const goodIds = new Set(input.repositories.filter((r) => usable(input.coverage.get(r.id))).map((r) => r.id));
  const seen = new Set<string>();
  const attempts: Attempt[] = [];
  for (const r of input.runs) {
    if (!inView.has(r.repositoryId) || !goodIds.has(r.repositoryId) || !inRange(r.createdAt, input.range)) continue;
    const k = `${r.repositoryId}|${r.externalId}|${r.attempt}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const cls = classify(r.status, r.conclusion);
    attempts.push({ ...r, cls, queueMinutes: minutes(r.createdAt, r.startedAt), durationMinutes: cls === "success" || cls === "failed" ? minutes(r.startedAt, r.completedAt) : null });
  }
  attempts.sort((a, b) => a.repository.localeCompare(b.repository) || label(a.workflow).localeCompare(label(b.workflow)) || a.createdAt.getTime() - b.createdAt.getTime() || a.externalId.localeCompare(b.externalId) || a.attempt - b.attempt);
  const ids = new Set(attempts.map((a) => a.id));
  const jobsByRun = new Map<number, JobInput[]>();
  for (const j of input.jobs) if (ids.has(j.runId)) jobsByRun.set(j.runId, [...(jobsByRun.get(j.runId) ?? []), j]);
  return { attempts, goodIds, jobsByRun };
}

/** Run attempts in view for the period (the drilldown evidence rows), ordered by repository, workflow, time. */
export const runRows = (input: CiInput): Attempt[] => prepare(input).attempts;

export type FlakyCandidate = {
  label: "flaky candidate"; level: "workflow" | "job"; repositoryId: number; repository: string; workflow: string; job: string | null;
  commitsAffected: number; failedAttempts: number; laterSuccesses: number; exampleShas: string[]; lastSeenAt: string;
};
export type RepeatedFailure = { level: "workflow" | "job"; repositoryId: number; repository: string; workflow: string; job: string | null; distinctRuns: number; failedAttempts: number; lastFailureAt: string };

type Ev = { repositoryId: number; repository: string; workflow: string; job: string | null; sha: string | null; cls: "success" | "failed"; t: number; run: string; attempt: number; runKey: string };

export function findFlaky(events: Ev[], minCommits: number): { candidates: FlakyCandidate[]; singleOccurrences: number } {
  const groups = new Map<string, Ev[]>();
  for (const e of events) {
    if (!e.sha) continue;
    const k = `${e.repositoryId}|${e.workflow}|${e.job ?? ""}`;
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  const candidates: FlakyCandidate[] = [];
  let single = 0;
  for (const g of groups.values()) {
    const bySha = new Map<string, Ev[]>();
    for (const e of g) bySha.set(e.sha as string, [...(bySha.get(e.sha as string) ?? []), e]);
    const shas: string[] = [];
    let failedAttempts = 0, laterSuccesses = 0, last = 0;
    for (const [sha, es] of [...bySha.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const later = (f: Ev, s: Ev) => s.t > f.t || (s.t === f.t && s.runKey === f.runKey && s.attempt > f.attempt);
      const fails = es.filter((e) => e.cls === "failed");
      const wins = es.filter((e) => e.cls === "success");
      const flipped = fails.filter((f) => wins.some((s) => later(f, s)));
      if (!flipped.length) continue;
      shas.push(sha);
      failedAttempts += flipped.length;
      laterSuccesses += wins.filter((s) => fails.some((f) => later(f, s))).length;
      last = Math.max(last, ...es.map((e) => e.t));
    }
    if (!shas.length) continue;
    if (shas.length < minCommits) { single++; continue; }
    const f = g[0];
    candidates.push({ label: "flaky candidate", level: f.job === null ? "workflow" : "job", repositoryId: f.repositoryId, repository: f.repository, workflow: f.workflow, job: f.job, commitsAffected: shas.length, failedAttempts, laterSuccesses, exampleShas: shas.slice(0, 3), lastSeenAt: new Date(last).toISOString() });
  }
  candidates.sort((a, b) => b.commitsAffected - a.commitsAffected || a.repository.localeCompare(b.repository) || a.workflow.localeCompare(b.workflow) || (a.job ?? "").localeCompare(b.job ?? ""));
  return { candidates, singleOccurrences: single };
}

export type TrendPoint = { label: string; partial: boolean; attempts: number; failed: number; success: number; successRate: Measured<number>; durationP50: Measured<number>; durationP90: Measured<number> };
export type RepoCiRow = { repositoryId: number; repository: string; coverage: Coverage["status"]; evidence: Evidence; attempts: number; failed: number; successRate: Measured<Rate>; durationP50: Measured<number> };
export type WorkflowRow = { repositoryId: number; repository: string; workflow: string; attempts: number; failed: number; successRate: Measured<Rate>; durationP90: Measured<number>; queueP90: Measured<number>; queueMax: number | null };
export type JobRow = { repositoryId: number; repository: string; workflow: string; job: string; samples: number; failed: number; durationP90: Measured<number> };

export type CiSummary = {
  asOf: string; range: { from: string; to: string }; params: CiParams;
  repositoriesInView: number; excludedRepositories: number;
  coverage: { overall: Evidence; pipelines: Record<string, number> };
  overview: { attempts: number; completed: number; success: number; failed: number; inProgress: number; excluded: Record<string, number> };
  successRate: Metric<Rate>; duration: Metric<Dist>; queue: Metric<Dist>; jobQueue: Metric<Dist>; hasJobs: boolean;
  retries: { runs: number; retriedRuns: number; share: Measured<number>; attemptsPerRun: Measured<number>; evidence: Evidence };
  trend: { bucket: "day" | "week"; points: TrendPoint[] };
  byRepository: RepoCiRow[]; byWorkflow: WorkflowRow[];
  bottlenecks: { slowestWorkflows: WorkflowRow[]; slowestJobs: JobRow[]; longestQueue: WorkflowRow[] };
  repeatedFailures: RepeatedFailure[];
  flaky: { candidates: FlakyCandidate[]; singleOccurrences: number; minCommits: number; evidence: Evidence };
  freshness: { repositories: { repositoryId: number; repository: string; hoursSinceFetch: Measured<number>; hoursSinceLastRun: Measured<number> }[]; oldestFetchHours: Measured<number>; newestRunHoursAgo: Measured<number> };
};

function bucketsOf(range: { from: Date; to: Date }, kind: "day" | "week") {
  const DAY = 86_400_000;
  let t = range.from.getTime();
  if (kind === "week") t -= ((new Date(t).getUTCDay() + 6) % 7) * DAY;
  const step = kind === "week" ? 7 * DAY : DAY;
  const out: { start: number; end: number; label: string; partial: boolean }[] = [];
  for (; t < range.to.getTime(); t += step) out.push({ start: t, end: t + step, label: new Date(t).toISOString().slice(0, 10), partial: t < range.from.getTime() || t + step > range.to.getTime() });
  return out;
}

const hrs = (from: Date | null | undefined, to: Date): Measured<number> => (from ? ok(Math.max(0, (to.getTime() - from.getTime()) / 3_600_000)) : unknown("Never recorded."));

export function summarizeCi(input: CiInput): CiSummary {
  const params: CiParams = { ...DEFAULT_CI_PARAMS, ...input.params };
  const min = params.minSample;
  const { attempts, goodIds, jobsByRun } = prepare(input);
  const repos = [...input.repositories].sort((a, b) => a.fullName.localeCompare(b.fullName) || a.id - b.id);
  const partial = repos.some((r) => input.coverage.get(r.id)?.status === "partial");
  const overall: Evidence = goodIds.size === 0 ? "unavailable" : partial || goodIds.size < repos.length ? "incomplete" : "observed";
  const tally: Record<string, number> = { complete: 0, partial: 0, failed: 0, unavailable: 0, none: 0 };
  for (const r of repos) tally[input.coverage.get(r.id)?.status ?? "none"]++;

  const by = (c: AttemptClass) => attempts.filter((a) => a.cls === c);
  const excluded: Record<string, number> = Object.fromEntries(EXCLUDED.map((c) => [c, 0]));
  for (const a of by("excluded")) if (a.conclusion) excluded[a.conclusion] = (excluded[a.conclusion] ?? 0) + 1;
  const overview = { attempts: attempts.length, completed: attempts.length - by("incomplete").length, success: by("success").length, failed: by("failed").length, inProgress: by("incomplete").length, excluded };

  const successRate: Metric<Rate> = overall === "unavailable" ? { value: unknown("Pipeline data is unavailable for the repositories in view."), n: 0, evidence: overall } : { value: rateOf(attempts, min), n: overview.success + overview.failed, evidence: overall };
  const duration = distMetric(attempts.flatMap((a) => (a.durationMinutes === null ? [] : [a.durationMinutes])), min, overall, "No completed attempts with start and finish times.");
  const queue = distMetric(attempts.flatMap((a) => (a.queueMinutes === null ? [] : [a.queueMinutes])), min, overall, "No attempts with a recorded start time.");
  const jobList = attempts.flatMap((a) => jobsByRun.get(a.id) ?? []);
  const jq = jobList.flatMap((j) => { const m = minutes(j.createdAt, j.startedAt); return m === null ? [] : [m]; });
  const jobQueue = distMetric(jq, min, overall, jobList.length ? "No jobs with created and started times." : "No job data was fetched.");

  // retries (by run id)
  const perRun = new Map<string, number>();
  for (const a of attempts) { const k = `${a.repositoryId}|${a.externalId}`; perRun.set(k, (perRun.get(k) ?? 0) + 1); }
  const runsN = perRun.size, retried = [...perRun.values()].filter((n) => n > 1).length;
  const retries = {
    runs: runsN, retriedRuns: retried, evidence: overall,
    share: overall === "unavailable" ? unknown("Pipeline data is unavailable for the repositories in view.") : runsN < min ? unknown(`Insufficient data: ${runsN} runs, at least ${min} needed.`) : ok(retried / runsN),
    attemptsPerRun: overall === "unavailable" ? unknown("Pipeline data is unavailable for the repositories in view.") : runsN < min ? unknown(`Insufficient data: ${runsN} runs, at least ${min} needed.`) : ok(attempts.length / runsN),
  };

  // trend
  const points: TrendPoint[] = bucketsOf(input.range, params.bucket).map((b) => {
    const inB = attempts.filter((a) => a.createdAt.getTime() >= b.start && a.createdAt.getTime() < b.end);
    const ds = inB.flatMap((a) => (a.durationMinutes === null ? [] : [a.durationMinutes]));
    const r = rateOf(inB, params.minBucketSample);
    const pd = (p: number): Measured<number> => (ds.length < params.minBucketSample ? unknown(`Insufficient data: ${ds.length} measured, at least ${params.minBucketSample} needed.`) : ok(p === 50 ? (median(ds) as number) : (percentile(ds, p) as number)));
    return { label: b.label, partial: b.partial, attempts: inB.length, success: inB.filter((a) => a.cls === "success").length, failed: inB.filter((a) => a.cls === "failed").length, successRate: r.status === "ok" ? ok(r.value.rate) : r, durationP50: pd(50), durationP90: pd(90) };
  });

  // by repository / workflow
  const byRepository: RepoCiRow[] = repos.map((r) => {
    const mine = attempts.filter((a) => a.repositoryId === r.id);
    const c = input.coverage.get(r.id);
    const ds = mine.flatMap((a) => (a.durationMinutes === null ? [] : [a.durationMinutes]));
    return {
      repositoryId: r.id, repository: r.fullName, coverage: (c?.status ?? "none") as Coverage["status"], evidence: !goodIds.has(r.id) ? "unavailable" : c?.status === "partial" ? "incomplete" : "observed",
      attempts: mine.length, failed: mine.filter((a) => a.cls === "failed").length,
      successRate: !goodIds.has(r.id) ? unknown("Pipeline data was not fetched for this repository.") : rateOf(mine, min),
      durationP50: !goodIds.has(r.id) ? unknown("Pipeline data was not fetched for this repository.") : ds.length < min ? unknown(ds.length ? `Insufficient data: ${ds.length} measured, at least ${min} needed.` : "No completed attempts with start and finish times.") : ok(median(ds) as number),
    };
  });
  const wfGroups = new Map<string, Attempt[]>();
  for (const a of attempts) { const k = `${a.repositoryId}|${label(a.workflow)}`; wfGroups.set(k, [...(wfGroups.get(k) ?? []), a]); }
  const p90m = (xs: number[]): Measured<number> => (xs.length < min ? unknown(xs.length ? `Insufficient data: ${xs.length} measured, at least ${min} needed.` : "Nothing measured.") : ok(percentile(xs, 90) as number));
  const byWorkflow: WorkflowRow[] = [...wfGroups.values()].map((g) => {
    const q = g.flatMap((a) => (a.queueMinutes === null ? [] : [a.queueMinutes]));
    return {
      repositoryId: g[0].repositoryId, repository: g[0].repository, workflow: label(g[0].workflow), attempts: g.length, failed: g.filter((a) => a.cls === "failed").length,
      successRate: rateOf(g, min), durationP90: p90m(g.flatMap((a) => (a.durationMinutes === null ? [] : [a.durationMinutes]))), queueP90: p90m(q), queueMax: q.length >= min ? Math.max(...q) : null,
    };
  }).sort((a, b) => a.repository.localeCompare(b.repository) || a.workflow.localeCompare(b.workflow));

  // jobs
  const jobGroups = new Map<string, { a: Attempt; j: JobInput }[]>();
  for (const a of attempts) for (const j of jobsByRun.get(a.id) ?? []) { const k = `${a.repositoryId}|${label(a.workflow)}|${j.name}`; jobGroups.set(k, [...(jobGroups.get(k) ?? []), { a, j }]); }
  const jobRows: JobRow[] = [...jobGroups.values()].map((g) => ({
    repositoryId: g[0].a.repositoryId, repository: g[0].a.repository, workflow: label(g[0].a.workflow), job: g[0].j.name, samples: g.length,
    failed: g.filter((x) => classify(x.j.status, x.j.conclusion) === "failed").length,
    durationP90: p90m(g.filter((x) => ["success", "failed"].includes(classify(x.j.status, x.j.conclusion))).flatMap((x) => { const m = minutes(x.j.startedAt, x.j.completedAt); return m === null ? [] : [m]; })),
  }));
  const val = (m: Measured<number>) => (m.status === "ok" ? m.value : -1);
  const tie = (a: { repository: string; workflow: string }, b: { repository: string; workflow: string }) => a.repository.localeCompare(b.repository) || a.workflow.localeCompare(b.workflow);
  const bottlenecks = {
    slowestWorkflows: byWorkflow.filter((w) => w.durationP90.status === "ok").sort((a, b) => val(b.durationP90) - val(a.durationP90) || tie(a, b)).slice(0, 10),
    slowestJobs: jobRows.filter((j) => j.durationP90.status === "ok").sort((a, b) => val(b.durationP90) - val(a.durationP90) || tie(a, b) || a.job.localeCompare(b.job)).slice(0, 10),
    longestQueue: byWorkflow.filter((w) => w.queueP90.status === "ok").sort((a, b) => val(b.queueP90) - val(a.queueP90) || tie(a, b)).slice(0, 10),
  };

  // repeated failures: distinct runs (by run id), workflow level, plus job level where jobs exist
  const rep = new Map<string, { f: RepeatedFailure; runs: Set<string> }>();
  const bump = (level: "workflow" | "job", a: Attempt, job: string | null, at: Date) => {
    const k = `${level}|${a.repositoryId}|${label(a.workflow)}|${job ?? ""}`;
    const cur = rep.get(k) ?? { f: { level, repositoryId: a.repositoryId, repository: a.repository, workflow: label(a.workflow), job, distinctRuns: 0, failedAttempts: 0, lastFailureAt: at.toISOString() }, runs: new Set<string>() };
    cur.runs.add(a.externalId); cur.f.failedAttempts++;
    if (at.toISOString() > cur.f.lastFailureAt) cur.f.lastFailureAt = at.toISOString();
    rep.set(k, cur);
  };
  for (const a of attempts) {
    const at = a.completedAt ?? a.createdAt;
    if (a.cls === "failed") bump("workflow", a, null, at);
    for (const j of jobsByRun.get(a.id) ?? []) if (classify(j.status, j.conclusion) === "failed") bump("job", a, j.name, j.completedAt ?? at);
  }
  const repeatedFailures = [...rep.values()].map(({ f, runs }) => ({ ...f, distinctRuns: runs.size })).filter((f) => f.distinctRuns >= params.repeatedFailureRuns)
    .sort((a, b) => b.distinctRuns - a.distinctRuns || a.repository.localeCompare(b.repository) || a.workflow.localeCompare(b.workflow) || (a.job ?? "").localeCompare(b.job ?? "") || a.level.localeCompare(b.level));

  // flaky candidates
  const evs: Ev[] = [];
  for (const a of attempts) {
    if (a.cls !== "success" && a.cls !== "failed") continue;
    const t = (a.completedAt ?? a.startedAt ?? a.createdAt).getTime();
    evs.push({ repositoryId: a.repositoryId, repository: a.repository, workflow: label(a.workflow), job: null, sha: a.headSha, cls: a.cls, t, run: a.externalId, attempt: a.attempt, runKey: `${a.repositoryId}|${a.externalId}` });
    for (const j of jobsByRun.get(a.id) ?? []) {
      const c = classify(j.status, j.conclusion);
      if (c === "success" || c === "failed") evs.push({ repositoryId: a.repositoryId, repository: a.repository, workflow: label(a.workflow), job: j.name, sha: a.headSha, cls: c, t: (j.completedAt ?? j.startedAt ?? a.completedAt ?? a.createdAt).getTime(), run: a.externalId, attempt: a.attempt, runKey: `${a.repositoryId}|${a.externalId}` });
    }
  }
  const fl = overall === "unavailable" ? { candidates: [], singleOccurrences: 0 } : findFlaky(evs, params.minFlakyCommits);

  // freshness
  const freshRepos = repos.map((r) => {
    const c = input.coverage.get(r.id);
    const latest = input.latestRunAt?.get(r.id) ?? attempts.filter((a) => a.repositoryId === r.id).reduce<Date | null>((m, a) => (!m || a.createdAt > m ? a.createdAt : m), null);
    return { repositoryId: r.id, repository: r.fullName, hoursSinceFetch: c?.lastSuccessAt ? hrs(c.lastSuccessAt, input.asOf) : unknown("No successful pipeline fetch has been recorded."), hoursSinceLastRun: hrs(latest, input.asOf) };
  });
  const fetches = freshRepos.map((f) => f.hoursSinceFetch).filter((m): m is { status: "ok"; value: number } => m.status === "ok").map((m) => m.value);
  const lastRuns = freshRepos.map((f) => f.hoursSinceLastRun).filter((m): m is { status: "ok"; value: number } => m.status === "ok").map((m) => m.value);

  return {
    asOf: input.asOf.toISOString(), range: { from: input.range.from.toISOString(), to: input.range.to.toISOString() }, params,
    repositoriesInView: repos.length, excludedRepositories: repos.length - goodIds.size, coverage: { overall, pipelines: tally },
    overview, successRate, duration, queue, jobQueue, hasJobs: jobList.length > 0, retries, trend: { bucket: params.bucket, points },
    byRepository, byWorkflow, bottlenecks, repeatedFailures,
    flaky: { ...fl, minCommits: params.minFlakyCommits, evidence: overall === "unavailable" ? "unavailable" : overall === "incomplete" ? "incomplete" : "inferred" },
    freshness: {
      repositories: freshRepos,
      oldestFetchHours: fetches.length < freshRepos.length || !fetches.length ? unknown(freshRepos.length ? "At least one repository has no recorded successful fetch." : "No repositories in view.") : ok(Math.max(...fetches)),
      newestRunHoursAgo: lastRuns.length ? ok(Math.min(...lastRuns)) : unknown("No runs recorded."),
    },
  };
}
