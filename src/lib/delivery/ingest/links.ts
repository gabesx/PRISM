// Jira issue-key extraction for delivery links. Pure.
//
// Pattern: the repository's existing Jira issue-key shape (/^[A-Z][A-Z0-9_]{1,19}-\d{1,9}$/ in src/lib/performance/atlassianUrl.ts and the QA routes),
// searched inside free text. UPPER-CASE ONLY and exact: "abc-123", "PROJ 123" or a key with a typo is NOT a key. Unknown stays unknown, there
// is no fuzzy matching. The key must stand alone: not glued to other letters/digits/underscores before it, nor to a letter or digit after it.
// `jira_known` (does the key exist in jira_issue_identity) is decided by the store, not here.

export type LinkEvidence = "branch_name" | "title" | "commit_subject";
export type ExtractedLink = { issueKey: string; evidence: LinkEvidence };

const KEY = /(?<![A-Za-z0-9_])[A-Z][A-Z0-9_]{1,19}-\d{1,9}(?![A-Za-z0-9])/g;
const STRENGTH: Record<LinkEvidence, number> = { branch_name: 0, title: 1, commit_subject: 2 };

export function extractKeys(text: string | null | undefined): string[] {
  if (!text) return [];
  return [...new Set(text.match(KEY) ?? [])];
}

/**
 * All distinct keys found in the branch name, PR title and commit subjects. A key found in several places is kept once with the strongest
 * evidence (branch_name > title > commit_subject). Output is sorted by key for determinism.
 */
export function extractLinks(input: { branch?: string | null; title?: string | null; commitSubjects?: Array<string | null | undefined> }): ExtractedLink[] {
  const best = new Map<string, LinkEvidence>();
  const add = (text: string | null | undefined, ev: LinkEvidence) => {
    for (const k of extractKeys(text)) {
      const cur = best.get(k);
      if (!cur || STRENGTH[ev] < STRENGTH[cur]) best.set(k, ev);
    }
  };
  add(input.branch, "branch_name");
  add(input.title, "title");
  for (const s of input.commitSubjects ?? []) add(s, "commit_subject");
  return [...best.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([issueKey, evidence]) => ({ issueKey, evidence }));
}
