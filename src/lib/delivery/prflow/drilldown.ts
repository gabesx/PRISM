import type { PrAnalysis } from "./engine";
import { showAuthor, type DeliveryScope } from "../scope";

// Evidence rows for the PR & Review Flow drilldowns. Pure selection and ordering, plus author masking through showAuthor.

export const PR_DRILL_KINDS = ["awaiting", "open", "opened", "merged", "abandoned"] as const;
export type PrDrillKind = (typeof PR_DRILL_KINDS)[number];

const inRange = (d: Date | null, r: { from: Date; to: Date }) => !!d && d >= r.from && d < r.to;

/** The PRs behind a card or table, in a stable order (repository and number break every tie). */
export function selectPrs(all: PrAnalysis[], kind: PrDrillKind, range: { from: Date; to: Date }, asOf: Date): PrAnalysis[] {
  const tie = (a: PrAnalysis, b: PrAnalysis) => a.repository.localeCompare(b.repository) || a.number - b.number;
  const byTimeDesc = (f: (a: PrAnalysis) => number) => (a: PrAnalysis, b: PrAnalysis) => f(b) - f(a) || tie(a, b);
  switch (kind) {
    case "awaiting": return all.filter((a) => a.outcome === "open" && a.firstReview.kind === "awaiting").sort(byTimeDesc((a) => (a.firstReview.kind === "awaiting" ? a.firstReview.ageHours : 0)));
    case "open": return all.filter((a) => a.outcome === "open" && a.createdAt < asOf).sort(byTimeDesc((a) => a.ageHours ?? 0));
    case "opened": return all.filter((a) => inRange(a.createdAt, range)).sort(byTimeDesc((a) => a.createdAt.getTime()));
    case "merged": return all.filter((a) => a.outcome === "merged" && inRange(a.endAt, range)).sort(byTimeDesc((a) => (a.endAt as Date).getTime()));
    case "abandoned": return all.filter((a) => a.outcome === "closed_unmerged" && inRange(a.endAt, range)).sort(byTimeDesc((a) => (a.endAt as Date).getTime()));
  }
}

export type PrRow = {
  repositoryId: number; repository: string; number: number; title: string | null; author: string | null;
  outcome: PrAnalysis["outcome"]; draft: boolean; reopenedCount: number;
  createdAt: string; endedAt: string | null; ageHours: number | null; ageBasis: PrAnalysis["ageBasis"];
  firstReview: { kind: PrAnalysis["firstReview"]["kind"]; hours: number | null; reason: string | null; evidence: string };
  iterations: number | null; iterationsReason: string | null; changeSize: number | null; changeSizeReason: string | null;
  openToEndHours: number | null; timeInReviewHours: number | null;
};

export function toRow(a: PrAnalysis, scope: DeliveryScope): PrRow {
  const f = a.firstReview;
  return {
    repositoryId: a.repositoryId, repository: a.repository, number: a.number, title: a.title, author: showAuthor(scope, a.authorHandle),
    outcome: a.outcome, draft: a.draft, reopenedCount: a.reopenedCount,
    createdAt: a.createdAt.toISOString(), endedAt: a.endAt?.toISOString() ?? null, ageHours: a.ageHours, ageBasis: a.ageBasis,
    firstReview: {
      kind: f.kind, hours: f.kind === "measured" ? f.hours : f.kind === "awaiting" ? f.ageHours : null,
      reason: f.kind === "unknown" || f.kind === "unreviewed" ? f.reason : null, evidence: f.kind === "measured" || f.kind === "awaiting" ? f.evidence : f.kind === "unknown" ? "unavailable" : "observed",
    },
    iterations: a.iterations.status === "ok" ? a.iterations.value : null, iterationsReason: a.iterations.status === "unknown" ? a.iterations.reason : null,
    changeSize: a.changeSize.status === "ok" ? a.changeSize.value : null, changeSizeReason: a.changeSize.status === "unknown" ? a.changeSize.reason : null,
    openToEndHours: a.openToEndHours, timeInReviewHours: a.timeInReviewHours,
  };
}

/** Slices an ordered list; the total is the size of the list AFTER scope and filters. */
export function paginate<T>(rows: T[], page: number, pageSize: number): { rows: T[]; total: number; page: number; pageSize: number; pages: number } {
  const start = (page - 1) * pageSize;
  return { rows: rows.slice(start, start + pageSize), total: rows.length, page, pageSize, pages: Math.max(1, Math.ceil(rows.length / pageSize)) };
}
