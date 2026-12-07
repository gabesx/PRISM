import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { loadReleaseDetail, type QaView, type ReleaseDetail } from "@/lib/performance/releaseAnalytics/load";
import type { QaEvidence, ReadinessInput } from "@/lib/performance/releaseAnalytics/readiness";
import { DEFAULT_MAX_SYNC_AGE_HOURS } from "@/lib/performance/releaseAnalytics/readiness";
import { loadMappings, type QualityMappings } from "../mappings";
import { issueScopeSql, type QualityScope } from "../scope";
import { analyseDefects, type DefectAnalysis, type EngineInput } from "../defects/engine";
import { loadDefects, loadStatusCategories, type LoadedDefects } from "../defects/load";
import { analyse, type Analysis, type CoverageSummary, type SnapshotInput } from "../testcoverage/engine";
import { loadCoverageInput } from "../testcoverage/load";
import type { CoverageFilters } from "../testcoverage/params";
import type { ReleaseFacts } from "../rules/engine";
import { assessQualityReadiness, type QualityInputs, type QualityReadiness } from "./readiness";
import { compareReleases, MAX_COMPARED_RELEASES, type Comparison, type ComparisonInput } from "./comparison";

// Phase 6D loaders. AUTHORIZATION IS IN SQL AND IN THE SHARED LOADERS: Jira-derived data (issues, defects, requirements, test executions) reaches
// this module only through the viewer's assignee scope; Test Completion Report content and the snapshots derived from it are read for unrestricted
// viewers only; a release the viewer cannot see at all is "not found", exactly like one that does not exist.

const DAY = 86_400_000;
const VERSION_STALE_HOURS = 72; // the same limit Phase 3 applies to a version's own data
export const OPTION_LIMIT = 80;

export type VersionMeta = { versionId: number; projectKey: string; name: string; released: boolean; archived: boolean; startDate: string | null; releaseDate: string | null; issues: number };
type VersionRow = { id: number; project_key: string; name: string; released: boolean; archived: boolean; start_date: Date | null; release_date: Date | null; n: bigint };
const ymd = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const toMeta = (r: VersionRow): VersionMeta => ({ versionId: r.id, projectKey: r.project_key, name: r.name, released: r.released, archived: r.archived, startDate: ymd(r.start_date), releaseDate: ymd(r.release_date), issues: Number(r.n) });
const dateOf = (v: Pick<VersionMeta, "releaseDate" | "startDate">) => v.releaseDate ?? v.startDate;

/** Versions with at least one issue the viewer can see, most recent first by release date (or start date), with the count of visible issues. */
export async function listVisibleReleases(scope: QualityScope, opts: { project?: string | null; limit: number; extra?: Prisma.Sql }): Promise<VersionMeta[]> {
  const project = opts.project ?? null;
  const rows = await prisma.$queryRaw<VersionRow[]>(Prisma.sql`
    SELECT v.jira_version_id id, v.project_key, v.name, v.released, v.archived, v.start_date, v.release_date, count(DISTINCT m.jira_issue_id) n
    FROM jira_versions v
    JOIN jira_issue_versions m ON m.jira_version_id = v.jira_version_id AND m.is_current
    JOIN jira_issue_identity ident ON ident.jira_issue_id = m.jira_issue_id
    JOIN jira_issues ji ON ji.issue_key = ident.issue_key
    WHERE ${issueScopeSql(scope)} AND (${project}::text IS NULL OR v.project_key = ${project}) AND (${opts.extra ?? Prisma.sql`TRUE`})
    GROUP BY v.jira_version_id
    ORDER BY COALESCE(v.release_date, v.start_date) DESC NULLS LAST, v.jira_version_id DESC
    LIMIT ${opts.limit}`);
  return rows.map(toMeta);
}

