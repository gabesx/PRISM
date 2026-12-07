import type { User } from "@prisma/client";
import { can } from "../access";
import type { QualityScope } from "../scope";
import { QUALITY_RULES } from "../rules/engine";
import { listQualityRisks, loadQualityConfig } from "../rules/store";
import { listVisibleReleases, loadComparison, loadReleaseQuality, OPTION_LIMIT, type ReleaseQualityView, type VersionMeta } from "./load";
import { trendOf, type Comparison, type Trend, type TrendMetric } from "./comparison";
import { READINESS_POLICY } from "./readiness";

// The GET payload of the Release Quality page, assembled for ONE viewer. Reading never evaluates rules and never writes.

export const TREND_METRICS: TrendMetric[] = ["design", "execution", "regression", "defects", "escapes", "classification"];
export type ReleaseOption = Pick<VersionMeta, "versionId" | "projectKey" | "name" | "released" | "releaseDate" | "issues">;

export async function loadOptions(scope: QualityScope): Promise<ReleaseOption[]> {
  return (await listVisibleReleases(scope, { limit: OPTION_LIMIT })).map((v) => ({ versionId: v.versionId, projectKey: v.projectKey, name: v.name, released: v.released, releaseDate: v.releaseDate, issues: v.issues }));
}

export type ReleasePayload = {
  options: ReleaseOption[];
  selected: null | {
    version: ReleaseQualityView["version"];
    readiness: ReleaseQualityView["readiness"];
    partlyVisible: boolean; visibilityNote: string | null;
    comparison: Comparison; includesSelected: boolean; trends: Trend[];
    risks: Awaited<ReturnType<typeof listQualityRisks>>["risks"]; risksTotal: number;
    rules: { id: string; title: string; description: string; unit: string; formula: string; requires: string; interpretation: string; limitation: string; recommendation: string; usesMinSample: boolean; usesWindowDays: boolean; config: unknown }[];
    links: { phase3: string; report: string | null; coverage: string };
  };
  restricted: boolean;
  policy: string;
  capabilities: { evidence: boolean; manage: boolean; configure: boolean; snapshot: boolean };
  note?: string;
};

export const PARTLY_VISIBLE_NOTE = "Part of this release is outside your visibility, so it cannot be assessed as a whole.";

/** `null` selected = no release chosen. Returns "not_found" when the release does not exist or the viewer can see none of it. */
export async function buildReleasePayload(user: User, scope: QualityScope, versionId: number | null, now = new Date()): Promise<ReleasePayload | "not_found"> {
  const options = await loadOptions(scope);
  const capabilities = { evidence: can(user, "quality.view_evidence"), manage: can(user, "quality.manage_risks") && !scope.restricted, configure: can(user, "quality.configure"), snapshot: can(user, "quality.snapshot") && !scope.restricted };
  const head = { options, restricted: scope.restricted, policy: READINESS_POLICY, capabilities };
  if (versionId === null) return { ...head, selected: null };
  const view = await loadReleaseQuality(scope, versionId, now);
  if (!view) return "not_found";
  const { comparison, includesSelected } = await loadComparison(view.ctx, { versionId, projectKey: view.version.projectKey });
  const [config, stored] = await Promise.all([loadQualityConfig(), listQualityRisks(user, scope, { releaseId: versionId }, 1, 100)]);
  return {
    ...head,
    note: scope.restricted ? "Stored risks and report-based evidence describe the whole organisation, so they are not shown to you. Run a live preview to see risks computed from what you can see." : undefined,
    selected: {
      version: view.version, readiness: view.readiness, partlyVisible: view.partlyVisible, visibilityNote: view.partlyVisible ? PARTLY_VISIBLE_NOTE : null,
      comparison, includesSelected, trends: TREND_METRICS.map((m) => trendOf(comparison, m)),
      risks: capabilities.evidence ? stored.risks : stored.risks.map((r) => ({ ...r, evidence: { issueKeys: [], facts: {} } })), risksTotal: stored.total,
      rules: Object.values(QUALITY_RULES).map((r) => ({ id: r.id, title: r.title, description: r.description, unit: r.unit, formula: r.formula, requires: r.requires, interpretation: r.interpretation, limitation: r.limitation, recommendation: r.recommendation, usesMinSample: r.usesMinSample, usesWindowDays: r.usesWindowDays, config: config.rules[r.id] })),
      links: { phase3: "/performance/releases" /* the Phase 3 page has no per-release URL: it is opened from the list */, report: view.reportId !== null ? `/qa/test-report-completion?id=${view.reportId}` : null, coverage: `/performance/quality/coverage?release=${versionId}` },
    },
  };
}
