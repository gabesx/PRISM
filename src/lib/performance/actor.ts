import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { canViewEngineeringSections } from "@/lib/nav";
import { getPerfConfig, type PerfConfig } from "./config";
import { loadJiraUsers, type JiraUserLite } from "./issues";
import { applyRosterProfile, loadRosterContext, type RosterContext } from "./roster";
import { isSelfJiraUser, repairStaleIdsScope, resolveVisibleIds, targetIsVisibleToActor } from "./visibility";

/**
 * The actor's resolved read context: config, the user dimension with roster
 * profile overlaid, and the §2.4 visibility scope.
 *
 * This exact five-step bootstrap was copy-pasted into every Jira-backed route.
 * The SCM Dashboard and Events routes were written without it and so returned
 * org-wide activity to scoped actors — the duplication was the bug. Every new
 * read path should start here rather than re-deriving the sequence.
 */
export type ActorContext = {
  cfg: PerfConfig;
  /** Roster tribe/squad overlaid (§6.3), so filters and scopes agree. */
  jiraUsers: JiraUserLite[];
  roster: RosterContext;
  /** Visible jira_user ids, or null for unrestricted. */
  visibleIds: number[] | null;
};

export async function loadActorContext(actor: User): Promise<ActorContext> {
  // config + user dimension are independent — fetch in parallel
  const [cfg, rawJiraUsers] = await Promise.all([getPerfConfig(), loadJiraUsers()]);
  const roster = await loadRosterContext(rawJiraUsers);
  const jiraUsers = applyRosterProfile(roster, rawJiraUsers);
  await repairStaleIdsScope(actor); // §2.4 step 1 — re-canonicalize explicit ids
  const visibleIds = resolveVisibleIds(actor, cfg, jiraUsers, roster);
  return { cfg, jiraUsers, roster, visibleIds };
}

export type PersonPageShell = {
  cfg: PerfConfig;
  target: JiraUserLite;
  division: string | null;
  tribe: string | null;
  squad: string | null;
  githubLogin: string | null;
  email: string | null;
  rosterMemberId: number | null;
};

/**
 * Minimum bootstrap for the People page shell. The client BFF still runs
 * `loadActorContext`; this path must not load the full Jira user dimension
 * (or the full issue set) just to render the header and 404 correctly.
 */
export async function loadPersonPageShell(actor: User, jiraUserId: number): Promise<PersonPageShell | null> {
  const target = await prisma.jiraUser.findFirst({
    where: { id: jiraUserId, deletedAt: null, isActive: true },
    select: {
      id: true,
      jiraAccountId: true,
      name: true,
      role: true,
      level: true,
      tribe: true,
      squad: true,
    },
  });
  if (!target) return null;

  const self = await isSelfJiraUser(actor, target.id);
  if (!self && !canViewEngineeringSections(actor.role)) return null;

  const [cfg, rosterMemberCount] = await Promise.all([getPerfConfig(), prisma.squadRosterMember.count()]);
  await repairStaleIdsScope(actor);

  const rosterSelect = {
    id: true,
    name: true,
    division: true,
    tribe: true,
    squad: true,
    githubLogin: true,
    email: true,
    jiraAccountId: true,
  } as const;
  const member =
    (target.jiraAccountId &&
      (await prisma.squadRosterMember.findFirst({
        where: { jiraAccountId: target.jiraAccountId },
        select: rosterSelect,
      }))) ||
    (await prisma.squadRosterMember.findFirst({
      where: { name: { equals: target.name, mode: "insensitive" } },
      select: rosterSelect,
    })) ||
    null;

  const overlayed: JiraUserLite = {
    ...target,
    tribe: member?.tribe ?? target.tribe,
    squad: member?.squad ?? target.squad,
  };
  if (
    !self &&
    !targetIsVisibleToActor(actor, cfg, overlayed, {
      division: member?.division ?? null,
      onRoster: member != null,
      rosterMemberCount,
    })
  ) {
    return null;
  }

  return {
    cfg,
    target: overlayed,
    division: member?.division ?? target.role ?? null,
    tribe: overlayed.tribe,
    squad: overlayed.squad,
    githubLogin: member?.githubLogin ?? null,
    email: member?.email ?? null,
    rosterMemberId: member?.id ?? null,
  };
}
