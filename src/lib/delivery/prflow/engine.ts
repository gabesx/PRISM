import { hoursBetween, median, ok, percentile, unknown, type Coverage, type Evidence, type Measured } from "../types";

// PR & review-flow metrics. Pure and deterministic: no database, clock or randomness. The as-of instant, the period and every threshold are inputs.
// Periods are half-open UTC instants [from, to). Nothing here ranks or scores people: reviewer and author handles are never aggregated.

export type PrInput = {
  id: number; repositoryId: number; repository: string; number: number; title: string | null; authorHandle: string | null;
  state: string; isDraft: boolean | null; mergeCommitSha?: string | null; createdAt: Date; mergedAt: Date | null; closedAt: Date | null;
  additions: number | null; deletions: number | null;
};
export type PrEventInput = { pullRequestId: number; kind: string; actorHandle: string | null; actorIsBot: boolean; reviewState: string | null; occurredAt: Date };
export type PrCommitInput = { pullRequestId: number; sha?: string | null; committedAt: Date };
export type RepoCoverage = { pullRequests?: Coverage; commits?: Coverage };
export type PrFlowParams = { thresholdsHours: number[]; minSample: number; bucket: "day" | "week" };
export const DEFAULT_PARAMS: PrFlowParams = { thresholdsHours: [24, 72], minSample: 5, bucket: "week" };

export type PrFlowInput = {
  prs: PrInput[]; events: PrEventInput[]; commits: PrCommitInput[];
  repositories: { id: number; fullName: string }[];
  coverage: Map<number, RepoCoverage>;
  range: { from: Date; to: Date };
  asOf: Date;
  params?: Partial<PrFlowParams>;
};

export type Metric<T> = { value: Measured<T>; n: number; evidence: Evidence; unknownCount: number };
export type DistStats = { n: number; p50: number; p90: number; min: number; max: number };
export type Bucket = { label: string; from: number | null; to: number | null; count: number };

// ---------- definitions shown by the UI ----------

