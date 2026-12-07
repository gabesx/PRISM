import { prisma } from "@/lib/db";
export { IDENTITY_MESSAGES } from "./pulls/messages";

// Who a signed-in person is on GitHub, for the "Authored by me / Assigned to me / Review Request" views. The ONLY source is the GitHub account the
// person linked themselves (Settings > My GitHub account), which carries the numeric GitHub user id and login. A display name or email is never
// used and no GitHub username is ever guessed; without a linked account the views say so instead of returning a misleading empty list.

export type GithubIdentity =
  | { status: "linked"; login: string; loginKey: string; githubUserId: bigint | null }
  | { status: "unlinked"; reason: "not_linked" };

export async function resolveGithubIdentity(user: { id: number; email: string }): Promise<GithubIdentity> {
  const link = await prisma.prismGithubConnection.findUnique({ where: { userId: user.id }, select: { githubLogin: true, githubUserId: true } });
  const login = link?.githubLogin.trim();
  if (!link || !login) return { status: "unlinked", reason: "not_linked" };
  return { status: "linked", login, loginKey: login.toLowerCase(), githubUserId: link.githubUserId };
}
