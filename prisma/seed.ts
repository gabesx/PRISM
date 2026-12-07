import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

async function main() {
  const password = await bcrypt.hash("password123", 10);

  const users = [
    { name: "Admin", email: "admin@example.id", role: "admin" },
    { name: "Supervisor", email: "supervisor@example.id", role: "supervisor" },
    { name: "Manager", email: "manager@example.id", role: "manager" },
  ];
  for (const u of users) {
    await prisma.user.upsert({
      where: { email: u.email },
      update: {},
      // Seeded credential is public knowledge — force a real one at first login.
      create: { ...u, passwordHash: password, mustChangePassword: true },
    });
  }

  // Once real Jira data has been synced, don't reintroduce the sample dataset.
  const realIssues = await prisma.jiraIssue.count({
    where: { issueKey: { not: { startsWith: "AL-100" } } },
  });
  if (realIssues > 0) {
    console.log("Seed complete (app users only — real Jira data present, skipped mock dataset).");
    console.log("Login accounts (password: password123 — must be changed at first login):");
    for (const u of users) console.log(`  ${u.role.padEnd(10)} ${u.email}`);
    return;
  }

  // Sample Jira user dimension so the settings pages have data to work with
  const jiraUsers = [
    { jiraAccountId: "acc-001", name: "Jane Doe", role: "Backend", level: "Senior", tribe: "Commerce", squad: "Checkout" },
    { jiraAccountId: "acc-002", name: "Budi Santoso", role: "Frontend", level: "Mid", tribe: "Commerce", squad: "Checkout" },
    { jiraAccountId: "acc-003", name: "Siti Rahma", role: "QA", level: "Senior", tribe: "Commerce", squad: "Checkout" },
    { jiraAccountId: "acc-004", name: "Andi Wijaya", role: "Backend", level: "Junior", tribe: "Logistics", squad: "Fulfillment" },
    { jiraAccountId: "acc-005", name: "Dewi Lestari", role: "QA", level: "Mid", tribe: "Logistics", squad: "Fulfillment" },
  ];
  for (const ju of jiraUsers) {
    await prisma.jiraUser.upsert({
      where: { jiraAccountId: ju.jiraAccountId },
      update: {},
      create: ju,
    });
  }

  // Squad roster (PRD §2.4 pool / §6.3 divisions) mirroring the Jira users
  const roster = [
    { name: "Jane Doe", jiraAccountId: "acc-001", division: "Backend", tribe: "Commerce", squad: "Checkout" },
    { name: "Budi Santoso", jiraAccountId: "acc-002", division: "Frontend", tribe: "Commerce", squad: "Checkout" },
    { name: "Siti Rahma", jiraAccountId: "acc-003", division: "QA", tribe: "Commerce", squad: "Checkout" },
    { name: "Andi Wijaya", jiraAccountId: "acc-004", division: "Backend", tribe: "Logistics", squad: "Fulfillment" },
    { name: "Dewi Lestari", jiraAccountId: "acc-005", division: "QA", tribe: "Logistics", squad: "Fulfillment" },
  ];
  for (const m of roster) {
    await prisma.squadRosterMember.upsert({
      where: { name_jiraAccountId: { name: m.name, jiraAccountId: m.jiraAccountId } },
      update: { division: m.division, tribe: m.tribe, squad: m.squad },
      create: m,
    });
  }

  // Sample raw history rows so the backfill has something to process
  const historySeeded = await prisma.jiraTableHistory.count();
  if (historySeeded === 0) {
    await prisma.jiraTableHistory.createMany({
      data: [
        {
          issuekey: "AL-1001",
          summary: "Checkout: support split payment",
          createdDate: new Date("2026-07-01"),
          updatedDate: new Date("2026-07-03"),
          issuetype: "Story",
          status: "In Progress",
          statusCategory: "indeterminate",
          priority: "High",
          project: "Allofresh Core",
          storyPoints: 5,
          storyPointEstimate: 5,
          assignee: JSON.stringify({ accountId: "acc-001", displayName: "Jane Doe" }),
          testerAssignee: JSON.stringify({ accountId: "acc-003", displayName: "Siti Rahma" }),
          reporter: "Manager",
          sprint: "Sprint 14",
          chartTimeInStatus: JSON.stringify([{ status: "In Progress", seconds: 11520 }]),
        },
        {
          issuekey: "AL-1002",
          summary: "Fix rounding on delivery fee",
          createdDate: new Date("2026-07-02"),
          updatedDate: new Date("2026-07-05"),
          resolvedDate: new Date("2026-07-05"),
          issuetype: "Bug",
          status: "Done",
          statusCategory: "done",
          priority: "Medium",
          project: "Allofresh Core",
          storyPoints: 3,
          storyPointEstimate: 2,
          assignee: JSON.stringify({ accountId: "acc-002", displayName: "Budi Santoso" }),
          reporter: "Siti Rahma",
          sprint: "Sprint 13, Sprint 14",
          chartTimeInStatus: JSON.stringify([{ status: "In Progress", seconds: 43200 }]),
        },
        {
          issuekey: "AL-1003",
          summary: "Fulfillment picking flow revamp",
          createdDate: new Date("2026-07-03"),
          issuetype: "Story",
          status: "Backlog",
          statusCategory: "new",
          priority: "Low",
          project: "Allofresh Logistics",
          storyPointEstimate: 8,
          assignee: JSON.stringify({ accountId: "acc-004", displayName: "Andi Wijaya" }),
          testerAssignee: JSON.stringify({ accountId: "acc-005", displayName: "Dewi Lestari" }),
          reporter: "Manager",
        },
      ],
    });
  }

  console.log("Seed complete.");
  console.log("Login accounts (password: password123 — must be changed at first login):");
  for (const u of users) console.log(`  ${u.role.padEnd(10)} ${u.email}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
