import { prisma } from "@/lib/db";
import { linkAccountsToRoster } from "@/lib/roster/accountLinks";
export { IDENTITY_MESSAGES } from "./pulls/messages";

// Who a signed-in person is on GitHub, for the "Authored by me / Assigned to me / Review Request" views. The ONLY source is the Team Roster mapping an
// administrator maintains (githubLogin and the numeric githubUserId), reached through the existing exact-email link between an account and a roster
// person (lib/roster/accountLinks: an email that is shared by two accounts or two roster rows links nothing). A display name is never used and no
// GitHub username is ever guessed; without a verified mapping the views say so instead of returning a misleading empty list.

export type GithubIdentity =
  | { status: "linked"; login: string; loginKey: string; githubUserId: bigint | null }
  | { status: "unlinked"; reason: "no_roster_match" | "roster_without_github" };

export async function resolveGithubIdentity(user: { id: number; email: string }): Promise<GithubIdentity> {
  const email = user.email.trim().toLowerCase();
  if (!email) return { status: "unlinked", reason: "no_roster_match" };
  // Only rows that share this email can matter: the link needs it to be unique on both sides.
  const [accounts, members] = await Promise.all([
    prisma.user.findMany({ where: { email: { equals: email, mode: "insensitive" }, deletedAt: null }, select: { id: true, email: true } }),
    prisma.squadRosterMember.findMany({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true, email: true, githubLogin: true, githubUserId: true } }),
  ]);
  const { memberByAccount } = linkAccountsToRoster(accounts, members);
  const memberId = memberByAccount.get(user.id);
  const member = members.find((m) => m.id === memberId);
  if (!member) return { status: "unlinked", reason: "no_roster_match" };
  const login = member.githubLogin?.trim();
  if (!login) return { status: "unlinked", reason: "roster_without_github" };
  const id = member.githubUserId && /^[1-9][0-9]{0,18}$/.test(member.githubUserId.trim()) ? BigInt(member.githubUserId.trim()) : null;
  return { status: "linked", login, loginKey: login.toLowerCase(), githubUserId: id };
}
