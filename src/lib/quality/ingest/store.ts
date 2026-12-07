import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { isExcludedStatus } from "@/lib/performance/issues";
import type { PerfConfig } from "@/lib/performance/config";
import { norm, type QualityMappings } from "../mappings";
import type { QualityDataset } from "../types";
import type { IssueFacts, LinkRow, RefDerivation, SnapshotRow } from "./derive";

// Database side of evidence materialisation. Reads only tables the application already has; writes only quality_* tables. All writes are
// idempotent upserts keyed on stable keys (see the unique indexes), so a replay changes nothing but last_seen_at / last_run_id.

const lowerList = (xs: string[]) => xs.map(norm);

// ---------------------------------------------------------------------------------------------------------------- loaders

export type LinkRowDb = LinkRow & { id: number };
/** Links of a mapped link type, ascending by id after the cursor. Cost: one indexed range scan. */
export async function loadLinkBatch(m: QualityMappings, afterId: number, limit: number): Promise<LinkRowDb[]> {
  const types = lowerList(m.link_tests);
  if (types.length === 0) return [];
  const rows = await prisma.$queryRaw<{ id: number; from_key: string; to_key: string; link_type: string }[]>`
    select id, from_key, to_key, link_type from jira_issue_links where id > ${afterId} and lower(btrim(link_type)) = any(${types}::text[]) order by id limit ${limit}`;
  return rows.map((r) => ({ id: r.id, fromKey: r.from_key, toKey: r.to_key, linkType: r.link_type }));
}

/** Facts of the issues in `keys` (deleted issues count as missing). The resolution name comes from the changelog and is read only for execution types. */
export async function loadFacts(keys: string[], m: QualityMappings, cfg: PerfConfig, negativeResolutions: string[] = []): Promise<Map<string, IssueFacts>> {
  const out = new Map<string, IssueFacts>();
  if (keys.length === 0) return out;
  const rows = await prisma.$queryRaw<{ issue_key: string; type_name: string | null; status_name: string | null; status_category: string | null; resolution_date: Date | null }[]>`
    select ji.issue_key, it.name type_name, st.name status_name, st.status_category, ji.resolution_date
    from jira_issues ji left join jira_issue_types it on it.id = ji.issue_type_id left join jira_statuses st on st.id = ji.status_id
    where ji.issue_key = any(${keys}::text[]) and ji.deleted_at is null`;
  const execKeys: string[] = [];
  for (const r of rows) {
    out.set(r.issue_key, { key: r.issue_key, typeName: r.type_name, statusName: r.status_name, statusCategory: r.status_category, resolution: null, resolutionDate: r.resolution_date, statusExcluded: !!r.status_name && isExcludedStatus(r.status_name, cfg) });
    if (r.type_name && m.test_execution_type.some((x) => norm(x) === norm(r.type_name as string))) execKeys.push(r.issue_key);
  }
  if (execKeys.length) {
    const res = await prisma.$queryRaw<{ issue_key: string; to_value: string | null }[]>`
      select distinct on (i.issue_key) i.issue_key, e.to_value
      from jira_issue_field_events e join jira_issue_identity i on i.jira_issue_id = e.jira_issue_id
      where i.issue_key = any(${execKeys}::text[]) and e.field_key = 'resolution'
      order by i.issue_key, e.event_at desc, e.history_id desc, e.item_index desc`;
    for (const r of res) { const f = out.get(r.issue_key); if (f) f.resolution = r.to_value; }
    const negatives = negativeResolutions.map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (negatives.length) {
      // explicit negative evidence anywhere in the resolution history (a later cleared resolution does not erase it)
      const neg = await prisma.$queryRaw<{ issue_key: string }[]>`
        select distinct i.issue_key from jira_issue_field_events e join jira_issue_identity i on i.jira_issue_id = e.jira_issue_id
        where i.issue_key = any(${execKeys}::text[]) and e.field_key = 'resolution' and lower(btrim(e.to_value)) = any(${negatives}::text[])`;
      for (const r of neg) { const f = out.get(r.issue_key); if (f) f.negativeResolutionSeen = true; }
    }
  }
  return out;
}

