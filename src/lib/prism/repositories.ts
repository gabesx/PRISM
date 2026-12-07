import { prisma } from "@/lib/db";
import { recordSecurityEvent } from "@/lib/audit/security";
import type { RepositoryStatus } from "./constants";

// Repository onboarding. Discovery (reconciliation) only ever creates `discovered` rows, which grant nothing. An administrator moves a
// repository to `onboarded` on purpose; only onboarded repositories can be granted or read. A `removed` repository (GitHub no longer lists
// it) can never be onboarded by hand: it has to reappear in the installation first, and then it starts again as `discovered`.

export type RepositoryListItem = {
  id: number;
  githubId: string;
  fullName: string;
  isPrivate: boolean;
  isArchived: boolean;
  status: string;
  installationAccount: string;
  grantCount: number;
  lastSeenAt: string;
};

export async function listRepositories(): Promise<RepositoryListItem[]> {
  const rows = await prisma.prismRepository.findMany({
    orderBy: [{ fullName: "asc" }],
    include: { installation: { select: { accountLogin: true } }, _count: { select: { grants: { where: { revokedAt: null } } } } },
  });
  return rows.map((r) => ({
    id: r.id,
    githubId: String(r.githubId),
    fullName: r.fullName,
    isPrivate: r.isPrivate,
    isArchived: r.isArchived,
    status: r.status,
    installationAccount: r.installation.accountLogin,
    grantCount: r._count.grants,
    lastSeenAt: r.lastSeenAt.toISOString(),
  }));
}

const ALLOWED: Record<string, readonly RepositoryStatus[]> = {
  discovered: ["onboarded"],
  onboarded: ["disabled"],
  disabled: ["onboarded"],
  removed: [],
};

export type SetStatusResult = { ok: true; status: RepositoryStatus } | { ok: false; reason: "not_found" | "not_allowed" | "installation_inactive" };

/** onboard (discovered|disabled -> onboarded) or disable (onboarded -> disabled). Audited, in the same transaction as the change. */
export async function setRepositoryStatus(repositoryId: number, to: "onboarded" | "disabled", actorId: number): Promise<SetStatusResult> {
  return prisma.$transaction(async (tx) => {
    const repo = await tx.prismRepository.findUnique({ where: { id: repositoryId }, select: { id: true, fullName: true, status: true, installation: { select: { status: true } } } });
    if (!repo) return { ok: false, reason: "not_found" } as const;
    if (!(ALLOWED[repo.status] ?? []).includes(to)) return { ok: false, reason: "not_allowed" } as const;
    if (to === "onboarded" && repo.installation.status !== "active") return { ok: false, reason: "installation_inactive" } as const;
    await tx.prismRepository.update({
      where: { id: repo.id },
      data: to === "onboarded" ? { status: "onboarded", onboardedByUserId: actorId, onboardedAt: new Date(), inaccessibleSince: null } : { status: "disabled", inaccessibleSince: new Date() },
    });
    await recordSecurityEvent(
      { actorId, action: to === "onboarded" ? "prism.repository_onboarded" : "prism.repository_disabled", resourceType: "prism_repository", resourceId: repo.id, before: { status: repo.status }, after: { status: to }, details: { repository: repo.fullName } },
      tx
    );
    return { ok: true, status: to } as const;
  });
}
