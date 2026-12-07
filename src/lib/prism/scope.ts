import { prisma } from "@/lib/db";
import type { GrantLevel } from "./constants";

// Repository scope: the ONLY place that decides which repositories a person may open. Default deny: a repository is readable by a person when ALL
// of these hold right now (read from the database on every call, nothing cached, so a revocation, a disabled repository or a suspended
// installation takes effect immediately):
//   * the person has an ACTIVE (not revoked) grant on it,
//   * the repository is `onboarded` (not discovered, disabled or removed),
//   * its installation is `active` (not suspended or uninstalled).
// The caller has separately passed the global capability check (gate.ts). Neither side replaces the other, and `prism_manage` is not a grant.

const READABLE = { revokedAt: null, repository: { status: "onboarded", installation: { status: "active" } } } as const;

export type ReadableRepository = { id: number; fullName: string; isPrivate: boolean; isArchived: boolean; level: GrantLevel };

/** Every repository this person may open, with their level. Empty when they hold no grant. */
export async function readableRepositories(userId: number): Promise<ReadableRepository[]> {
  const rows = await prisma.prismRepositoryGrant.findMany({
    where: { userId, ...READABLE },
    select: { level: true, repository: { select: { id: true, fullName: true, isPrivate: true, isArchived: true } } },
    orderBy: { repository: { fullName: "asc" } },
  });
  return rows.map((r) => ({ ...r.repository, level: r.level as GrantLevel }));
}

/** The person's level on this one repository, or null when they may not open it. */
export async function grantLevelFor(userId: number, repositoryId: number): Promise<GrantLevel | null> {
  const row = await prisma.prismRepositoryGrant.findFirst({ where: { userId, repositoryId, ...READABLE }, select: { level: true } });
  return row ? (row.level as GrantLevel) : null;
}

/** Repository ids to put in a query's `where`: `{ repositoryId: { in: ids } }`. Phase B reads must always be limited with this. */
export async function readableRepositoryIds(userId: number): Promise<number[]> {
  return (await readableRepositories(userId)).map((r) => r.id);
}

/**
 * People who may be named as the executor of a pull request of this repository: accounts that are active and hold an ACTIVE grant on it (the same
 * conditions as above), because naming someone who cannot open the pull request would be pointless and a longer list would reveal people who have no access.
 */
export async function peopleWithAccess(repositoryId: number): Promise<{ id: number; name: string }[]> {
  const rows = await prisma.prismRepositoryGrant.findMany({
    where: { repositoryId, ...READABLE, user: { isActive: true, status: "active", deletedAt: null } },
    select: { user: { select: { id: true, name: true } } },
    take: 500,
  });
  const seen = new Map(rows.map((r) => [r.user.id, r.user.name]));
  return [...seen.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/**
 * Active accounts holding an ACTIVE grant on this repository (the same conditions as above), with what is needed to tell whether each may open PRISM at all.
 * Used to decide who can be @mentioned: someone who cannot open the pull request, or PRISM, is never offered and never notified.
 */
export async function grantedUsers(repositoryId: number): Promise<{ id: number; name: string; role: string; extraPermissions: string | null }[]> {
  const rows = await prisma.prismRepositoryGrant.findMany({
    where: { repositoryId, ...READABLE, user: { isActive: true, status: "active", deletedAt: null } },
    select: { user: { select: { id: true, name: true, role: true, extraPermissions: true } } },
    take: 500,
  });
  return [...new Map(rows.map((r) => [r.user.id, r.user])).values()];
}