export type Definition = { label: string; formula: string; evidence: string; limitation: string };
export const DEFINITIONS: Record<string, Definition> = {
  counting: {
    label: "How pull requests are counted",
    formula: "One pull request per repository + number, however many times it was closed and reopened. Its outcome is its current state (merged, closed without merge, open).",
    evidence: "Observed from the provider's PR fields and events.",
    limitation: "A PR that was reopened keeps its original opened time; the waiting clock is not restarted by a reopen.",
  },
  first_review: {
    label: "Time to first review",
    formula: "First review or comment by a person other than the author and other than a bot, minus the waiting-clock start. The clock starts when the PR was opened, or at its LAST ready-for-review event if it was a draft. Events after the PR was merged or closed do not count.",
    evidence: "Observed when review history coverage supports the PR; incomplete when coverage is partial; Unknown when review history was never fetched, failed, or starts after the PR was opened.",
    limitation: "A PR with no qualifying event is not zero: if still open it is awaiting review and aged, otherwise it is reported as merged/closed without a recorded review. Reviewer identity is never reported.",
  },
  reviewer_wait: {
    label: "Reviewer-side waiting",
    formula: "From a waiting instant (ready for review or opened, a review request, or a push after earlier feedback) to the next review or comment by a non-author, non-bot.",
    evidence: "Reconstructed from PR events and commit times; only computed where events support it.",
    limitation: "Describes the repository's flow, never a named person. Unknown when there is no qualifying event; the undivided waiting time is shown instead.",
  },
  author_response: {
    label: "Author-side response time",
    formula: "From a changes-requested review to the PR's next commit (committed time) or the next review request, whichever came first.",
    evidence: "Reconstructed; needs commit coverage or review-request events.",
    limitation: "Unknown when no changes were requested, when commits were not fetched and no review request followed, or when the author has not yet responded. A squash or merge commit is not an author response.",
  },
  time_in_review: {
    label: "Time in review",
    formula: "First qualifying review event to merge (or to close for PRs closed without merge), for PRs merged or closed in the period.",
    evidence: "Observed where the first review is known.",
    limitation: "PRs without a recorded review are excluded and counted separately.",
  },
  cycle_time: {
    label: "Open to merge",
    formula: "Merged time minus opened time, for PRs merged in the period. Draft time is included.",
    evidence: "Observed from PR timestamps.",
    limitation: "This is elapsed time, not work effort, and is not the time to deploy: deployment data is separate.",
  },
  open_age: {
    label: "Open PR age",
    formula: "As-of instant minus opened time for PRs that are open now. When a ready-for-review event is known, draft time is excluded (age since last ready).",
    evidence: "Observed from PR state at the as-of instant.",
    limitation: "A snapshot of the current state, independent of the selected period. PRs that are still drafts are listed but not aged as waiting.",
  },
  iterations: {
    label: "Review iterations",
    formula: "Number of changes-requested reviews by non-bots, plus one.",
    evidence: "Observed from review events.",
    limitation: "Unknown when review history is unavailable for the PR. Not a quality or effort measure.",
  },
  throughput: {
    label: "Throughput",
    formula: "Count of PRs merged in each UTC day or ISO week (Monday start) of the period.",
    evidence: "Observed from merged timestamps.",
    limitation: "Counts PRs, not size or value. The first and last bucket may be partial weeks.",
  },
  abandonment: {
    label: "Closed without merge",
    formula: "PRs closed in the period with no merge, as a count and as a share of PRs closed in the period (merged + closed without merge). Age at close is closed minus opened.",
    evidence: "Observed from state and timestamps.",
    limitation: "A PR may be closed without merge for good reasons (superseded, split). It is not a quality signal.",
  },
  size: {
    label: "Change size",
    formula: "Additions plus deletions per PR, in fixed buckets.",
    evidence: "Observed from provider fields.",
    limitation: "A measure of change size, not effort or complexity. PRs without line counts are shown as Unknown.",
  },
  bottleneck: {
    label: "Review bottleneck indicators",
    formula: "Share of open or merged PRs opened in the period whose wait for a first review exceeds each threshold (still-open PRs use their age so far). Thresholds are parameters, not benchmarks.",
    evidence: "Observed or incomplete, following review coverage.",
    limitation: "Repository-level only. PRs whose review history is unknown are left out of the share and counted.",
  },
  aging: {
    label: "PRs awaiting review",
    formula: "Open, non-draft PRs with no qualifying review event yet, grouped by time since the waiting clock started.",
    evidence: "Observed or incomplete, following review coverage.",
    limitation: "Where review history is unavailable the PR is not listed as awaiting (it is Unknown).",
  },
  funnel: {
    label: "PR funnel",
    formula: "PRs opened in the period, then whether a qualifying review was recorded, then where each stands now: merged, closed without merge, or still open.",
    evidence: "Observed counts; review stages are Unknown where review history is unavailable.",
    limitation: "Outcomes are as of now, so recent PRs are still open.",
  },
};

export const REVIEW_WAIT_BUCKETS: { label: string; from: number; to: number | null }[] = [
  { label: "under 1 h", from: 0, to: 1 }, { label: "1-4 h", from: 1, to: 4 }, { label: "4-8 h", from: 4, to: 8 },
  { label: "8-24 h", from: 8, to: 24 }, { label: "1-3 d", from: 24, to: 72 }, { label: "3-7 d", from: 72, to: 168 }, { label: "7 d or more", from: 168, to: null },
];
export const AGING_BUCKETS: { label: string; from: number; to: number | null }[] = [
  { label: "under 24 h", from: 0, to: 24 }, { label: "1-3 d", from: 24, to: 72 }, { label: "3-7 d", from: 72, to: 168 },
  { label: "7-14 d", from: 168, to: 336 }, { label: "14 d or more", from: 336, to: null },
];
export const SIZE_BUCKETS: { label: string; from: number; to: number | null }[] = [
  { label: "0-10 lines", from: 0, to: 11 }, { label: "11-50", from: 11, to: 51 }, { label: "51-200", from: 51, to: 201 },
  { label: "201-500", from: 201, to: 501 }, { label: "501-1000", from: 501, to: 1001 }, { label: "over 1000", from: 1001, to: null },
];

// ---------- per-PR analysis ----------

export type FirstReview =
  | { kind: "measured"; hours: number; at: Date; evidence: Evidence }
  | { kind: "awaiting"; ageHours: number; evidence: Evidence }
  | { kind: "draft" }
  | { kind: "unreviewed"; reason: string }
  | { kind: "unknown"; reason: string };
