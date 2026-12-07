import { addDays, type AdjustmentRec, type MembershipRec, type ScheduleRec, type Ymd } from "./calc";

// One person can have two Jira accounts (see lib/performance/personMerges.ts). Capacity counts them as one person: every record of an
// account merged into someone is moved under the person it is merged into.
//
//  - Leave and adjustments are added to the person's own (leave: a day on both accounts counts once; an adjustment entered on both accounts
//    identically counts once).
//  - A schedule or a squad membership has ONE value on a given date, so two cannot be added (8h + 8h would be 16h a day, 100% + 100% would be
//    200%). The person's own records win on every date they cover; a merged account's records only fill the dates the person has none.

const OPEN: Ymd = "9999-12-31";

export type MergeStats = {
  /** Merged accounts that had capacity records moved under their person. */
  accounts: number;
  /** Records (or parts of records) of a merged account dropped because the person's own record covers the same dates. */
  overlaps: number;
  /** Adjustments entered identically on two accounts, counted once. */
  duplicateAdjustments: number;
};

type Dated = { validFrom: Ymd; validTo: Ymd | null };
type Range = [Ymd, Ymd];

/** The parts of [from, to] not covered by any of `covers`. */
export function subtractRanges(from: Ymd, to: Ymd, covers: Range[]): Range[] {
  const out: Range[] = [];
  let cursor = from;
  for (const [cf, ct] of [...covers].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    if (ct < cursor) continue;
    if (cf > to) break;
    if (cf > cursor) out.push([cursor, addDays(cf, -1)]);
    if (ct >= to) return out; // the rest is covered
    const next = addDays(ct, 1);
    if (next > cursor) cursor = next;
  }
  if (cursor <= to) out.push([cursor, to]);
  return out;
}

/**
 * Moves the records of merged accounts under their person. `people` are the ids that remain (an alias is never one of them); `aliases` maps an
 * alias id to its person. Records of anyone not in a merge pass through untouched, in their original order.
 */
function foldDated<T extends Dated & { id: number; jiraUserId: number; source: string }>(
  rows: T[],
  aliases: Map<number, number>,
  stats: MergeStats,
  touched: Set<number>,
): T[] {
  if (aliases.size === 0) return rows;
  const out: T[] = [];
  const covers = new Map<number, Range[]>(); // person -> dates already covered, own records first
  for (const r of rows) {
    if (aliases.has(r.jiraUserId)) continue;
    out.push(r);
    (covers.get(r.jiraUserId) ?? covers.set(r.jiraUserId, []).get(r.jiraUserId)!).push([r.validFrom, r.validTo ?? OPEN]);
  }
  // Aliases in the order they were merged (their id order), so the first merged account wins over a later one.
  const fromAliases = rows.filter((r) => aliases.has(r.jiraUserId)).sort((a, b) => a.jiraUserId - b.jiraUserId || a.id - b.id);
  for (const r of fromAliases) {
    const person = aliases.get(r.jiraUserId)!;
    const have = covers.get(person) ?? covers.set(person, []).get(person)!;
    const to = r.validTo ?? OPEN;
    touched.add(r.jiraUserId);
    const pieces = subtractRanges(r.validFrom, to, have);
    if (pieces.length !== 1 || pieces[0][0] !== r.validFrom || pieces[0][1] !== to) stats.overlaps++;
    for (const [f, t] of pieces) {
      out.push({ ...r, jiraUserId: person, validFrom: f, validTo: t === OPEN ? null : t, source: `${r.source} (merged account)` });
      have.push([f, t]);
    }
  }
  return out;
}

export function foldMergedAccounts(
  input: { memberships: MembershipRec[]; schedules: ScheduleRec[]; adjustments: AdjustmentRec[] },
  aliases: Map<number, number>,
): { memberships: MembershipRec[]; schedules: ScheduleRec[]; adjustments: AdjustmentRec[]; stats: MergeStats } {
  const stats: MergeStats = { accounts: 0, overlaps: 0, duplicateAdjustments: 0 };
  if (aliases.size === 0) return { ...input, stats };
  const touched = new Set<number>();
  const memberships = foldDated(input.memberships, aliases, stats, touched);
  const schedules = foldDated(input.schedules, aliases, stats, touched);

  const key = (a: AdjustmentRec) => [a.kind, a.startDate, a.endDate, a.hours, a.basis, a.squad, a.projectKey, a.label].join("|");
  const adjustments: AdjustmentRec[] = [];
  const seen = new Set<string>();
  const own = input.adjustments.filter((a) => !aliases.has(a.jiraUserId));
  const moved = input.adjustments.filter((a) => aliases.has(a.jiraUserId)).sort((a, b) => a.jiraUserId - b.jiraUserId || a.id - b.id);
  for (const a of own) {
    adjustments.push(a);
    seen.add(`${a.jiraUserId}|${key(a)}`);
  }
  for (const a of moved) {
    const person = aliases.get(a.jiraUserId)!;
    const k = `${person}|${key(a)}`;
    if (seen.has(k)) {
      stats.duplicateAdjustments++;
      continue;
    }
    seen.add(k);
    touched.add(a.jiraUserId);
    adjustments.push({ ...a, jiraUserId: person, source: `${a.source} (merged account)` });
  }
  stats.accounts = touched.size;
  return { memberships, schedules, adjustments, stats };
}
