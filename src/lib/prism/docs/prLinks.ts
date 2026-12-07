import { prisma } from "@/lib/db";

/** Pull request number -> PRISM's id, for the pull requests PRISM has synchronised from this GitHub repository. Never throws: a document must open even if this lookup cannot. */
export async function syncedPullRequests(repoGithubId: string, numbers: number[]): Promise<Record<number, number>> {
  if (numbers.length === 0 || !/^\d{1,18}$/.test(repoGithubId)) return {};
  try {
    const rows = await prisma.prismPullRequest.findMany({
      where: { number: { in: numbers.slice(0, 50) }, repository: { githubId: BigInt(repoGithubId), status: "onboarded" } },
      select: { id: true, number: true },
    });
    return Object.fromEntries(rows.map((r) => [r.number, r.id]));
  } catch {
    return {};
  }
}
