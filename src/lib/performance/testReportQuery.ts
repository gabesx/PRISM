import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { todayStr } from "./dates";
import { NONE, type ListParams, type ReleaseStateName, type SortColumn } from "./testReportListParams";

// Server side of the Test Report Completion list: filter, sort and page in SQL, so the browser only receives one page.
// Everything user-supplied is a bound parameter; the only text built into the SQL is picked from the fixed tables below.

export type ListRow = {
  id: number;
  projectKey: string;
  release: string;
  year: number | null;
  squad: string;
  updatedAt: string;
  /** Review status worked out from the sign-off rows: Draft, In Review, Approved or Rejected. */
  status: string;
  /** The date the release went (or goes) live, as Y-m-d, or null. */
  releasedOn: string | null;
  /** From that date and today: released, scheduled, or not_released. */
  releaseState: ReleaseStateName;
  /** Ticks on the release checklist; total is 0 when no checklist was ever saved. */
  checklistDone: number;
  checklistTotal: number;
};

export type FacetValue = { value: string; count: number };
export type ListFacets = { projects: FacetValue[]; squads: FacetValue[]; years: FacetValue[]; statuses: FacetValue[]; releases: FacetValue[] };
export type ListResult = { rows: ListRow[]; total: number; page: number; pages: number; size: number; facets: ListFacets };

export const EXPORT_CAP = 10_000;

// Mirrors reviewStatusOf() in testReportListParams.ts: no approvers is Draft, any Rejected is Rejected, any Pending is
// In Review, else Approved. The nesting matters: the array functions only run once the value is known to be an array.
const STATUS = Prisma.sql`(CASE WHEN jsonb_typeof(report->'signoffs') = 'array' THEN (CASE
    WHEN jsonb_array_length(report->'signoffs') = 0 THEN 'Draft'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(report->'signoffs') s WHERE s->>'decision' = 'Rejected') THEN 'Rejected'
    WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(report->'signoffs') s WHERE COALESCE(s->>'decision', 'Pending') = 'Pending') THEN 'In Review'
    ELSE 'Approved' END) ELSE 'Draft' END)`;

// The last number in the title, as releaseVersion() reads it; sorts as text.
const VERSION_PATTERN = "(\\d+(?:\\.\\d+)*)(?!.*\\d)";
const VERSION = Prisma.sql`NULLIF(substring(release from ${VERSION_PATTERN}::text), '')`;

/** Released once the date has arrived (today counts), scheduled while it is ahead, not released with no date. Mirrors releaseState(). */
const releaseStateSql = (today: string) =>
  Prisma.sql`(CASE WHEN released_on IS NULL THEN 'not_released' WHEN released_on <= ${today}::date THEN 'released' ELSE 'scheduled' END)`;

const CHECKLIST_TOTAL = Prisma.sql`(CASE WHEN jsonb_typeof(release_checklist) = 'array' THEN jsonb_array_length(release_checklist) ELSE 0 END)`;
const CHECKLIST_DONE = Prisma.sql`(CASE WHEN jsonb_typeof(release_checklist) = 'array' THEN (SELECT COUNT(*) FROM jsonb_array_elements(release_checklist) c WHERE c->>'done' = 'true') ELSE 0 END)`;

const ORDER: Record<SortColumn, Prisma.Sql> = {
  title: Prisma.sql`LOWER(release)`,
  project: Prisma.sql`LOWER(project_key)`,
  squad: Prisma.sql`LOWER(squad)`,
  release: VERSION,
  year: Prisma.sql`year`,
  status: Prisma.sql`(CASE ${STATUS} WHEN 'Draft' THEN 1 WHEN 'In Review' THEN 2 WHEN 'Approved' THEN 3 ELSE 4 END)`,
  released: Prisma.sql`released_on`,
  updated: Prisma.sql`updated_at`,
};

/** `%`, `_` and the escape character mean themselves in a search. */
const likeEscape = (value: string) => value.replace(/[\\%_]/g, (c) => `\\${c}`);
const noneToEmpty = (values: string[]) => values.map((v) => (v === NONE ? "" : v));

export function buildWhere(p: ListParams, ids?: number[], today: string = todayStr()): Prisma.Sql {
  const parts: Prisma.Sql[] = [];
  for (const word of p.q.toLowerCase().split(/\s+/).filter(Boolean)) {
    const pattern = `%${likeEscape(word)}%`;
    parts.push(
      Prisma.sql`(project_key ILIKE ${pattern} OR release ILIKE ${pattern} OR squad ILIKE ${pattern} OR COALESCE(year::text, '') ILIKE ${pattern})`
    );
  }
  if (p.projects.length > 0) parts.push(Prisma.sql`project_key = ANY(${noneToEmpty(p.projects)}::text[])`);
  if (p.squad) parts.push(p.squad === NONE ? Prisma.sql`squad = ''` : Prisma.sql`squad = ${p.squad}`);
  if (p.year) parts.push(p.year === NONE ? Prisma.sql`year IS NULL` : Prisma.sql`year = ${Number(p.year)}`);
  if (p.statuses.length > 0) parts.push(Prisma.sql`${STATUS} = ANY(${p.statuses}::text[])`);
  if (p.released.length > 0) parts.push(Prisma.sql`${releaseStateSql(today)} = ANY(${p.released}::text[])`);
  if (ids && ids.length > 0) parts.push(Prisma.sql`id = ANY(${ids}::int[])`);
  return parts.length === 0 ? Prisma.sql`TRUE` : Prisma.join(parts, " AND ");
}

