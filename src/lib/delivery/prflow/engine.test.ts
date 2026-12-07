import { describe, expect, it } from "vitest";
import { analyzePrs, DEFINITIONS, summarizePrFlow, type PrEventInput, type PrInput, type PrCommitInput, type RepoCoverage } from "./engine";
import type { Coverage } from "../types";

const d = (day: number, h = 0, m = 0) => new Date(Date.UTC(2026, 2, day, h, m));
const ASOF = d(20);
const RANGE = { from: d(1), to: d(15) };

const cov = (status: Coverage["status"], from: Date | null = d(1)): Coverage => ({ dataset: "pull_requests", status, coveredFrom: from, coveredTo: d(20), lastSuccessAt: d(20), itemCount: 10 });
const covs = (status: Coverage["status"] = "complete", commits: Coverage["status"] = "complete", from: Date | null = d(1)): Map<number, RepoCoverage> =>
  new Map([[1, { pullRequests: cov(status, from), commits: { ...cov(commits, from), dataset: "commits" } }]]);
let nid = 0;
const pr = (o: Partial<PrInput> = {}): PrInput => ({ id: ++nid, repositoryId: 1, repository: "org/a", number: nid, title: "t", authorHandle: "alice", state: "merged", isDraft: false, createdAt: d(2), mergedAt: d(4), closedAt: d(4), additions: 10, deletions: 5, ...o });
const ev = (pullRequestId: number, kind: string, at: Date, o: Partial<PrEventInput> = {}): PrEventInput => ({ pullRequestId, kind, actorHandle: "bob", actorIsBot: false, reviewState: null, occurredAt: at, ...o });
const base = { repositories: [{ id: 1, fullName: "org/a" }], range: RANGE, asOf: ASOF };
const run = (prs: PrInput[], events: PrEventInput[] = [], commits: PrCommitInput[] = [], coverage = covs(), params = {}) => summarizePrFlow({ ...base, prs, events, commits, coverage, params: { minSample: 1, ...params } });
const one = (p: PrInput, events: PrEventInput[] = [], commits: PrCommitInput[] = [], coverage = covs()) => analyzePrs({ ...base, prs: [p], events, commits, coverage })[0];

describe("time to first review", () => {
  it("is the first non-bot, non-author review or comment minus the waiting-clock start", () => {
    const p = pr();
    const a = one(p, [ev(p.id, "review_submitted", d(2, 5), { reviewState: "approved" }), ev(p.id, "commented", d(2, 3))]);
    expect(a.firstReview).toMatchObject({ kind: "measured", hours: 3 });
  });
  it("excludes bot reviews and author comments", () => {
    const p = pr();
    const a = one(p, [ev(p.id, "review_submitted", d(2, 1), { actorHandle: "ci-bot", actorIsBot: true }), ev(p.id, "commented", d(2, 2), { actorHandle: "Alice" }), ev(p.id, "commented", d(2, 8))]);
    expect(a.firstReview).toMatchObject({ kind: "measured", hours: 8 });
  });
  it("starts a draft's clock at its LAST ready_for_review event", () => {
    const p = pr({ isDraft: false });
    const a = one(p, [ev(p.id, "ready_for_review", d(2, 4)), ev(p.id, "ready_for_review", d(3, 0)), ev(p.id, "review_submitted", d(3, 2), { reviewState: "approved" }), ev(p.id, "commented", d(2, 6))]);
    expect(a.clockStart).toEqual(d(3, 0));
    expect(a.firstReview).toMatchObject({ kind: "measured", hours: 2 });
  });
  it("a PR still a draft is not awaiting review", () => {
    const p = pr({ state: "open", isDraft: true, mergedAt: null, closedAt: null });
    expect(one(p).firstReview.kind).toBe("draft");
  });
  it("a still-open PR with no review is awaiting and aged, not zero", () => {
    const p = pr({ state: "open", mergedAt: null, closedAt: null, createdAt: d(18) });
    const a = one(p);
    expect(a.firstReview).toMatchObject({ kind: "awaiting", ageHours: 48 });
    expect(a.ageHours).toBe(48);
  });
  it("age of an open PR excludes draft time when ready_for_review is known", () => {
    const p = pr({ state: "open", mergedAt: null, closedAt: null, createdAt: d(10) });
    const a = one(p, [ev(p.id, "ready_for_review", d(19))]);
    expect(a.ageHours).toBe(24);
    expect(a.ageBasis).toBe("since_ready");
  });
  it("a merged PR with no qualifying event is unreviewed, and a post-merge comment does not count", () => {
    const p = pr();
    const a = one(p, [ev(p.id, "commented", d(5))]);
    expect(a.firstReview.kind).toBe("unreviewed");
  });
});