export type Outcome = "merged" | "closed_unmerged" | "open";

export type PrAnalysis = {
  id: number; repositoryId: number; repository: string; number: number; title: string | null; authorHandle: string | null;
  outcome: Outcome; draft: boolean; reopenedCount: number;
  createdAt: Date; endAt: Date | null; clockStart: Date;
  reviewCoverage: "observed" | "incomplete" | "unavailable"; reviewUnavailableReason: string | null;
  firstReview: FirstReview;
  timeInReviewHours: number | null;
  openToEndHours: number | null;
  waitingTotalHours: number | null; // undivided: waiting-clock start to merge/close (or to as-of while open)
  ageHours: number | null; ageBasis: "since_open" | "since_ready";
  iterations: Measured<number>;
  reviewerWaitHours: number[]; authorResponseHours: number[];
  authorSplit: Measured<number>; // number of measured author-response segments
  changeSize: Measured<number>;
};

const qualifies = (e: PrEventInput, author: string | null): boolean =>
  (e.kind === "review_submitted" || e.kind === "commented") && !e.actorIsBot && e.reviewState !== "dismissed" && !!e.actorHandle && e.actorHandle.toLowerCase() !== (author ?? "").toLowerCase();

const usable = (c: Coverage | undefined) => !!c && (c.status === "complete" || c.status === "partial");

function reviewCoverageOf(pr: PrInput, cov: RepoCoverage | undefined): { level: PrAnalysis["reviewCoverage"]; reason: string | null } {
  const c = cov?.pullRequests;
  if (!c || c.status === "none") return { level: "unavailable", reason: "Review history was never fetched for this repository." };
  if (c.status === "failed" || c.status === "unavailable") return { level: "unavailable", reason: "Review history could not be fetched for this repository." };
  if (c.coveredFrom && pr.createdAt < c.coveredFrom) return { level: "unavailable", reason: "This PR was opened before review history coverage begins." };
  if (c.status === "partial") return c.coveredFrom ? { level: "incomplete", reason: null } : { level: "unavailable", reason: "Partial review history with no known start." };
  return { level: "observed", reason: null };
}

