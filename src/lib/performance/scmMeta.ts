/**
 * PR metadata actually read by the dashboard, events, and people cycle-time
 * paths. The persisted blob can carry extra keys; we never put those in Redis.
 */
export type ScmCompactMeta = {
  number?: number;
  created_at?: string;
  merged_at?: string;
  first_review_at?: string;
  reviewers?: string[];
  additions?: number;
  deletions?: number;
};

export type ScmMetaInput = string | Record<string, unknown> | null | undefined;

export function parseScmMeta(metadata: ScmMetaInput): Record<string, unknown> {
  if (!metadata) return {};
  if (typeof metadata === "object") return metadata;
  try {
    return JSON.parse(metadata) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function compactScmMetadata(metadata: ScmMetaInput): ScmCompactMeta | null {
  const parsed = parseScmMeta(metadata);
  const out: ScmCompactMeta = {};
  if (typeof parsed.number === "number" && Number.isFinite(parsed.number)) out.number = parsed.number;
  if (typeof parsed.created_at === "string") out.created_at = parsed.created_at;
  if (typeof parsed.merged_at === "string") out.merged_at = parsed.merged_at;
  if (typeof parsed.first_review_at === "string") out.first_review_at = parsed.first_review_at;
  if (Array.isArray(parsed.reviewers)) {
    const reviewers = parsed.reviewers.filter((x): x is string => typeof x === "string");
    if (reviewers.length) out.reviewers = reviewers;
  }
  if (typeof parsed.additions === "number" && Number.isFinite(parsed.additions)) out.additions = parsed.additions;
  if (typeof parsed.deletions === "number" && Number.isFinite(parsed.deletions)) out.deletions = parsed.deletions;
  return Object.keys(out).length > 0 ? out : null;
}
