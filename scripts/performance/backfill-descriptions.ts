// Fill jira_issues.description for issues synced before the column existed. Description-only, resumable, idempotent.
//
//   npm run perf:backfill-descriptions -- --dry-run --limit 200      # read Jira, write nothing
//   npm run perf:backfill-descriptions                               # bug/defect issues whose description is NULL
//   npm run perf:backfill-descriptions -- --all-types --batch 100 --delay-ms 500
//   npm run perf:backfill-descriptions -- --refresh --after-id 12345 # re-fetch existing descriptions, resuming after an id
//
// Safe to interrupt (Ctrl-C) and re-run: each batch is committed on its own and a re-run only targets what is still NULL.
// Exit code 1 when any batch failed (the summary lists them); re-running retries exactly those.
import { prisma } from "@/lib/db";
import { getPerfConfig } from "@/lib/performance/config";
import { runDescriptionBackfill } from "@/lib/performance/descriptionBackfill";
import { getJiraCreds, testJiraConnection } from "@/lib/performance/jira";

function numArg(name: string): number | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return undefined;
  const v = Number(process.argv[i + 1]);
  if (!Number.isFinite(v) || v < 0) throw new Error(`--${name} needs a non-negative number`);
  return v;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  const creds = await getJiraCreds();
  if (!creds) throw new Error("Jira is not configured (site URL, email, API token) — nothing to backfill from.");
  await testJiraConnection(creds);
  const cfg = await getPerfConfig();

  const dryRun = flag("dry-run");
  console.log(`Description backfill starting${dryRun ? " (dry run: nothing is written)" : ""}…`);
  const summary = await runDescriptionBackfill(creds, {
    batchSize: numArg("batch"),
    delayMs: numArg("delay-ms"),
    limit: numArg("limit"),
    afterId: numArg("after-id"),
    dryRun,
    refresh: flag("refresh"),
    allTypes: flag("all-types"),
    trackerTypes: [...cfg.bugIssueTypeNames, ...cfg.defectIssueTypeNames],
    onProgress: (p) =>
      console.log(
        `  ${p.scanned}/${p.remainingAtStart} scanned · ${dryRun ? "would write" : "updated"} ${p.updated} · unchanged ${p.unchanged} · not in Jira ${p.notFound} · failed batches ${p.failedBatches} · resume with --after-id ${p.lastId}`
      ),
  });

  console.log(
    `Done${summary.completed ? "" : " (stopped early — re-run to continue)"} — scanned ${summary.scanned}, ${dryRun ? "would write" : "updated"} ${summary.updated}, unchanged ${summary.unchanged}, not returned by Jira ${summary.notFound}, failed batches ${summary.failedBatches}.`
  );
  if (summary.notFoundKeys.length) console.log(`Not returned by Jira (left as "not synced"): ${summary.notFoundKeys.join(", ")}${summary.notFound > summary.notFoundKeys.length ? ", …" : ""}`);
  for (const f of summary.failures) console.error(`Failed batch ${f.firstKey}…${f.lastKey} (${f.count} issues): ${f.error}`);
  if (summary.failedBatches > 0) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
