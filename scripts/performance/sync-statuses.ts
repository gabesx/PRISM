// PRD §10.2 CLI `performance:sync-jira-statuses`.
// Populate jira_status.jira_reference_id from Jira (drives §6.5/§6.11).
// Run: npm run perf:sync-statuses
import { prisma } from "@/lib/db";
import { getJiraCreds, testJiraConnection } from "@/lib/performance/jira";
import { syncJiraStatuses } from "@/lib/performance/sync";

async function main() {
  const creds = await getJiraCreds();
  if (!creds) {
    throw new Error(
      "Jira is not configured — set the site URL, account email, and API token (and enable the integration) first."
    );
  }
  await testJiraConnection(creds); // fail fast on bad credentials
  const count = await syncJiraStatuses(creds);
  console.log(`Synced ${count} Jira status(es).`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
