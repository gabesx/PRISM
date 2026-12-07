import { PrismaClient } from "@prisma/client";

// Removes the sample/mock data seeded during early development
// (mock Jira accounts `acc-00x` and issues `AL-100x`). Safe to run repeatedly;
// leaves real synced Jira data untouched.
const prisma = new PrismaClient();

async function main() {
  const history = await prisma.jiraTableHistory.deleteMany({
    where: { issuekey: { startsWith: "AL-100" } },
  });
  const issues = await prisma.jiraIssue.deleteMany({
    where: { issueKey: { startsWith: "AL-100" } },
  });
  const roster = await prisma.squadRosterMember.deleteMany({
    where: { jiraAccountId: { startsWith: "acc-00" } },
  });
  // remove mock jira_users last (issues referencing them are gone; FKs are set-null anyway)
  const users = await prisma.jiraUser.deleteMany({
    where: { jiraAccountId: { startsWith: "acc-00" } },
  });

  console.log("Mock data removed:");
  console.log(`  jira_table_history rows: ${history.count}`);
  console.log(`  jira_issues:             ${issues.count}`);
  console.log(`  squad_roster_members:    ${roster.count}`);
  console.log(`  jira_users:              ${users.count}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
