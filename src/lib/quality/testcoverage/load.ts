import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { currentDelivery, type ChangeRow, type Coverage as HistoryCoverage, type IssueInput } from "@/lib/performance/sprintAnalytics/metrics";
import { loadVersionList, type VersionListItem } from "@/lib/performance/releaseAnalytics/load";
import { loadMappings, mappingGaps, norm } from "../mappings";
import { coverageOf, loadQualityCoverage } from "../coverage";
import { issueScopeSql, type QualityScope } from "../scope";
import type { CoverageInput, DatasetCoverage, DefectLinkInput, DeliveryState, RefInput, ReqInput, SnapshotInput, TrendPoint } from "./engine";
import type { CoverageFilters } from "./params";
import { snapshotScope } from "./params";

// Scoped loaders for test coverage. AUTHORIZATION IS IN SQL: a requirement or defect reaches the engine only through the viewer's assignee scope
// (same fragment sprint and release analytics use); evidence whose source issue the viewer cannot see arrives flagged `visible: false`, so the engine
// can say "part of this evidence is outside your visibility" without counting it or revealing how much there is. Report-derived rows (execution
// snapshots) and saved snapshots are read for unrestricted viewers only.

export const REQUIREMENT_CAP = 5000;
const REF_CAP = 100_000;
const TREND_CAP = 400;
const SNAPSHOT_CAP = 500;

export type CoverageOptions = { projects: string[]; squads: string[]; releases: Pick<VersionListItem, "versionId" | "projectKey" | "name" | "released">[] };

type ReqRow = { issue_key: string; summary: string | null; deleted_at: Date | null; assignee_id: number | null; assignee_name: string | null; squad: string | null; type_name: string | null; status_name: string | null; status_category: string | null };

/** Which release (if any) and whether the viewer may see it. A restricted viewer gets "not found" for a release holding nothing they can see. */
async function loadRelease(scope: QualityScope, id: number): Promise<{ id: number; name: string; projectKey: string } | null> {
  const [v] = await prisma.$queryRaw<Array<{ id: number; name: string; project_key: string }>>(Prisma.sql`
    SELECT v.jira_version_id id, v.name, v.project_key FROM jira_versions v
    WHERE v.jira_version_id = ${id}
      AND EXISTS (SELECT 1 FROM jira_issue_versions m JOIN jira_issue_identity ident ON ident.jira_issue_id = m.jira_issue_id JOIN jira_issues ji ON ji.issue_key = ident.issue_key
                  WHERE m.jira_version_id = v.jira_version_id AND m.is_current AND ${issueScopeSql(scope)})`);
  return v ? { id: v.id, name: v.name, projectKey: v.project_key } : null;
}

export async function loadOptions(scope: QualityScope, project: string | null): Promise<CoverageOptions> {
  const releases = await loadVersionList(scope.jira, project, 80);
  const projects = await prisma.$queryRaw<Array<{ p: string }>>(Prisma.sql`
    SELECT DISTINCT split_part(ji.issue_key, '-', 1) p FROM jira_issues ji WHERE ji.deleted_at IS NULL AND ${issueScopeSql(scope)} ORDER BY 1 LIMIT 200`);
  return { projects: projects.map((r) => r.p), squads: scope.jira.squads ?? [], releases: releases.map((r) => ({ versionId: r.versionId, projectKey: r.projectKey, name: r.name, released: r.released })) };
}

