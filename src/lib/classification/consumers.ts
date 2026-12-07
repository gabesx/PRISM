// Which analytical consumers interpret Jira issue types, and how each relates to the shared classification. Statuses are about the ACTUAL code path:
//   integrated        the consumer's live result is produced through the shared classification
//   shadow            the shared classification is evaluated read-only next to the live result (Settings preview and comparison); the live result is unchanged
//   same_settings     reads the same organisation settings directly, not through the resolver (so it cannot contradict them, but is not migrated)
//   not_migrated      applies its own rule (or none); the shared classification does not touch it
//   no_type_logic     does not interpret issue types at all
// A guard test (consumers.test.ts) checks the source tree against this list, so a consumer cannot be claimed here without actually using the resolver.

export type ConsumerStatus = "integrated" | "shadow" | "same_settings" | "not_migrated" | "no_type_logic";
export type Consumer = { phase: string; module: string; today: string; status: ConsumerStatus; note: string; files: string[] };

export const CONSUMERS: Consumer[] = [
  { phase: "3", module: "Sprint Analytics", today: "Every issue that was in the sprint, whatever its type", status: "not_migrated", note: "Proposed: work items and defects. Shown in the Settings comparison only.", files: ["src/lib/performance/sprintAnalytics"] },
  { phase: "3", module: "Release Analytics", today: "Every issue on the version; defect = name matches /\\b(bug|defect)\\b/i", status: "not_migrated", note: "Its defect rule is a regular expression, not the organisation lists: the one place the two can disagree.", files: ["src/lib/performance/releaseAnalytics"] },
  { phase: "4", module: "Capacity Intelligence", today: "People, schedules and leave; no issue types", status: "no_type_logic", note: "Capacity demand is shown in the comparison for completeness.", files: ["src/lib/capacity"] },
  { phase: "4", module: "Workload Distribution", today: "Active work by squad; only the WIP-excluded type list is applied", status: "not_migrated", note: "performance.wip_excluded_issue_types stays its own setting.", files: ["src/lib/workload", "src/lib/performance/team.ts"] },
  { phase: "4", module: "Forecasting", today: "Demand from workload; no type rule of its own", status: "no_type_logic", note: "", files: ["src/lib/forecast"] },
  { phase: "5", module: "Delivery Intelligence", today: "CI, deployments, pull requests, incidents; no issue types", status: "no_type_logic", note: "", files: ["src/lib/delivery"] },
  { phase: "6", module: "Quality: mappings and identity", today: "Defect, test and container types from the organisation settings; roles from Quality Sources", status: "integrated", note: "Reads the same setting keys (classification/config KEYS) and applies the identity consistency rules.", files: ["src/lib/quality/mappings.ts"] },
  { phase: "6", module: "Quality: requirement coverage", today: "Requirements = types an admin mapped (none saved in production)", status: "shadow", note: "Project-aware requirement eligibility is previewed in Settings and Quality Sources; the live loader is unchanged.", files: ["src/lib/quality/testcoverage"] },
  { phase: "6", module: "Quality: defects and release quality", today: "Defect types = the organisation lists", status: "same_settings", note: "", files: ["src/lib/quality/defects", "src/lib/quality/release"] },
  { phase: "1-2", module: "Team performance, trends, person pages, reported detail, QA tracker, quality items", today: "Defect and bug counts from the organisation lists", status: "same_settings", note: "", files: ["src/lib/performance/trends.ts", "src/lib/performance/personPage.ts", "src/lib/performance/qaTracker.ts"] },
  { phase: "QA", module: "Test Completion Reports (defects)", today: "Defect and bug lists", status: "same_settings", note: "Report permissions are unchanged (findings F-1 to F-3).", files: ["src/lib/performance/testReportDefectsLoad.ts"] },
  { phase: "QA", module: "Project status digest", today: "Test, container and excluded types from its own settings", status: "same_settings", note: "These are the same lists the classification reads.", files: ["src/lib/performance/projectStatus.ts"] },
  { phase: "QA", module: "QA Rituals", today: "isEpicIssueType compares the name to \"epic\"", status: "not_migrated", note: "A hardcoded name, independent of the container list.", files: ["src/lib/performance/qaRituals.ts"] },
  { phase: "all", module: "Risk evaluation and KPI Alerts", today: "Consume the metric outputs above", status: "not_migrated", note: "They inherit whatever the metrics do; nothing changes here.", files: ["src/lib/risks", "src/lib/performance/alerts"] },
  { phase: "all", module: "Jira synchronisation", today: "Stores type names; interprets none", status: "no_type_logic", note: "", files: ["src/lib/performance/sync.ts"] },
];

/** Which analytical modules read each identity, for the Settings table. */
export const MODULES_BY_IDENTITY: Record<string, string[]> = {
  work_item: ["Sprint Analytics", "Release Analytics", "Workload", "Capacity", "Requirement coverage"],
  defect: ["Team performance", "Trends", "Defect Intelligence", "Release Analytics", "Release Quality"],
  test_case: ["Test Coverage (design evidence)"],
  test_execution: ["Test Coverage (execution evidence)"],
  test_type: ["Project status digest"],
  container: ["Project status digest", "Epics and parent scope"],
  other: [],
  unknown: [],
};