/** A stable order: the chosen column, then the newest document, then the id, so paging never repeats or skips a row. */
export function buildOrder(p: ListParams): Prisma.Sql {
  const dir = Prisma.raw(p.dir === "asc" ? "ASC" : "DESC");
  return Prisma.sql`${ORDER[p.sort]} ${dir} NULLS LAST, updated_at DESC, id DESC`;
}

type RawRow = {
  id: number;
  projectKey: string;
  release: string;
  year: number | null;
  squad: string;
  updatedAt: Date;
  status: string;
  releasedOn: string | null;
  releaseState: ReleaseStateName;
  checklistDone: number;
  checklistTotal: number;
};

const toRow = (r: RawRow): ListRow => ({
  id: r.id,
  projectKey: r.projectKey,
  release: r.release,
  year: r.year,
  squad: r.squad,
  updatedAt: r.updatedAt.toISOString(),
  status: r.status,
  releasedOn: r.releasedOn,
  releaseState: r.releaseState,
  checklistDone: Number(r.checklistDone),
  checklistTotal: Number(r.checklistTotal),
});

const columns = (today: string) =>
  Prisma.sql`id, project_key AS "projectKey", release, year, squad, updated_at AS "updatedAt", ${STATUS} AS status,
    released_on::text AS "releasedOn", ${releaseStateSql(today)} AS "releaseState", ${CHECKLIST_DONE}::int AS "checklistDone", ${CHECKLIST_TOTAL}::int AS "checklistTotal"`;

async function facets(today: string): Promise<ListFacets> {
  const rows = await prisma.$queryRaw<{ kind: string; value: string; count: number }[]>`
    SELECT 'project' AS kind, project_key AS value, COUNT(*)::int AS count FROM test_reports GROUP BY project_key
    UNION ALL SELECT 'squad', squad, COUNT(*)::int FROM test_reports GROUP BY squad
    UNION ALL SELECT 'year', COALESCE(year::text, ''), COUNT(*)::int FROM test_reports GROUP BY year
    UNION ALL SELECT 'status', ${STATUS}, COUNT(*)::int FROM test_reports GROUP BY 2
    UNION ALL SELECT 'release', ${releaseStateSql(today)}, COUNT(*)::int FROM test_reports GROUP BY 2
  `;
  const of = (kind: string) => rows.filter((r) => r.kind === kind).map((r) => ({ value: r.value, count: r.count }));
  const byCount = (a: FacetValue, b: FacetValue) => b.count - a.count || a.value.localeCompare(b.value);
  return {
    projects: of("project").sort(byCount),
    squads: of("squad").sort((a, b) => a.value.localeCompare(b.value)),
    years: of("year").sort((a, b) => Number(b.value) - Number(a.value)),
    statuses: of("status"),
    releases: of("release"),
  };
}

/** One page of reports for the current filters, with the total and the filter options and their counts. */
export async function queryReports(params: ListParams, today: string = todayStr()): Promise<ListResult> {
  const where = buildWhere(params, undefined, today);
  const [{ count }] = await prisma.$queryRaw<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM test_reports WHERE ${where}`;
  const pages = Math.max(1, Math.ceil(count / params.size));
  const page = Math.min(params.page, pages); // a stale page number (rows were deleted, a filter changed) shows the last page
  const [rows, facetValues] = await Promise.all([
    prisma.$queryRaw<RawRow[]>`
      SELECT ${columns(today)} FROM test_reports WHERE ${where} ORDER BY ${buildOrder(params)}
      LIMIT ${params.size} OFFSET ${(page - 1) * params.size}`,
    facets(today),
  ]);
  return { rows: rows.map(toRow), total: count, page, pages, size: params.size, facets: facetValues };
}

/** Every report for the current filters (or just the chosen ones), for the CSV export; capped. */
export async function queryReportsForExport(params: ListParams, ids?: number[], today: string = todayStr()): Promise<{ rows: ListRow[]; capped: boolean }> {
  const rows = await prisma.$queryRaw<RawRow[]>`
    SELECT ${columns(today)} FROM test_reports WHERE ${buildWhere(params, ids, today)} ORDER BY ${buildOrder(params)} LIMIT ${EXPORT_CAP + 1}`;
  return { rows: rows.slice(0, EXPORT_CAP).map(toRow), capped: rows.length > EXPORT_CAP };
}
