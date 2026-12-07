// Deterministic data for the browser tests. Run against a THROWAWAY, migrated PostgreSQL only: it deletes and recreates the rows it owns.
//   DATABASE_URL=postgresql://postgres:e2e@127.0.0.1:5544/postgres npx tsx e2e/seed.ts
// It refuses any host that is not local, the same rule the database tests follow, so it cannot be pointed at a real database by mistake.
import { PrismaClient } from "@prisma/client";

const url = process.env.DATABASE_URL ?? "";
const host = (() => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
})();
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  console.error(`e2e seed refused: DATABASE_URL host "${host}" is not local.`);
  process.exit(1);
}

export const E2E = { repo: "e2e-org/e2e-repo", prTitle: "Add the widget", prNumber: 1, mergedTitle: "Fix the gadget" };

const prisma = new PrismaClient();
async function main() {
  // PRISM is dark until an administrator switches it on (settings `prism.enabled`); the pages under test need it on.
  await prisma.setting.upsert({ where: { key: "prism.enabled" }, update: { value: "true" }, create: { key: "prism.enabled", value: "true" } });
  // a second person, so the @mention picker has someone to offer the tester (it does not offer yourself)
  await prisma.user.upsert({ where: { email: "zed.reviewer@example.test" }, update: { isActive: true, deletedAt: null }, create: { name: "Zed Reviewer", email: "zed.reviewer@example.test" } });
  await prisma.prismInstallation.deleteMany({ where: { githubId: BigInt(900001) } }); // cascades to the repository and its pull requests
  const inst = await prisma.prismInstallation.create({ data: { githubId: BigInt(900001), accountLogin: "e2e-org", accountType: "Organization", status: "active", repositorySelection: "all", lastOkAt: new Date("2026-01-01T00:00:00Z") } });
  const repo = await prisma.prismRepository.create({ data: { githubId: BigInt(900002), installationId: inst.id, fullName: E2E.repo, isPrivate: true, defaultBranch: "main", status: "onboarded", onboardedAt: new Date("2026-01-01T00:00:00Z") } });
  const at = (d: string) => new Date(`${d}T12:00:00Z`);
  const pr = await prisma.prismPullRequest.create({
    data: {
      repositoryId: repo.id, number: E2E.prNumber, githubId: BigInt(900010), title: E2E.prTitle, state: "open", url: "https://github.invalid/e2e-org/e2e-repo/pull/1",
      body: "## Summary\n\nAdds the widget.\n\n- one\n- two\n\nInline `code` and a [link](https://example.invalid/).",
      authorLogin: "alice", authorKey: "alice", authorGithubId: BigInt(7001), authorType: "User", baseRef: "main", headRef: "feat/widget", headSha: "a".repeat(40),
      additions: 12, deletions: 3, changedFiles: 2, commitCount: 1, commentCount: 1, reviewState: "approved", checkState: "success", checkTotal: 1,
      createdAtSrc: at("2026-01-02"), updatedAtSrc: at("2026-01-03"), syncedAt: at("2026-01-03"), conversationSyncedAt: at("2026-01-03"),
      labels: { create: [{ name: "enhancement", color: "a2eeef" }] },
      reviews: { create: [{ githubId: BigInt(900020), authorLogin: "bob", authorGithubId: BigInt(7002), authorType: "User", state: "APPROVED", body: "Looks good.", commitSha: "a".repeat(40), submittedAt: at("2026-01-03") }] },
      comments: { create: [{ kind: "issue", githubId: BigInt(900030), body: "Thanks for the fix.", authorLogin: "bob", authorGithubId: BigInt(7002), authorType: "User", createdAtSrc: at("2026-01-03"), updatedAtSrc: at("2026-01-03") }] },
    },
  });
  await prisma.prismPullRequest.create({
    data: {
      repositoryId: repo.id, number: 2, githubId: BigInt(900011), title: E2E.mergedTitle, state: "merged", authorLogin: "carol", authorKey: "carol", authorGithubId: BigInt(7003), authorType: "User",
      baseRef: "main", headRef: "fix/gadget", headSha: "b".repeat(40), mergedByLogin: "alice", reviewState: "none",
      createdAtSrc: at("2026-01-01"), updatedAtSrc: at("2026-01-02"), mergedAt: at("2026-01-02"), closedAt: at("2026-01-02"), syncedAt: at("2026-01-02"),
    },
  });
  console.log(`e2e seed ok: repository ${repo.id}, pull request id ${pr.id}`);
}
main().finally(() => prisma.$disconnect());
