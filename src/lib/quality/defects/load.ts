import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import type { QualityMappings } from "../mappings";
import { issueScopeSql, type QualityScope } from "../scope";
import type { ClassificationInput, DefectInput, HistoryCoverage, ReleaseInput } from "./engine";

// Scoped loader for defect intelligence. AUTHORIZATION IS IN SQL: a defect reaches the engine only when its assignee is in the viewer's scope
// (the same assignee scope Phase 3 uses), and a linked test issue counts as evidence only when it is visible too. Rows are capped; a truncated
// load is flagged so every figure downgrades to incomplete.

export const DEFECT_CAP = 20_000;
const CHUNK = 5000;
const chunks = <T,>(xs: T[], n = CHUNK): T[][] => { const out: T[][] = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; };
const splitLabels = (raw: string | null): string[] => (raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : []);
const lower = (xs: string[]) => [...new Set(xs.map((x) => x.trim().toLowerCase()))];

export type DefectFilters = { project: string | null; squad: string | null; release: number | null };
export type DefectOptions = { projects: string[]; squads: string[]; releases: { id: number; name: string; projectKey: string | null }[] };
export type LoadedDefects = {
  defects: DefectInput[]; options: DefectOptions; categories: Record<string, string>; releases: ReleaseInput[];
  truncated: boolean; hiddenEvidence: boolean;
};

type Row = {
  issue_key: string; summary: string | null; created_date: Date | null; resolution_date: Date | null; parent_key: string | null; labels: string | null;
  project_key: string | null; status_name: string | null; severity: string | null; service: string | null; assignee_name: string | null; squad: string | null;
  jira_issue_id: bigint | null; history_status: string | null;
};

const PROJECT_KEY = /^[A-Za-z][A-Za-z0-9_]{1,19}$/;
export const cleanProjectKey = (v: string | null | undefined): string | null => (v && PROJECT_KEY.test(v) ? v.toUpperCase() : null);

export async function loadStatusCategories(): Promise<Record<string, string>> {
  const rows = await prisma.$queryRaw<Array<{ name: string; status_category: string | null }>>`SELECT name, status_category FROM jira_statuses WHERE deleted_at IS NULL`;
  const out: Record<string, string> = {};
  for (const r of rows) if (r.status_category) out[r.name.trim().toLowerCase()] = r.status_category.toLowerCase();
  return out;
}

/**
 * Every visible defect (mapped defect type, not deleted, in the viewer's assignee scope) with its history, links, classification and releases,
 * then narrowed by the project / squad / release filters. Filter options come from the visible set BEFORE narrowing, so they never offer
 * anything the viewer cannot see.
 */
