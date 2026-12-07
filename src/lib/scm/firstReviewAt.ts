export type ReviewTouch = {
  login: string | null | undefined;
  at: string | null | undefined;
};

function normLogin(v: string | null | undefined): string | null {
  const t = (v ?? "").trim().toLowerCase();
  return t || null;
}

// Bot reviews/comments are automation noise, not human review latency.
export function isBotActor(actor: {
  login?: string | null;
  type?: string | null;
}): boolean {
  if ((actor.type ?? "").trim().toLowerCase() === "bot") return true;
  return (normLogin(actor.login) ?? "").endsWith("[bot]");
}

export type ResolvedReview = {
  /** ISO timestamp of the earliest non-author touch (the first review). */
  at: string | null;
  /** Login of that first reviewer. */
  firstReviewer: string | null;
  /** All distinct non-author reviewer logins, in chronological touch order. */
  reviewers: string[];
};

/**
 * Resolve first-review timing and reviewer identity from the collected touches
 * (reviews + comments). Author's own touches are excluded; bot touches are
 * expected to be filtered by the caller. Reviewers are de-duplicated and ordered
 * by their earliest touch — enabling review-coverage and review-load metrics.
 */
export function resolveReview(
  authorLogin: string | null | undefined,
  touches: ReviewTouch[]
): ResolvedReview {
  const author = normLogin(authorLogin);
  const valid = touches
    .map((t) => ({ login: normLogin(t.login), raw: (t.at ?? "").trim(), ms: new Date((t.at ?? "").trim()).getTime() }))
    .filter((t) => t.login && t.raw && !Number.isNaN(t.ms) && !(author && t.login === author))
    .sort((a, b) => a.ms - b.ms);

  const reviewers: string[] = [];
  for (const t of valid) if (!reviewers.includes(t.login!)) reviewers.push(t.login!);

  return {
    at: valid[0]?.raw ?? null,
    firstReviewer: valid[0]?.login ?? null,
    reviewers,
  };
}

export function earliestNonAuthorTouch(
  authorLogin: string | null | undefined,
  touches: ReviewTouch[]
): string | null {
  return resolveReview(authorLogin, touches).at;
}
