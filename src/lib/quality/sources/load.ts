import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can, qualityEnabled } from "../access";
import { QUALITY_DATASETS, type QualityDataset } from "../types";
import { coverageOf, type QualityCoverage } from "../coverage";
import { loadMappingState, mappingGaps, MAPPING_KINDS, visibleOrgState } from "../mappings";
import { loadClassificationConfig } from "@/lib/classification/config";
import { classifyType, requirementTypesFor } from "@/lib/classification/resolve";
import type { QualityScope } from "../scope";
import { listRuns } from "../ingest/runs";
import { NO_TEST_RESULTS_REASON, resolveTestResultsAdapter } from "../ingest/contracts";

// Payload of the Quality Sources page. Seen names enumerate project-wide Jira data (issue types, link types, severities, labels), so they are
// admin-facing and returned only to UNRESTRICTED viewers; a restricted viewer gets empty lists. Item counts and run counters are project-wide figures
// and are hidden from restricted viewers too.

export const SEEN_LIMIT = 200;
export type Seen = { issueTypes: { name: string; count: number }[]; linkTypes: { name: string; outward: string; count: number }[]; severities: { name: string; count: number }[]; labels: { name: string; count: number }[]; truncated: boolean };
export const emptySeen = (): Seen => ({ issueTypes: [], linkTypes: [], severities: [], labels: [], truncated: false });

export async function loadSeen(scope: QualityScope): Promise<Seen> {
  if (scope.restricted) return emptySeen();
  const [types, links, sev, labels] = await Promise.all([
    prisma.$queryRaw<{ name: string; n: bigint }[]>`select it.name, count(*) n from jira_issues ji join jira_issue_types it on it.id = ji.issue_type_id where ji.deleted_at is null group by it.name order by 2 desc, 1 limit ${SEEN_LIMIT + 1}`,
    prisma.$queryRaw<{ name: string; outward: string; n: bigint }[]>`select link_type name, max(outward_label) outward, count(*) n from jira_issue_links group by link_type order by 3 desc, 1 limit ${SEEN_LIMIT + 1}`,
    prisma.$queryRaw<{ name: string; n: bigint }[]>`select s.name, count(*) n from jira_issues ji join jira_severities s on s.id = ji.severity_id where ji.deleted_at is null group by s.name order by 2 desc, 1 limit ${SEEN_LIMIT + 1}`,
    prisma.$queryRaw<{ name: string; n: bigint }[]>`select btrim(l) name, count(*) n from jira_issues ji, unnest(string_to_array(ji.labels, ',')) l where ji.deleted_at is null and ji.labels is not null and btrim(l) <> '' group by 1 order by 2 desc, 1 limit ${SEEN_LIMIT + 1}`,
  ]);
  const cut = <T,>(xs: T[]) => xs.slice(0, SEEN_LIMIT);
  return {
    issueTypes: cut(types).map((r) => ({ name: r.name, count: Number(r.n) })),
    linkTypes: cut(links).map((r) => ({ name: r.name, outward: r.outward, count: Number(r.n) })),
    severities: cut(sev).map((r) => ({ name: r.name, count: Number(r.n) })),
    labels: cut(labels).map((r) => ({ name: r.name, count: Number(r.n) })),
    truncated: [types, links, sev, labels].some((x) => x.length > SEEN_LIMIT),
  };
}

export type CoverageRow = { scopeKey: string; dataset: QualityDataset; status: QualityCoverage["status"]; coveredFrom: string | null; coveredTo: string | null; lastSuccessAt: string | null; lastAttemptAt: string | null; itemCount: number | null; note: string | null; staleHours: number | null };
export type CapabilityStatus = "live" | "no_data" | "unavailable";
export type CapabilityRow = { dataset: QualityDataset; label: string; status: CapabilityStatus; note: string };

export const DATASET_LABEL: Record<QualityDataset, string> = { jira_links: "Jira links", test_executions: "Test executions", defects: "Defects", history: "Defect history", test_reports: "Test reports", test_results: "Per-test results" };

export function staleHours(last: Date | null, now: Date): number | null {
  return last ? Math.max(0, Math.round(((now.getTime() - last.getTime()) / 3_600_000) * 10) / 10) : null;
}