/** One release, or null when it does not exist OR the viewer can see none of it (a restricted viewer cannot tell the two apart). */
export async function loadVisibleRelease(scope: QualityScope, versionId: number): Promise<VersionMeta | null> {
  const visible = scope.jira.allowed === null
    ? Prisma.sql`TRUE`
    : Prisma.sql`EXISTS (SELECT 1 FROM jira_issue_versions m2 JOIN jira_issue_identity ident2 ON ident2.jira_issue_id = m2.jira_issue_id JOIN jira_issues ji ON ji.issue_key = ident2.issue_key WHERE m2.jira_version_id = v.jira_version_id AND m2.is_current AND ${issueScopeSql(scope)})`;
  const [r] = await prisma.$queryRaw<VersionRow[]>(Prisma.sql`
    SELECT v.jira_version_id id, v.project_key, v.name, v.released, v.archived, v.start_date, v.release_date,
           (SELECT count(DISTINCT m3.jira_issue_id) FROM jira_issue_versions m3 WHERE m3.jira_version_id = v.jira_version_id AND m3.is_current) n
    FROM jira_versions v WHERE v.jira_version_id = ${versionId} AND (${visible})`);
  return r ? toMeta(r) : null;
}

// ---- shared context -------------------------------------------------------------------------------------------------------

export type Needs = { coverage: boolean; defects: boolean; qa: boolean };
export const ALL_NEEDS: Needs = { coverage: true, defects: true, qa: true };

export type Ctx = {
  scope: QualityScope; now: Date; mappings: QualityMappings; needs: Needs;
  defects: LoadedDefects; analyses: DefectAnalysis[]; syncAgeHours: number | null;
};

export async function loadCtx(scope: QualityScope, now: Date, needs: Needs = ALL_NEEDS): Promise<Ctx> {
  const mappings = await loadMappings();
  const categories = needs.defects ? await loadStatusCategories() : {};
  const defects: LoadedDefects = needs.defects
    ? await loadDefects(scope, mappings, { project: null, squad: null, release: null }, categories)
    : { defects: [], options: { projects: [], squads: [], releases: [] }, categories, releases: [], truncated: false, hiddenEvidence: false };
  const input: EngineInput = { defects: defects.defects, releases: [], categories: defects.categories, mappings, range: { from: new Date(0), to: new Date(now.getTime() + DAY) }, asOf: now };
  const analyses = needs.defects && mappings.defect_type.length > 0 ? analyseDefects(input).analyses : [];
  const [sync] = await prisma.$queryRaw<Array<{ finished_at: Date | null }>>`SELECT max(finished_at) finished_at FROM jira_sync_runs WHERE status = 'success'`;
  return { scope, now, mappings, needs, defects, analyses, syncAgeHours: sync?.finished_at ? (now.getTime() - sync.finished_at.getTime()) / 3_600_000 : null };
}

/** A confirmed escape of THIS release: classification stage production_escape, confirmed impact, this release, written basis (the DB CHECK guarantees it; re-checked). */
export const isEscapeOf = (a: DefectAnalysis, releaseId: number): boolean => {
  const c = a.classification;
  return !!c && c.stage === "production_escape" && c.productionImpact === "confirmed" && c.releaseVersionId === releaseId && c.basis.trim().length >= 10;
};

const coverageFilters = (releaseId: number, asOf: Date): CoverageFilters => ({ project: null, squad: null, release: releaseId, period: null, basis: "created", asOf });
const num = (m: { status: string; value?: number }): number | null => (m.status === "ok" && typeof m.value === "number" ? m.value : null);

/** The latest regression snapshot at or before asOf (a snapshot of test type "regression"). */
export function latestRegression(rows: SnapshotInput[], asOfDay: string): SnapshotInput | null {
  let best: SnapshotInput | null = null;
  for (const r of rows) {
    if (r.testType.trim().toLowerCase() !== "regression" || r.takenAt > asOfDay) continue;
    if (!best || r.takenAt > best.takenAt || (r.takenAt === best.takenAt && r.id > best.id)) best = r;
  }
  return best;
}

const DECISIONS = ["Pending", "Approved", "Approved with conditions", "Rejected"];
/** Sign-off decisions of the linked report (unrestricted viewers only; callers check). */
async function loadSignoffs(versionId: number): Promise<{ linked: boolean; reportId: number | null; approved: boolean }> {
  const [r] = await prisma.$queryRaw<Array<{ id: number; report: unknown }>>`SELECT t.id, t.report FROM jira_version_report_links l JOIN test_reports t ON t.id = l.test_report_id WHERE l.jira_version_id = ${versionId}`;
  if (!r) return { linked: false, reportId: null, approved: false };
  const rep = (r.report && typeof r.report === "object" ? r.report : {}) as Record<string, unknown>;
  const so = Array.isArray(rep.signoffs) ? rep.signoffs : [];
  const decisions = so.map((s) => (s && typeof s === "object" ? (s as Record<string, unknown>).decision : null)).map((d) => (typeof d === "string" && DECISIONS.includes(d) ? d : "Pending"));
  return { linked: true, reportId: r.id, approved: decisions.some((d) => d === "Approved" || d === "Approved with conditions") };
}

