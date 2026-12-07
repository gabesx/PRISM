import type { User } from "@prisma/client";
import type { PerfConfig } from "@/lib/performance/config";
import type { JiraUserLite, NormIssue } from "@/lib/performance/issues";
import type { RosterContext } from "@/lib/performance/roster";
import type { TeamRow } from "@/lib/performance/team";

/** Minimal PerfConfig for unit tests — only fields the pure helpers read. */
export function testCfg(over: Partial<PerfConfig> = {}): PerfConfig {
  return {
    useJiraTableHistory: true,
    useJiraLiveJql: false,
    useJiraChangelogInProgress: false,
    fullAccessPool: "squad",
    unrestrictedWhenRosterEmpty: false,
    qaDivisionNames: ["QA"],
    testEngineerRoles: ["TEST_ENGINEER", "Test Engineer", "test engineer", "test-engineer"],
    kpiGreenMinRatio: 0.9,
    kpiYellowMinRatio: 0.7,
    utilizationUnderMaxRatio: 0.8,
    utilizationOverMinRatio: 1.1,
    highCarryOverMinRate: 0.5,
    expectedSpPerWeek: 50,
    listPerPage: 20,
    userIssuesPerPage: 100,
    useIndonesianHolidays: false,
    indonesianHolidays: [],
    showKpiStatus: true,
    showCompletionBadge: true,
    showAttentionSummary: true,
    cacheMinutesTeam: 15,
    cacheMinutesUserDetail: 15,
    jiraUrl: "",
    excludedStatusPatterns: ["cancel", "reject", "drop", "declin"],
    doneStatusReferenceIds: ["10049", "10041", "10231", "10058"],
    excludeTimeInStatusReferenceIds: [],
    doneStatusNamePatterns: ["done", "closed"],
    doneStatusCategoryKeys: ["done"],
    doneStatusCategoryNames: ["Done", "Complete"],
    inProgressStatusNamePatterns: ["progress"],
    inProgressStatusCategoryKeys: ["indeterminate"],
    inProgressStatusCategoryNames: ["In Progress"],
    defectIssueTypeNames: ["Defect", "Defect Sub-task", "Defect Task"],
    bugIssueTypeNames: ["Bug"],
    estimationDominanceOrder: ["ON_TIME", "UNDER_ESTIMATE", "OVER_ESTIMATE"],
    bugBudgetPerSquad: 5,
    acRelatedLabels: ["ac-related"],
    nonAcRelatedLabels: ["non-ac-related"],
    attentionExcludedRoles: ["PM", "EM"],
    digestProjectCap: 8,
    digestProjectNameCap: 5,
    wipExcludedIssueTypes: [],
    ...over,
  };
}

export function testIssue(over: Partial<NormIssue> = {}): NormIssue {
  return {
    id: 1,
    issueKey: "AF-1",
    summary: "test",
    createdDate: "2026-01-05",
    updatedDate: "2026-01-06",
    resolutionDate: null,
    resolvedAt: null,
    typeName: "Story",
    priorityName: null,
    severityName: null,
    statusName: "To Do",
    statusCategory: null,
    statusReferenceId: null,
    projectKey: "AF",
    serviceName: null,
    parentKey: null,
    parentSummary: null,
    parentType: null,
    labels: [],
    assigneeId: 1,
    testerId: null,
    assigneeName: "Alice",
    engineerName: null,
    testerName: null,
    ownerName: null,
    reporterName: "Alice",
    storyPoint: 3,
    estimatedStoryPoint: 3,
    sprintCount: 1,
    sprintName: "S1",
    inProgressSeconds: null,
    actualStart: null,
    actualEnd: null,
    dueDate: null,
    excluded: false,
    fromHistory: false,
    ...over,
  };
}

export function testRow(over: Partial<TeamRow> = {}): TeamRow {
  return {
    user_id: 1,
    display_id: null,
    name: "Alice",
    role: "Engineer",
    level: null,
    tribe: "Platform",
    squad: "Alpha",
    primary_project_key: "AF",
    expected_points: 10,
    leave_days: 0,
    completion_rate: 0.5,
    kpi_state: "red",
    utilization_status: "AS_EXPECTED",
    utilization_ratio: 1,
    total_task: 2,
    total_point: 10,
    in_progress_task: 1,
    in_progress_point: 5,
    completed_task: 1,
    completed_point: 5,
    backlog_task: 0,
    backlog_point: 0,
    defect_count: 0,
    defect_count_ac: 0,
    defect_count_non_ac: 0,
    bug_count: 0,
    bug_count_ac: 0,
    bug_count_non_ac: 0,
    carry_over_rate: 0,
    avg_sprint: 0,
    velocity: 5,
    score: 5,
    estimation_classification: "ON_TIME",
    confluence_created: 0,
    confluence_updated: 0,
    github_pr_total: 0,
    ...over,
  };
}

/** App user with all three §2.4 scopes null (unrestricted) unless overridden. */
export function testUser(over: Partial<User> = {}): User {
  return {
    id: 1,
    name: "Actor",
    email: "actor@example.com",
    passwordHash: "x",
    role: "manager",
    extraPermissions: null,
    isActive: true,
    status: "active",
    sessionVersion: 0,
    mustChangePassword: false,
    performanceRolesScope: null,
    performanceTribesScope: null,
    performanceJiraUserIdsScope: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    deletedAt: null,
    ...over,
  };
}

export function testJiraUser(over: Partial<JiraUserLite> = {}): JiraUserLite {
  return {
    id: 1,
    jiraAccountId: null,
    name: "Alice",
    role: "Engineer",
    level: null,
    tribe: null,
    squad: null,
    ...over,
  };
}

/**
 * RosterContext built from jira users, as loadRosterContext would produce it.
 * `divisions` maps jira_user id → roster division; every id listed is treated
 * as a roster member (the "squad" full-access pool).
 */
export function testRoster(
  divisions: Record<number, string> = {},
  over: Partial<RosterContext> = {}
): RosterContext {
  const ids = Object.keys(divisions).map(Number);
  return {
    divisionOf: new Map(ids.map((id) => [id, divisions[id]])),
    tribeOf: new Map(),
    squadOf: new Map(),
    rosterJiraUserIds: ids,
    memberIdOf: new Map(ids.map((id) => [id, id])),
    githubLoginOf: new Map<number, string>(),
    memberCount: ids.length,
    ...over,
  };
}
