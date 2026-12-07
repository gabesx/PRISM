import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";
import { ASSIGNABLE_CAPABILITIES, type AssignableCapability, type GrantLevel } from "./constants";

// Repository grants and the capabilities that sit beside them. Both are administered by `prism_manage` holders and both are audited. A grant is
// the only thing that lets a person open a repository; granting needs the repository to be onboarded and the person to be an active account.
// Giving yourself a grant is allowed (an administrator has to be able to read what they administer) but is recorded like any other.

export type GrantListItem = {
  id: number;
  userId: number;
  userName: string;
  userEmail: string;
  repositoryId: number;
  repositoryName: string;
  level: string;
  grantedAt: string;
  hasAccessCapability: boolean;
};

function capabilitiesOf(extra: string | null): string[] {
  if (!extra) return [];
  try {
    const p = JSON.parse(extra);
    return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function listGrants(): Promise<GrantListItem[]> {
  const rows = await prisma.prismRepositoryGrant.findMany({
    where: { revokedAt: null },
    orderBy: [{ repository: { fullName: "asc" } }, { user: { name: "asc" } }],
    include: { user: { select: { name: true, email: true, role: true, extraPermissions: true } }, repository: { select: { fullName: true } } },
  });
  return rows.map((g) => ({
    id: g.id,
    userId: g.userId,
    userName: g.user.name,
    userEmail: g.user.email,
    repositoryId: g.repositoryId,
    repositoryName: g.repository.fullName,
    level: g.level,
    grantedAt: g.grantedAt.toISOString(),
    hasAccessCapability: capabilitiesOf(g.user.extraPermissions).includes("prism_access"),
  }));
}

export type AddGrantResult = { ok: true; id: number; changed: "added" | "level_changed" | "unchanged" } | { ok: false; reason: "repository_not_found" | "repository_not_onboarded" | "user_not_found" };

export async function addGrant(input: { userId: number; repositoryId: number; level: GrantLevel; actorId: number }): Promise<AddGrantResult> {
  const attempt = () =>
    prisma.$transaction(async (tx) => {
      const repo = await tx.prismRepository.findUnique({ where: { id: input.repositoryId }, select: { id: true, fullName: true, status: true } });
      if (!repo) return { ok: false, reason: "repository_not_found" } as const;
      if (repo.status !== "onboarded") return { ok: false, reason: "repository_not_onboarded" } as const;
      const user = await tx.user.findFirst({ where: { id: input.userId, isActive: true, deletedAt: null, status: "active" }, select: { id: true } });
      if (!user) return { ok: false, reason: "user_not_found" } as const;
      const current = await tx.prismRepositoryGrant.findFirst({ where: { userId: input.userId, repositoryId: input.repositoryId, revokedAt: null }, select: { id: true, level: true } });
      const details = { repository: repo.fullName, userId: input.userId };
      if (current) {
        if (current.level === input.level) return { ok: true, id: current.id, changed: "unchanged" } as const;
        await tx.prismRepositoryGrant.update({ where: { id: current.id }, data: { level: input.level } });
        await recordSecurityEvent({ actorId: input.actorId, action: "prism.grant_level_changed", resourceType: "prism_grant", resourceId: current.id, before: { level: current.level }, after: { level: input.level }, details }, tx);
        return { ok: true, id: current.id, changed: "level_changed" } as const;
      }
      const created = await tx.prismRepositoryGrant.create({ data: { userId: input.userId, repositoryId: input.repositoryId, level: input.level, grantedByUserId: input.actorId }, select: { id: true } });
      await recordSecurityEvent({ actorId: input.actorId, action: "prism.grant_added", resourceType: "prism_grant", resourceId: created.id, after: { level: input.level }, details }, tx);
      return { ok: true, id: created.id, changed: "added" } as const;
    });
  try {
    return await attempt();
  } catch (e) {
    // Two administrators granting the same person at the same moment: the partial unique index refused the second insert; read the winner.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return attempt();
    throw e;
  }
}

/** Revoke an active grant. Revocation is immediate (every request reads the grant from the database). False when there was none. */
export async function revokeGrant(grantId: number, actorId: number): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const g = await tx.prismRepositoryGrant.findFirst({ where: { id: grantId, revokedAt: null }, select: { id: true, userId: true, level: true, repository: { select: { fullName: true } } } });
    if (!g) return false;
    await tx.prismRepositoryGrant.update({ where: { id: g.id }, data: { revokedAt: new Date(), revokedByUserId: actorId } });
    await recordSecurityEvent({ actorId, action: "prism.grant_revoked", resourceType: "prism_grant", resourceId: g.id, before: { level: g.level }, details: { repository: g.repository.fullName, userId: g.userId } }, tx);
    return true;
  });
}

export type CapabilityUser = { id: number; name: string; email: string; role: string; capabilities: Record<AssignableCapability, boolean> };

export async function listCapabilityUsers(): Promise<CapabilityUser[]> {
  const users = await prisma.user.findMany({ where: { isActive: true, deletedAt: null, status: "active" }, orderBy: { name: "asc" }, select: { id: true, name: true, email: true, role: true, extraPermissions: true } });
  return users.map((u) => {
    const held = capabilitiesOf(u.extraPermissions);
    return { id: u.id, name: u.name, email: u.email, role: u.role, capabilities: { prism_access: held.includes("prism_access"), prism_comment: held.includes("prism_comment") } };
  });
}

/**
 * Switch one assignable capability on or off for a person by editing their extra permissions (the existing mechanism, e.g. delivery_configure).
 * Only `prism_access` and `prism_comment` can be set here; `prism_manage` is the Admin role's and is never handed out from this page. Audited.
 */
export async function setCapability(input: { userId: number; capability: AssignableCapability; enabled: boolean; actorId: number }): Promise<"ok" | "user_not_found"> {
  if (!(ASSIGNABLE_CAPABILITIES as readonly string[]).includes(input.capability)) return "user_not_found";
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findFirst({ where: { id: input.userId, isActive: true, deletedAt: null, status: "active" }, select: { id: true, extraPermissions: true } });
    if (!user) return "user_not_found" as const;
    const held = new Set(capabilitiesOf(user.extraPermissions));
    const had = held.has(input.capability);
    if (input.enabled) held.add(input.capability);
    else held.delete(input.capability);
    if (had !== input.enabled) {
      await tx.user.update({ where: { id: user.id }, data: { extraPermissions: held.size ? JSON.stringify([...held]) : null } });
      await recordSecurityEvent({ actorId: input.actorId, action: "prism.capability_changed", resourceType: "user", resourceId: user.id, before: { [input.capability]: had }, after: { [input.capability]: input.enabled } }, tx);
    }
    return "ok" as const;
  });
}