export type ReleaseFactsResult = { facts: ReleaseFacts; quality: QualityInputs; analysis: Analysis | null; reportId: number | null; defectsOfRelease: DefectAnalysis[] };

/** Everything the quality factors and the rules know about ONE release, for this viewer. */
export async function loadFacts(ctx: Ctx, v: VersionMeta, priors: { releaseId: number; name: string }[] | null = null): Promise<ReleaseFactsResult> {
  const { scope, now, mappings } = ctx;
  const a = ctx.needs.coverage ? analyse((await loadCoverageInput(scope, coverageFilters(v.versionId, now), false, now)).input) : null;
  const s: CoverageSummary | null = a ? a.summary : null;
  const signoff = ctx.needs.qa && scope.reportsVisible ? await loadSignoffs(v.versionId) : null;
  const mine = ctx.analyses.filter((d) => d.releaseIds.includes(v.versionId));
  const defectsAvailable = mappings.defect_type.length > 0;
  const criticalMapped = mappings.severity_critical.length > 0;
  const openCritical = mine.filter((d) => d.open && d.critical === true);
  const knownAccepted = mine.filter((d) => d.stage === "known_accepted");
  const asOfDay = now.toISOString().slice(0, 10);
  const reg = a ? latestRegression(a.snapshotRows, asOfDay) : null;
  const regExecuted = reg ? (reg.executed ?? (reg.passed !== null && reg.failed !== null ? reg.passed + reg.failed : null)) : null;

  const noReason = "Requirement coverage was not loaded.";
  const requirements: QualityInputs["requirements"] = s
    ? {
        state: s.requirements.state, reason: s.requirements.reason, eligible: s.requirements.eligible,
        noEvidence: s.requirements.buckets?.noEvidence ?? null, plannedOnly: s.requirements.buckets?.plannedOnly ?? null, executed: s.requirements.buckets?.executed ?? null,
        design: num(s.requirements.design.value), execution: num(s.requirements.execution.value), truncated: s.truncated, hiddenEvidence: s.requirements.hiddenEvidence,
      }
    : { state: "unavailable", reason: noReason, eligible: 0, noEvidence: null, plannedOnly: null, executed: null, design: null, execution: null, truncated: false, hiddenEvidence: false };
  const sc = s?.snapshotCoverage;
  const execution: QualityInputs["execution"] = sc
    ? { state: sc.state, reason: sc.reason, planned: sc.planned, ran: sc.ran, blocked: sc.blocked, skipped: sc.skipped, takenAt: sc.takenAt, evidence: sc.evidence }
    : { state: "unknown", reason: noReason, planned: null, ran: null, blocked: null, skipped: null, takenAt: null, evidence: "unavailable" };
  const rg = s?.regression;
  const regression: QualityInputs["regression"] = rg
    ? { state: rg.state, reason: rg.reason, passed: rg.passed, failed: rg.failed, blocked: rg.blocked, skipped: rg.skipped, takenAt: rg.takenAt, evidence: rg.evidence }
    : { state: "unavailable", reason: noReason, passed: null, failed: null, blocked: null, skipped: null, takenAt: null, evidence: "unavailable" };
  const defectsQ: QualityInputs["defects"] = {
    available: defectsAvailable, reason: defectsAvailable ? null : "No issue type is mapped as a defect, so defect metrics are Unavailable.", associated: mine.length, classified: mine.filter((d) => d.classification).length,
    knownAccepted: knownAccepted.length, knownAcceptedCriticalOpen: criticalMapped ? knownAccepted.filter((d) => d.open && d.critical === true).length : null, criticalMapped,
    truncated: ctx.defects.truncated, hiddenEvidence: ctx.defects.hiddenEvidence,
  };
  const escapes = await escapeHistory(ctx, v, priors);

  const facts: ReleaseFacts = {
    releaseId: v.versionId, projectKey: v.projectKey, name: v.name, dataAgeHours: ctx.syncAgeHours,
    regression: !scope.reportsVisible ? { state: "restricted", takenAt: null, planned: null, executed: null, blocked: null, skipped: null }
      : reg ? { state: "ok", takenAt: reg.takenAt, planned: reg.planned, executed: regExecuted, blocked: reg.blocked, skipped: reg.skipped }
      : { state: "none", takenAt: null, planned: null, executed: null, blocked: null, skipped: null },
    defects: {
      available: defectsAvailable, criticalMapped, truncated: ctx.defects.truncated, openCritical: openCritical.length, openCriticalKeys: openCritical.map((d) => d.key).slice(0, 10), associated: mine.length, unclassified: mine.filter((d) => !d.classification).length,
      items: mine.map((d) => ({ createdAt: d.createdAt, classified: !!d.classification, escape: isEscapeOf(d, v.versionId) })),
    },
    qa: !scope.reportsVisible ? { state: "restricted", approved: false } : !signoff?.linked ? { state: "no_report", approved: false } : { state: "report", approved: signoff.approved },
    requirements: { state: requirements.state, reason: requirements.reason, eligible: requirements.eligible, withoutExecuted: requirements.noEvidence === null || requirements.plannedOnly === null ? null : requirements.noEvidence + requirements.plannedOnly },
    execution: { state: execution.state, reason: execution.reason, planned: execution.planned, blocked: execution.blocked },
    evidence: { reportLinked: scope.reportsVisible ? !!signoff?.linked : null, evidenceRefs: a ? a.executionRefs.length : 0, associatedDefects: mine.length, coverageReady: !!s && s.requirements.state === "ok" && s.requirements.buckets !== null },
  };
  return { facts, quality: { requirements, execution, regression, defects: defectsQ, escapes }, analysis: a, reportId: signoff?.reportId ?? null, defectsOfRelease: mine };
}