export async function loadSources(user: User, scope: QualityScope, now = new Date()) {
  const [mappingState, seen, rows, runs, enabled, reports] = await Promise.all([
    loadMappingState(),
    loadSeen(scope),
    prisma.qualitySourceCoverage.findMany({ orderBy: [{ scopeKey: "asc" }, { dataset: "asc" }], take: 500 }),
    listRuns(50, scope.restricted),
    qualityEnabled("ingestion"),
    prisma.testReport.count(),
  ]);
  const byScope = new Map<string, Map<QualityDataset, QualityCoverage>>();
  const raw = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    raw.set(`${r.scopeKey}|${r.dataset}`, r);
    const m = byScope.get(r.scopeKey) ?? new Map();
    m.set(r.dataset as QualityDataset, { dataset: r.dataset as QualityDataset, status: r.status as QualityCoverage["status"], coveredFrom: r.coveredFrom, coveredTo: r.coveredTo, lastSuccessAt: r.lastSuccessAt, itemCount: r.itemCount, note: r.note });
    byScope.set(r.scopeKey, m);
  }
  // Per-project rows name projects: a restricted viewer must not learn that a project they cannot see exists, so they get the global rows only.
  const scopes = scope.restricted ? ["global"] : ["global", ...[...byScope.keys()].filter((k) => k !== "global")];
  const coverage: CoverageRow[] = [];
  for (const s of scopes) {
    for (const d of QUALITY_DATASETS) {
      if (s !== "global" && !byScope.get(s)?.has(d)) continue;
      const c = coverageOf(byScope.get(s), d);
      const r = raw.get(`${s}|${d}`);
      // Counts and notes may carry project-wide figures: hidden from restricted viewers.
      coverage.push({ scopeKey: s, dataset: d, status: c.status, coveredFrom: c.coveredFrom?.toISOString() ?? null, coveredTo: c.coveredTo?.toISOString() ?? null, lastSuccessAt: c.lastSuccessAt?.toISOString() ?? null, lastAttemptAt: r?.lastAttemptAt?.toISOString() ?? null, itemCount: scope.restricted ? null : c.itemCount, note: scope.restricted ? null : c.note, staleHours: staleHours(c.lastSuccessAt, now) });
    }
  }
  const adapter = resolveTestResultsAdapter();
  const jira = (dataset: QualityDataset, note: string): CapabilityRow => ({ dataset, label: DATASET_LABEL[dataset], status: "live", note });
  const capabilities: CapabilityRow[] = [
    jira("jira_links", "Live: derived from the existing Jira sync (issue links). Needs the test link type and test types mapped."),
    jira("test_executions", "Live: derived from the existing Jira sync. Done means the execution activity completed, not that tests passed."),
    jira("defects", "Live: derived from the existing Jira sync (issue types and fix versions). Needs a defect type mapped."),
    jira("history", "Live: from the existing changelog backfill. Complete only when every defect issue has complete history."),
    scope.reportsVisible
      ? { dataset: "test_reports", label: DATASET_LABEL.test_reports, status: reports > 0 ? "live" : "no_data", note: reports > 0 ? "Live: typed-in progress from Test Completion Reports (reported, not measured)." : "No Test Completion Report exists yet." }
      : { dataset: "test_reports", label: DATASET_LABEL.test_reports, status: "unavailable", note: "Test Completion Report data is available to unrestricted viewers only." },
    { dataset: "test_results", label: DATASET_LABEL.test_results, status: adapter.live ? "live" : "unavailable", note: adapter.live ? adapter.summary : `Unavailable (contract only). ${NO_TEST_RESULTS_REASON}.` },
  ];
  // The shared classification, read-only here. Names across all projects, so unrestricted viewers only (like the Jira name suggestions).
  const classification = scope.restricted ? null : await (async () => {
    const cfg = await loadClassificationConfig({ withPhase6Roles: true });
    return {
      settingsHref: "/settings",
      types: seen.issueTypes.map((t) => { const c = classifyType(t.name, cfg); return { typeName: t.name, issues: t.count, identity: c.identity, roles: c.roles, warning: c.conflict ?? c.warnings[0] ?? null }; }),
      requirementDefault: requirementTypesFor(cfg).types,
      projectPolicies: cfg.projectPolicies.map((p) => ({ projectKey: p.projectKey, include: p.include, exclude: p.exclude, basis: p.jiraProjectId ? "jira_project_id" : "project_key" })),
      conflicts: cfg.conflicts.map((c) => c.message),
      policyVersion: cfg.policyVersion,
    };
  })();
  return {
    // `mappings` is what the metrics use (organisation definitions plus consistent Phase 6 roles); `mappingSources` says where each kind comes from;
    // `org` and `conflicts` make the relationship to the organisation settings visible.
    mappings: mappingState.effective, mappingKinds: [...MAPPING_KINDS], gaps: mappingGaps(mappingState.effective),
    classification,
    mappingSources: mappingState.sources, ...(({ org, conflicts }) => ({ org, conflicts }))(visibleOrgState(mappingState, scope.restricted)),
    seen, seenRestricted: scope.restricted,
    coverage, runs, capabilities,
    ingestion: { enabled, canIngest: can(user, "quality.ingest") },
    canConfigure: can(user, "quality.configure"),
    reportsVisible: scope.reportsVisible,
  };
}
