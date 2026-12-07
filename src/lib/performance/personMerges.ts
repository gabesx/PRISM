/**
 * Merged people. One person can have two Jira accounts (the early ones were opened with a personal email): the
 * Workload Analysis counts them as one. A merge names the person to keep (`primaryId`) and the accounts folded into them
 * (`aliasIds`), stored in the workload_person_merges table. The primary's form, dates, sign-offs and name are used; the aliases' issues and leave are added to the
 * primary's, and the aliases are not listed on their own.
 */
export type PersonMerge = { primaryId: number; aliasIds: number[] };

const isId = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

/**
 * A clean list of merges from anything stored or sent: ids are positive integers, no account is in two groups (the first
 * group wins), an account is never its own alias, and a group with no aliases is dropped.
 */
export function sanitizeMerges(input: unknown): PersonMerge[] {
  if (!Array.isArray(input)) return [];
  const used = new Set<number>();
  const out: PersonMerge[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const { primaryId, aliasIds } = raw as Record<string, unknown>;
    if (!isId(primaryId) || used.has(primaryId) || !Array.isArray(aliasIds)) continue;
    const aliases: number[] = [];
    for (const a of aliasIds) {
      if (isId(a) && a !== primaryId && !used.has(a) && !aliases.includes(a)) aliases.push(a);
    }
    if (aliases.length === 0) continue;
    used.add(primaryId);
    aliases.forEach((a) => used.add(a));
    out.push({ primaryId, aliasIds: aliases });
  }
  return out;
}

/** alias account id -> the person it is merged into. */
export function aliasToPrimary(merges: PersonMerge[]): Map<number, number> {
  const map = new Map<number, number>();
  for (const m of merges) for (const a of m.aliasIds) map.set(a, m.primaryId);
  return map;
}

/** The person to use for an account id: itself, or the person it is merged into. */
export const resolvePrimary = (id: number, aliases: Map<number, number>): number => aliases.get(id) ?? id;

/** The account ids behind a person: themselves and every account merged into them. */
export function accountsOf(primaryId: number, merges: PersonMerge[]): number[] {
  return [primaryId, ...(merges.find((m) => m.primaryId === primaryId)?.aliasIds ?? [])];
}

/** People as listed: the accounts merged into someone else are left out. */
export function withoutAliases<T extends { id: number }>(people: T[], aliases: Map<number, number>): T[] {
  return people.filter((p) => !aliases.has(p.id));
}

/** Issues assigned to a merged account become the primary's, so one person's issues are grouped together. */
export function remapAssignees<T extends { assigneeId: number | null }>(issues: T[], aliases: Map<number, number>): T[] {
  if (aliases.size === 0) return issues;
  return issues.map((i) => (i.assigneeId !== null && aliases.has(i.assigneeId) ? { ...i, assigneeId: aliases.get(i.assigneeId)! } : i));
}

/** Leave rows of a merged account become the primary's; a day recorded on both accounts counts once. */
export function remapLeave<T extends { jiraUserId: number; onDate: string }>(rows: T[], aliases: Map<number, number>): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of rows) {
    const id = resolvePrimary(r.jiraUserId, aliases);
    const key = `${id}|${r.onDate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(id === r.jiraUserId ? r : { ...r, jiraUserId: id });
  }
  return out;
}

/**
 * Issues from several loads of the same window (one per account of a merged person). The loads can overlap, so an issue
 * already in an earlier load is not added again; the first load is kept exactly as it is.
 */
export function mergeIssueSets<T extends { issueKey: string }>(sets: T[][]): T[] {
  if (sets.length <= 1) return sets[0] ?? [];
  const seen = new Set(sets[0].map((i) => i.issueKey));
  const out = [...sets[0]];
  for (const set of sets.slice(1)) {
    const fresh = set.filter((i) => !seen.has(i.issueKey));
    fresh.forEach((i) => seen.add(i.issueKey));
    out.push(...fresh);
  }
  return out;
}

/**
 * Who a viewer may group: `null` is everyone (an administrator); otherwise only the people in the viewer's performance visibility,
 * so nobody can group, or see the groups of, people outside their scope (their own subordinates only).
 */
export const inScope = (id: number, scope: number[] | null): boolean => scope === null || scope.includes(id);

/** The groups every account of which is in scope. A group that reaches outside the scope belongs to someone else and is left out. */
export function mergesInScope(merges: PersonMerge[], scope: number[] | null): PersonMerge[] {
  return scope === null ? merges : merges.filter((m) => inScope(m.primaryId, scope) && m.aliasIds.every((a) => inScope(a, scope)));
}

/** A save that would put an account into a group when it already belongs to a group outside the viewer's scope. */
export class MergeConflictError extends Error {
  constructor(public accountIds: number[]) {
    super("Some accounts already belong to a group you cannot see.");
    this.name = "MergeConflictError";
  }
}
