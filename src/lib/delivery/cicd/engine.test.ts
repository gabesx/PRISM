import { describe, expect, it } from "vitest";
import { classify, DEFINITIONS, runRows, summarizeCi, type JobInput, type RunInput } from "./engine";
import type { Coverage } from "../types";

const d = (day: number, h = 0, m = 0) => new Date(Date.UTC(2026, 2, day, h, m));
const RANGE = { from: d(1), to: d(15) };
const ASOF = d(16);
const cov = (status: Coverage["status"]): Coverage => ({ dataset: "pipelines", status, coveredFrom: d(1), coveredTo: d(16), lastSuccessAt: d(15, 12), itemCount: 5 });
let n = 0;
const run = (o: Partial<RunInput> = {}): RunInput => {
  const id = ++n;
  return { id, repositoryId: 1, repository: "org/a", externalId: `r${id}`, attempt: 1, workflow: "CI", headSha: `sha${id}`, status: "completed", conclusion: "success", createdAt: d(2, 1), startedAt: d(2, 1, 2), completedAt: d(2, 1, 12), ...o };
};
const input = (runs: RunInput[], jobs: JobInput[] = [], status: Coverage["status"] = "complete", params = {}) => ({
  runs, jobs, repositories: [{ id: 1, fullName: "org/a" }], coverage: new Map([[1, cov(status)]]), range: RANGE, asOf: ASOF, params: { minSample: 1, minBucketSample: 1, ...params },
});
const job = (r: RunInput, name: string, conclusion: string, o: Partial<JobInput> = {}): JobInput => ({ runId: r.id, name, status: "completed", conclusion, createdAt: r.createdAt, startedAt: r.startedAt, completedAt: r.completedAt, ...o });

describe("success rate", () => {
  it("excludes cancelled, skipped, neutral, stale and action_required from the denominator and reports them", () => {
    const runs = [run(), run(), run({ conclusion: "failure" }), run({ conclusion: "timed_out" }), run({ conclusion: "cancelled" }), run({ conclusion: "skipped" }), run({ conclusion: "neutral" }), run({ conclusion: "stale" }), run({ conclusion: "action_required" }), run({ status: "in_progress", conclusion: null, completedAt: null })];
    const s = summarizeCi(input(runs));
    expect(s.successRate.value).toEqual({ status: "ok", value: { rate: 0.5, success: 2, denominator: 4 } });
    expect(s.overview.excluded).toMatchObject({ cancelled: 1, skipped: 1, neutral: 1, stale: 1, action_required: 1 });
    expect(s.overview.inProgress).toBe(1);
  });
  it("classifies attempts", () => {
    expect(classify("completed", "success")).toBe("success");
    expect(classify("queued", null)).toBe("incomplete");
    expect(classify("completed", "cancelled")).toBe("excluded");
  });
  it("is Unknown below the minimum sample and with no attempts", () => {
    const s = summarizeCi(input([run(), run()], [], "complete", { minSample: 5 }));
    expect(s.successRate.value.status).toBe("unknown");
    expect((s.successRate.value as { reason: string }).reason).toContain("at least 5");
    expect(summarizeCi(input([])).successRate.value.status).toBe("unknown");
  });
});

describe("coverage", () => {
  it.each(["none", "failed", "unavailable"] as const)("pipelines coverage %s makes everything Unknown", (status) => {
    const s = summarizeCi(input([run(), run()], [], status));
    expect(s.coverage.overall).toBe("unavailable");
    expect(s.successRate.value.status).toBe("unknown");
    expect(s.duration.value.status).toBe("unknown");
    expect(s.overview.attempts).toBe(0);
    expect(s.flaky.evidence).toBe("unavailable");
    expect(s.byRepository[0].evidence).toBe("unavailable");
  });
  it("partial coverage shows the value flagged incomplete", () => {
    const s = summarizeCi(input([run(), run()], [], "partial"));
    expect(s.successRate.value.status).toBe("ok");
    expect(s.successRate.evidence).toBe("incomplete");
  });
});

