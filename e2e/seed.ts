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

export const E2E = { repo: "e2e-org/e2e-repo", prTitle: "Add the widget", prNumber: 1, mergedTitle: "Fix the gadget", pinnedView: "Enhancements", othersView: "Zed only" };

const prisma = new PrismaClient();
async function main() {
  // PRISM is dark until an administrator switches it on (settings `prism.enabled`); the pages under test need it on.
  await prisma.setting.upsert({ where: { key: "prism.enabled" }, update: { value: "true" }, create: { key: "prism.enabled", value: "true" } });
  await prisma.setting.upsert({ where: { key: "prism.sync_enabled" }, update: { value: "true" }, create: { key: "prism.sync_enabled", value: "true" } }); // nothing runs: playwright.config.ts turns the scheduler off
  // a second person, so the @mention picker has someone to offer the tester (it does not offer yourself)
  const zed = await prisma.user.upsert({ where: { email: "zed.reviewer@example.test" }, update: { isActive: true, deletedAt: null }, create: { name: "Zed Reviewer", email: "zed.reviewer@example.test" } });
  const tester = await prisma.user.upsert({ where: { email: "e2e@example.test" }, update: { isActive: true, deletedAt: null }, create: { name: "E2E Tester", email: "e2e@example.test" } }); // who the browser is (playwright.config.ts)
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
  const merged = await prisma.prismPullRequest.create({
    data: {
      repositoryId: repo.id, number: 2, githubId: BigInt(900011), title: E2E.mergedTitle, state: "merged", authorLogin: "carol", authorKey: "carol", authorGithubId: BigInt(7003), authorType: "User",
      baseRef: "main", headRef: "fix/gadget", headSha: "b".repeat(40), mergedByLogin: "alice", reviewState: "none",
      createdAtSrc: at("2026-01-01"), updatedAtSrc: at("2026-01-02"), mergedAt: at("2026-01-02"), closedAt: at("2026-01-02"), syncedAt: at("2026-01-02"),
    },
  });
  // Insights counts from today, so this one was merged a week ago, whenever the seed is run.
  const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000);
  await prisma.prismPullRequest.create({
    data: {
      repositoryId: repo.id, number: 3, githubId: BigInt(900012), title: "Ship the lever", state: "merged", authorLogin: "carol", authorKey: "carol", authorGithubId: BigInt(7003), authorType: "User",
      baseRef: "main", headRef: "feat/lever", headSha: "c".repeat(40), mergedByLogin: "alice", reviewState: "none",
      createdAtSrc: daysAgo(9), updatedAtSrc: daysAgo(7), mergedAt: daysAgo(7), closedAt: daysAgo(7), syncedAt: daysAgo(7),
    },
  });
  // The tester opened this one before it last changed, so its row says so. No test opens it.
  await prisma.prismPrSeen.create({ data: { userId: tester.id, pullRequestId: merged.id, seenUpdatedAtSrc: at("2026-01-01") } });
  // Enough notifications, of every kind, to make the panel taller than a short window and the notifications page two pages long. They go with the pull request when the seed is run again.
  const note = await prisma.prismPrNote.create({ data: { pullRequestId: pr.id, authorId: zed.id, body: "@E2E Tester could you look at this?", createdAt: at("2026-01-03") } });
  await prisma.prismNotification.createMany({
    data: Array.from({ length: 30 }, (_, i) => {
      const kind = (["mention", "executor", "review_requested", "checks_failed"] as const)[i % 4];
      return { userId: tester.id, kind, pullRequestId: pr.id, noteId: kind === "mention" ? note.id : null, actorId: kind === "mention" || kind === "executor" ? zed.id : null, createdAt: new Date(at("2026-01-04").getTime() + i * 86_400_000) };
    }),
  });
  // What belongs to the other person, which the tester must never see.
  await prisma.prismNotification.create({ data: { userId: zed.id, kind: "executor", pullRequestId: merged.id, actorId: tester.id, createdAt: at("2026-02-20") } });
  await prisma.prismSavedView.deleteMany({ where: { userId: { in: [tester.id, zed.id] } } });
  await prisma.prismSavedView.createMany({
    data: [
      { userId: zed.id, name: E2E.othersView, view: "all", query: "label:private", pinned: true },
      { userId: tester.id, name: E2E.pinnedView, view: "all", query: "label:enhancement", pinned: true },
    ],
  });
  // What Settings shows about synchronisation: a finished run, a failed one, and a refresh that was given up on.
  await prisma.prismSyncRun.createMany({
    data: [
      { repositoryId: repo.id, kind: "backfill", status: "ok", startedAt: at("2026-01-02"), finishedAt: at("2026-01-02"), prCount: 2, requestCount: 3 },
      { repositoryId: repo.id, kind: "incremental", status: "failed", startedAt: at("2026-01-03"), finishedAt: at("2026-01-03"), requestCount: 1, errorCode: "timeout" },
    ],
  });
  await prisma.prismSyncQueueItem.create({ data: { repositoryId: repo.id, prNumber: 77, reason: "webhook", attempts: 100, lastError: "timeout" } });
  // The activity log. The last row is a person's own business and must never be listed.
  await prisma.auditLog.deleteMany({ where: { action: { startsWith: "prism." }, userId: { in: [tester.id, zed.id] } } });
  await prisma.auditLog.createMany({
    data: [
      { userId: zed.id, category: "security", action: "prism.config_changed", beforeState: '{"prism.github.account_login":"old-org"}', afterState: '{"prism.github.account_login":"e2e-org"}' },
      { userId: zed.id, category: "security", action: "prism.note_resolved", resourceType: "prism_pull_request", resourceId: String(pr.id), details: JSON.stringify({ repository: E2E.repo, number: E2E.prNumber }) },
      { userId: zed.id, action: "prism.github_docs_connected", details: '{"githubLogin":"zed-private"}' },
    ],
  });
  console.log(`e2e seed ok: repository ${repo.id}, pull request id ${pr.id}`);
}
main().finally(() => prisma.$disconnect());