/** The project's two most recent RELEASED versions dated before this one, and their confirmed escapes. Restricted viewers: Unknown (the project history includes defects they cannot see). */
async function escapeHistory(ctx: Ctx, v: VersionMeta, priors: { releaseId: number; name: string }[] | null): Promise<QualityInputs["escapes"]> {
  if (ctx.scope.restricted) return { state: "unknown", reason: "Escape history spans the whole project and is shown to viewers with unrestricted visibility only.", prior: [] };
  if (ctx.mappings.defect_type.length === 0) return { state: "unknown", reason: "No issue type is mapped as a defect, so escapes cannot be counted.", prior: [] };
  if (ctx.defects.truncated) return { state: "unknown", reason: "There are more defects than can be analysed at once, so escape history cannot be stated.", prior: [] };
  const when = dateOf(v);
  if (!when) return { state: "unknown", reason: "This release has no release or start date, so its previous releases cannot be determined.", prior: [] };
  const rows = priors ?? (await prisma.$queryRaw<Array<{ id: number; name: string }>>`
    SELECT jira_version_id id, name FROM jira_versions
    WHERE project_key = ${v.projectKey} AND jira_version_id <> ${v.versionId} AND released AND COALESCE(release_date, start_date) < ${when}::date
    ORDER BY COALESCE(release_date, start_date) DESC, jira_version_id DESC LIMIT 2`).map((r) => ({ releaseId: r.id, name: r.name }));
  return { state: "ok", reason: null, prior: rows.slice(0, 2).map((p) => ({ releaseId: p.releaseId, name: p.name, escapes: ctx.analyses.filter((d) => isEscapeOf(d, p.releaseId)).length })) };
}

// ---- the readiness view -----------------------------------------------------------------------------------------------------

function qaEvidenceOf(qa: QaView): QaEvidence {
  if (qa.access === "restricted") return { access: "restricted" };
  if (!qa.linked) return { access: "granted", linked: false };
  return {
    access: "granted", linked: true, overallStatus: qa.overallStatus as "" | "Pass" | "Conditional Pass" | "Fail",
    signoffs: qa.signoffs.map((s) => ({ decision: s.decision as "Pending" | "Approved" | "Approved with conditions" | "Rejected" })),
    testTypes: qa.testTypes.map((t) => ({ status: t.status as "Not Started" | "In Progress" | "Completed" | "Blocked" })),
    exitCriteria: qa.exitCriteria.map((c) => ({ result: c.result as "" | "Met" | "Partially met" | "Not met" })),
  };
}

