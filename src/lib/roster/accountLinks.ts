// Links an app account (Settings > Users) to a Team Roster person (Settings > Team Roster) by email. Read-only: nothing is stored.
// Only an exact, case-insensitive email match counts. Names are never used (two people can share one), and an email that appears on more
// than one account or on more than one roster row links nothing, so the screens never show a wrong person.

export type LinkAccount = { id: number; email: string };
export type LinkMember = { id: number; email: string | null };

const norm = (email: string | null | undefined) => (email ?? "").trim().toLowerCase();

export function linkAccountsToRoster(accounts: LinkAccount[], members: LinkMember[]): { memberByAccount: Map<number, number>; accountByMember: Map<number, number> } {
  const count = (list: { email: string | null }[]) => {
    const m = new Map<string, number>();
    for (const x of list) { const e = norm(x.email); if (e) m.set(e, (m.get(e) ?? 0) + 1); }
    return m;
  };
  const accountCount = count(accounts);
  const memberCount = count(members);
  const memberByEmail = new Map(members.filter((m) => norm(m.email)).map((m) => [norm(m.email), m.id]));
  const memberByAccount = new Map<number, number>();
  const accountByMember = new Map<number, number>();
  for (const a of accounts) {
    const e = norm(a.email);
    if (!e || accountCount.get(e) !== 1 || memberCount.get(e) !== 1) continue;
    const memberId = memberByEmail.get(e)!;
    memberByAccount.set(a.id, memberId);
    accountByMember.set(memberId, a.id);
  }
  return { memberByAccount, accountByMember };
}