describe("duration, queue, retries", () => {
  it("duration is completed-minus-started for completed attempts; queue is started-minus-created", () => {
    const s = summarizeCi(input([run(), run({ startedAt: d(2, 1, 4), completedAt: d(2, 1, 24) }), run({ status: "in_progress", conclusion: null, completedAt: null })]));
    expect(s.duration.value).toMatchObject({ status: "ok", value: { n: 2 } });
    expect(s.duration.value.status === "ok" && s.duration.value.value.p50).toBe(15);
    expect(s.queue.n).toBe(3);
    expect(s.queue.value.status === "ok" && s.queue.value.value.p50).toBe(2);
  });
  it("counts retried runs once by run id and reports attempts per run", () => {
    const a1 = run({ externalId: "X", attempt: 1, conclusion: "failure" });
    const a2 = run({ externalId: "X", attempt: 2 });
    const solo = run();
    const s = summarizeCi(input([a1, a2, solo, { ...a2 }]));
    expect(s.retries).toMatchObject({ runs: 2, retriedRuns: 1 });
    expect(s.retries.share).toEqual({ status: "ok", value: 0.5 });
    expect(s.retries.attemptsPerRun).toEqual({ status: "ok", value: 1.5 });
  });
  it("job queue time uses jobs when they exist", () => {
    const r = run();
    const s = summarizeCi(input([r], [job(r, "build", "success", { startedAt: d(2, 1, 5) })]));
    expect(s.hasJobs).toBe(true);
    expect(s.jobQueue.value.status === "ok" && s.jobQueue.value.value.p50).toBe(5);
    expect(summarizeCi(input([r])).jobQueue.value.status).toBe("unknown");
  });
});

describe("repeated failures", () => {
  it("needs N distinct runs; attempts of the same run count once", () => {
    const f = (x: string, att = 1) => run({ externalId: x, attempt: att, conclusion: "failure" });
    const two = summarizeCi(input([f("a"), f("b"), f("b", 2)]));
    expect(two.repeatedFailures).toHaveLength(0);
    const three = summarizeCi(input([f("a"), f("b"), f("c")]));
    expect(three.repeatedFailures[0]).toMatchObject({ level: "workflow", workflow: "CI", distinctRuns: 3, job: null });
  });
  it("adds a job level when jobs exist and does not mix different workflows", () => {
    const rs = [run({ conclusion: "failure" }), run({ conclusion: "failure" }), run({ conclusion: "failure" }), run({ workflow: "Other", conclusion: "failure" })];
    const jobs = rs.map((r) => job(r, "lint", "failure"));
    const s = summarizeCi(input(rs, jobs));
    expect(s.repeatedFailures.map((r) => `${r.level}:${r.workflow}:${r.job}`).sort()).toEqual(["job:CI:lint", "workflow:CI:null"]);
  });
});

describe("flaky candidates", () => {
  const pair = (sha: string, wf = "CI") => [run({ workflow: wf, headSha: sha, conclusion: "failure", createdAt: d(3), startedAt: d(3, 0, 1), completedAt: d(3, 0, 10) }), run({ workflow: wf, headSha: sha, conclusion: "success", createdAt: d(3, 1), startedAt: d(3, 1, 1), completedAt: d(3, 1, 10) })];
  it("needs the same sha with a failure and a later success, counted by distinct commits, labelled a candidate", () => {
    const s = summarizeCi(input([...pair("s1"), ...pair("s2"), ...pair("s3")]));
    expect(s.flaky.candidates).toHaveLength(1);
    expect(s.flaky.candidates[0]).toMatchObject({ label: "flaky candidate", commitsAffected: 3, failedAttempts: 3, laterSuccesses: 3, level: "workflow" });
  });
  it("a retry that passes on a DIFFERENT sha is not flaky", () => {
    const s = summarizeCi(input([run({ headSha: "a", conclusion: "failure" }), run({ headSha: "b", conclusion: "success", createdAt: d(3) }), run({ headSha: "c", conclusion: "failure" }), run({ headSha: "d", conclusion: "success", createdAt: d(4) })]));
    expect(s.flaky.candidates).toHaveLength(0);
    expect(s.flaky.singleOccurrences).toBe(0);
  });
  it("a single occurrence is not labelled flaky but is counted", () => {
    const s = summarizeCi(input(pair("only")));
    expect(s.flaky.candidates).toHaveLength(0);
    expect(s.flaky.singleOccurrences).toBe(1);
    expect(summarizeCi(input(pair("only"), [], "complete", { minFlakyCommits: 1 })).flaky.candidates).toHaveLength(1);
  });
  it("a success followed by a failure, or a failure alone, is not flaky", () => {
    const rev = (sha: string) => [run({ headSha: sha, conclusion: "success", createdAt: d(3), startedAt: d(3), completedAt: d(3, 0, 5) }), run({ headSha: sha, conclusion: "failure", createdAt: d(3, 2), startedAt: d(3, 2), completedAt: d(3, 2, 5) })];
    expect(summarizeCi(input([...rev("a"), ...rev("b"), run({ headSha: "c", conclusion: "failure" })], [], "complete", { minFlakyCommits: 1 })).flaky.candidates).toHaveLength(0);
  });
  it("same-run retry attempts count when the attempt number is higher", () => {
    const at = d(3);
    const mk = (sha: string, x: string) => [run({ externalId: x, attempt: 1, headSha: sha, conclusion: "failure", createdAt: at, startedAt: at, completedAt: at }), run({ externalId: x, attempt: 2, headSha: sha, conclusion: "success", createdAt: at, startedAt: at, completedAt: at })];
    expect(summarizeCi(input([...mk("a", "x"), ...mk("b", "y")])).flaky.candidates[0].commitsAffected).toBe(2);
  });
  it("job-level candidates need jobs and are separate from the workflow level", () => {
    const rs = [...pair("a"), ...pair("b")];
    const jobs = rs.map((r) => job(r, "e2e", r.conclusion as string));
    const s = summarizeCi(input(rs, jobs));
    expect(s.flaky.candidates.map((c) => c.level).sort()).toEqual(["job", "workflow"]);
    expect(s.flaky.candidates.find((c) => c.level === "job")?.job).toBe("e2e");
  });
  it("partial coverage marks the evidence incomplete", () => {
    expect(summarizeCi(input([...pair("a"), ...pair("b")], [], "partial")).flaky.evidence).toBe("incomplete");
    expect(summarizeCi(input([...pair("a"), ...pair("b")])).flaky.evidence).toBe("inferred");
  });
});