function analyzeOne(pr: PrInput, events: PrEventInput[], commits: PrCommitInput[], cov: RepoCoverage | undefined, asOf: Date): PrAnalysis {
  const evs = [...events].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const outcome: Outcome = pr.mergedAt || pr.state === "merged" ? "merged" : pr.state === "closed" ? "closed_unmerged" : "open";
  const closeEvent = [...evs].reverse().find((e) => e.kind === (outcome === "merged" ? "merged" : "closed"));
  const endAt = outcome === "merged" ? (pr.mergedAt ?? closeEvent?.occurredAt ?? null) : outcome === "closed_unmerged" ? (pr.closedAt ?? closeEvent?.occurredAt ?? null) : null;
  const draft = outcome === "open" && pr.isDraft === true;
  const reopenedCount = evs.filter((e) => e.kind === "reopened").length;
  const ready = evs.filter((e) => e.kind === "ready_for_review" && e.occurredAt >= pr.createdAt);
  const clockStart = ready.length ? ready[ready.length - 1].occurredAt : pr.createdAt;
  const ageBasis = ready.length ? "since_ready" : "since_open";
  const { level, reason } = reviewCoverageOf(pr, cov);

  const q = evs.filter((e) => qualifies(e, pr.authorHandle) && e.occurredAt >= clockStart && (!endAt || e.occurredAt <= endAt));
  let firstReview: FirstReview;
  const ev: Evidence = level === "observed" ? "observed" : "incomplete";
  if (level === "unavailable") firstReview = { kind: "unknown", reason: reason ?? "Review history is unavailable." };
  else if (q.length) firstReview = { kind: "measured", hours: (q[0].occurredAt.getTime() - clockStart.getTime()) / 3_600_000, at: q[0].occurredAt, evidence: ev };
  else if (draft) firstReview = { kind: "draft" };
  else if (outcome === "open") firstReview = { kind: "awaiting", ageHours: Math.max(0, (asOf.getTime() - clockStart.getTime()) / 3_600_000), evidence: ev };
  else firstReview = { kind: "unreviewed", reason: "Closed with no review or comment by a non-author, non-bot person recorded." };

  const first = firstReview.kind === "measured" ? firstReview.at : null;
  const timeInReviewHours = first && endAt ? hoursBetween(first, endAt) : null;
  const waitEnd = endAt ?? (draft ? null : asOf);

  // Reviewer-side and author-side waiting, only where events support it.
  const commitsOk = usable(cov?.commits);
  const mergeSha = pr.mergeCommitSha ?? null;
  const pushes = commitsOk ? commits.filter((c) => !(mergeSha && c.sha === mergeSha) && c.committedAt >= clockStart && (!endAt || c.committedAt < endAt)).map((c) => c.committedAt.getTime()).sort((a, b) => a - b) : [];
  const requests = evs.filter((e) => e.kind === "review_requested" && e.occurredAt >= clockStart).map((e) => e.occurredAt.getTime());
  const changes = q.filter((e) => e.kind === "review_submitted" && e.reviewState === "changes_requested");
  const reviewerWaitHours: number[] = [];
  const authorResponseHours: number[] = [];
  let authorMeasured = 0;
  if (level !== "unavailable" && q.length) {
    const starts = [clockStart.getTime(), ...requests, ...pushes].sort((a, b) => a - b);
    q.forEach((r, i) => {
      const t = r.occurredAt.getTime();
      const prev = i === 0 ? -Infinity : q[i - 1].occurredAt.getTime();
      const s = starts.find((x) => x > prev && x <= t);
      if (s !== undefined) reviewerWaitHours.push((t - s) / 3_600_000);
    });
    for (const c of changes) {
      const t = c.occurredAt.getTime();
      const next = [...pushes, ...requests].filter((x) => x > t).sort((a, b) => a - b)[0];
      if (next !== undefined) { authorResponseHours.push((next - t) / 3_600_000); authorMeasured++; }
    }
  }
  const authorSplit: Measured<number> =
    level === "unavailable" ? unknown(reason ?? "Review history is unavailable.")
    : !changes.length ? unknown("No changes were requested on this PR.")
    : authorMeasured ? ok(authorMeasured)
    : unknown(commitsOk || requests.length ? "The author has not responded yet." : "Commits were not fetched and no review request followed, so the author's response cannot be timed.");

  const iterations: Measured<number> = level === "unavailable" ? unknown(reason ?? "Review history is unavailable.")
    : ok(evs.filter((e) => e.kind === "review_submitted" && e.reviewState === "changes_requested" && !e.actorIsBot).length + 1);

  return {
    id: pr.id, repositoryId: pr.repositoryId, repository: pr.repository, number: pr.number, title: pr.title, authorHandle: pr.authorHandle,
    outcome, draft, reopenedCount, createdAt: pr.createdAt, endAt, clockStart,
    reviewCoverage: level, reviewUnavailableReason: reason, firstReview, timeInReviewHours,
    openToEndHours: endAt ? hoursBetween(pr.createdAt, endAt) : null,
    waitingTotalHours: waitEnd ? hoursBetween(clockStart, waitEnd) : null,
    ageHours: outcome === "open" ? hoursBetween(draft ? pr.createdAt : clockStart, asOf) : null, ageBasis,
    iterations, reviewerWaitHours, authorResponseHours, authorSplit,
    changeSize: pr.additions === null || pr.deletions === null ? unknown("Line counts were not recorded for this PR.") : ok(pr.additions + pr.deletions),
  };
}

const key = (p: { repositoryId: number; number: number }) => `${p.repositoryId}#${p.number}`;

