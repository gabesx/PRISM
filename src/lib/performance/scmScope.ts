/**
 * PRD §2.4 visibility, carried onto the SCM surfaces.
 *
 * Jira-backed reads scope on jira_user ids. The SCM surfaces (Dashboard,
 * Events) are keyed by GitHub login via the squad roster instead, so they had
 * no way to honor a scope and ended up showing org-wide activity to every
 * actor who could reach the page. This translates a resolved jira-user scope
 * into the roster members — and therefore the GitHub logins — an actor may see.
 *
 * Deliberately fail-closed: a roster member that never matched a jira user has
 * no id in `memberIdOf`, so a restricted actor does not see them. Unmatched
 * authors (no roster row at all) drop out for the same reason — we cannot show
 * they are in scope, so we do not show them.
 */

export type ScmScope<T> = {
  /** Roster members the actor may see. Unchanged when unrestricted. */
  members: T[];
  /** Lowercased GitHub logins in scope, or null when unrestricted. */
  logins: Set<string> | null;
};

export function normalizeGithubLogin(value: string | null | undefined): string | null {
  const login = (value ?? "").trim().toLowerCase();
  return login || null;
}

/**
 * @param members    roster members as loaded by the route (id + githubLogin)
 * @param visibleIds resolveVisibleIds() output — null means unrestricted
 * @param memberIdOf RosterContext.memberIdOf (jira_user id → roster member id)
 */
export function scmScopeFor<T extends { id: number; githubLogin: string | null }>(
  members: T[],
  visibleIds: number[] | null,
  memberIdOf: Map<number, number>
): ScmScope<T> {
  if (visibleIds === null) return { members, logins: null };

  const visibleMemberIds = new Set<number>();
  for (const jiraUserId of visibleIds) {
    const memberId = memberIdOf.get(jiraUserId);
    if (memberId !== undefined) visibleMemberIds.add(memberId);
  }

  const scoped = members.filter((m) => visibleMemberIds.has(m.id));
  const logins = new Set<string>();
  for (const m of scoped) {
    const login = normalizeGithubLogin(m.githubLogin);
    if (login) logins.add(login);
  }
  return { members: scoped, logins };
}

/** Whether an SCM row's author falls inside the actor's scope. */
export function authorInScope(
  authorHandle: string | null | undefined,
  logins: Set<string> | null
): boolean {
  if (logins === null) return true;
  const login = normalizeGithubLogin(authorHandle);
  return login !== null && logins.has(login);
}
