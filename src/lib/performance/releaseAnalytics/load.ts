import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { currentDelivery, type ChangeRow, type Coverage, type IssueInput } from "../sprintAnalytics/metrics";
import { cleanProject, scopeSql, type Scope } from "../sprintAnalytics/load";
import { assessReadiness, DEFAULT_MAX_SYNC_AGE_HOURS, type QaEvidence, type Readiness } from "./readiness";

// Stage 3D-2: release (Jira version) analytics for one viewer. FAIL CLOSED:
//  - Jira issue data reaches the engine only through the viewer's assignee scope (same rule as sprint analytics, applied in SQL);
//  - a release only PARTLY visible to the viewer is assessed as Unknown, never as a whole;
//  - Test Completion Report data (sign-off, test evidence) is read ONLY for viewers with unrestricted visibility (admins, or managers whose
//    scope is "everyone"). For anyone else the QA factors are Unknown and nothing from the report leaves this module. This is stricter than
//    the existing report system on purpose and does not change it (findings F-1 to F-3 are a separate workstream).
// Scope CHANGES are only what this app observed since capture began (first/left seen), never Jira history: fixVersion history is not captured.

const CRITICAL = /critical|blocker/i;
const DEFECT_TYPE = /\b(bug|defect)\b/i;
const VERSION_STALE_HOURS = 72;

export type VersionListItem = { versionId: number; projectKey: string; name: string; released: boolean; archived: boolean; jiraReleaseDate: string | null; issues: number; linkedReportId: number | null };

export async function loadVersionList(scope: Scope, project: string | null, limit = 80): Promise<VersionListItem[]> {
  const p = cleanProject(project);
  const rows = await prisma.$queryRaw<Array<{ id: number; project_key: string; name: string; released: boolean; archived: boolean; release_date: Date | null; n: bigint; report_id: number | null }>>(Prisma.sql`
    SELECT v.jira_version_id id, v.project_key, v.name, v.released, v.archived, v.release_date, count(DISTINCT m.jira_issue_id) n, l.test_report_id report_id
    FROM jira_versions v
    JOIN jira_issue_versions m ON m.jira_version_id = v.jira_version_id AND m.is_current
    JOIN jira_issue_identity ident ON ident.jira_issue_id = m.jira_issue_id
    JOIN jira_issues ji ON ji.issue_key = ident.issue_key
    LEFT JOIN jira_version_report_links l ON l.jira_version_id = v.jira_version_id
    WHERE ${scopeSql(scope)} AND (${p}::text IS NULL OR v.project_key = ${p})
    GROUP BY v.jira_version_id, l.test_report_id
    ORDER BY v.release_date DESC NULLS LAST, v.jira_version_id DESC
    LIMIT ${limit}`);
  return rows.map((r) => ({ versionId: r.id, projectKey: r.project_key, name: r.name, released: r.released, archived: r.archived, jiraReleaseDate: r.release_date ? r.release_date.toISOString().slice(0, 10) : null, issues: Number(r.n), linkedReportId: scope.allowed === null ? r.report_id : null }));
}

export type ReleaseIssue = { key: string; summary: string | null; type: string | null; severity: string | null; status: string | null; resolution: string | null; delivery: string; coverage: Coverage; critical: boolean; defect: boolean };
export type SeverityRow = { severity: string; open: number; closed: number };
export type QaView =
  | { access: "restricted" }
  | { access: "granted"; linked: false }
  | { access: "granted"; linked: true; reportId: number; release: string; projectKey: string; releasedOn: string | null; overallStatus: string; signoffs: Array<{ name: string; role: string; decision: string; date: string }>; testTypes: Array<{ name: string; status: string }>; exitCriteria: Array<{ criterion: string; result: string }> };