/** The Phase 3 readiness input, rebuilt from the Phase 3 release detail so the six base factors are computed from exactly what Phase 3 computed them from. */
export function baseInputOf(d: ReleaseDetail, now: Date): ReadinessInput {
  return {
    scope: d.scope, criticalOpen: d.defects.criticalOpen, visibility: d.partlyVisible ? "partial" : "full", qa: qaEvidenceOf(d.qa),
    freshness: { syncAgeHours: d.data.syncAgeHours, maxAgeHours: DEFAULT_MAX_SYNC_AGE_HOURS },
    versionDataStale: (now.getTime() - new Date(d.data.versionLastSeenAt).getTime()) / 3_600_000 > VERSION_STALE_HOURS,
  };
}

export type ReleaseQualityView = {
  version: ReleaseDetail["version"];
  readiness: QualityReadiness;
  partlyVisible: boolean;
  /** Phase 3's own assessment of the same release, for comparison (must agree on the six base factors). */
  phase3Verdict: string;
  reportId: number | null;
  inputs: QualityInputs;
  facts: ReleaseFacts;
  ctx: Ctx;
};

/** The extended readiness of one release (null = not found for this viewer). */
export async function loadReleaseQuality(scope: QualityScope, versionId: number, now = new Date(), ctx?: Ctx): Promise<ReleaseQualityView | null> {
  const meta = await loadVisibleRelease(scope, versionId);
  if (!meta) return null;
  const d = await loadReleaseDetail(scope.jira, versionId, now);
  if (!d) return null;
  const c = ctx ?? (await loadCtx(scope, now));
  const r = await loadFacts(c, meta);
  const readiness = assessQualityReadiness(baseInputOf(d, now), r.quality);
  return { version: d.version, readiness, partlyVisible: d.partlyVisible, phase3Verdict: d.readiness.verdict, reportId: d.qa.access === "granted" && d.qa.linked ? d.qa.reportId : null, inputs: r.quality, facts: r.facts, ctx: c };
}

// ---- comparison -------------------------------------------------------------------------------------------------------------

