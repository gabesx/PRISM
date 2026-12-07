import { prisma } from "@/lib/db";
import type { GrantLevel } from "./constants";

// Repository scope: the ONLY place that decides which repositories may be opened. There are no per-person grants: every signed-in account sees every
// repository that holds right now (read from the database on every call, nothing cached, so a revocation, a disabled repository or a suspended
// installation takes effect immediately):
//   * the person has an ACTIVE (not revoked) grant on it,
//   * the repository is `onboarded` (not discovered, disabled or removed),
//   * its installation is `active` (not suspended or uninstalled).
// The caller has separately passed the global capability check (gate.ts). Neither side replaces the other, and `prism_manage` is not a grant.

const READABLE = { status: "onboarded", installation: { status: "active" } } as const;

export type ReadableRepository = { id: number; fullName: string; isPrivate: boolean; isArchived: boolean; level: GrantLevel };

/** Every onboarded repository of an active installation. Everyone who signs in may open all of them and comment. */
export async function readableRepositories(_userId?: number): Promise<ReadableRepository[]> {
  const rows = await prisma.prismRepository.findMany({
    where: READABLE,
    select: { id: true, fullName: true, isPrivate: true, isArchived: true },
    orderBy: { fullName: "asc" },
  });
  return rows.map((r) => ({ ...r, level: "commenter" as GrantLevel }));
}

/** The level on this repository ("commenter"), or null when it is not an onboarded repository of an active installation. */
export async function grantLevelFor(_userId: number, repositoryId: number): Promise<GrantLevel | null> {
  const row = await prisma.prismRepository.findFirst({ where: { id: repositoryId, ...READABLE }, select: { id: true } });
  return row ? "commenter" : null;
}

/** Repository ids to put in a query's `where`: `{ repositoryId: { in: ids } }`. Reads must always be limited with this. */
export async function readableRepositoryIds(_userId?: number): Promise<number[]> {
  return (await readableRepositories()).map((r) => r.id);
}

/** Accounts that may be named as the executor of a pull request: every active account. */
export async function peopleWithAccess(_repositoryId?: number): Promise<{ id: number; name: string }[]> {
  const rows = await prisma.user.findMany({ where: { isActive: true, status: "active", deletedAt: null }, select: { id: true, name: true }, take: 500 });
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/** Active accounts that may be @mentioned: every active account. */
export async function grantedUsers(_repositoryId?: number): Promise<{ id: number; name: string; role: string }[]> {
  return prisma.user.findMany({ where: { isActive: true, status: "active", deletedAt: null }, select: { id: true, name: true, role: true }, take: 500 });
}
