import { prisma } from "@/lib/db";
import type { JiraUserLite } from "./issues";

// PRD §6.3 — division maps come from the Settings → Squad roster
// (name → division, accountId → division). The roster also defines the
// "squad" full-access pool membership (§2.4) and carries tribe/squad,
// since synced jira_users only have accountId + name.
export type RosterContext = {
  /** jira_user id → roster division (only for matched members) */
  divisionOf: Map<number, string>;
  /** jira_user id → roster tribe / squad (only when set on the member) */
  tribeOf: Map<number, string>;
  squadOf: Map<number, string>;
  /** jira_user ids of roster members (the "squad" full-access pool) */
  rosterJiraUserIds: number[];
  /**
   * jira_user id → squad_roster_member id, for the members that matched.
   * Lets a visibility scope expressed in jira_user ids (§2.4) be carried over
   * to the roster-keyed SCM surfaces, which have no jira_user of their own.
   */
  memberIdOf: Map<number, number>;
  /** jira_user id → linked GitHub login, for members that have one saved. */
  githubLoginOf: Map<number, string>;
  memberCount: number;
};

export async function loadRosterContext(jiraUsers: JiraUserLite[]): Promise<RosterContext> {
  const members = await prisma.squadRosterMember.findMany();
  type Profile = {
    id: number;
    division: string;
    tribe: string | null;
    squad: string | null;
    githubLogin: string | null;
  };
  const byAccountId = new Map<string, Profile>();
  const byName = new Map<string, Profile>();
  for (const m of members) {
    const profile: Profile = {
      id: m.id,
      division: m.division,
      tribe: m.tribe,
      squad: m.squad,
      githubLogin: m.githubLogin,
    };
    if (m.jiraAccountId) byAccountId.set(m.jiraAccountId, profile);
    byName.set(m.name.toLowerCase(), profile);
  }

  const divisionOf = new Map<number, string>();
  const tribeOf = new Map<number, string>();
  const squadOf = new Map<number, string>();
  const memberIdOf = new Map<number, number>();
  const githubLoginOf = new Map<number, string>();
  const rosterIds: number[] = [];
  for (const ju of jiraUsers) {
    const profile =
      (ju.jiraAccountId ? byAccountId.get(ju.jiraAccountId) : undefined) ??
      byName.get(ju.name.toLowerCase());
    if (profile !== undefined) {
      divisionOf.set(ju.id, profile.division);
      if (profile.tribe) tribeOf.set(ju.id, profile.tribe);
      if (profile.squad) squadOf.set(ju.id, profile.squad);
      memberIdOf.set(ju.id, profile.id);
      if (profile.githubLogin) githubLoginOf.set(ju.id, profile.githubLogin);
      rosterIds.push(ju.id);
    }
  }
  return {
    divisionOf,
    tribeOf,
    squadOf,
    rosterJiraUserIds: rosterIds,
    memberIdOf,
    githubLoginOf,
    memberCount: members.length,
  };
}

/**
 * Overlay roster tribe/squad onto jira users (roster wins, stored Jira value
 * as fallback) so team rows, filters, and tribe-scoped visibility all see the
 * values configured in Settings → Squad roster.
 */
export function applyRosterProfile(ctx: RosterContext, jiraUsers: JiraUserLite[]): JiraUserLite[] {
  return jiraUsers.map((ju) => ({
    ...ju,
    tribe: ctx.tribeOf.get(ju.id) ?? ju.tribe,
    squad: ctx.squadOf.get(ju.id) ?? ju.squad,
  }));
}
