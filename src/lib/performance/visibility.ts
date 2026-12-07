import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { PerfConfig } from "./config";
import type { JiraUserLite } from "./issues";

/**
 * A stored scope: null = no scope set (unrestricted), an array = that list
 * ([] sees nobody). A value that is present but not a JSON array is a corrupt
 * scope, and must fail CLOSED — read as [] ("nobody") — never as "no scope",
 * which would hand a misconfigured actor the whole organization.
 */
export function parseScope(raw: string | null): string[] | null {
  if (raw == null) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/**
 * PRD §2.4 step 1 — re-canonicalize the actor's explicit Jira-user-id scope.
 *
 * The scope stores jira_user *internal* ids. Backfill upserts users by their
 * stable `jira_account_id`, so ids normally survive a rebuild — but one can
 * still go stale (a user removed, an id typed in by hand, or a future
 * truncate-and-rebuild backfill that reassigns ids). This drops ids that no
 * longer reference a live user, and when the dead row is still retained
 * (soft-deleted) remaps it to the current live row sharing its account id /
 * name. Mutates `actor` in place and persists only when the set changed, so a
 * later `resolveVisibleIds` reads the repaired scope. No cache bump: the scope
 * hash is part of every cache key, so a changed set already keys to fresh
 * entries, and self-healing one actor shouldn't flush the whole cache.
 *
 * Limitation: a hard truncate that both drops a user and reassigns their old id
 * to a different person can't be detected here — recovering that needs a
 * retained identity anchor, which the current upsert-by-account-id backfill
 * (no `--reset`) never destroys.
 */
export async function repairStaleIdsScope(actor: User): Promise<void> {
  const explicit = parseScope(actor.performanceJiraUserIdsScope);
  if (explicit === null) return; // unrestricted, or not using explicit ids
  const ids = [...new Set(explicit.map(Number).filter(Number.isInteger))];
  if (ids.length === 0) return;

  const live = await prisma.jiraUser.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: { id: true },
  });
  const liveIds = new Set(live.map((u) => u.id));
  const missing = ids.filter((id) => !liveIds.has(id));
  if (missing.length === 0) return; // every id still resolves — nothing to do

  const repaired = new Set<number>(liveIds);
  // Retained (soft-deleted) rows for the missing ids let us re-anchor on
  // identity; hard-gone ids simply fall away (safer than keeping a dangling id).
  const dead = await prisma.jiraUser.findMany({
    where: { id: { in: missing } },
    select: { jiraAccountId: true, name: true },
  });
  for (const d of dead) {
    const match = await prisma.jiraUser.findFirst({
      where: {
        deletedAt: null,
        ...(d.jiraAccountId ? { jiraAccountId: d.jiraAccountId } : { name: d.name }),
      },
      select: { id: true },
    });
    if (match) repaired.add(match.id);
  }

  const next = [...repaired].sort((a, b) => a - b);
  const before = [...ids].sort((a, b) => a - b);
  if (next.length === before.length && next.every((v, i) => v === before[i])) return;

  actor.performanceJiraUserIdsScope = JSON.stringify(next);
  await prisma.user.update({
    where: { id: actor.id },
    data: { performanceJiraUserIdsScope: actor.performanceJiraUserIdsScope },
  });
}

// A jira user is the actor's own identity if it's explicitly linked
// (app_user_id) or shares the actor's email — both stable, explicit keys.
function selfWhere(user: Pick<User, "id" | "email">) {
  const or: Array<Record<string, unknown>> = [{ appUserId: user.id }];
  if (user.email) or.push({ email: { equals: user.email, mode: "insensitive" } });
  return { deletedAt: null, OR: or };
}

/** The jira_user ids that are the actor's own performance identity. */
export async function selfJiraUserIds(user: Pick<User, "id" | "email">): Promise<number[]> {
  const rows = await prisma.jiraUser.findMany({ where: selfWhere(user), select: { id: true } });
  return rows.map((r) => r.id);
}

/** Whether a jira user is the actor's own identity — a self-view is always allowed. */
export async function isSelfJiraUser(user: Pick<User, "id" | "email">, jiraUserId: number): Promise<boolean> {
  const row = await prisma.jiraUser.findFirst({
    where: { id: jiraUserId, ...selfWhere(user) },
    select: { id: true },
  });
  return row != null;
}

