/**
 * One-off: copy the Workload Analysis data from its first home (JSON rows in the
 * settings table) into the dedicated tables.
 *
 * Safe to run repeatedly: profiles are upserted, and rows / project hours are
 * only copied for a person (and year) that has none in the tables yet, so it
 * never overwrites anything edited since. Nothing is deleted — the old settings
 * rows stay until you remove them yourself. Defaults to a dry run:
 *
 *   npx tsx scripts/performance/backfill-workload-analysis.ts            # report only
 *   npx tsx scripts/performance/backfill-workload-analysis.ts --apply    # write
 */
import { PrismaClient } from "@prisma/client";
import { todayStr } from "../../src/lib/performance/dates";
import { profileToRow } from "../../src/lib/performance/workloadAnalysis";
import { readLegacySettings } from "../../src/lib/performance/workloadAnalysisLegacy";

const prisma = new PrismaClient();
const apply = process.argv.includes("--apply");
// The first version kept typed rows once per person, with no year; they land in the current one.
const currentYear = Number(todayStr().slice(0, 4));

async function main() {
  const rows = await prisma.setting.findMany({ where: { key: { startsWith: "workload_analysis." } } });
  const legacy = readLegacySettings(rows);
  const liveIds = new Set((await prisma.jiraUser.findMany({ select: { id: true } })).map((u) => u.id));

  console.log(
    `${apply ? "APPLY" : "DRY RUN"}: found ${legacy.profiles.size} profiles, ${legacy.sections.size} section sets, ${legacy.projects.length} project years`
  );
  for (const key of legacy.unreadable) console.warn(`  unreadable, skipped: ${key}`);

  let profiles = 0;
  let rowSets = 0;
  let projectYears = 0;
  let orphaned = 0;

  for (const [jiraUserId, p] of legacy.profiles) {
    if (!liveIds.has(jiraUserId)) {
      orphaned++;
      continue;
    }
    const existing = await prisma.workloadAnalysisProfile.findUnique({ where: { jiraUserId }, select: { id: true } });
    if (existing) continue; // edited in the new tables already
    profiles++;
    if (apply) await prisma.workloadAnalysisProfile.create({ data: { jiraUserId, ...profileToRow(p) } });
  }

  for (const [jiraUserId, sections] of legacy.sections) {
    if (!liveIds.has(jiraUserId)) {
      orphaned++;
      continue;
    }
    if ((await prisma.workloadAnalysisRow.count({ where: { jiraUserId, year: currentYear } })) > 0) continue;
    const data = Object.entries(sections).flatMap(([sectionId, list]) =>
      list.map((r, position) => ({ jiraUserId, year: currentYear, sectionId, position, text: r.text, hour: r.hour, remark: r.remark, source: r.source ?? "manual" }))
    );
    if (data.length === 0) continue;
    rowSets++;
    if (apply) await prisma.workloadAnalysisRow.createMany({ data });
  }

  for (const { jiraUserId, year, entries } of legacy.projects) {
    if (!liveIds.has(jiraUserId)) {
      orphaned++;
      continue;
    }
    if ((await prisma.workloadAnalysisProjectHour.count({ where: { jiraUserId, year } })) > 0) continue;
    const data = Object.entries(entries).map(([epicName, e]) => ({ jiraUserId, year, epicName, hour: e.hour, remark: e.remark }));
    if (data.length === 0) continue;
    projectYears++;
    if (apply) await prisma.workloadAnalysisProjectHour.createMany({ data });
  }

  console.log(`${apply ? "copied" : "would copy"}: ${profiles} profiles, ${rowSets} row sets, ${projectYears} project years; ${orphaned} skipped (person no longer exists)`);
  if (!apply) console.log("Re-run with --apply to write.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
