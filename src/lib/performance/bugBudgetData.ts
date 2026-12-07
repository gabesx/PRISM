import { prisma } from "@/lib/db";
import type { PerfConfig } from "./config";
import { splitLabels } from "./issues";
import { classifyAc } from "./personBugDefects";
import { loadBugBudgetConfig } from "./bugBudgetStore";
import {
  allIssueTypes, calendarFieldsFromCreated, computeDefectAgeDays, isOpenStatusCategory, statusCategoryName, type BugBudgetRow, type SummaryConfig, type TypeGroups,
} from "./bugBudgetDomain";

// Reads the Bug Budget dashboard's rows from Performance's OWN Jira data (jira_issues and its dimension tables): no second table, no second
// sync. Issues an administrator confirmed deleted (jira_deleted_at) and archived rows (deleted_at) are excluded in the query itself, so every
// consumer (cards, charts, table, summaries, export, detail) sees the same set. An issue that is merely "potentially deleted" (missing once,
// jira_missing_since set, not confirmed) is NOT excluded: it still counts until an administrator decides.

const JAKARTA = "+07:00";

export const typeGroupsOf = (cfg: Pick<PerfConfig, "bugIssueTypeNames" | "defectIssueTypeNames">): TypeGroups => ({ bug: cfg.bugIssueTypeNames, defect: cfg.defectIssueTypeNames });

const SELECT = {
  issueKey: true, summary: true, createdDate: true, updatedDate: true, resolutionDate: true, parentKey: true, parentSummary: true, labels: true,
  storyPoint: true, updatedAt: true,
  issueType: { select: { name: true } }, status: { select: { name: true, statusCategory: true } }, priority: { select: { name: true } },
  severity: { select: { name: true } }, service: { select: { name: true } }, reporter: { select: { name: true } }, assignee: { select: { name: true } },
  tester: { select: { name: true } }, owner: { select: { name: true } },
} as const;

type Loaded = Awaited<ReturnType<typeof prisma.jiraIssue.findMany<{ select: typeof SELECT }>>>[number];

function toRow(i: Loaded, cfg: PerfConfig, nowIso: string): BugBudgetRow {
  const created = i.createdDate ? i.createdDate.toISOString() : null;
  const resolved = i.resolutionDate ? i.resolutionDate.toISOString() : null;
  const labels = splitLabels(i.labels);
  const cal = created ? calendarFieldsFromCreated(created) : { created_year: null, quarter: null };
  const category = statusCategoryName(i.status?.statusCategory);
  const ac = classifyAc(labels, cfg.acRelatedLabels, cfg.nonAcRelatedLabels);
  return {
    jira_key: i.issueKey,
    project: i.issueKey.split("-")[0],
    summary: i.summary ?? null,
    priority: i.priority?.name ?? null,
    severity_issue: i.severity?.name ?? null,
    status: i.status?.name ?? null,
    reporter: i.reporter?.name ?? null,
    created_date: created,
    defect_age_days: created ? computeDefectAgeDays({ createdIso: created, endIso: resolved, nowIso, holidays: cfg }) : null,
    is_open: isOpenStatusCategory(category),
    final_issue_type: i.issueType?.name ?? null,
    issue_type: i.issueType?.name ?? null,
    created_year: cal.created_year,
    quarter: cal.quarter,
    epic_name: i.parentSummary ?? null,
    parent: i.parentKey ?? null,
    status_category: category,
    assignee_final: i.assignee?.name ?? null,
    tested_by: i.tester?.name ?? null,
    tester_assignee: i.tester?.name ?? null,
    owner: i.owner?.name ?? null,
    ac_related_labels: ac === "ac" ? ["ac-related"] : ac === "non_ac" ? ["non-ac-related"] : [],
    labels,
    service_feature: i.service?.name ?? null,
    story_points: i.storyPoint ?? null,
    end_date: resolved,
    resolved_date: resolved,
    updated_at: i.updatedDate ? i.updatedDate.toISOString() : null,
  };
}

const yearRange = (year: number) => ({ gte: new Date(`${year}-01-01T00:00:00${JAKARTA}`), lt: new Date(`${year + 1}-01-01T00:00:00${JAKARTA}`) });

/** All bug/defect rows (optionally one created year), confirmed-deleted and archived issues excluded. Two queries, no per-row lookups. */
export async function loadBugBudgetRows(cfg: PerfConfig, opts: { year?: number | null; nowIso?: string } = {}): Promise<{ rows: BugBudgetRow[]; excludedDeleted: number }> {
  const types = allIssueTypes(typeGroupsOf(cfg));
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const inScope = { deletedAt: null, issueType: { name: { in: types } }, ...(opts.year != null ? { createdDate: yearRange(opts.year) } : {}) };
  const [issues, excludedDeleted] = await Promise.all([
    prisma.jiraIssue.findMany({ where: { ...inScope, jiraDeletedAt: null }, select: SELECT }),
    prisma.jiraIssue.count({ where: { ...inScope, jiraDeletedAt: { not: null } } }),
  ]);
  return { rows: issues.map((i) => toRow(i, cfg, nowIso)), excludedDeleted };
}

/** One issue for the detail page: undefined when it does not exist, is archived, is confirmed deleted, or is not a tracked bug/defect. */
export async function loadBugBudgetIssue(key: string, cfg: PerfConfig): Promise<(BugBudgetRow & { synced_at: string }) | null> {
  const i = await prisma.jiraIssue.findFirst({
    where: { issueKey: key, deletedAt: null, jiraDeletedAt: null, issueType: { name: { in: allIssueTypes(typeGroupsOf(cfg)) } } },
    select: SELECT,
  });
  return i ? { ...toRow(i, cfg, new Date().toISOString()), synced_at: i.updatedAt.toISOString() } : null;
}

/** The multipliers/budgets/mappings from Settings > Bug budget, in the shape the summaries read. */
export async function loadSummaryConfig(): Promise<SummaryConfig> {
  const c = await loadBugBudgetConfig();
  return { multipliers: { priority: c.priority_multipliers, severity: c.severity_multipliers }, projectBudgets: c.project_budgets, projectMappings: c.project_mappings, defaultBudget: 100 };
}