export async function loadDefects(scope: QualityScope, mappings: QualityMappings, filters: DefectFilters, categories?: Record<string, string>): Promise<LoadedDefects> {
  const cats = categories ?? (await loadStatusCategories());
  const empty: LoadedDefects = { defects: [], options: { projects: [], squads: [], releases: [] }, categories: cats, releases: [], truncated: false, hiddenEvidence: false };
  if (mappings.defect_type.length === 0) return empty;

  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT ji.issue_key, ji.summary, ji.created_date, ji.resolution_date, ji.parent_key, ji.labels,
           p.project_key, st.name status_name, sev.name severity, sv.name service, u.name assignee_name, u.squad,
           ident.jira_issue_id, cov.status history_status
    FROM jira_issues ji
    JOIN jira_issue_types it ON it.id = ji.issue_type_id
    LEFT JOIN jira_projects p ON p.id = ji.project_id
    LEFT JOIN jira_statuses st ON st.id = ji.status_id
    LEFT JOIN jira_severities sev ON sev.id = ji.severity_id
    LEFT JOIN jira_services sv ON sv.id = ji.service_id
    LEFT JOIN jira_users u ON u.id = ji.assignee_id
    LEFT JOIN LATERAL (SELECT i.jira_issue_id FROM jira_issue_identity i WHERE i.issue_key = ji.issue_key ORDER BY i.last_seen_at DESC, i.jira_issue_id DESC LIMIT 1) ident ON TRUE
    LEFT JOIN jira_issue_history_coverage cov ON cov.jira_issue_id = ident.jira_issue_id
    WHERE ji.deleted_at IS NULL AND lower(it.name) = ANY(${lower(mappings.defect_type)}::text[]) AND ${issueScopeSql(scope)}
    ORDER BY ji.issue_key
    LIMIT ${DEFECT_CAP + 1}`);
  const truncated = rows.length > DEFECT_CAP;
  const visible = truncated ? rows.slice(0, DEFECT_CAP) : rows;
  if (visible.length === 0) return empty;
  const keys = visible.map((r) => r.issue_key);
  const completeIds = visible.filter((r) => r.history_status === "complete" && r.jira_issue_id !== null).map((r) => r.jira_issue_id as bigint);

  // changelog events: only complete histories are ever read (a partial history is never used to infer a transition)
  const status = new Map<string, Array<{ at: Date; from: string | null; to: string | null }>>();
  const resolution = new Map<string, Array<{ at: Date; to: string | null }>>();
  for (const ids of chunks(completeIds)) {
    const ev = await prisma.$queryRaw<Array<{ jira_issue_id: bigint; field_key: string; from_value: string | null; to_value: string | null; event_at: Date }>>`
      SELECT jira_issue_id, field_key, from_value, to_value, event_at FROM jira_issue_field_events
      WHERE jira_issue_id = ANY(${ids}::bigint[]) AND field_key IN ('status', 'resolution') ORDER BY event_at, history_id, item_index`;
    for (const e of ev) {
      const k = String(e.jira_issue_id);
      if (e.field_key === "status") (status.get(k) ?? status.set(k, []).get(k)!).push({ at: e.event_at, from: e.from_value, to: e.to_value });
      else (resolution.get(k) ?? resolution.set(k, []).get(k)!).push({ at: e.event_at, to: e.to_value });
    }
  }

  // links: "found by" (the other end must be a visible test / test-execution issue) and incident links
  const foundBy = new Map<string, Set<string>>();
  const incident = new Set<string>();
  let hiddenEvidence = false;
  const linkTypes = lower([...mappings.link_defect_found, ...mappings.link_incident]);
  if (linkTypes.length > 0) {
    const keySet = new Set(keys);
    const testTypes = lower([...mappings.test_type, ...mappings.test_execution_type]);
    const found = new Set(lower(mappings.link_defect_found)), inc = new Set(lower(mappings.link_incident));
    const edges: Array<{ defect: string; other: string; type: string }> = [];
    for (const ks of chunks(keys)) {
      const links = await prisma.$queryRaw<Array<{ from_key: string; to_key: string; link_type: string }>>`
        SELECT from_key, to_key, link_type FROM jira_issue_links WHERE (from_key = ANY(${ks}::text[]) OR to_key = ANY(${ks}::text[])) AND lower(link_type) = ANY(${linkTypes}::text[])`;
      for (const l of links) {
        const t = l.link_type.trim().toLowerCase();
        if (keySet.has(l.from_key)) edges.push({ defect: l.from_key, other: l.to_key, type: t });
        if (keySet.has(l.to_key) && l.to_key !== l.from_key) edges.push({ defect: l.to_key, other: l.from_key, type: t });
      }
    }
    for (const e of edges) if (inc.has(e.type)) incident.add(e.defect);
    const candidates = [...new Set(edges.filter((e) => found.has(e.type)).map((e) => e.other))];
    const okOther = new Set<string>();
    if (candidates.length > 0 && testTypes.length > 0) {
      for (const ks of chunks(candidates)) {
        const others = await prisma.$queryRaw<Array<{ issue_key: string; visible: boolean }>>(Prisma.sql`
          SELECT ji.issue_key, (${issueScopeSql(scope)}) AS visible
          FROM jira_issues ji JOIN jira_issue_types it ON it.id = ji.issue_type_id
          WHERE ji.issue_key = ANY(${ks}::text[]) AND ji.deleted_at IS NULL AND lower(it.name) = ANY(${testTypes}::text[])`);
        for (const o of others) { if (o.visible) okOther.add(o.issue_key); else hiddenEvidence = true; }
      }
    }
    for (const e of edges) if (found.has(e.type) && okOther.has(e.other)) (foundBy.get(e.defect) ?? foundBy.set(e.defect, new Set()).get(e.defect)!).add(e.other);
  }

  // current classifications
  const cls = new Map<string, ClassificationInput>();
  for (const ks of chunks(keys)) {
    for (const c of await prisma.qualityDefectClassification.findMany({ where: { defectKey: { in: ks }, supersededAt: null } })) {
      cls.set(c.defectKey, { id: c.id, stage: c.stage as ClassificationInput["stage"], productionImpact: c.productionImpact as ClassificationInput["productionImpact"], releaseVersionId: c.releaseVersionId, basis: c.basis, decidedAt: c.decidedAt });
    }
  }

  // release association: a release link (fix_version evidence also needs the CURRENT fix-version row), never a guess
  const assoc = new Map<string, Set<number>>();
  const idByKey = new Map(visible.filter((r) => r.jira_issue_id !== null).map((r) => [r.issue_key, r.jira_issue_id as bigint]));
  const currentVersion = new Set<string>();
  const ids = [...idByKey.values()];
  for (const c of chunks(ids)) {
    for (const v of await prisma.jiraIssueVersion.findMany({ where: { jiraIssueId: { in: c }, isCurrent: true }, select: { jiraIssueId: true, jiraVersionId: true } })) currentVersion.add(`${v.jiraIssueId}:${v.jiraVersionId}`);
  }
  for (const ks of chunks(keys)) {
    for (const l of await prisma.qualityReleaseLink.findMany({ where: { refKind: "defect", refKey: { in: ks }, evidence: { in: ["fix_version", "link", "explicit"] } }, select: { refKey: true, releaseVersionId: true, evidence: true } })) {
      if (l.evidence === "fix_version") {
        const id = idByKey.get(l.refKey);
        if (id === undefined || !currentVersion.has(`${id}:${l.releaseVersionId}`)) continue;
      }
      (assoc.get(l.refKey) ?? assoc.set(l.refKey, new Set()).get(l.refKey)!).add(l.releaseVersionId);
    }
  }

  const all: DefectInput[] = visible.map((r) => {
    const id = r.jira_issue_id === null ? null : String(r.jira_issue_id);
    const hist = (r.history_status === "complete" || r.history_status === "partial" || r.history_status === "unavailable" ? r.history_status : "none") as HistoryCoverage;
    return {
      key: r.issue_key, summary: r.summary, projectKey: r.project_key, squad: r.squad, assigneeName: r.assignee_name,
      createdAt: r.created_date, resolutionDate: r.resolution_date, statusName: r.status_name, severity: r.severity, parentKey: r.parent_key, service: r.service, labels: splitLabels(r.labels),
      history: hist, statusEvents: id ? status.get(id) ?? [] : [], resolutionEvents: id ? resolution.get(id) ?? [] : [],
      foundByKeys: [...(foundBy.get(r.issue_key) ?? [])], incidentLink: incident.has(r.issue_key), classification: cls.get(r.issue_key) ?? null, releaseIds: [...(assoc.get(r.issue_key) ?? [])],
    };
  });

  // releases that have at least one visible associated defect; names/projects only
  const relIds = [...new Set(all.flatMap((d) => d.releaseIds))];
  const versions = relIds.length === 0 ? [] : await prisma.jiraVersion.findMany({ where: { jiraVersionId: { in: relIds } }, select: { jiraVersionId: true, name: true, projectKey: true, released: true, releaseDate: true } });
  const options: DefectOptions = {
    projects: [...new Set(all.map((d) => d.projectKey).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b)),
    squads: [...new Set(all.map((d) => d.squad).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b)),
    releases: versions.map((v) => ({ id: v.jiraVersionId, name: v.name, projectKey: v.projectKey })).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id),
  };

  const defects = all.filter((d) => (!filters.project || d.projectKey === filters.project) && (!filters.squad || d.squad === filters.squad) && (filters.release === null || d.releaseIds.includes(filters.release)));
  const used = new Set(defects.flatMap((d) => d.releaseIds));
  const need = versions.filter((v) => used.has(v.jiraVersionId));
  const delivered = await deliveredRequirements(scope, mappings, need.map((v) => v.jiraVersionId), filters, cats);
  const releases: ReleaseInput[] = need.map((v) => ({
    id: v.jiraVersionId, name: v.name, projectKey: v.projectKey, released: v.released, releaseDate: v.releaseDate,
    deliveredRequirements: delivered.reason ? null : delivered.counts.get(v.jiraVersionId) ?? 0, requirementReason: delivered.reason,
  }));
  return { defects, options, categories: cats, releases, truncated, hiddenEvidence };
}

/** Delivered requirement-type issues per fix version (status category Done, status not in the cancel family), visible to the viewer. A count of zero is reported as Unknown by the engine (nothing to divide by). */
async function deliveredRequirements(scope: QualityScope, mappings: QualityMappings, versionIds: number[], filters: DefectFilters, cats: Record<string, string>): Promise<{ counts: Map<number, number>; reason: string | null }> {
  if (mappings.requirement_type.length === 0) return { counts: new Map(), reason: "No issue type is mapped as a requirement, so there is no denominator for defect density." };
  const counts = new Map<number, number>();
  if (versionIds.length === 0) return { counts, reason: null };
  const doneNames = Object.entries(cats).filter(([, c]) => c === "done").map(([n]) => n);
  if (doneNames.length === 0) return { counts, reason: "No status is known to be Done, so delivered requirements cannot be counted." };
  const rows = await prisma.$queryRaw<Array<{ version_id: number; n: bigint }>>(Prisma.sql`
    SELECT iv.jira_version_id version_id, count(DISTINCT ji.issue_key) n
    FROM jira_issue_versions iv
    JOIN jira_issue_identity ident ON ident.jira_issue_id = iv.jira_issue_id
    JOIN jira_issues ji ON ji.issue_key = ident.issue_key
    JOIN jira_issue_types it ON it.id = ji.issue_type_id
    JOIN jira_statuses st ON st.id = ji.status_id
    LEFT JOIN jira_projects p ON p.id = ji.project_id
    LEFT JOIN jira_users u ON u.id = ji.assignee_id
    WHERE iv.is_current AND iv.jira_version_id = ANY(${versionIds}::int[]) AND ji.deleted_at IS NULL
      AND lower(it.name) = ANY(${lower(mappings.requirement_type)}::text[])
      AND lower(st.name) = ANY(${doneNames}::text[])
      AND lower(st.name) <> ALL(${["won't do", "wont do", "won't fix", "wont fix", "cannot reproduce", "duplicate", "cancelled", "canceled", "declined", "rejected", "obsolete", "invalid", "incomplete", "not a bug", "abandoned"]}::text[])
      AND ${issueScopeSql(scope)}
      AND (${filters.project}::text IS NULL OR p.project_key = ${filters.project})
      AND (${filters.squad}::text IS NULL OR u.squad = ${filters.squad})
    GROUP BY iv.jira_version_id`);
  for (const r of rows) counts.set(r.version_id, Number(r.n));
  return { counts, reason: null };
}