describe("missing review history is Unknown, never zero", () => {
  it.each(["none", "failed", "unavailable"] as const)("coverage %s", (status) => {
    const p = pr();
    const a = one(p, [ev(p.id, "commented", d(2, 1))], [], covs(status));
    expect(a.firstReview.kind).toBe("unknown");
    expect(a.iterations.status).toBe("unknown");
  });
  it("no coverage row at all", () => {
    const p = pr();
    expect(one(p, [], [], new Map()).firstReview).toMatchObject({ kind: "unknown" });
  });
  it("partial coverage is Unknown for a PR before coverage and incomplete after", () => {
    const early = pr({ createdAt: d(2) });
    const late = pr({ createdAt: d(6), mergedAt: d(8) });
    const c = covs("partial", "complete", d(5));
    expect(one(early, [ev(early.id, "commented", d(2, 1))], [], c).firstReview.kind).toBe("unknown");
    expect(one(late, [ev(late.id, "commented", d(6, 1))], [], c).firstReview).toMatchObject({ kind: "measured", evidence: "incomplete" });
  });
  it("aggregates are Unknown with a reason when every PR is unknown", () => {
    const p = pr();
    const s = run([p], [], [], covs("none"));
    expect(s.coverage.overall).toBe("unavailable");
    expect(s.firstReview.value.status).toBe("unknown");
    expect(s.throughput.total.status).toBe("unknown");
    expect(s.repositories[0].firstReviewP50).toMatchObject({ status: "unknown" });
  });
});

describe("reviewer wait versus author response", () => {
  it("measures both when events and commits support it", () => {
    const p = pr({ createdAt: d(2, 0), mergedAt: d(4), mergeCommitSha: "sq" });
    const events = [ev(p.id, "review_submitted", d(2, 4), { reviewState: "changes_requested" }), ev(p.id, "review_submitted", d(3, 2), { reviewState: "approved" })];
    const commits = [{ pullRequestId: p.id, sha: "c1", committedAt: d(2, 10) }, { pullRequestId: p.id, sha: "sq", committedAt: d(4) }];
    const a = one(p, events, commits);
    expect(a.authorResponseHours).toEqual([6]);
    expect(a.reviewerWaitHours).toEqual([4, 16]);
    expect(a.iterations).toEqual({ status: "ok", value: 2 });
  });
  it("a squash merge commit is not an author response", () => {
    const p = pr({ mergeCommitSha: "sq" });
    const a = one(p, [ev(p.id, "review_submitted", d(2, 4), { reviewState: "changes_requested" })], [{ pullRequestId: p.id, sha: "sq", committedAt: d(2, 5) }]);
    expect(a.authorResponseHours).toEqual([]);
    expect(a.authorSplit.status).toBe("unknown");
  });
  it("is Unknown when commits are missing and no review was re-requested; a review_requested event supports it", () => {
    const p = pr();
    const ch = ev(p.id, "review_submitted", d(2, 4), { reviewState: "changes_requested" });
    expect(one(p, [ch], [{ pullRequestId: p.id, sha: "c", committedAt: d(2, 9) }], covs("complete", "none")).authorSplit.status).toBe("unknown");
    expect(one(p, [ch, ev(p.id, "review_requested", d(2, 7), { actorHandle: "alice" })], [], covs("complete", "none")).authorResponseHours).toEqual([3]);
  });
  it("the summary reports Unknown for the split and gives the undivided time when unsupported", () => {
    const p = pr();
    const s = run([p], [ev(p.id, "commented", d(2, 3))]);
    expect(s.authorResponse.value.status).toBe("unknown");
    expect(s.splitSupported).toBe(false);
    expect(s.splitReason).toContain("undivided");
    expect(s.undividedWait.value.status).toBe("ok");
  });
});

