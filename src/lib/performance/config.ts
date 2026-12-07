import { getAllSettings } from "@/lib/settings";
import { DEFAULT_INDONESIAN_HOLIDAYS } from "./dates";

// Classification defaults (PRD §11). Settings-table values (§ general settings
// page) override the runtime knobs; these lists stay code-configured for now.
export type PerfConfig = {
  useJiraTableHistory: boolean;
  useJiraLiveJql: boolean;
  useJiraChangelogInProgress: boolean;
  fullAccessPool: "squad" | "all";
  /** An admin's explicit opt-in: with the squad pool and an empty roster, scope-less accounts see everyone instead of nobody. */
  unrestrictedWhenRosterEmpty: boolean;
  qaDivisionNames: string[];
  testEngineerRoles: string[];
  kpiGreenMinRatio: number;
  kpiYellowMinRatio: number;
  utilizationUnderMaxRatio: number;
  utilizationOverMinRatio: number;
  highCarryOverMinRate: number;
  expectedSpPerWeek: number;
  listPerPage: number;
  userIssuesPerPage: number;
  useIndonesianHolidays: boolean;
  indonesianHolidays: string[];
  showKpiStatus: boolean;
  showCompletionBadge: boolean;
  showAttentionSummary: boolean;
  cacheMinutesTeam: number;
  cacheMinutesUserDetail: number;
  jiraUrl: string;
  excludedStatusPatterns: string[];
  doneStatusReferenceIds: string[];
  excludeTimeInStatusReferenceIds: string[];
  doneStatusNamePatterns: string[];
  doneStatusCategoryKeys: string[];
  doneStatusCategoryNames: string[];
  inProgressStatusNamePatterns: string[];
  inProgressStatusCategoryKeys: string[];
  inProgressStatusCategoryNames: string[];
  defectIssueTypeNames: string[];
  bugIssueTypeNames: string[];
  estimationDominanceOrder: string[];
  bugBudgetPerSquad: number;
  acRelatedLabels: string[];
  nonAcRelatedLabels: string[];
  attentionExcludedRoles: string[];
  /** KPI digest — projects shown as their own line before "and N more". */
  digestProjectCap: number;
  /** KPI digest — red names listed inside one project line. */
  digestProjectNameCap: number;
  /** Issue types excluded from "in progress" WIP counts (Team Performance's
   *  in_progress_task/point, the Workload WIP matrix + charts, and the
   *  Workload Gantt's "In progress" cards) — e.g. a Story that stays "In
   *  Progress" as a container while its subtasks are the real parallel work.
   *  Does not affect total/completed/backlog accounting. */
  wipExcludedIssueTypes: string[];
};