export type VersionRowDb = { issueId: bigint; versionId: number; issueKey: string; kind: "defect" | "test_execution"; cursor: string };
/** Current fix-version rows of mapped defect / test-execution issues, ascending by (issue id, version id) after the cursor "issueId:versionId". */
export async function loadVersionBatch(m: QualityMappings, after: string | null, limit: number): Promise<VersionRowDb[]> {
  const defect = lowerList(m.defect_type), exec = lowerList(m.test_execution_type);
  const types = [...defect, ...exec];
  if (types.length === 0) return [];
  const [aId, aVer] = (after ?? "0:0").split(":");
  const rows = await prisma.$queryRaw<{ jira_issue_id: bigint; jira_version_id: number; issue_key: string; type_name: string }[]>`
    select m.jira_issue_id, m.jira_version_id, i.issue_key, it.name type_name
    from jira_issue_versions m
    join jira_issue_identity i on i.jira_issue_id = m.jira_issue_id
    join jira_issues ji on ji.issue_key = i.issue_key and ji.deleted_at is null
    join jira_issue_types it on it.id = ji.issue_type_id
    where m.is_current and lower(btrim(it.name)) = any(${types}::text[]) and (m.jira_issue_id, m.jira_version_id) > (${aId}::bigint, ${Number(aVer)}::int)
    order by m.jira_issue_id, m.jira_version_id limit ${limit}`;
  return rows.map((r) => ({ issueId: r.jira_issue_id, versionId: r.jira_version_id, issueKey: r.issue_key, kind: defect.includes(norm(r.type_name)) ? "defect" : "test_execution", cursor: `${r.jira_issue_id}:${r.jira_version_id}` }));
}

export async function loadReportBatch(afterId: number, limit: number) {
  return prisma.testReport.findMany({ where: { id: { gt: afterId } }, orderBy: { id: "asc" }, take: limit, select: { id: true, report: true } });
}

// ---------------------------------------------------------------------------------------------------------------- sinks (real and dry)

export type SinkCtx = { runId: number | null; now: Date };
export type Sink = {
  ref(r: Extract<RefDerivation, { ok: true }>, ctx: SinkCtx): Promise<"created" | "seen">;
  releaseLink(versionId: number, kind: "defect" | "test_execution", key: string, ctx: SinkCtx): Promise<"created" | "seen">;
  snapshot(s: SnapshotRow): Promise<"created" | "seen">;
};

export const realSink: Sink = {
  async ref(r, ctx) {
    // executed_at is set once (coalesce keeps the stored value) and is never cleared, even when the state later moves back.
    const rows = await prisma.$queryRaw<{ inserted: boolean }[]>`
      insert into quality_evidence_refs (subject_key, source_key, evidence_kind, link_type, state, executed_at, first_seen_at, last_seen_at, last_run_id)
      values (${r.subjectKey}, ${r.sourceKey}, ${r.evidenceKind}, ${r.linkType}, ${r.state}, ${r.executedAt}, ${ctx.now}, ${ctx.now}, ${ctx.runId})
      on conflict (source_key, subject_key, evidence_kind) do update set link_type = excluded.link_type, state = excluded.state,
        executed_at = coalesce(quality_evidence_refs.executed_at, excluded.executed_at), last_seen_at = excluded.last_seen_at, last_run_id = excluded.last_run_id
      returning (xmax = 0) as inserted`;
    return rows[0]?.inserted ? "created" : "seen";
  },
  async releaseLink(versionId, kind, key, ctx) {
    const rows = await prisma.$queryRaw<{ id: number }[]>`
      insert into quality_release_links (release_version_id, ref_kind, ref_key, evidence, created_at) values (${versionId}, ${kind}, ${key}, 'fix_version', ${ctx.now})
      on conflict (release_version_id, ref_kind, ref_key) do nothing returning id`;
    return rows.length ? "created" : "seen";
  },
  async snapshot(s) {
    const rows = await prisma.$queryRaw<{ id: number }[]>`
      insert into quality_execution_snapshots (scope_kind, scope_ref, test_type, taken_at, planned, executed, passed, failed, blocked, skipped, evidence, source)
      values (${s.scopeKind}, ${s.scopeRef}, ${s.testType}, ${s.takenAt}::date, ${s.planned}, ${s.executed}, null, null, null, null, ${s.evidence}, ${s.source})
      on conflict (scope_kind, scope_ref, test_type, taken_at) do nothing returning id`;
    return rows.length ? "created" : "seen";
  },
};

/** Dry run: reports whether each row WOULD be created, and writes nothing. */
export const dryRunSink: Sink = {
  async ref(r) {
    const [x] = await prisma.$queryRaw<{ n: bigint }[]>`select count(*) n from quality_evidence_refs where source_key = ${r.sourceKey} and subject_key = ${r.subjectKey} and evidence_kind = ${r.evidenceKind}`;
    return Number(x.n) ? "seen" : "created";
  },
  async releaseLink(versionId, kind, key) {
    const [x] = await prisma.$queryRaw<{ n: bigint }[]>`select count(*) n from quality_release_links where release_version_id = ${versionId} and ref_kind = ${kind} and ref_key = ${key}`;
    return Number(x.n) ? "seen" : "created";
  },
  async snapshot(s) {
    const [x] = await prisma.$queryRaw<{ n: bigint }[]>`select count(*) n from quality_execution_snapshots where scope_kind = ${s.scopeKind} and scope_ref = ${s.scopeRef} and test_type = ${s.testType} and taken_at = ${s.takenAt}::date`;
    return Number(x.n) ? "seen" : "created";
  },
};