async function loadRequirements(scope: QualityScope, f: CoverageFilters, types: string[], release: { id: number } | null, now: Date): Promise<{ rows: ReqInput[]; truncated: boolean }> {
  if (types.length === 0) return { rows: [], truncated: false };
  const where: Prisma.Sql[] = [Prisma.sql`lower(btrim(it.name)) = ANY(${types}::text[])`, issueScopeSql(scope)];
  if (f.project) where.push(Prisma.sql`split_part(ji.issue_key, '-', 1) = ${f.project}`);
  if (release) where.push(Prisma.sql`EXISTS (SELECT 1 FROM jira_issue_identity ident JOIN jira_issue_versions m ON m.jira_issue_id = ident.jira_issue_id AND m.is_current AND m.jira_version_id = ${release.id} WHERE ident.issue_key = ji.issue_key)`);
  if (f.period) where.push(f.basis === "created" ? Prisma.sql`ji.created_date >= ${naive(f.period.from)}::timestamp AND ji.created_date < ${naive(f.period.to)}::timestamp` : Prisma.sql`ji.resolution_date >= ${naive(f.period.from)}::timestamp AND ji.resolution_date < ${naive(f.period.to)}::timestamp`);
  const found = await prisma.$queryRaw<ReqRow[]>(Prisma.sql`
    SELECT ji.issue_key, ji.summary, ji.deleted_at, ji.assignee_id, ju.name assignee_name, ju.squad, it.name type_name, st.name status_name, st.status_category
    FROM jira_issues ji
    JOIN jira_issue_types it ON it.id = ji.issue_type_id
    LEFT JOIN jira_statuses st ON st.id = ji.status_id
    LEFT JOIN jira_users ju ON ju.id = ji.assignee_id
    WHERE ${Prisma.join(where, " AND ")}
    ORDER BY ji.issue_key
    LIMIT ${REQUIREMENT_CAP + 1}`);
  const truncated = found.length > REQUIREMENT_CAP;
  const rows = found.slice(0, REQUIREMENT_CAP);
  const keys = rows.map((r) => r.issue_key);
  if (keys.length === 0) return { rows: [], truncated };

  const versions = await prisma.$queryRaw<Array<{ issue_key: string; name: string }>>(Prisma.sql`
    SELECT ident.issue_key, v.name FROM jira_issue_identity ident
    JOIN jira_issue_versions m ON m.jira_issue_id = ident.jira_issue_id AND m.is_current
    JOIN jira_versions v ON v.jira_version_id = m.jira_version_id
    WHERE ident.issue_key = ANY(${keys}::text[]) ORDER BY ident.issue_key, v.name`);
  const fix = new Map<string, string[]>();
  for (const v of versions) fix.set(v.issue_key, [...(fix.get(v.issue_key) ?? []), v.name]);

  // Delivery (cancelled or not) as Phase 3 decides it: from the issue's own status and resolution history. Only Done-category issues can be
  // cancelled, so only those need the history; everything else is not done today.
  const done = rows.filter((r) => !r.deleted_at && (r.status_category ?? "").toLowerCase() === "done");
  const delivery = new Map<string, DeliveryState>();
  if (done.length) {
    const doneKeys = done.map((r) => r.issue_key);
    const ids = await prisma.$queryRaw<Array<{ jira_issue_id: bigint; issue_key: string }>>(Prisma.sql`SELECT jira_issue_id, issue_key FROM jira_issue_identity WHERE issue_key = ANY(${doneKeys}::text[])`);
    const idList = ids.map((i) => i.jira_issue_id);
    const [fields, cov, statuses] = idList.length
      ? await Promise.all([
          prisma.$queryRaw<Array<{ jira_issue_id: bigint; field_key: string; from_value: string | null; to_value: string | null; event_at: Date }>>(Prisma.sql`
            SELECT jira_issue_id, field_key, from_value, to_value, event_at FROM jira_issue_field_events WHERE jira_issue_id = ANY(${idList}::bigint[]) AND field_key IN ('status', 'resolution') ORDER BY event_at, history_id, item_index`),
          prisma.$queryRaw<Array<{ jira_issue_id: bigint; status: string }>>(Prisma.sql`SELECT jira_issue_id, status FROM jira_issue_history_coverage WHERE jira_issue_id = ANY(${idList}::bigint[])`),
          prisma.$queryRaw<Array<{ name: string; status_category: string | null }>>`SELECT name, status_category FROM jira_statuses WHERE deleted_at IS NULL`,
        ])
      : [[], [], await prisma.$queryRaw<Array<{ name: string; status_category: string | null }>>`SELECT name, status_category FROM jira_statuses WHERE deleted_at IS NULL`];
    const idOf = new Map(ids.map((i) => [i.issue_key, String(i.jira_issue_id)]));
    const ev = new Map<string, { status: ChangeRow[]; resolution: ChangeRow[] }>();
    for (const e of fields) {
      const k = String(e.jira_issue_id), b = ev.get(k) ?? { status: [], resolution: [] };
      (e.field_key === "status" ? b.status : b.resolution).push({ at: e.event_at.toISOString(), from: e.from_value, to: e.to_value });
      ev.set(k, b);
    }
    const covBy = new Map(cov.map((c) => [String(c.jira_issue_id), c.status as HistoryCoverage]));
    const cats = new Map(statuses.filter((s) => s.status_category).map((s) => [s.name, s.status_category as string]));
    for (const r of done) {
      const id = idOf.get(r.issue_key) ?? "";
      const e = ev.get(id) ?? { status: [], resolution: [] };
      const input: IssueInput = { jiraIssueId: id, key: r.issue_key, summary: r.summary, projectKey: null, createdAt: null, assigneeId: r.assignee_id, coverage: covBy.get(id) ?? "none", sprintEvents: [], currentInSprint: false, status: e.status, resolution: e.resolution, points: [], currentStatus: r.status_name, currentPoints: null };
      delivery.set(r.issue_key, currentDelivery(input, { categoryOf: (s) => cats.get(s) ?? null }, now.toISOString()).delivery);
    }
  }
  return {
    truncated,
    rows: rows.map((r) => ({
      key: r.issue_key, summary: r.summary, projectKey: r.issue_key.split("-")[0] ?? null, issueType: r.type_name, status: r.status_name, assigneeId: r.assignee_id, assigneeName: r.assignee_name, squad: r.squad,
      deleted: r.deleted_at !== null, delivery: delivery.get(r.issue_key) ?? ((r.status_category ?? "").toLowerCase() === "done" ? "unknown" : r.status_category ? "not_done" : "unknown"), fixVersions: fix.get(r.issue_key) ?? [],
    })),
  };
}

