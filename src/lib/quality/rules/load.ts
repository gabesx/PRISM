import { Prisma } from "@prisma/client";
import type { QualityScope } from "../scope";
import { loadCtx, loadFacts, listVisibleReleases, type Needs } from "../release/load";
import { MAX_RELEASES_PER_EVALUATION, QUALITY_RULE_IDS, type QualityRuleId, type QualityRuleInputs, type QualityRulesConfig } from "./engine";

// Builds the pure engine's inputs for the releases a viewer may see. Only data the ENABLED rules need is read; with every rule off nothing is read at
// all. Bounded: at most 50 releases (every unreleased, non-archived release plus those released in the last 90 days, most recent first), with a
// `truncated` flag when there were more.

const DAY = 86_400_000;
export const RELEASED_WINDOW_DAYS = 90;

const enabled = (c: QualityRulesConfig, ...ids: QualityRuleId[]) => ids.some((i) => c.rules[i].enabled);

export function needsOf(c: QualityRulesConfig): Needs {
  return {
    coverage: enabled(c, "quality_unexecuted_critical_regression", "quality_incomplete_requirement_coverage", "quality_high_blocked_tests", "quality_stale_regression_evidence", "quality_missing_release_evidence"),
    defects: enabled(c, "quality_unresolved_critical_defects", "quality_rising_production_escapes", "quality_incomplete_defect_classification", "quality_missing_release_evidence"),
    qa: enabled(c, "quality_missing_qa_signoff", "quality_missing_release_evidence"),
  };
}

export async function loadRuleInputs(scope: QualityScope, config: QualityRulesConfig, asOf: Date): Promise<QualityRuleInputs & { truncated: boolean }> {
  if (!enabled(config, ...QUALITY_RULE_IDS)) return { releases: [], truncated: false };
  const cutoff = new Date(asOf.getTime() - RELEASED_WINDOW_DAYS * DAY).toISOString().slice(0, 10);
  const found = await listVisibleReleases(scope, {
    limit: MAX_RELEASES_PER_EVALUATION + 1,
    extra: Prisma.sql`((NOT v.released AND NOT v.archived) OR (v.released AND v.release_date >= ${cutoff}::date))`,
  });
  const truncated = found.length > MAX_RELEASES_PER_EVALUATION;
  const versions = found.slice(0, MAX_RELEASES_PER_EVALUATION);
  if (versions.length === 0) return { releases: [], truncated };
  const ctx = await loadCtx(scope, asOf, needsOf(config));
  const releases = [];
  for (const v of versions) releases.push((await loadFacts(ctx, v)).facts);
  return { releases, truncated };
}
