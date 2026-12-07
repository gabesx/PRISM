import type { TeamRow } from "./team";
import { windowRowInRange, type ScmWindowRow } from "./scmWindow";

/** Merged PR/MR count per lowercased author login in `[start, end]`. */
export function countMergedPrsByLogin(
  rows: ScmWindowRow[],
  start: Date,
  end: Date
): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of rows) {
    const isPr = row.kind === "pr" || row.kind === "mr";
    if (!isPr || row.state !== "merged") continue;
    if (!windowRowInRange(row, start, end)) continue;
    const login = (row.authorHandle ?? "").trim().toLowerCase();
    if (!login) continue;
    out.set(login, (out.get(login) ?? 0) + 1);
  }
  return out;
}

/**
 * The same merged PRs as `countMergedPrsByLogin` (same filters, same lowercased author login), placed in the week/month they merged.
 * `bucketOf` maps an ISO timestamp to its bucket key. Summing a login's buckets gives `countMergedPrsByLogin` for the same window.
 */
export function mergedPrsByLoginBucket(
  rows: ScmWindowRow[],
  start: Date,
  end: Date,
  bucketOf: (iso: string) => string
): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const isPr = row.kind === "pr" || row.kind === "mr";
    if (!isPr || row.state !== "merged") continue;
    if (!windowRowInRange(row, start, end)) continue;
    const login = (row.authorHandle ?? "").trim().toLowerCase();
    if (!login) continue;
    const key = bucketOf(row.occurredAt);
    const byBucket = out.get(login) ?? new Map<string, number>();
    byBucket.set(key, (byBucket.get(key) ?? 0) + 1);
    out.set(login, byBucket);
  }
  return out;
}

export function attachGithubPrCounts(
  rows: TeamRow[],
  countsByLogin: Map<string, number>,
  githubLoginOf: Map<number, string>
): TeamRow[] {
  return rows.map((r) => {
    const login = (githubLoginOf.get(r.user_id) ?? "").trim().toLowerCase();
    return {
      ...r,
      github_pr_total: login ? (countsByLogin.get(login) ?? 0) : 0,
    };
  });
}