async function loadRefs(scope: QualityScope, subjectKeys: string[]): Promise<{ refs: RefInput[]; truncated: boolean }> {
  if (subjectKeys.length === 0) return { refs: [], truncated: false };
  const visible = scope.jira.allowed === null ? Prisma.sql`TRUE` : Prisma.sql`(ji.issue_key IS NOT NULL AND ${issueScopeSql(scope)})`;
  const rows = await prisma.$queryRaw<Array<{ subject_key: string; source_key: string; evidence_kind: string; link_type: string; state: string; executed_at: Date | null; visible: boolean }>>(Prisma.sql`
    SELECT r.subject_key, r.source_key, r.evidence_kind, r.link_type, r.state, r.executed_at, (${visible}) AS visible
    FROM quality_evidence_refs r LEFT JOIN jira_issues ji ON ji.issue_key = r.source_key
    WHERE r.subject_key = ANY(${subjectKeys}::text[])
    ORDER BY r.subject_key, r.source_key, r.evidence_kind
    LIMIT ${REF_CAP + 1}`);
  return {
    truncated: rows.length > REF_CAP,
    refs: rows.slice(0, REF_CAP).map((r) => ({ subjectKey: r.subject_key, sourceKey: r.source_key, kind: r.evidence_kind as RefInput["kind"], state: r.state as RefInput["state"], executedAt: r.executed_at, linkType: r.link_type, visible: r.visible })),
  };
}