/** One analysis per unique repository + number, only for repositories in view, ordered by repository name then number. */
export function analyzePrs(input: Pick<PrFlowInput, "prs" | "events" | "commits" | "repositories" | "coverage" | "asOf">): PrAnalysis[] {
  const inView = new Set(input.repositories.map((r) => r.id));
  const canonical = new Map<string, PrInput>();
  const idToKey = new Map<number, string>();
  const stamp = (p: PrInput) => (p.mergedAt ?? p.closedAt ?? p.createdAt).getTime();
  for (const p of input.prs) {
    if (!inView.has(p.repositoryId)) continue;
    const k = key(p);
    idToKey.set(p.id, k);
    const cur = canonical.get(k);
    if (!cur || stamp(p) > stamp(cur)) canonical.set(k, p);
  }
  const evBy = new Map<string, PrEventInput[]>();
  const seenEv = new Set<string>();
  for (const e of input.events) {
    const k = idToKey.get(e.pullRequestId);
    if (!k) continue;
    const dedupe = `${k}|${e.kind}|${e.actorHandle}|${e.occurredAt.getTime()}|${e.reviewState}`;
    if (seenEv.has(dedupe)) continue;
    seenEv.add(dedupe);
    evBy.set(k, [...(evBy.get(k) ?? []), e]);
  }
  const cmBy = new Map<string, PrCommitInput[]>();
  for (const c of input.commits) {
    const k = idToKey.get(c.pullRequestId);
    if (k) cmBy.set(k, [...(cmBy.get(k) ?? []), c]);
  }
  return [...canonical.entries()]
    .map(([k, p]) => analyzeOne(p, evBy.get(k) ?? [], cmBy.get(k) ?? [], input.coverage.get(p.repositoryId), input.asOf))
    .sort((a, b) => a.repository.localeCompare(b.repository) || a.number - b.number);
}

// ---------- aggregation ----------

const inRange = (d: Date | null, r: { from: Date; to: Date }) => !!d && d >= r.from && d < r.to;

export function stats(xs: number[]): DistStats | null {
  if (!xs.length) return null;
  return { n: xs.length, p50: median(xs) as number, p90: percentile(xs, 90) as number, min: Math.min(...xs), max: Math.max(...xs) };
}

/** A distribution metric: Unknown below the minimum sample, with the reason. */
export function distMetric(xs: number[], min: number, evidence: Evidence, unknownCount = 0, why = "No PR in scope has a measurable value."): Metric<DistStats> {
  const s = stats(xs);
  if (evidence === "unavailable") return { value: unknown("The source data is unavailable for the repositories in view."), n: 0, evidence, unknownCount };
  if (!s) return { value: unknown(why), n: 0, evidence, unknownCount };
  if (s.n < min) return { value: unknown(`Insufficient data: ${s.n} measured, at least ${min} needed.`), n: s.n, evidence, unknownCount };
  return { value: ok(s), n: s.n, evidence, unknownCount };
}

export function bucketize(xs: number[], defs: { label: string; from: number; to: number | null }[]): Bucket[] {
  return defs.map((d) => ({ label: d.label, from: d.from, to: d.to, count: xs.filter((x) => x >= d.from && (d.to === null || x < d.to)).length }));
}

export function periodBuckets(range: { from: Date; to: Date }, kind: "day" | "week"): { start: Date; end: Date; label: string; partial: boolean }[] {
  const DAY = 86_400_000;
  let t = range.from.getTime();
  if (kind === "week") { const dow = (new Date(t).getUTCDay() + 6) % 7; t -= dow * DAY; }
  const out: { start: Date; end: Date; label: string; partial: boolean }[] = [];
  const step = kind === "week" ? 7 * DAY : DAY;
  for (; t < range.to.getTime(); t += step) {
    const start = new Date(t), end = new Date(t + step);
    out.push({ start, end, label: start.toISOString().slice(0, 10), partial: start < range.from || end > range.to });
  }
  return out;
}

export type RepoRow = {
  repositoryId: number; repository: string; coverage: Coverage["status"]; evidence: Evidence;
  opened: number; merged: number; closedUnmerged: number; open: number;
  firstReviewP50: Measured<number>; openToMergeP50: Measured<number>; unknownReview: number;
};