/** Compare the project's most recent releases (at most 12 that the viewer can see). */
export async function loadComparison(ctx: Ctx, selected: Pick<VersionMeta, "versionId" | "projectKey">): Promise<{ comparison: Comparison; includesSelected: boolean }> {
  const { scope, now } = ctx;
  const versions = await listVisibleReleases(scope, { project: selected.projectKey, limit: MAX_COMPARED_RELEASES });
  const ids = versions.map((v) => v.versionId);
  const refs = ids.map(String);
  const unrestricted = scope.reportsVisible;
  const [snap, readinessSnaps, reports] = await Promise.all([
    unrestricted && ids.length ? prisma.qualityMetricSnapshot.findMany({ where: { scopeKind: "release", scopeRef: { in: refs }, metric: { in: ["requirement_design_coverage", "requirement_execution_coverage"] } }, orderBy: [{ takenAt: "desc" }, { id: "desc" }], take: 600 }) : Promise.resolve([]),
    unrestricted && ids.length ? prisma.qualityMetricSnapshot.findMany({ where: { scopeKind: "release", scopeRef: { in: refs }, metric: READINESS_METRIC }, orderBy: [{ takenAt: "asc" }, { id: "asc" }], take: 600 }) : Promise.resolve([]),
    unrestricted && ids.length ? prisma.jiraVersionReportLink.findMany({ where: { jiraVersionId: { in: ids } }, select: { jiraVersionId: true, testReportId: true } }) : Promise.resolve([]),
  ]);
  const regRows = reports.length
    ? await prisma.qualityExecutionSnapshot.findMany({ where: { scopeKind: "test_report", scopeRef: { in: reports.map((r) => String(r.testReportId)) } }, orderBy: [{ takenAt: "desc" }, { id: "desc" }], take: 2000 })
    : [];
  const num2 = (v: unknown): number | null => (v && typeof v === "object" && typeof (v as { value?: unknown }).value === "number" ? ((v as { value: number }).value) : null);

  const out: ComparisonInput[] = [];
  for (const v of versions) {
    const mine = ctx.analyses.filter((d) => d.releaseIds.includes(v.versionId));
    const sv = (metric: string) => snap.find((r) => r.scopeRef === String(v.versionId) && r.metric === metric);
    const sd = sv("requirement_design_coverage"), se = sv("requirement_execution_coverage");
    let design: number | null = sd ? num2(sd.value) : null, execution: number | null = se ? num2(se.value) : null;
    let source: ComparisonInput["coverage"]["source"] = sd || se ? "snapshot" : "none";
    let takenAt: string | null = (sd ?? se)?.takenAt.toISOString() ?? null;
    let evidence: ComparisonInput["coverage"]["evidence"] = ((sd ?? se)?.evidence as ComparisonInput["coverage"]["evidence"] | undefined) ?? "unavailable";
    const reasons: string[] = [];
    if (design === null || execution === null) {
      // No stored figure for this release: use the current one (never a stored figure for a viewer who cannot see everything).
      const a = analyse((await loadCoverageInput(scope, coverageFilters(v.versionId, now), false, now)).input);
      const r = a.summary.requirements;
      if (design === null) design = num(r.design.value);
      if (execution === null) execution = num(r.execution.value);
      if (source === "none") { source = "current"; takenAt = null; evidence = design !== null || execution !== null ? r.design.evidence : "unavailable"; }
      if (a.summary.truncated) reasons.push("the requirement set is truncated");
    }
    if (design === null || execution === null) reasons.push("requirement coverage is not available");
    const link = reports.find((r) => r.jiraVersionId === v.versionId);
    const reg = link ? latestRegression(regRows.filter((r) => r.scopeRef === String(link.testReportId)).map(toSnapshotInput), now.toISOString().slice(0, 10)) : null;
    const regExec = reg ? (reg.executed ?? (reg.passed !== null && reg.failed !== null ? reg.passed + reg.failed : null)) : null;
    const defectsOk = ctx.mappings.defect_type.length > 0;
    const unclassified = mine.filter((d) => !d.classification).length;
    if (!defectsOk) reasons.push("no defect type is mapped");
    else if (ctx.defects.truncated) reasons.push("the defect set is truncated");
    else if (unclassified > 0) reasons.push(`${unclassified} associated defect(s) are unclassified`);
    const sevCount = new Map<string, number>();
    for (const d of mine) sevCount.set(d.severity, (sevCount.get(d.severity) ?? 0) + 1);
    out.push({
      releaseId: v.versionId, projectKey: v.projectKey, name: v.name, released: v.released, date: dateOf(v), scopeSize: v.issues,
      coverage: { design, execution, source, takenAt, evidence },
      regression: !unrestricted ? { state: "restricted", completion: null, takenAt: null } : reg && reg.planned && regExec !== null ? { state: "ok", completion: regExec / reg.planned, takenAt: reg.takenAt } : { state: "unavailable", completion: null, takenAt: reg?.takenAt ?? null },
      defects: { available: defectsOk, total: defectsOk ? mine.length : null, bySeverity: [...sevCount.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)) },
      escapes: defectsOk ? mine.filter((d) => isEscapeOf(d, v.versionId)).length : null,
      classification: defectsOk ? { share: mine.length ? (mine.length - unclassified) / mine.length : null, classified: mine.length - unclassified, total: mine.length } : { share: null, classified: null, total: null },
      verdictHistory: readinessSnaps.filter((r) => r.scopeRef === String(v.versionId)).map((r) => ({ takenAt: r.takenAt.toISOString(), verdict: String((r.value as { verdict?: unknown } | null)?.verdict ?? "unknown") })),
      incompleteReasons: reasons,
    });
  }
  return { comparison: compareReleases(out), includesSelected: ids.includes(selected.versionId) };
}

export const READINESS_METRIC = "release_readiness";

function toSnapshotInput(r: { id: number; testType: string; takenAt: Date; planned: number | null; executed: number | null; passed: number | null; failed: number | null; blocked: number | null; skipped: number | null; evidence: string; source: string }): SnapshotInput {
  return { id: r.id, testType: r.testType, takenAt: r.takenAt.toISOString().slice(0, 10), planned: r.planned, executed: r.executed, passed: r.passed, failed: r.failed, blocked: r.blocked, skipped: r.skipped, evidence: r.evidence === "observed" ? "observed" : "reported", source: r.source };
}
