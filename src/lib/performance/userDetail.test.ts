import { describe, expect, it } from "vitest";
import { buildUserDetail } from "@/lib/performance/userDetail";
import { testCfg, testIssue, testJiraUser } from "@/lib/performance/test-fixtures";

// Egress fix: quality/score used to require a second fetch to the Team
// endpoint (loadTeamRow in UserDetailView). buildUserDetail now computes the
// same numbers via buildTeamRows directly, so they must match exactly.
describe("buildUserDetail — quality", () => {
  const cfg = testCfg();
  const alice = testJiraUser({ id: 1, name: "Alice", role: "Engineer" });

  const args = (issues: ReturnType<typeof testIssue>[]) => ({
    cfg,
    jiraUser: alice,
    allIssues: issues,
    workingDays: 10,
    expectedPoints: 10,
    division: null,
    mode: "jira_table_history" as const,
    startDate: "2026-01-05",
    endDate: "2026-01-31",
  });

  it("matches buildTeamRows' score for the same issue set", () => {
    const build = buildUserDetail(
      args([
        testIssue({ issueKey: "AF-1", assigneeId: 1, statusName: "Done", storyPoint: 10, estimatedStoryPoint: 10 }),
        testIssue({ issueKey: "Q-1", typeName: "Defect", reporterName: "Alice", assigneeId: 1 }),
        testIssue({ issueKey: "Q-2", typeName: "Bug", reporterName: "Alice", assigneeId: 1 }),
      ])
    );
    // completed 10 − defects 1 − 2×bugs 1 = 7 (§6.9, non-QA)
    expect(build?.quality).toMatchObject({ defect_count: 1, bug_count: 1, score: 7 });
  });

  it("reports carry-over rate and avg sprint alongside the issue list", () => {
    const build = buildUserDetail(
      args([
        testIssue({ issueKey: "AF-1", assigneeId: 1, sprintCount: 3 }),
        testIssue({ issueKey: "AF-2", assigneeId: 1, sprintCount: 1 }),
      ])
    );
    expect(build?.quality).toMatchObject({ carry_over_rate: 0.5, avg_sprint: 3 });
  });

  it("returns null (404 upstream) rather than a zeroed quality object with no attributed issues", () => {
    const build = buildUserDetail(args([testIssue({ issueKey: "AF-1", assigneeId: 99 })]));
    expect(build).toBeNull();
  });

  it("uses the caller’s leave-adjusted working days and expected SP", () => {
    const build = buildUserDetail({
      ...args([
        testIssue({
          issueKey: "AF-1",
          assigneeId: 1,
          statusName: "Done",
          storyPoint: 40,
          estimatedStoryPoint: 40,
        }),
      ]),
      startDate: "2026-01-05",
      endDate: "2026-01-09",
      workingDays: 3,
      expectedPoints: 30,
      leaveDates: ["2026-01-07"],
    });
    expect(build?.metrics.working_days).toBe(3);
    expect(build?.metrics.expected_points).toBe(30);
  });
});
