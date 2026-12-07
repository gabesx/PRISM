// PRD §10.2 CLI `performance:audit-data-integrity`.
// Read-only report of raw-history gaps. Run: npm run perf:audit
import { prisma } from "@/lib/db";
import { auditDataIntegrity } from "@/lib/performance/audit";

async function main() {
  const r = await auditDataIntegrity();
  const pct = (n: number) => (r.totalIssues > 0 ? ` (${Math.round((n / r.totalIssues) * 100)}%)` : "");
  console.log(`Data-integrity audit — ${r.totalIssues} issue(s) checked @ ${r.generatedAt}`);
  console.log(`  missing status category:   ${r.missingStatusCategory.count}${pct(r.missingStatusCategory.count)}`);
  console.log(`  missing time-in-status:    ${r.missingChartTimeInStatus.count}${pct(r.missingChartTimeInStatus.count)}`);
  console.log(`  unresolved people:         ${r.unresolvedPersons.issueCount} issue(s)`);
  const byField = Object.entries(r.unresolvedPersons.byField).filter(([, n]) => n > 0);
  if (byField.length) console.log(`    by field: ${byField.map(([f, n]) => `${f}: ${n}`).join(", ")}`);
  // Full detail (incl. sample keys) for scripting/piping.
  console.log(JSON.stringify(r, null, 2));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