describe("bottlenecks, freshness, trends, determinism", () => {
  it("ranks workflows by p90 duration and queue", () => {
    const slow = [1, 2, 3].map(() => run({ workflow: "Slow", startedAt: d(2, 1, 10), completedAt: d(2, 2, 10) }));
    const fast = [1, 2, 3].map(() => run({ workflow: "Fast" }));
    const s = summarizeCi(input([...fast, ...slow]));
    expect(s.bottlenecks.slowestWorkflows.map((w) => w.workflow)).toEqual(["Slow", "Fast"]);
    expect(s.bottlenecks.longestQueue[0].workflow).toBe("Slow");
  });
  it("freshness is hours since last successful fetch and since the latest run; Unknown without a fetch", () => {
    const s = summarizeCi(input([run({ createdAt: d(14) })]));
    expect(s.freshness.repositories[0].hoursSinceFetch).toEqual({ status: "ok", value: 12 });
    expect(s.freshness.repositories[0].hoursSinceLastRun).toEqual({ status: "ok", value: 48 });
    const cv = new Map([[1, { ...cov("complete"), lastSuccessAt: null }]]);
    expect(summarizeCi({ ...input([run()]), coverage: cv }).freshness.oldestFetchHours.status).toBe("unknown");
  });
  it("buckets the trend by UTC day and uses half-open bounds", () => {
    const s = summarizeCi(input([run({ createdAt: RANGE.from }), run({ createdAt: RANGE.to }), run({ createdAt: d(2, 23, 59) })], [], "complete", { bucket: "day" }));
    expect(s.overview.attempts).toBe(2);
    expect(s.trend.points[0].attempts).toBe(1);
    expect(s.trend.points).toHaveLength(14);
  });
  it("is deterministic regardless of input order and has documented definitions", () => {
    const rs = [run({ conclusion: "failure" }), run(), run()];
    expect(JSON.stringify(summarizeCi(input(rs)))).toBe(JSON.stringify(summarizeCi(input([...rs].reverse()))));
    for (const k of ["success_rate", "duration", "queue", "retries", "repeated_failures", "flaky", "bottlenecks", "freshness"]) expect(DEFINITIONS[k].limitation.length).toBeGreaterThan(5);
    expect(JSON.stringify(summarizeCi(input(rs))).toLowerCase()).not.toContain("incident");
  });
  it("runRows only includes repositories in view with usable coverage", () => {
    expect(runRows(input([run(), run({ repositoryId: 9, repository: "hidden" })]))).toHaveLength(1);
  });
});