export type PrFlowSummary = {
  asOf: string; range: { from: string; to: string }; params: PrFlowParams;
  repositoriesInView: number; excludedRepositories: number;
  coverage: { overall: Evidence; pullRequests: Record<string, number>; commits: Record<string, number> };
  funnel: { opened: number; reviewed: number; notReviewed: number; reviewUnknown: number; merged: number; closedUnmerged: number; stillOpen: number; draftOpen: number; reopened: number };
  firstReview: Metric<DistStats>; firstReviewHistogram: Bucket[]; awaitingNow: number; unreviewedClosed: number;
  reviewerWait: Metric<DistStats>; authorResponse: Metric<DistStats>; undividedWait: Metric<DistStats>; splitSupported: boolean; splitReason: string | null;
  timeInReview: Metric<DistStats>; openToMerge: Metric<DistStats>; openAge: Metric<DistStats>; openNow: number;
  iterations: Metric<{ n: number; mean: number; p50: number; max: number }>;
  throughput: { bucket: "day" | "week"; points: { label: string; merged: number; partial: boolean }[]; total: Measured<number> };
  abandonment: { closedUnmerged: Measured<number>; closedTotal: number; share: Measured<number>; ageAtClose: Metric<DistStats> };
  size: { buckets: Bucket[]; unknown: number; n: number };
  bottleneck: { thresholds: { hours: number; share: Measured<number>; exceeding: number; of: number }[]; unknown: number; aging: Bucket[]; agingTotal: number };
  repositories: RepoRow[];
};