/**
 * PRD §2.4 — returns visible Jira-user ids, or null for unrestricted.
 *
 * What an account's stored scope means (each of the three columns: divisions, tribes, explicit ids):
 *
 *   | stored value              | meaning                                                          |
 *   |---------------------------|------------------------------------------------------------------|
 *   | NULL (never configured)   | UNSET: the full-access pool decides (below)                      |
 *   | `[]`                      | EMPTY: sees nobody                                               |
 *   | `["QA"]`, `[3, 9]`        | restricted to that list; the three columns are unioned           |
 *   | anything else (not JSON, or JSON that is not an array) | MALFORMED: sees nobody, never everybody |
 *
 * There is no per-account "unrestricted" value: an account is unrestricted only when all three are unset AND
 * the pool grants it. The full-access pool (Settings → General) applies to unset accounts only:
 *   - `all`   → unrestricted. This is the explicit way to say "everyone sees everyone".
 *   - `squad` → the roster members that matched a Jira user. When the roster has members but none matched,
 *               that is nobody (same answer as targetIsVisibleToActor).
 *               When the roster has NO members at all: nobody, unless an admin turned on
 *               `performance.unrestricted_when_roster_empty` (default off, never switched on automatically).
 *   - ADMIN ROLE: an admin account with no stored scope is organisation-wide whatever the pool says. An administrator can already change the
 *               pool and read every setting, so the pool never gave them real confinement, and without this no stored organisation-level
 *               record (risks, release evidence) could be written or read by anyone. An admin with ANY stored scope (including `[]` or a
 *               malformed value) stays restricted: the rule applies to unset accounts only. Managers and supervisors are unchanged.
 * See docs/security-exceptions.md ("Empty roster").
 */
export function resolveVisibleIds(
  actor: User,
  cfg: PerfConfig,
  jiraUsers: JiraUserLite[],
  roster: { divisionOf: Map<number, string>; rosterJiraUserIds: number[]; memberCount: number }
): number[] | null {
  const roles = parseScope(actor.performanceRolesScope);
  const tribes = parseScope(actor.performanceTribesScope);
  const explicit = parseScope(actor.performanceJiraUserIdsScope);

  if (roles === null && tribes === null && explicit === null) {
    if (cfg.fullAccessPool !== "squad") return null; // pool "all": the explicit "everyone sees everyone"
    if (actor.role === "admin") return null; // an admin with no stored scope is organisation-wide (see the table above)
    if (roster.memberCount > 0) return roster.rosterJiraUserIds; // may be [] when none matched: nobody
    // No roster members at all. Not a free pass: only an admin's explicit setting makes it unrestricted (admin accounts returned above).
    return cfg.unrestrictedWhenRosterEmpty ? null : [];
  }

  const ids = new Set<number>();
  const lowerRoles = (roles ?? []).map((r) => r.toLowerCase());
  const lowerTribes = (tribes ?? []).map((t) => t.toLowerCase());
  for (const ju of jiraUsers) {
    // divisions scope matches the roster division first, stored role as fallback (§2.4)
    const division = roster?.divisionOf.get(ju.id) ?? ju.role;
    if (division && lowerRoles.includes(division.toLowerCase())) ids.add(ju.id);
    if (ju.tribe && lowerTribes.includes(ju.tribe.toLowerCase())) ids.add(ju.id);
  }
  for (const raw of explicit ?? []) {
    const n = Number(raw);
    if (Number.isInteger(n)) ids.add(n);
  }
  return [...ids]; // may be [] → sees nobody
}

/**
 * Single-target §2.4 check without loading the full Jira user dimension.
 * Equivalent to `resolveVisibleIds(...).includes(target.id)` (or unrestricted).
 */
export function targetIsVisibleToActor(
  actor: User,
  cfg: PerfConfig,
  target: Pick<JiraUserLite, "id" | "role" | "tribe">,
  roster: { division: string | null; onRoster: boolean; rosterMemberCount: number }
): boolean {
  const divisionOf = new Map<number, string>();
  if (roster.division) divisionOf.set(target.id, roster.division);
  // Squad-pool + empty roster → unrestricted. Squad-pool + a non-empty roster
  // that does not include this person must not look empty, or we'd fall
  // through to unrestricted. A sentinel id that isn't the target keeps length > 0.
  const rosterJiraUserIds =
    roster.rosterMemberCount > 0 ? (roster.onRoster ? [target.id] : [-1]) : [];
  const ids = resolveVisibleIds(
    actor,
    cfg,
    [{ ...target, jiraAccountId: null, name: "", level: null, squad: null }],
    { divisionOf, rosterJiraUserIds, memberCount: roster.rosterMemberCount }
  );
  return ids === null || ids.includes(target.id);
}

export function visibilityLabel(actor: User): { mode: string; label: string } {
  const roles = parseScope(actor.performanceRolesScope);
  const tribes = parseScope(actor.performanceTribesScope);
  const explicit = parseScope(actor.performanceJiraUserIdsScope);
  if (roles === null && tribes === null && explicit === null) {
    return { mode: "unrestricted", label: "Unrestricted (full-access pool)" };
  }
  const parts: string[] = [];
  if (roles?.length) parts.push(`divisions: ${roles.join(", ")}`);
  if (tribes?.length) parts.push(`tribes: ${tribes.join(", ")}`);
  if (explicit?.length) parts.push(`${explicit.length} explicit user(s)`);
  return {
    mode: "restricted",
    label: parts.length ? `Restricted to ${parts.join("; ")}` : "Restricted (sees nobody)",
  };
}
