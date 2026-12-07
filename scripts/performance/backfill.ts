// PRD §10.2 CLI `performance:backfill-from-jira-history [--reset]`.
// Rebuild the star schema from raw history; `--reset` also purges orphans
// (identity-preserving — see runBackfillFromHistory). Run: npm run perf:backfill [-- --reset]
import { prisma } from "@/lib/db";
import { runBackfillFromHistory } from "@/lib/backfill";

async function main() {
  const reset = process.argv.includes("--reset");
  // Recovery for issues the web button skipped as too large: this process has its own memory, so a bigger limit can be given here (default 6 MiB).
  const mbIdx = process.argv.indexOf("--max-issue-mb");
  const maxIssueMb = mbIdx >= 0 ? Number(process.argv[mbIdx + 1]) : undefined;
  if (mbIdx >= 0 && !(maxIssueMb && maxIssueMb > 0)) throw new Error("--max-issue-mb needs a positive number");
  console.log(`Performance backfill${reset ? " (--reset)" : ""} starting…`);
  const r = await runBackfillFromHistory(null, { reset, ...(maxIssueMb ? { maxIssueBytes: maxIssueMb * 1024 * 1024 } : {}) });
  console.log(
    `Done — processed ${r.issuesProcessed}, wrote ${r.issuesWritten}, users ${r.usersUpserted}` +
      (reset ? `, archived ${r.issuesArchived ?? 0} issue(s) + ${r.dimensionsArchived ?? 0} dimension(s)` : "") +
      "."
  );
  if (r.issuesOversized) console.log(`${r.issuesOversized} issue(s) skipped as too large (rerun with --max-issue-mb to include them): ${(r.oversized ?? []).map((o) => `${o.issueKey} (${Math.round(o.bytes / 1048576)} MiB)`).join(", ")}`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
