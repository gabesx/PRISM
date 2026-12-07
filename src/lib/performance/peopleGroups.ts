import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasPermission } from "@/lib/permissions";
import { loadActorContext } from "./actor";
import { mergesInScope, type PersonMerge } from "./personMerges";
import { loadMergeDetails, loadMerges, type MergeDetail } from "./workloadAnalysisStore";

/** Who may group people: administrators (everyone) and managers (their own visibility), like recording leave. */
export function canManagePeopleGroups(user: Pick<User, "role" | "extraPermissions">): boolean {
  if (hasPermission(user, "manage_users")) return true;
  return user.role === "manager" && hasPermission(user, "access_performance");
}

/**
 * The people the viewer may group: exactly their performance visibility (Settings -> User Management), the same for an
 * administrator and a manager. `null` is everyone, which is what an account with no stored scope gets only when it is an
 * administrator (or the full-access pool is "all"); an account assigned a scope, administrators included, can group nobody outside it.
 */
export async function groupScopeFor(user: User): Promise<number[] | null> {
  return (await loadActorContext(user)).visibleIds;
}

export type PeopleGroupsView = {
  scope: number[] | null;
  merges: PersonMerge[];
  details: MergeDetail[];
  people: { id: number; name: string; email: string | null; isActive: boolean }[];
};

/** What the People Groups page shows: only the people, groups and accounts inside the viewer's scope. */
export async function loadPeopleGroupsView(user: User): Promise<PeopleGroupsView> {
  const scope = await groupScopeFor(user);
  const [merges, details, people] = await Promise.all([
    loadMerges(),
    loadMergeDetails(scope),
    prisma.jiraUser.findMany({
      where: { deletedAt: null, ...(scope === null ? {} : { id: { in: scope } }) },
      select: { id: true, name: true, email: true, isActive: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return { scope, merges: mergesInScope(merges, scope), details, people };
}