async function loadDefectLinks(scope: QualityScope, executionKeys: string[], linkTypes: string[], defectTypes: string[]): Promise<DefectLinkInput[]> {
  if (!executionKeys.length || !linkTypes.length || !defectTypes.length) return [];
  const visible = scope.jira.allowed === null ? Prisma.sql`TRUE` : Prisma.sql`ji.assignee_id = ANY(${scope.jira.allowed}::int[])`;
  // A link row can be stored in either direction (Jira keeps one row per link), so both orientations are read: the execution is whichever endpoint is
  // in executionKeys and the defect is the other endpoint.
  const rows = await prisma.$queryRaw<Array<{ execution_key: string; defect_key: string; link_type: string; summary: string | null; status_name: string | null }>>(Prisma.sql`
    SELECT x.execution_key, x.defect_key, x.link_type, ji.summary, st.name status_name
    FROM (
      SELECT l.from_key execution_key, l.to_key defect_key, l.link_type FROM jira_issue_links l WHERE l.from_key = ANY(${executionKeys}::text[]) AND lower(btrim(l.link_type)) = ANY(${linkTypes}::text[])
      UNION
      SELECT l.to_key execution_key, l.from_key defect_key, l.link_type FROM jira_issue_links l WHERE l.to_key = ANY(${executionKeys}::text[]) AND lower(btrim(l.link_type)) = ANY(${linkTypes}::text[])
    ) x
    JOIN jira_issues ji ON ji.issue_key = x.defect_key AND ji.deleted_at IS NULL
    JOIN jira_issue_types it ON it.id = ji.issue_type_id
    LEFT JOIN jira_statuses st ON st.id = ji.status_id
    WHERE lower(btrim(it.name)) = ANY(${defectTypes}::text[]) AND ${visible}
    ORDER BY x.defect_key, x.execution_key`);
  return rows.map((r) => ({ executionKey: r.execution_key, defectKey: r.defect_key, defectSummary: r.summary, defectStatus: r.status_name, linkType: r.link_type }));
}

async function loadEscapes(scope: QualityScope, f: CoverageFilters, release: { id: number; projectKey: string } | null): Promise<number> {
  const visible = scope.jira.allowed === null ? Prisma.sql`TRUE` : Prisma.sql`(ji.issue_key IS NOT NULL AND ${issueScopeSql(scope)})`;
  const where: Prisma.Sql[] = [Prisma.sql`c.stage = 'production_escape'`, Prisma.sql`c.production_impact = 'confirmed'`, Prisma.sql`c.superseded_at IS NULL`, visible];
  if (release) where.push(Prisma.sql`c.release_version_id = ${release.id}`);
  else if (f.project) where.push(Prisma.sql`EXISTS (SELECT 1 FROM jira_versions v WHERE v.jira_version_id = c.release_version_id AND v.project_key = ${f.project})`);
  const [r] = await prisma.$queryRaw<Array<{ n: bigint }>>(Prisma.sql`SELECT count(*) n FROM quality_defect_classifications c LEFT JOIN jira_issues ji ON ji.issue_key = c.defect_key WHERE ${Prisma.join(where, " AND ")}`);
  return Number(r?.n ?? 0);
}

/** jira_issues dates are timestamps without a zone holding UTC wall time: compare as text so the session time zone never shifts them. */
const naive = (d: Date): string => d.toISOString().slice(0, 23);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

async function loadSnapshots(scope: QualityScope, release: { id: number } | null): Promise<CoverageInput["snapshots"]> {
  if (!scope.reportsVisible) return { restricted: true, reportLinked: false, rows: [] };
  if (!release) return { restricted: false, reportLinked: false, rows: [] };
  const link = await prisma.jiraVersionReportLink.findUnique({ where: { jiraVersionId: release.id }, select: { testReportId: true } });
  if (!link) return { restricted: false, reportLinked: false, rows: [] };
  const rows = await prisma.qualityExecutionSnapshot.findMany({ where: { scopeKind: "test_report", scopeRef: String(link.testReportId) }, orderBy: [{ takenAt: "desc" }, { id: "desc" }], take: SNAPSHOT_CAP });
  return {
    restricted: false, reportLinked: true,
    rows: rows.map((r): SnapshotInput => ({ id: r.id, testType: r.testType, takenAt: ymd(r.takenAt), planned: r.planned, executed: r.executed, passed: r.passed, failed: r.failed, blocked: r.blocked, skipped: r.skipped, evidence: r.evidence === "observed" ? "observed" : "reported", source: r.source })),
  };
}

