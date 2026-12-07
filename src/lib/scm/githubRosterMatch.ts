export function normalizeEmail(email: string | null | undefined): string | null {
  if (email == null) return null;
  const normalized = email.trim().toLowerCase();
  return normalized === "" ? null : normalized;
}

export function normalizeGithubLogin(login: string): string {
  return login.trim().toLowerCase();
}

export type GithubIdentity = {
  login: string;
  userId: string | null;
  /** Null when GitHub does not expose an email for this identity. */
  email: string | null;
  source: "org" | "commit";
};

export type RosterLite = {
  id: number;
  name: string;
  email: string | null;
  githubLogin: string | null;
  githubUserId: string | null;
};

export type MatchSuggestion = {
  rosterMemberId: number;
  rosterName: string;
  rosterEmail: string;
  githubLogin: string;
  githubUserId: string | null;
  githubEmail: string;
  source: "org" | "commit";
};

export type MatchConflict = {
  kind: "duplicate_roster_email" | "github_already_linked";
  email?: string;
  githubLogin?: string;
  rosterMemberIds: number[];
};

function preferOrgIdentity(existing: GithubIdentity, incoming: GithubIdentity): GithubIdentity {
  const org = existing.source === "org" ? existing : incoming.source === "org" ? incoming : null;
  const commit =
    existing.source === "commit" ? existing : incoming.source === "commit" ? incoming : null;
  if (!org) return existing;
  return {
    login: org.login,
    source: "org",
    userId: org.userId ?? commit?.userId ?? null,
    email: normalizeEmail(org.email) ?? normalizeEmail(commit?.email) ?? null,
  };
}

function dedupeIdentities(identities: GithubIdentity[]): GithubIdentity[] {
  const byLoginAndEmail = new Map<string, GithubIdentity>();
  const noEmailByLogin = new Map<string, GithubIdentity>();

  for (const identity of identities) {
    const email = normalizeEmail(identity.email);
    const login = normalizeGithubLogin(identity.login);

    if (email == null) {
      const existing = noEmailByLogin.get(login);
      if (!existing) {
        noEmailByLogin.set(login, { ...identity, email: null });
      } else {
        noEmailByLogin.set(login, preferOrgIdentity(existing, { ...identity, email: null }));
      }
      continue;
    }

    const key = `${login}\0${email}`;
    const existing = byLoginAndEmail.get(key);
    if (!existing) {
      byLoginAndEmail.set(key, { ...identity, email });
      continue;
    }

    byLoginAndEmail.set(key, preferOrgIdentity(existing, { ...identity, email }));
  }

  // Prefer any emailed identity for a login over a no-email placeholder.
  const loginsWithEmail = new Set(
    [...byLoginAndEmail.values()].map((identity) => normalizeGithubLogin(identity.login))
  );
  for (const [login, identity] of noEmailByLogin) {
    if (loginsWithEmail.has(login)) continue;
    byLoginAndEmail.set(`${login}\0`, identity);
  }

  return [...byLoginAndEmail.values()];
}

export function buildGithubRosterMatchResult(
  roster: RosterLite[],
  identities: GithubIdentity[]
): {
  suggestions: MatchSuggestion[];
  linked: RosterLite[];
  unmatchedGithub: GithubIdentity[];
  unmatchedRoster: RosterLite[];
  conflicts: MatchConflict[];
} {
  const conflicts: MatchConflict[] = [];
  const suggestions: MatchSuggestion[] = [];
  const linked = roster.filter((member) => member.githubLogin != null);

  const emailToMembers = new Map<string, RosterLite[]>();
  for (const member of roster) {
    const email = normalizeEmail(member.email);
    if (email == null) continue;
    const members = emailToMembers.get(email) ?? [];
    members.push(member);
    emailToMembers.set(email, members);
  }

  const duplicateEmails = new Set<string>();
  for (const [email, members] of emailToMembers) {
    if (members.length <= 1) continue;
    duplicateEmails.add(email);
    conflicts.push({
      kind: "duplicate_roster_email",
      email,
      rosterMemberIds: members.map((member) => member.id),
    });
  }

  const loginToMember = new Map<string, RosterLite>();
  for (const member of roster) {
    if (member.githubLogin != null) {
      loginToMember.set(normalizeGithubLogin(member.githubLogin), member);
    }
  }

  const dedupedIdentities = dedupeIdentities(identities);
  const suggestedMemberIds = new Set<number>();
  const matchedIdentityLogins = new Set<string>();

  for (const identity of dedupedIdentities) {
    const githubEmail = normalizeEmail(identity.email);
    if (githubEmail == null) continue;

    if (duplicateEmails.has(githubEmail)) continue;

    const members = emailToMembers.get(githubEmail) ?? [];
    if (members.length !== 1) continue;

    const member = members[0];
    const normalizedLogin = normalizeGithubLogin(identity.login);
    const existingLinked = loginToMember.get(normalizedLogin);

    if (existingLinked && existingLinked.id !== member.id) {
      conflicts.push({
        kind: "github_already_linked",
        githubLogin: identity.login,
        rosterMemberIds: [existingLinked.id],
      });
      continue;
    }

    if (member.githubLogin != null) continue;

    suggestions.push({
      rosterMemberId: member.id,
      rosterName: member.name,
      rosterEmail: githubEmail,
      githubLogin: identity.login,
      githubUserId: identity.userId,
      githubEmail,
      source: identity.source,
    });
    suggestedMemberIds.add(member.id);
    matchedIdentityLogins.add(normalizedLogin);
  }

  // One entry per login: a login can appear under two emails (org verified vs
  // commit author), which would otherwise render as duplicate React keys. The
  // org identity (with a userId) sorts first in `dedupedIdentities`, so keeping
  // the first occurrence keeps the richer one.
  const seenUnmatchedLogins = new Set<string>();
  const unmatchedGithub = dedupedIdentities.filter((identity) => {
    const normalizedLogin = normalizeGithubLogin(identity.login);
    if (matchedIdentityLogins.has(normalizedLogin)) return false;
    if (loginToMember.has(normalizedLogin)) return false;
    if (seenUnmatchedLogins.has(normalizedLogin)) return false;
    seenUnmatchedLogins.add(normalizedLogin);
    return true;
  });

  const unmatchedRoster = roster.filter(
    (member) => member.githubLogin == null && !suggestedMemberIds.has(member.id)
  );

  return { suggestions, linked, unmatchedGithub, unmatchedRoster, conflicts };
}