export function summarizePrFlow(input: PrFlowInput): PrFlowSummary {
  const params: PrFlowParams = { ...DEFAULT_PARAMS, ...input.params };
  params.thresholdsHours = [...params.thresholdsHours].filter((h) => h > 0).sort((a, b) => a - b);
  const min = params.minSample;
  const all = analyzePrs(input);
  const repos = [...input.repositories].sort((a, b) => a.fullName.localeCompare(b.fullName) || a.id - b.id);
  const covOf = (id: number) => input.coverage.get(id)?.pullRequests;
  const goodRepo = (id: number) => usable(covOf(id));
  const goodIds = new Set(repos.filter((r) => goodRepo(r.id)).map((r) => r.id));
  const analyses = all.filter((a) => goodIds.has(a.repositoryId));
  const partialPr = repos.some((r) => goodRepo(r.id) && covOf(r.id)?.status === "partial");
  const overall: Evidence = goodIds.size === 0 ? "unavailable" : partialPr || goodIds.size < repos.length ? "incomplete" : "observed";
  const tally = (ds: "pullRequests" | "commits") => { const t: Record<string, number> = { complete: 0, partial: 0, failed: 0, unavailable: 0, none: 0 }; for (const r of repos) t[input.coverage.get(r.id)?.[ds]?.status ?? "none"]++; return t; };
  const evOf = (items: { evidence: Evidence }[], unknownN: number): Evidence => overall === "unavailable" ? "unavailable" : items.some((i) => i.evidence !== "observed") || unknownN > 0 || overall === "incomplete" ? "incomplete" : "observed";

  const opened = analyses.filter((a) => inRange(a.createdAt, input.range));
  const merged = analyses.filter((a) => a.outcome === "merged" && inRange(a.endAt, input.range));
  const closedUn = analyses.filter((a) => a.outcome === "closed_unmerged" && inRange(a.endAt, input.range));
  const open = analyses.filter((a) => a.outcome === "open" && a.createdAt < input.asOf);

  // funnel
  const reviewed = opened.filter((a) => a.firstReview.kind === "measured").length;
  const reviewUnknown = opened.filter((a) => a.firstReview.kind === "unknown").length;
  const funnel = {
    opened: opened.length, reviewed, reviewUnknown, notReviewed: opened.length - reviewed - reviewUnknown,
    merged: opened.filter((a) => a.outcome === "merged").length, closedUnmerged: opened.filter((a) => a.outcome === "closed_unmerged").length,
    stillOpen: opened.filter((a) => a.outcome === "open").length, draftOpen: opened.filter((a) => a.draft).length, reopened: opened.filter((a) => a.reopenedCount > 0).length,
  };

  // first review
  const measured = opened.filter((a): a is PrAnalysis & { firstReview: Extract<FirstReview, { kind: "measured" }> } => a.firstReview.kind === "measured");
  const frHours = measured.map((a) => a.firstReview.hours);
  const frUnknown = opened.filter((a) => a.firstReview.kind === "unknown").length;
  const firstReview = distMetric(frHours, min, evOf(measured.map((a) => ({ evidence: a.firstReview.evidence })), frUnknown), frUnknown, "No PR opened in the period has a recorded first review.");
  const awaitingNow = open.filter((a) => a.firstReview.kind === "awaiting").length;

  // reviewer vs author split
  const rw = analyses.filter((a) => (inRange(a.createdAt, input.range) || (a.outcome !== "open" && inRange(a.endAt, input.range))) && a.reviewCoverage !== "unavailable");
  const rwHours = rw.flatMap((a) => a.reviewerWaitHours);
  const arHours = rw.flatMap((a) => a.authorResponseHours);
  const splitEv: Evidence = overall === "unavailable" ? "unavailable" : "incomplete";
  const reviewerWait = distMetric(rwHours, min, splitEv, 0, "No qualifying review events in scope to time the reviewer-side wait.");
  const authorResponse = distMetric(arHours, min, splitEv, rw.filter((a) => a.authorSplit.status === "unknown").length, "No changes-requested review was followed by a timed author response.");
  const splitSupported = reviewerWait.value.status === "ok" && authorResponse.value.status === "ok";
  const splitReason = splitSupported ? null : authorResponse.value.status === "unknown" ? `Split not shown: ${authorResponse.value.reason} The undivided waiting time is shown instead.` : "Split not shown: the reviewer-side wait is not measurable. The undivided waiting time is shown instead.";
  const ended = analyses.filter((a) => a.outcome !== "open" && inRange(a.endAt, input.range));
  const undividedWait = distMetric(ended.map((a) => a.waitingTotalHours).filter((x): x is number => x !== null), min, overall === "unavailable" ? "unavailable" : overall, 0, "No PR ended in the period.");

  // time in review / open to merge
  const tir = ended.map((a) => a.timeInReviewHours).filter((x): x is number => x !== null);
  const timeInReview = distMetric(tir, min, evOf([], ended.filter((a) => a.firstReview.kind === "unknown").length), ended.filter((a) => a.firstReview.kind === "unknown").length, "No PR ended in the period has a recorded first review.");
  const openToMerge = distMetric(merged.map((a) => a.openToEndHours).filter((x): x is number => x !== null), min, overall === "unavailable" ? "unavailable" : overall, 0, "No PR was merged in the period.");
  const openAge = distMetric(open.map((a) => a.ageHours).filter((x): x is number => x !== null), min, overall === "unavailable" ? "unavailable" : overall, 0, "No PR is open.");

  // iterations
  const iterPool = ended.concat(open.filter((a) => !ended.includes(a)));
  const iters = iterPool.map((a) => a.iterations).filter((m): m is { status: "ok"; value: number } => m.status === "ok").map((m) => m.value);
  const iterUnknown = iterPool.length - iters.length;
  const iterations: Metric<{ n: number; mean: number; p50: number; max: number }> = overall === "unavailable" ? { value: unknown("The source data is unavailable for the repositories in view."), n: 0, evidence: "unavailable", unknownCount: iterUnknown }
    : iters.length < min ? { value: unknown(iters.length ? `Insufficient data: ${iters.length} measured, at least ${min} needed.` : "Review history is unavailable for every PR in scope."), n: iters.length, evidence: "incomplete", unknownCount: iterUnknown }
    : { value: ok({ n: iters.length, mean: iters.reduce((s, x) => s + x, 0) / iters.length, p50: median(iters) as number, max: Math.max(...iters) }), n: iters.length, evidence: evOf([], iterUnknown), unknownCount: iterUnknown };

  // throughput
  const points = periodBuckets(input.range, params.bucket).map((b) => ({ label: b.label, partial: b.partial, merged: merged.filter((a) => (a.endAt as Date) >= b.start && (a.endAt as Date) < b.end).length }));
  const throughput = { bucket: params.bucket, points, total: overall === "unavailable" ? unknown("The source data is unavailable for the repositories in view.") : ok(merged.length) };

  // abandonment
  const closedTotal = merged.length + closedUn.length;
  const ageClose = closedUn.map((a) => a.openToEndHours).filter((x): x is number => x !== null);
  const abandonment = {
    closedUnmerged: overall === "unavailable" ? unknown("The source data is unavailable for the repositories in view.") : ok(closedUn.length),
    closedTotal,
    share: overall === "unavailable" ? unknown("The source data is unavailable for the repositories in view.") : closedTotal < min ? unknown(`Insufficient data: ${closedTotal} PRs closed, at least ${min} needed.`) : ok(closedUn.length / closedTotal),
    ageAtClose: distMetric(ageClose, min, overall === "unavailable" ? "unavailable" : overall, 0, "No PR was closed without merge in the period."),
  };

  // size (PRs opened in the period)
  const sizes = opened.map((a) => a.changeSize).filter((m): m is { status: "ok"; value: number } => m.status === "ok").map((m) => m.value);
  const size = { buckets: bucketize(sizes, SIZE_BUCKETS), unknown: opened.length - sizes.length, n: sizes.length };

  // bottleneck
  const timed = opened.filter((a) => (a.outcome === "open" || a.outcome === "merged") && (a.firstReview.kind === "measured" || a.firstReview.kind === "awaiting"));
  const waitOf = (a: PrAnalysis) => (a.firstReview.kind === "measured" ? a.firstReview.hours : a.firstReview.kind === "awaiting" ? a.firstReview.ageHours : 0);
  const thresholds = params.thresholdsHours.map((h) => {
    const exceeding = timed.filter((a) => waitOf(a) > h).length;
    return { hours: h, exceeding, of: timed.length, share: overall === "unavailable" ? unknown("The source data is unavailable for the repositories in view.") : timed.length < min ? unknown(`Insufficient data: ${timed.length} PRs with a known wait, at least ${min} needed.`) : ok(exceeding / timed.length) };
  });
  const awaitingAges = open.flatMap((a) => (a.firstReview.kind === "awaiting" ? [a.firstReview.ageHours] : []));
  const bottleneck = { thresholds, unknown: opened.filter((a) => (a.outcome === "open" || a.outcome === "merged") && a.firstReview.kind === "unknown").length, aging: bucketize(awaitingAges, AGING_BUCKETS), agingTotal: awaitingAges.length };

  // repository comparison, alphabetical, repository-level only
  const rows: RepoRow[] = repos.map((r) => {
    const mine = analyses.filter((a) => a.repositoryId === r.id);
    const o = mine.filter((a) => inRange(a.createdAt, input.range));
    const hrs = o.flatMap((a) => (a.firstReview.kind === "measured" ? [a.firstReview.hours] : []));
    const m = mine.filter((a) => a.outcome === "merged" && inRange(a.endAt, input.range));
    const c = input.coverage.get(r.id)?.pullRequests;
    const cell = (xs: number[], why: string): Measured<number> => !goodRepo(r.id) ? unknown("Pull request data was not fetched for this repository.") : xs.length === 0 ? unknown(why) : xs.length < min ? unknown(`Insufficient data: ${xs.length} measured, at least ${min} needed.`) : ok(median(xs) as number);
    return {
      repositoryId: r.id, repository: r.fullName, coverage: (c?.status ?? "none") as Coverage["status"],
      evidence: !goodRepo(r.id) ? "unavailable" : c?.status === "partial" ? "incomplete" : "observed",
      opened: o.length, merged: m.length, closedUnmerged: mine.filter((a) => a.outcome === "closed_unmerged" && inRange(a.endAt, input.range)).length,
      open: mine.filter((a) => a.outcome === "open").length,
      firstReviewP50: cell(hrs, "No PR opened in the period has a recorded first review."),
      openToMergeP50: cell(m.flatMap((a) => (a.openToEndHours === null ? [] : [a.openToEndHours])), "No PR was merged in the period."),
      unknownReview: o.filter((a) => a.firstReview.kind === "unknown").length,
    };
  });

  return {
    asOf: input.asOf.toISOString(), range: { from: input.range.from.toISOString(), to: input.range.to.toISOString() }, params,
    repositoriesInView: repos.length, excludedRepositories: repos.length - goodIds.size,
    coverage: { overall, pullRequests: tally("pullRequests"), commits: tally("commits") },
    funnel, firstReview, firstReviewHistogram: bucketize(frHours, REVIEW_WAIT_BUCKETS), awaitingNow, unreviewedClosed: ended.filter((a) => a.firstReview.kind === "unreviewed").length,
    reviewerWait, authorResponse, undividedWait, splitSupported, splitReason,
    timeInReview, openToMerge, openAge, openNow: open.length, iterations, throughput, abandonment, size, bottleneck, repositories: rows,
  };
}
