// Shared Jira issue classification: types only. Three layers, kept apart on purpose:
//   Identity     what kind of Jira issue a type IS            (organisation settings are authoritative)
//   Role         what purpose it serves in an analytical use  (derived; an issue can hold several roles)
//   Eligibility  whether it may enter one metric's numerator or denominator (explicit, explained, never implied by identity or role alone)

export const norm = (s: string) => s.trim().toLowerCase();

export const IDENTITIES = ["work_item", "defect", "test_case", "test_execution", "test_type", "container", "other", "unknown"] as const;
/** `test_type` = an organisation test issue type that no Phase 6 role has been assigned to yet (evidence eligibility unresolved). */
export type Identity = (typeof IDENTITIES)[number];

export const ROLES = ["requirement", "delivery_work", "child_work", "initiative", "test_design_evidence", "test_execution_evidence", "defect_evidence", "release_tracking", "test_planning", "test_grouping", "discovery", "planning_container"] as const;
export type Role = (typeof ROLES)[number];

export const METRICS = [
  "requirement_coverage_denominator", "requirement_coverage_numerator", "sprint_delivery_scope", "workload_scope", "capacity_demand", "release_scope",
  "defect_metrics", "test_design_evidence", "test_execution_evidence", "automation_coverage", "release_quality",
] as const;
export type Metric = (typeof METRICS)[number];

export type Source = "organization" | "project" | "legacy" | "default";

export type EligibilityDecision = {
  eligible: boolean;
  classification: Identity;
  /** The most specific role that applies to this metric, or "none". */
  analyticalRole: Role | "none";
  metric: Metric;
  source: Source;
  reason: string;
  policyVersion?: string;
  /** Things a reader should know even when the decision is "eligible" (for example an unassigned test role). */
  warnings: string[];
};

/** A per-project statement about requirement eligibility. `include` adds issue types for that project, `exclude` removes them (exclude wins). */
export type ProjectPolicy = {
  /** Jira's own project id when known (stable across a key rename). Null while the sync has not captured it. */
  jiraProjectId: string | null;
  /** Jira project key, used as the label and as the match when an id is not available on both sides. */
  projectKey: string;
  include: string[];
  exclude: string[];
  updatedAt: string;
  updatedByUserId: number | null;
};

export type ConfigConflict = { type: string; lists: string[]; message: string };

export type ClassificationConfig = {
  org: { defect: string[]; test: string[]; container: string[]; workItem: string[]; other: string[] };
  /** Types that are requirement candidates in every project without a policy. Must be work items. Default: Story. */
  requirementDefault: string[];
  projectPolicies: ProjectPolicy[];
  /** Phase 6 roles for the organisation's test types (null/empty = not assigned). */
  testRoles: { testCase: string[]; testExecution: string[] };
  releaseTrackers: string[];
  /** Overlaps between identity lists. A type in more than one is Unknown and ineligible everywhere until fixed. */
  conflicts: ConfigConflict[];
  /** Identifies the configuration a decision was made under (changes whenever any input list or policy changes). */
  policyVersion: string;
};

export type IssueRef = { typeName: string | null | undefined; projectKey?: string | null; jiraProjectId?: string | null };
export type DecisionContext = { evidence?: { testEvidence?: boolean } };
