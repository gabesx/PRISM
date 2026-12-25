// What each reviewer last did, for the sidebar. Pure.

export type Reviewer = { login: string; state: string };
export type ReviewIn = { authorLogin: string | null; state: string; submittedAt: Date | null };

const DECISIVE = new Set(["APPROVED", "CHANGES_REQUESTED", "DISMISSED"]);

/**
 * Each reviewer's newest decisive review (approved / changes_requested / dismissed) or, when they only ever commented, "commented". A comment never replaces
 * a decision, as on GitHub. The author's own comments are left out: GitHub files the author's replies to a review as reviews.
 */
export function latestReviews(reviews: readonly ReviewIn[], prAuthor: string | null): Reviewer[] {
  const latest = new Map<string, Reviewer & { decisive: boolean; at: number }>();
  for (const v of reviews) {
    if (!v.authorLogin) continue;
    const decisive = DECISIVE.has(v.state);
    const key = v.authorLogin.toLowerCase();
    if (!decisive && (v.state !== "COMMENTED" || key === prAuthor?.toLowerCase())) continue;
    const at = v.submittedAt?.getTime() ?? 0;
    const prev = latest.get(key);
    if (!prev || (decisive && !prev.decisive) || (decisive === prev.decisive && at >= prev.at)) latest.set(key, { login: v.authorLogin, state: v.state.toLowerCase(), decisive, at });
  }
  return [...latest.values()].sort((a, b) => a.login.localeCompare(b.login)).map(({ login, state }) => ({ login, state }));
}
