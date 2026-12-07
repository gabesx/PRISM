import { syncDb } from "@/lib/db";

// Writes Jira descriptions onto jira_issues, and nothing else.
//
// Why a dedicated path instead of the history -> star-schema backfill: the description is large and is deliberately not part of
// jira_table_history or its snapshot fingerprint (adding it would append a new history row for EVERY issue on the first sync and
// bloat every future snapshot). So it is written straight to jira_issues, and only where the value actually differs, so unchanged
// issues are never rewritten (no row update, no WAL, no updated_at bump).
//
// Value semantics: NULL = not synced yet, "" = Jira has none, anything else = the text.

const WRITE_CHUNK = 100;

export type DescriptionEntry = { key: string; description: string };

export type DescriptionWriteResult = {
  /** rows whose stored value actually changed */
  updated: number;
  /** entries whose value already matched (nothing written) */
  unchanged: number;
  /** keys with no jira_issues row yet (a new issue before its star-schema backfill) — retry these after the backfill */
  missing: DescriptionEntry[];
};

/** Idempotent: writing the same entries twice changes nothing the second time. */
export async function writeDescriptions(entries: DescriptionEntry[]): Promise<DescriptionWriteResult> {
  const result: DescriptionWriteResult = { updated: 0, unchanged: 0, missing: [] };
  // Last write wins for a key repeated inside one batch.
  const byKey = new Map(entries.map((e) => [e.key, e.description]));
  const all = [...byKey.entries()];

  for (let at = 0; at < all.length; at += WRITE_CHUNK) {
    const chunk = all.slice(at, at + WRITE_CHUNK);
    const keys = chunk.map(([k]) => k);
    const values = chunk.map(([, d]) => d);

    // Keys only (no description text read back): tells "row exists, value already equal" apart from "no row yet".
    const present = await syncDb().$queryRaw<{ issue_key: string }[]>`
      select issue_key from jira_issues where issue_key = any(${keys}::text[])`;
    const have = new Set(present.map((r) => r.issue_key));

    const changed = await syncDb().$queryRaw<{ issue_key: string }[]>`
      update jira_issues j set description = v.d
      from unnest(${keys}::text[], ${values}::text[]) as v(k, d)
      where j.issue_key = v.k and j.description is distinct from v.d
      returning j.issue_key`;

    result.updated += changed.length;
    result.unchanged += have.size - changed.length;
    for (const [k, d] of chunk) if (!have.has(k)) result.missing.push({ key: k, description: d });
  }
  return result;
}