export async function getPerfConfig(): Promise<PerfConfig> {
  const s = await getAllSettings();
  const num = (key: string, fallback: number) => {
    const v = Number(s[key]);
    return Number.isFinite(v) ? v : fallback;
  };
  const strList = (v: unknown, fallback: string[]) =>
    Array.isArray(v) && v.length ? v.map(String) : fallback;

  return {
    useJiraTableHistory: Boolean(s["performance.use_jira_table_history"]),
    useJiraLiveJql: Boolean(s["performance.use_jira_live_jql"]),
    useJiraChangelogInProgress: Boolean(
      s["performance.use_jira_changelog_in_progress_duration"]
    ),
    fullAccessPool: s["performance.full_access_pool"] === "all" ? "all" : "squad",
    unrestrictedWhenRosterEmpty: s["performance.unrestricted_when_roster_empty"] === true,
    qaDivisionNames: strList(s["performance.qa_division_names"], ["QA", "TE"]),
    testEngineerRoles: strList(s["performance.test_engineer_roles"], [
      "TEST_ENGINEER", "Test Engineer", "test engineer", "test-engineer",
    ]),
    kpiGreenMinRatio: num("performance.kpi_green_min_ratio", 0.9),
    kpiYellowMinRatio: num("performance.kpi_yellow_min_ratio", 0.7),
    utilizationUnderMaxRatio: num("performance.utilization_under_max_ratio", 0.8),
    utilizationOverMinRatio: num("performance.utilization_over_min_ratio", 1.1),
    // A rate, not a ratio — clamped so a stray value can't flag everybody or nobody.
    highCarryOverMinRate: Math.min(1, Math.max(0, num("performance.high_carry_over_min_rate", 0.5))),
    expectedSpPerWeek: Math.max(0, num("performance.expected_sp_per_week", 50)),
    listPerPage: Math.min(Math.max(num("performance.list_per_page", 20), 1), 50),
    userIssuesPerPage: num("performance.user_issues_per_page", 100),
    useIndonesianHolidays: Boolean(s["performance.use_indonesian_holidays"]),
    indonesianHolidays: strList(s["performance.indonesian_holidays"], DEFAULT_INDONESIAN_HOLIDAYS),
    showKpiStatus: Boolean(s["performance.show_kpi_status"]),
    showCompletionBadge: Boolean(s["performance.show_completion_badge"]),
    showAttentionSummary: Boolean(s["performance.show_attention_summary"]),
    cacheMinutesTeam: num("performance.cache_minutes_team", 240),
    cacheMinutesUserDetail: num("performance.cache_minutes_user_detail", 240),
    jiraUrl: String(s["jira.url"] ?? "").replace(/\/+$/, ""),
    excludedStatusPatterns: strList(s["performance.excluded_status_patterns"], [
      "cancel", "reject", "drop", "declin",
    ]),
    // 10049 = "Waiting for deployment"; see settings.ts for why it is meant to
    // outrank the indeterminate Jira category.
    doneStatusReferenceIds: strList(s["performance.done_status_reference_ids"], [
      "10049", "10041", "10231", "10058",
    ]),
    // genuinely-optional list: an empty array is a valid configuration
    excludeTimeInStatusReferenceIds: Array.isArray(s["performance.exclude_time_in_status_reference_ids"])
      ? (s["performance.exclude_time_in_status_reference_ids"] as unknown[]).map(String)
      : [],
    doneStatusNamePatterns: strList(s["performance.done_status_name_patterns"], ["done", "closed"]),
    doneStatusCategoryKeys: strList(s["performance.done_status_category_keys"], ["done"]),
    doneStatusCategoryNames: strList(s["performance.done_status_category_names"], ["Done", "Complete"]),
    inProgressStatusNamePatterns: strList(s["performance.in_progress_status_name_patterns"], ["progress"]),
    inProgressStatusCategoryKeys: strList(s["performance.in_progress_status_category_keys"], ["indeterminate"]),
    inProgressStatusCategoryNames: strList(s["performance.in_progress_status_category_names"], ["In Progress"]),
    defectIssueTypeNames: strList(s["performance.defect_issue_type_names"], [
      "Defect", "Defect Sub-task", "Defect Task",
    ]),
    bugIssueTypeNames: strList(s["performance.bug_issue_type_names"], ["Bug"]),
    estimationDominanceOrder: strList(s["performance.estimation_dominance_order"], [
      "ON_TIME", "UNDER_ESTIMATE", "OVER_ESTIMATE",
    ]),
    bugBudgetPerSquad: Math.max(0, num("performance.bug_budget_per_squad", 5)),
    acRelatedLabels: strList(s["performance.ac_related_labels"], ["ac-related"]),
    nonAcRelatedLabels: strList(s["performance.non_ac_related_labels"], ["non-ac-related"]),
    attentionExcludedRoles: strList(s["performance.attention_excluded_roles"], ["PM", "EM"]),
    digestProjectCap: Math.max(1, num("performance.digest.project_cap", 8)),
    digestProjectNameCap: Math.max(1, num("performance.digest.project_name_cap", 5)),
    wipExcludedIssueTypes: strList(s["performance.wip_excluded_issue_types"], []),
  };
}