describe("lifecycle", () => {
  it("counts a PR once however often it was reopened, and merges after a reopen", () => {
    const p = pr({ state: "merged", mergedAt: d(8), closedAt: d(8) });
    const dup = { ...p, id: p.id + 100 };
    const events = [ev(p.id, "closed", d(3), { actorHandle: "x" }), ev(p.id, "reopened", d(4)), ev(p.id, "closed", d(5)), ev(p.id, "reopened", d(6)), ev(dup.id, "reopened", d(6)), ev(p.id, "merged", d(8))];
    const all = analyzePrs({ ...base, prs: [p, dup], events, commits: [], coverage: covs() });
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ outcome: "merged", reopenedCount: 2 });
    const s = run([p, dup], events);
    expect(s.funnel.opened).toBe(1);
    expect(s.funnel.merged).toBe(1);
    expect(s.openToMerge.value).toMatchObject({ status: "ok", value: { n: 1, p50: 6 * 24 } });
  });
  it("a PR closed then reopened and open again is open", () => {
    const p = pr({ state: "open", mergedAt: null, closedAt: d(3) });
    expect(one(p, [ev(p.id, "closed", d(3)), ev(p.id, "reopened", d(4))]).outcome).toBe("open");
  });
  it("squash merges: time in review runs from first review to merge", () => {
    const p = pr({ mergedAt: d(5), mergeCommitSha: "sq" });
    const a = one(p, [ev(p.id, "review_submitted", d(3), { reviewState: "approved" })]);
    expect(a.timeInReviewHours).toBe(48);
  });
});