// ---------------------------------------------------------------------------------------------------------------- coverage

export type CoveragePatch = { status: "complete" | "partial" | "failed" | "unavailable"; coveredFrom?: Date | null; coveredTo?: Date | null; lastSuccessAt?: Date | null; lastAttemptAt: Date; itemCount: number; note: string | null };

export const getCoverage = (scopeKey: string, dataset: QualityDataset) => prisma.qualitySourceCoverage.findUnique({ where: { scopeKey_dataset: { scopeKey, dataset } } });

export async function upsertCoverage(scopeKey: string, dataset: QualityDataset, p: CoveragePatch): Promise<void> {
  const note = p.note ? p.note.slice(0, 300) : null;
  const data = { status: p.status, lastAttemptAt: p.lastAttemptAt, itemCount: p.itemCount, note, ...(p.coveredFrom !== undefined ? { coveredFrom: p.coveredFrom } : {}), ...(p.coveredTo !== undefined ? { coveredTo: p.coveredTo } : {}), ...(p.lastSuccessAt !== undefined ? { lastSuccessAt: p.lastSuccessAt } : {}) };
  await prisma.qualitySourceCoverage.upsert({ where: { scopeKey_dataset: { scopeKey, dataset } }, create: { scopeKey, dataset, ...data }, update: data });
}

const projectOf = Prisma.sql`split_part(ji.issue_key, '-', 1)`;
export type CountByProject = Map<string, number>;

/** Issues of the mapped types, per project key (the issue-key prefix). Also the total. */
export async function countIssuesByProject(types: string[]): Promise<{ total: number; byProject: CountByProject }> {
  const t = lowerList(types);
  if (t.length === 0) return { total: 0, byProject: new Map() };
  const rows = await prisma.$queryRaw<{ p: string; n: bigint }[]>(Prisma.sql`
    select ${projectOf} p, count(*) n from jira_issues ji join jira_issue_types it on it.id = ji.issue_type_id
    where ji.deleted_at is null and lower(btrim(it.name)) = any(${t}::text[]) group by 1 order by 2 desc, 1 limit 200`);
  const [tot] = await prisma.$queryRaw<{ n: bigint }[]>`select count(*) n from jira_issues ji join jira_issue_types it on it.id = ji.issue_type_id where ji.deleted_at is null and lower(btrim(it.name)) = any(${t}::text[])`;
  return { total: Number(tot.n), byProject: new Map(rows.map((r) => [r.p, Number(r.n)])) };
}

/** Evidence refs per source project, optionally only one kind. */
export async function countRefsByProject(kind: "test_execution" | null): Promise<{ total: number; byProject: CountByProject }> {
  const rows = await prisma.$queryRaw<{ p: string; n: bigint }[]>`
    select split_part(source_key, '-', 1) p, count(*) n from quality_evidence_refs where (${kind}::text is null or evidence_kind = ${kind}) group by 1 order by 2 desc, 1 limit 200`;
  const [tot] = await prisma.$queryRaw<{ n: bigint }[]>`select count(*) n from quality_evidence_refs where (${kind}::text is null or evidence_kind = ${kind})`;
  return { total: Number(tot.n), byProject: new Map(rows.map((r) => [r.p, Number(r.n)])) };
}

/** History coverage of the mapped defect issues: complete only when EVERY defect issue has a complete changelog capture. */
export async function defectHistory(defectTypes: string[]): Promise<{ total: number; complete: number }> {
  const t = lowerList(defectTypes);
  if (t.length === 0) return { total: 0, complete: 0 };
  const [r] = await prisma.$queryRaw<{ total: bigint; complete: bigint }[]>`
    select count(*) total, count(*) filter (where exists (select 1 from jira_issue_identity i join jira_issue_history_coverage c on c.jira_issue_id = i.jira_issue_id where i.issue_key = ji.issue_key and c.status = 'complete')) complete
    from jira_issues ji join jira_issue_types it on it.id = ji.issue_type_id where ji.deleted_at is null and lower(btrim(it.name)) = any(${t}::text[])`;
  return { total: Number(r.total), complete: Number(r.complete) };
}
