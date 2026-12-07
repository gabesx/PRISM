import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getPerfConfig } from "./config";
import { localDateStr, todayStr } from "./dates";
import {
  buildDefectTrend,
  buildEpicRows,
  buildSeverityRows,
  MAX_TREND_DAYS,
  pickTickets,
  resolveRange,
  type BugRow,
  type DefectTrend,
  type EpicRow,
  type SeverityRow,
  type Ticket,
} from "./testReportDefects";
import type { DefectTypes } from "./testReportSections";

// Loads bugs and defects from the synced Jira data and counts them. Shared by the defect-trend API (the screen) and the PDF
// export, so both show the same numbers under the same rules.

export const ROW_CAP = 20_000;

type Row = {
  createdDate: Date | null;
  resolutionDate: Date | null;
  severity: string | null;
  typeName: string;
  epicKey: string | null;
  epicLabel: string | null;
  issueKey: string;
  summary: string | null;
  status: string | null;
};

export type DefectScope = {
  /** Valid epic keys. When empty the whole project is counted. */
  epicKeys: string[];
  projectKey: string;
  types: DefectTypes;
  /** Y-m-d, or "" for the earliest item. */
  start: string;
  /** Y-m-d, or "" for today. */
  end: string;
};

export type DefectData = {
  scope: "epics" | "project";
  range: { start: string; end: string; clamped: boolean };
  types: DefectTypes;
  typeNames: string[];
  totalItems: number;
  trend: DefectTrend;
  epics: EpicRow[];
  severities: SeverityRow[];
  emptyEpics: string[];
  tickets: Ticket[];
};

export type DefectResult = { ok: true; data: DefectData } | { ok: false; status: number; message: string };
export type BugRowsResult = { ok: true; bugs: BugRow[]; typeNames: string[]; totalItems: number } | { ok: false; status: number; message: string };

/**
 * The bugs and defects in one of two scopes: the chosen epics, or a whole Jira project when no epic is chosen. An item belongs to
 * an epic when its own parent is that epic, or (a defect sub-task under a story, task or test execution) when its parent's
 * parent is. The caller validates the scope; this only reads. Both the counts and the issue lists are built from these rows, so they agree.
 */
export async function loadBugRows(input: Pick<DefectScope, "epicKeys" | "projectKey" | "types">): Promise<BugRowsResult> {
  const { epicKeys, projectKey, types } = input;
  const config = await getPerfConfig();
  const defectNames = new Set(config.defectIssueTypeNames);
  const typeNames =
    types === "bug" ? config.bugIssueTypeNames : types === "defect" ? config.defectIssueTypeNames : [...config.bugIssueTypeNames, ...config.defectIssueTypeNames];

  const scope = epicKeys.length > 0 ? Prisma.sql`x.epic_key = ANY(${epicKeys}::text[])` : Prisma.sql`x.project_key = ${projectKey}`;
  const found = await prisma.$queryRaw<Row[]>`
    SELECT x.created_date AS "createdDate", x.resolution_date AS "resolutionDate", x.severity,
           x.type_name AS "typeName", x.epic_key AS "epicKey", x.epic_label AS "epicLabel",
           x.issue_key AS "issueKey", x.summary, x.status
    FROM (
      SELECT i.created_date, i.resolution_date, sv.name AS severity, t.name AS type_name, pr.project_key,
             i.issue_key, i.summary, st.name AS status,
             CASE WHEN i.parent_type = 'Epic' THEN i.parent_key WHEN p.parent_type = 'Epic' THEN p.parent_key END AS epic_key,
             COALESCE(
               e.summary,
               CASE WHEN i.parent_type = 'Epic' THEN i.parent_summary WHEN p.parent_type = 'Epic' THEN p.parent_summary END
             ) AS epic_label
      FROM jira_issues i
      JOIN jira_issue_types t ON t.id = i.issue_type_id
      LEFT JOIN jira_severities sv ON sv.id = i.severity_id
      LEFT JOIN jira_statuses st ON st.id = i.status_id
      LEFT JOIN jira_projects pr ON pr.id = i.project_id
      LEFT JOIN jira_issues p ON p.issue_key = i.parent_key AND p.deleted_at IS NULL
      LEFT JOIN jira_issues e ON e.issue_key = (
        CASE WHEN i.parent_type = 'Epic' THEN i.parent_key WHEN p.parent_type = 'Epic' THEN p.parent_key END
      ) AND e.deleted_at IS NULL
      WHERE i.deleted_at IS NULL AND t.name = ANY(${typeNames}::text[])
    ) x
    WHERE ${scope}
    LIMIT ${ROW_CAP + 1}
  `;
  if (found.length > ROW_CAP) {
    return { ok: false, status: 413, message: `More than ${ROW_CAP} bugs and defects in scope; narrow it with fewer epics.` };
  }

  const bugs: BugRow[] = found.map((row) => ({
    created: row.createdDate ? localDateStr(row.createdDate) : null,
    resolved: row.resolutionDate ? localDateStr(row.resolutionDate) : null,
    severity: row.severity,
    kind: defectNames.has(row.typeName) ? "defect" : "bug",
    epicKey: row.epicKey,
    epicLabel: row.epicLabel,
    key: row.issueKey,
    summary: row.summary,
    status: row.status,
  }));

  return { ok: true, bugs, typeNames, totalItems: found.length };
}

/** The counts for a scope: the trend, the epic table and the severity table. */
export async function loadDefectData(input: DefectScope): Promise<DefectResult> {
  const { epicKeys, types, start, end } = input;
  const rows = await loadBugRows(input);
  if (!rows.ok) return rows;
  const { bugs, typeNames, totalItems } = rows;

  const range = resolveRange(bugs, start, end, todayStr());
  const trend = range ? buildDefectTrend(bugs, range.start, range.end) : null;
  if (!range || !trend) {
    return { ok: false, status: 422, message: `Pick a range of at most ${MAX_TREND_DAYS} days, the end on or after the start.` };
  }

  // Epics asked for that have nothing in scope still get a row, so a typo or an empty epic is visible.
  const epics = buildEpicRows(bugs, range.end);
  const present = new Set(epics.map((r) => r.key));
  return {
    ok: true,
    data: {
      scope: epicKeys.length > 0 ? "epics" : "project",
      range,
      types,
      typeNames,
      totalItems,
      trend,
      epics,
      severities: buildSeverityRows(bugs, range.end),
      emptyEpics: epicKeys.filter((k) => !present.has(k)),
      tickets: pickTickets(bugs, epics, range.end),
    },
  };
}
