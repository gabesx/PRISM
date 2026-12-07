import { prisma } from "@/lib/db";
import type { PlanningContext } from "@/lib/capacity/load";
import { MIN_GROUP_MEMBERS } from "@/lib/capacity/load";

// Repository visibility for Phase 5, enforced in queries (never only in the UI).
//
//  * Unrestricted viewers (visibleIds === null) see every repository, including unmapped ones.
//  * A restricted viewer sees a repository only when it is currently mapped to a squad whose people they can ALL see (and the squad has at
//    least MIN_GROUP_MEMBERS people). Unmapped repositories, and repositories of squads they only partly see, do not exist for them: no rows,
//    no counts, no filter options, no totals.
//  * Author handles are shown to a restricted viewer only for people they can see (matched through the roster's GitHub login).
//
// `repositoryIds === null` means "no restriction"; an empty array means "nothing visible". Callers MUST apply `repoWhere`/`repoSql` to every query.

export type DeliveryScope = {
  restricted: boolean;
  repositoryIds: number[] | null;
  /** Squads whose repositories the viewer may see (all squads for an unrestricted viewer is not enumerated: null). */
  squads: string[] | null;
  /** Lower-cased GitHub logins the viewer may see by name. null = every author. */
  visibleAuthors: Set<string> | null;
};

export const todayYmd = (now = new Date()) => now.toISOString().slice(0, 10);

/** A squad is fully visible when it has enough people and every one of them is in the viewer's visible set. Pure. */
export function fullyVisibleSquads(membersBySquad: Map<string, number[]>, visibleIds: number[]): string[] {
  const seen = new Set(visibleIds);
  return [...membersBySquad.entries()].filter(([, ids]) => ids.length >= MIN_GROUP_MEMBERS && ids.every((id) => seen.has(id))).map(([s]) => s).sort((a, b) => a.localeCompare(b));
}

export async function deliveryScope(ctx: PlanningContext, now = new Date()): Promise<DeliveryScope> {
  if (ctx.visibleIds === null) return { restricted: false, repositoryIds: null, squads: null, visibleAuthors: null };
  const visibleSquads = [...new Set(ctx.people.map((p) => p.squad).filter((s): s is string => !!s))];
  const everyone = visibleSquads.length === 0 ? [] : await prisma.jiraUser.findMany({ where: { squad: { in: visibleSquads }, deletedAt: null, isActive: true }, select: { id: true, squad: true } });
  const bySquad = new Map<string, number[]>();
  for (const u of everyone) if (u.squad) bySquad.set(u.squad, [...(bySquad.get(u.squad) ?? []), u.id]);
  const squads = fullyVisibleSquads(bySquad, ctx.visibleIds);
  const day = new Date(`${todayYmd(now)}T00:00:00.000Z`);
  const mapped = squads.length === 0 ? [] : await prisma.deliveryRepoMapping.findMany({ where: { squad: { in: squads }, effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] }, select: { repositoryId: true } });
  const accounts = ctx.visibleIds.length === 0 ? [] : await prisma.jiraUser.findMany({ where: { id: { in: ctx.visibleIds }, jiraAccountId: { not: null } }, select: { jiraAccountId: true } });
  const roster = accounts.length === 0 ? [] : await prisma.squadRosterMember.findMany({ where: { jiraAccountId: { in: accounts.map((a) => a.jiraAccountId as string) }, githubLogin: { not: null } }, select: { githubLogin: true } });
  return {
    restricted: true,
    repositoryIds: [...new Set(mapped.map((m) => m.repositoryId))].sort((a, b) => a - b),
    squads,
    visibleAuthors: new Set(roster.map((r) => (r.githubLogin as string).toLowerCase())),
  };
}

/** Prisma `where` fragment limiting a model's repository id column. */
export const repoWhere = (scope: DeliveryScope, field = "repositoryId"): Record<string, unknown> => (scope.repositoryIds === null ? {} : { [field]: { in: scope.repositoryIds } });

/** True when this repository id is visible to the viewer. */
export const canSeeRepo = (scope: DeliveryScope, repositoryId: number): boolean => scope.repositoryIds === null || scope.repositoryIds.includes(repositoryId);

/** The author handle to show, or null when the viewer may not see this person by name. */
export const showAuthor = (scope: DeliveryScope, handle: string | null): string | null => (handle === null ? null : scope.visibleAuthors === null || scope.visibleAuthors.has(handle.toLowerCase()) ? handle : null);

/** The repository's current squad, only when that squad is itself visible to the viewer (otherwise null: the existence of a hidden squad is not revealed). */
export async function currentSquadOf(scope: DeliveryScope, repositoryId: number, now = new Date()): Promise<string | null> {
  const day = new Date(`${todayYmd(now)}T00:00:00.000Z`);
  const m = await prisma.deliveryRepoMapping.findFirst({ where: { repositoryId, effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] }, orderBy: { effectiveFrom: "desc" }, select: { squad: true } });
  if (!m) return null;
  return scope.squads === null || scope.squads.includes(m.squad) ? m.squad : null;
}