export type ReleaseDetail = {
  version: { versionId: number; projectKey: string; name: string; released: boolean; archived: boolean; startDate: string | null; jiraReleaseDate: string | null; plannedReleaseDate: string | null };
  /** When the release actually went live. Jira does not record this, so it comes only from a linked Test Completion Report, and only for unrestricted viewers. */
  deployment: { status: "available" | "unavailable" | "restricted"; date: string | null; source: "Test Completion Report" | null; note: string };
  issues: ReleaseIssue[];
  scope: { total: number; delivered: number; cancelled: number; notDone: number; undetermined: number };
  defects: { total: number; open: number; criticalOpen: number; bySeverity: SeverityRow[] };
  scopeChanges: { observedSince: string | null; addedSinceCapture: number; removedSinceCapture: number; note: string };
  partlyVisible: boolean;
  qa: QaView;
  readiness: Readiness;
  data: { lastSyncAt: string | null; syncAgeHours: number | null; versionLastSeenAt: string; historyComplete: number; historyIncomplete: number };
};

type Row = { jira_issue_id: bigint; issue_key: string; summary: string | null; project_key: string | null; created_date: Date | null; assignee_id: number | null; status_name: string | null; type_name: string | null; severity_name: string | null; story_point: number | null };

export async function loadReleaseDetail(scope: Scope, versionId: number, now = new Date()): Promise<ReleaseDetail | null> {
  const [v] = await prisma.$queryRaw<Array<{ id: number; project_key: string; name: string; released: boolean; archived: boolean; start_date: Date | null; release_date: Date | null; last_seen_at: Date }>>`
    SELECT jira_version_id id, project_key, name, released, archived, start_date, release_date, last_seen_at FROM jira_versions WHERE jira_version_id = ${versionId}`;
  if (!v) return null;

  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT ident.jira_issue_id, ident.issue_key, ji.summary, ident.project_key, ji.created_date, ji.assignee_id, st.name status_name, it.name type_name, sv.name severity_name, ji.story_point
    FROM jira_issue_versions m
    JOIN jira_issue_identity ident ON ident.jira_issue_id = m.jira_issue_id
    JOIN jira_issues ji ON ji.issue_key = ident.issue_key
    LEFT JOIN jira_statuses st ON st.id = ji.status_id
    LEFT JOIN jira_issue_types it ON it.id = ji.issue_type_id
    LEFT JOIN jira_severities sv ON sv.id = ji.severity_id
    WHERE m.jira_version_id = ${versionId} AND m.is_current AND ${scopeSql(scope)}`);
  // Partly visible? Only a yes/no leaves this function for a restricted viewer, never a count of what is hidden.
  const [{ n: all }] = await prisma.$queryRaw<Array<{ n: bigint }>>`
    SELECT count(DISTINCT m.jira_issue_id) n FROM jira_issue_versions m
    JOIN jira_issue_identity ident ON ident.jira_issue_id = m.jira_issue_id JOIN jira_issues ji ON ji.issue_key = ident.issue_key
    WHERE m.jira_version_id = ${versionId} AND m.is_current`;
  const partlyVisible = scope.allowed !== null && rows.length < Number(all);

  const ids = rows.map((r) => r.jira_issue_id);
  const [fields, coverage, statuses] = ids.length
    ? await Promise.all([
        prisma.$queryRaw<Array<{ jira_issue_id: bigint; field_key: string; from_value: string | null; to_value: string | null; event_at: Date }>>`
          SELECT jira_issue_id, field_key, from_value, to_value, event_at FROM jira_issue_field_events WHERE jira_issue_id = ANY(${ids}::bigint[]) AND field_key IN ('status', 'resolution') ORDER BY event_at, history_id, item_index`,
        prisma.$queryRaw<Array<{ jira_issue_id: bigint; status: string }>>`SELECT jira_issue_id, status FROM jira_issue_history_coverage WHERE jira_issue_id = ANY(${ids}::bigint[])`,
        prisma.$queryRaw<Array<{ name: string; status_category: string | null }>>`SELECT name, status_category FROM jira_statuses WHERE deleted_at IS NULL`,
      ])
    : [[], [], []];
  const fBy = new Map<string, { status: ChangeRow[]; resolution: ChangeRow[] }>();
  for (const f of fields) {
    const k = String(f.jira_issue_id);
    const b = fBy.get(k) ?? { status: [], resolution: [] };
    (f.field_key === "status" ? b.status : b.resolution).push({ at: f.event_at.toISOString(), from: f.from_value, to: f.to_value });
    fBy.set(k, b);
  }
  const covBy = new Map(coverage.map((c) => [String(c.jira_issue_id), c.status as Coverage]));
  const cats = new Map(statuses.filter((s) => s.status_category).map((s) => [s.name, s.status_category as string]));
  const cls = { categoryOf: (s: string) => cats.get(s) ?? null };

  const issues: ReleaseIssue[] = rows.map((r) => {
    const k = String(r.jira_issue_id);
    const f = fBy.get(k) ?? { status: [], resolution: [] };
    const input: IssueInput = { jiraIssueId: k, key: r.issue_key, summary: r.summary, projectKey: r.project_key, createdAt: r.created_date?.toISOString() ?? null, assigneeId: r.assignee_id, coverage: covBy.get(k) ?? "none", sprintEvents: [], currentInSprint: false, status: f.status, resolution: f.resolution, points: [], currentStatus: r.status_name, currentPoints: r.story_point };
    const st = currentDelivery(input, cls, now.toISOString());
    const defect = DEFECT_TYPE.test(r.type_name ?? "");
    return { key: r.issue_key, summary: r.summary, type: r.type_name, severity: r.severity_name, status: st.status, resolution: st.resolution, delivery: st.delivery, coverage: input.coverage, defect, critical: defect && CRITICAL.test(r.severity_name ?? "") };
  });

  const count = (d: string) => issues.filter((i) => i.delivery === d).length;
  const scopeCounts = { total: issues.length, delivered: count("delivered"), cancelled: count("cancelled"), notDone: count("not_done"), undetermined: issues.filter((i) => ["ambiguous", "unknown", "unavailable"].includes(i.delivery)).length };
  const isOpen = (i: ReleaseIssue) => i.delivery !== "delivered" && i.delivery !== "cancelled";
  const defects = issues.filter((i) => i.defect);
  const sev = new Map<string, SeverityRow>();
  for (const d of defects) {
    const key = d.severity ?? "No severity";
    const row = sev.get(key) ?? { severity: key, open: 0, closed: 0 };
    if (isOpen(d)) row.open++; else row.closed++;
    sev.set(key, row);
  }
  const criticalOpen = defects.filter((d) => d.critical && isOpen(d)).length;

  // Scope changes, as OBSERVED by this app. The first capture of a version marks the start; later arrivals and departures are changes.
  const [obs] = await prisma.$queryRaw<Array<{ since: Date | null; added: bigint; removed: bigint }>>(Prisma.sql`
    SELECT min(m.first_seen_at) since,
           count(*) FILTER (WHERE m.first_seen_at > (SELECT min(first_seen_at) + interval '1 day' FROM jira_issue_versions WHERE jira_version_id = ${versionId})) added,
           count(*) FILTER (WHERE NOT m.is_current) removed
    FROM jira_issue_versions m
    JOIN jira_issue_identity ident ON ident.jira_issue_id = m.jira_issue_id
    JOIN jira_issues ji ON ji.issue_key = ident.issue_key
    WHERE m.jira_version_id = ${versionId} AND ${scopeSql(scope)}`);

  const qa = await loadQa(scope, versionId);
  const [sync] = await prisma.$queryRaw<Array<{ finished_at: Date | null }>>`SELECT max(finished_at) finished_at FROM jira_sync_runs WHERE status = 'success'`;
  const syncAgeHours = sync?.finished_at ? (now.getTime() - sync.finished_at.getTime()) / 3_600_000 : null;
  const versionStale = (now.getTime() - v.last_seen_at.getTime()) / 3_600_000 > VERSION_STALE_HOURS;

  const readiness = assessReadiness({
    scope: scopeCounts, criticalOpen, visibility: partlyVisible ? "partial" : "full",
    qa: qa.evidence, freshness: { syncAgeHours, maxAgeHours: DEFAULT_MAX_SYNC_AGE_HOURS }, versionDataStale: versionStale,
  });

  return {
    version: { versionId: v.id, projectKey: v.project_key, name: v.name, released: v.released, archived: v.archived, startDate: v.start_date?.toISOString().slice(0, 10) ?? null, jiraReleaseDate: v.release_date?.toISOString().slice(0, 10) ?? null, plannedReleaseDate: !v.released && v.release_date ? v.release_date.toISOString().slice(0, 10) : null },
    deployment: deploymentOf(qa.view),
    issues, scope: scopeCounts, defects: { total: defects.length, open: defects.filter(isOpen).length, criticalOpen, bySeverity: [...sev.values()].sort((a, b) => b.open - a.open || a.severity.localeCompare(b.severity)) },
    scopeChanges: { observedSince: obs?.since?.toISOString() ?? null, addedSinceCapture: Number(obs?.added ?? 0), removedSinceCapture: Number(obs?.removed ?? 0), note: "Observed by this app since it began capturing this version. Jira's own fixVersion history is not captured, so earlier changes are unknown." },
    partlyVisible, qa: qa.view, readiness,
    data: { lastSyncAt: sync?.finished_at?.toISOString() ?? null, syncAgeHours, versionLastSeenAt: v.last_seen_at.toISOString(), historyComplete: issues.filter((i) => i.coverage === "complete").length, historyIncomplete: issues.filter((i) => i.coverage !== "complete").length },
  };
}

/** Actual deployment evidence. Jira's version "released" flag and release date are not proof of a deployment, so they are never used here. */
export function deploymentOf(qa: QaView): ReleaseDetail["deployment"] {
  if (qa.access === "restricted") return { status: "restricted", date: null, source: null, note: "Deployment evidence comes from QA reports, which are outside your visibility." };
  if (qa.linked && qa.releasedOn) return { status: "available", date: qa.releasedOn, source: "Test Completion Report", note: "The go-live date recorded in the linked Test Completion Report. Jira does not record deployments." };
  return { status: "unavailable", date: null, source: null, note: "No deployment date is recorded. Jira does not record deployments, and no linked Test Completion Report gives one." };
}

/** QA evidence for a version. ONLY for unrestricted viewers; for everyone else nothing is read from the report at all. */
async function loadQa(scope: Scope, versionId: number): Promise<{ view: QaView; evidence: QaEvidence }> {
  if (scope.allowed !== null) return { view: { access: "restricted" }, evidence: { access: "restricted" } };
  const [r] = await prisma.$queryRaw<Array<{ id: number; project_key: string; release: string; released_on: Date | null; report: unknown; test_types: unknown }>>`
    SELECT t.id, t.project_key, t.release, t.released_on, t.report, t.test_types
    FROM jira_version_report_links l JOIN test_reports t ON t.id = l.test_report_id WHERE l.jira_version_id = ${versionId}`;
  if (!r) return { view: { access: "granted", linked: false }, evidence: { access: "granted", linked: false } };
  const rep = (r.report && typeof r.report === "object" ? r.report : {}) as Record<string, unknown>;
  const arr = (v: unknown): Array<Record<string, unknown>> => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const DECISIONS = ["Pending", "Approved", "Approved with conditions", "Rejected"];
  const TEST_STATUS = ["Not Started", "In Progress", "Completed", "Blocked"];
  const RESULTS = ["", "Met", "Partially met", "Not met"];
  const OVERALL = ["", "Pass", "Conditional Pass", "Fail"];
  const signoffs = arr(rep.signoffs).map((s) => ({ name: str(s.name), role: str(s.role), decision: DECISIONS.includes(str(s.decision)) ? str(s.decision) : "Pending", date: str(s.date) }));
  const testTypes = arr(r.test_types).map((t) => ({ name: str(t.name), status: TEST_STATUS.includes(str(t.status)) ? str(t.status) : "Not Started" }));
  const exitCriteria = arr(rep.exitCriteria).map((c) => ({ criterion: str(c.criterion), result: RESULTS.includes(str(c.result)) ? str(c.result) : "" }));
  const overallStatus = OVERALL.includes(str(rep.overallStatus)) ? str(rep.overallStatus) : "";
  return {
    view: { access: "granted", linked: true, reportId: r.id, release: r.release, projectKey: r.project_key, releasedOn: r.released_on ? r.released_on.toISOString().slice(0, 10) : null, overallStatus, signoffs, testTypes, exitCriteria },
    evidence: { access: "granted", linked: true, overallStatus: overallStatus as "" | "Pass" | "Conditional Pass" | "Fail", signoffs: signoffs.map((s) => ({ decision: s.decision as "Pending" | "Approved" | "Approved with conditions" | "Rejected" })), testTypes: testTypes.map((t) => ({ status: t.status as "Not Started" | "In Progress" | "Completed" | "Blocked" })), exitCriteria: exitCriteria.map((c) => ({ result: c.result as "" | "Met" | "Partially met" | "Not met" })) },
  };
}

export type ReleaseSummary = { versionId: number; projectKey: string; name: string; released: boolean; jiraReleaseDate: string | null; total: number; delivered: number; openDefects: number; criticalOpen: number; verdict: string };

/** Compact side-by-side comparison of the most recent versions in the viewer's scope. */
export async function loadReleaseComparison(scope: Scope, project: string | null, count = 6, now = new Date()): Promise<ReleaseSummary[]> {
  const versions = (await loadVersionList(scope, project, count)).reverse();
  const out: ReleaseSummary[] = [];
  for (const v of versions) {
    const d = await loadReleaseDetail(scope, v.versionId, now);
    if (d) out.push({ versionId: v.versionId, projectKey: v.projectKey, name: v.name, released: v.released, jiraReleaseDate: v.jiraReleaseDate, total: d.scope.total, delivered: d.scope.delivered, openDefects: d.defects.open, criticalOpen: d.defects.criticalOpen, verdict: d.readiness.verdict });
  }
  return out;
}

// ---- Explicit version <-> report links (admin) -----------------------------------------------------------------------------

export class LinkError extends Error {}

export async function setVersionReportLink(userId: number, versionId: number, reportId: number | null): Promise<void> {
  const [v] = await prisma.$queryRaw<Array<{ id: number }>>`SELECT jira_version_id id FROM jira_versions WHERE jira_version_id = ${versionId}`;
  if (!v) throw new LinkError("Unknown version.");
  if (reportId === null) {
    await prisma.$executeRaw`DELETE FROM jira_version_report_links WHERE jira_version_id = ${versionId}`;
  } else {
    const [r] = await prisma.$queryRaw<Array<{ id: number }>>`SELECT id FROM test_reports WHERE id = ${reportId}`;
    if (!r) throw new LinkError("Unknown report.");
    await prisma.$executeRaw`
      INSERT INTO jira_version_report_links (jira_version_id, test_report_id, linked_by_user_id, linked_at) VALUES (${versionId}, ${reportId}, ${userId}, now())
      ON CONFLICT (jira_version_id) DO UPDATE SET test_report_id = EXCLUDED.test_report_id, linked_by_user_id = EXCLUDED.linked_by_user_id, linked_at = EXCLUDED.linked_at`;
  }
  await prisma.auditLog.create({ data: { userId, action: reportId === null ? "release.report_unlinked" : "release.report_linked", resourceType: "jira_version", resourceId: String(versionId), details: JSON.stringify({ versionId, reportId }) } });
}

export async function listLinkables(): Promise<{ versions: Array<{ versionId: number; projectKey: string; name: string; reportId: number | null }>; reports: Array<{ id: number; projectKey: string; release: string }> }> {
  const versions = await prisma.$queryRaw<Array<{ id: number; project_key: string; name: string; report_id: number | null }>>`
    SELECT v.jira_version_id id, v.project_key, v.name, l.test_report_id report_id FROM jira_versions v LEFT JOIN jira_version_report_links l ON l.jira_version_id = v.jira_version_id
    WHERE NOT v.archived ORDER BY v.release_date DESC NULLS LAST, v.jira_version_id DESC LIMIT 300`;
  const reports = await prisma.$queryRaw<Array<{ id: number; project_key: string; release: string }>>`SELECT id, project_key, release FROM test_reports ORDER BY updated_at DESC LIMIT 300`;
  return { versions: versions.map((v) => ({ versionId: v.id, projectKey: v.project_key, name: v.name, reportId: v.report_id })), reports: reports.map((r) => ({ id: r.id, projectKey: r.project_key, release: r.release })) };
}