async function loadTrend(scope: QualityScope, f: CoverageFilters): Promise<CoverageInput["trend"]> {
  if (!scope.reportsVisible) return { restricted: true, points: [] };
  const target = snapshotScope(f);
  if ("error" in target) return { restricted: false, points: [] };
  const rows = await prisma.qualityMetricSnapshot.findMany({ where: { scopeKind: target.kind, scopeRef: target.ref, metric: { in: ["requirement_design_coverage", "requirement_execution_coverage", "test_execution_coverage"] } }, orderBy: [{ takenAt: "desc" }, { id: "desc" }], take: TREND_CAP });
  const points = rows.map((r): TrendPoint => {
    const v = (r.value ?? {}) as { value?: unknown; numerator?: unknown; denominator?: unknown };
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
    return { metric: r.metric, takenAt: r.takenAt.toISOString(), value: num(v.value), numerator: num(v.numerator), denominator: num(v.denominator), evidence: r.evidence };
  });
  return { restricted: false, points };
}

export type LoadedCoverage = { input: CoverageInput; release: { id: number; name: string; projectKey: string } | null };

/** Everything the engine needs for one viewer. `scope` must already carry the project/squad filters (qualityScope(user, filters)). */
export async function loadCoverageInput(scope: QualityScope, f: CoverageFilters, canSeeIndividuals: boolean, now: Date): Promise<LoadedCoverage> {
  const mappings = await loadMappings();
  const gaps = mappingGaps(mappings);
  const release = f.release !== null ? await loadRelease(scope, f.release) : null;
  const empty = (extra: Partial<CoverageInput> = {}): LoadedCoverage => ({ release, input: { asOf: f.asOf, requirementGap: gaps.requirements, defectLinkGap: null, release: release ? { id: release.id, name: release.name } : null, requirements: [], refs: [], links: noCov, executions: noCov, snapshots: { restricted: !scope.reportsVisible, reportLinked: false, rows: [] }, defectLinks: [], confirmedEscapes: null, truncated: false, canSeeIndividuals, trend: { restricted: !scope.reportsVisible, points: [] }, ...extra } });
  const noCov: DatasetCoverage = { status: "none", lastSuccessAt: null };
  if (f.release !== null && !release) return empty();

  const types = mappings.requirement_type.map(norm);
  const req = await loadRequirements(scope, f, types, release, now);
  const subjectKeys = req.rows.map((r) => r.key);
  const [refs, covMap, snapshots, trend, escapes] = await Promise.all([
    loadRefs(scope, subjectKeys),
    loadQualityCoverage(["global", `project:${f.project ?? release?.projectKey ?? "-"}`]),
    loadSnapshots(scope, release),
    loadTrend(scope, f),
    loadEscapes(scope, f, release),
  ]);
  const pk = `project:${f.project ?? release?.projectKey ?? "-"}`;
  const pick = (dataset: "jira_links" | "test_executions"): DatasetCoverage => {
    const c = covMap.get(pk)?.get(dataset) ?? coverageOf(covMap.get("global"), dataset);
    return { status: c.status, lastSuccessAt: c.lastSuccessAt };
  };
  const execKeys = [...new Set(refs.refs.filter((r) => r.visible && r.kind === "test_execution" && r.state !== "cancelled").map((r) => r.sourceKey))].sort();
  const defectGap = mappings.link_defect_found.length === 0 ? "No link type is mapped as 'defect found by a test execution'." : gaps.defects;
  const defectLinks = defectGap ? [] : await loadDefectLinks(scope, execKeys, mappings.link_defect_found.map(norm), mappings.defect_type.map(norm));
  return {
    release,
    input: {
      asOf: f.asOf, requirementGap: gaps.requirements, defectLinkGap: defectGap, release: release ? { id: release.id, name: release.name } : null,
      requirements: req.rows, refs: refs.refs, links: pick("jira_links"), executions: pick("test_executions"), snapshots, defectLinks, confirmedEscapes: escapes,
      truncated: req.truncated || refs.truncated, canSeeIndividuals, trend,
    },
  };
}

/** True when a project, squad or release filter names something outside the viewer's visible options: it is then answered exactly like one that does not exist (404). */
export function filterOutsideOptions(f: { project: string | null; squad: string | null; release: number | null }, options: CoverageOptions): boolean {
  return !!((f.project && !options.projects.includes(f.project)) || (f.squad && !options.squads.includes(f.squad)) || (f.release !== null && !options.releases.some((r) => r.versionId === f.release)));
}