describe("period metrics", () => {
  it("abandonment counts closed-unmerged and its share of closed PRs, with age at close", () => {
    const merged = pr({ createdAt: d(2), mergedAt: d(3) });
    const abandoned = pr({ state: "closed", mergedAt: null, closedAt: d(5), createdAt: d(3) });
    const s = run([merged, abandoned]);
    expect(s.abandonment.closedUnmerged).toEqual({ status: "ok", value: 1 });
    expect(s.abandonment.share).toEqual({ status: "ok", value: 0.5 });
    expect(s.abandonment.ageAtClose.value).toMatchObject({ status: "ok", value: { p50: 48 } });
  });
  it("applies the minimum sample", () => {
    const s = run([pr()], [], [], covs(), { minSample: 5 });
    expect(s.openToMerge.value).toMatchObject({ status: "unknown" });
    expect((s.openToMerge.value as { reason: string }).reason).toContain("at least 5");
    expect(s.abandonment.share.status).toBe("unknown");
  });
  it("empty data is Unknown, not zero", () => {
    const s = run([]);
    expect(s.funnel.opened).toBe(0);
    expect(s.firstReview.value.status).toBe("unknown");
    expect(s.openAge.value.status).toBe("unknown");
    expect(s.repositories[0].opened).toBe(0);
    expect(s.size.buckets.every((b) => b.count === 0)).toBe(true);
  });
  it("uses half-open period boundaries", () => {
    const atFrom = pr({ createdAt: RANGE.from, mergedAt: d(2) });
    const atTo = pr({ createdAt: RANGE.to, mergedAt: d(16) });
    const justBefore = pr({ createdAt: new Date(RANGE.to.getTime() - 1), mergedAt: d(16) });
    const s = run([atFrom, atTo, justBefore]);
    expect(s.funnel.opened).toBe(2);
    const mergedAtTo = pr({ createdAt: d(3), mergedAt: RANGE.to });
    expect(run([mergedAtTo]).throughput.total).toEqual({ status: "ok", value: 0 });
  });
  it("buckets throughput by UTC day and ISO week", () => {
    const prs = [pr({ mergedAt: d(2, 23, 59) }), pr({ mergedAt: d(3, 0, 0) }), pr({ mergedAt: d(9) })];
    const day = run(prs, [], [], covs(), { bucket: "day" });
    expect(day.throughput.points.find((p) => p.label === "2026-03-02")?.merged).toBe(1);
    expect(day.throughput.points.find((p) => p.label === "2026-03-03")?.merged).toBe(1);
    const week = run(prs, [], [], covs(), { bucket: "week" });
    expect(week.throughput.points[0].label).toBe("2026-02-23");
    expect(week.throughput.points[0].partial).toBe(true);
    expect(week.throughput.points.find((p) => p.label === "2026-03-02")?.merged).toBe(2);
    expect(week.throughput.points.find((p) => p.label === "2026-03-09")?.merged).toBe(1);
  });
  it("size buckets use additions+deletions and keep null as Unknown", () => {
    const s = run([pr({ additions: 5, deletions: 5 }), pr({ additions: 600, deletions: 500 }), pr({ additions: null, deletions: null })]);
    expect(s.size.buckets.find((b) => b.label === "0-10 lines")?.count).toBe(1);
    expect(s.size.buckets.find((b) => b.label === "over 1000")?.count).toBe(1);
    expect(s.size.unknown).toBe(1);
  });
  it("bottleneck shares use thresholds as parameters and age for still-open PRs", () => {
    const fast = pr({ createdAt: d(2) }), slow = pr({ createdAt: d(3), mergedAt: d(8) }), open = pr({ state: "open", mergedAt: null, closedAt: null, createdAt: d(14) });
    const events = [ev(fast.id, "commented", d(2, 2)), ev(slow.id, "commented", d(3, 30))];
    const s = run([fast, slow, open], events);
    const t24 = s.bottleneck.thresholds.find((t) => t.hours === 24);
    const t72 = s.bottleneck.thresholds.find((t) => t.hours === 72);
    expect(t24).toMatchObject({ exceeding: 2, of: 3 });
    expect(t72).toMatchObject({ exceeding: 1, of: 3 });
    expect(s.bottleneck.agingTotal).toBe(1);
    expect(s.awaitingNow).toBe(1);
  });
  it("funnel separates reviewed, not reviewed and unknown", () => {
    const a = pr(), b = pr();
    const s = run([a, b], [ev(a.id, "commented", d(2, 1))]);
    expect(s.funnel).toMatchObject({ opened: 2, reviewed: 1, notReviewed: 1, reviewUnknown: 0, merged: 2 });
  });
  it("repository comparison is alphabetical, repository-level, and ignores repositories not in view", () => {
    const b = pr({ repositoryId: 2, repository: "org/b" }), a = pr({ repositoryId: 1, repository: "org/a" }), hidden = pr({ repositoryId: 3, repository: "org/hidden" });
    const coverage = new Map(covs()); coverage.set(2, coverage.get(1) as RepoCoverage); coverage.set(3, coverage.get(1) as RepoCoverage);
    const s = summarizePrFlow({ ...base, repositories: [{ id: 2, fullName: "org/b" }, { id: 1, fullName: "org/a" }], prs: [b, a, hidden], events: [], commits: [], coverage, params: { minSample: 1 } });
    expect(s.repositories.map((r) => r.repository)).toEqual(["org/a", "org/b"]);
    expect(s.funnel.opened).toBe(2);
    expect(JSON.stringify(s)).not.toContain("hidden");
  });
  it("is deterministic and never exposes people", () => {
    const p = pr();
    const events = [ev(p.id, "review_submitted", d(2, 3), { reviewState: "approved", actorHandle: "reviewer-x" })];
    const s1 = run([p], events), s2 = run([p], [...events].reverse());
    expect(JSON.stringify(s1)).toBe(JSON.stringify(s2));
    expect(JSON.stringify(s1)).not.toContain("reviewer-x");
    expect(JSON.stringify(s1)).not.toContain("alice");
  });
  it("documents every metric with formula, evidence and limitation", () => {
    for (const k of ["first_review", "reviewer_wait", "author_response", "time_in_review", "cycle_time", "open_age", "iterations", "throughput", "abandonment", "size", "bottleneck", "aging", "funnel", "counting"]) {
      expect(DEFINITIONS[k]).toBeDefined();
      expect(DEFINITIONS[k].formula.length).toBeGreaterThan(10);
      expect(DEFINITIONS[k].limitation.length).toBeGreaterThan(5);
    }
  });
});
