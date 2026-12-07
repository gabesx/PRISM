import { has } from "./config";
import { norm, type ClassificationConfig, type DecisionContext, type EligibilityDecision, type Identity, type IssueRef, type Metric, type ProjectPolicy, type Role, type Source } from "./model";

// Pure resolution: no settings read, no database, no clock. Build the ClassificationConfig once, then resolve any number of issues against it.

export type TypeClassification = { typeName: string; identity: Identity; source: "organization" | "default"; roles: Role[]; warnings: string[]; conflict: string | null };

const CHILD_WORK = ["sub-task", "subtask"];

/** What kind of Jira issue a type is. Organisation settings decide; nothing is guessed from a name for identity. */
export function identityOf(typeName: string | null | undefined, cfg: ClassificationConfig): { identity: Identity; conflict: string | null; warnings: string[] } {
  const t = (typeName ?? "").trim();
  if (!t) return { identity: "unknown", conflict: null, warnings: [] };
  const conflict = cfg.conflicts.find((c) => norm(c.type) === norm(t));
  if (conflict) return { identity: "unknown", conflict: conflict.message, warnings: [] };
  if (has(cfg.org.defect, t)) return { identity: "defect", conflict: null, warnings: [] };
  if (has(cfg.org.test, t)) {
    const asCase = has(cfg.testRoles.testCase, t), asExec = has(cfg.testRoles.testExecution, t);
    if (asCase && asExec) return { identity: "unknown", conflict: `"${t}" is mapped as both a test case and a test execution.`, warnings: [] };
    if (asCase) return { identity: "test_case", conflict: null, warnings: [] };
    if (asExec) return { identity: "test_execution", conflict: null, warnings: [] };
    return { identity: "test_type", conflict: null, warnings: [`"${t}" is an organisation test issue type with no test role assigned in Quality Sources, so it is not counted as test evidence. It may also hold non-test work.`] };
  }
  if (has(cfg.org.container, t)) return { identity: "container", conflict: null, warnings: [] };
  if (has(cfg.org.workItem, t)) return { identity: "work_item", conflict: null, warnings: [] };
  if (has(cfg.org.other, t)) return { identity: "other", conflict: null, warnings: [] };
  return { identity: "unknown", conflict: null, warnings: [] };
}

/** Which policy applies to a project. A stable Jira id wins when both sides have one; otherwise the exact project key. */
export function policyFor(cfg: ClassificationConfig, project: { projectKey?: string | null; jiraProjectId?: string | null }): { policy: ProjectPolicy; basis: "jira_project_id" | "project_key" } | null {
  for (const p of cfg.projectPolicies) {
    if (p.jiraProjectId && project.jiraProjectId) {
      if (p.jiraProjectId === project.jiraProjectId) return { policy: p, basis: "jira_project_id" };
      continue; // both ids known and different: a reused key is a different project
    }
    if (project.projectKey && norm(p.projectKey) === norm(project.projectKey)) return { policy: p, basis: "project_key" };
  }
  return null;
}

/** The issue types that are requirement candidates in one project: (organisation default + project include) minus project exclude, work items only. */
export function requirementTypesFor(cfg: ClassificationConfig, project: { projectKey?: string | null; jiraProjectId?: string | null } = {}): { types: string[]; policy: ProjectPolicy | null; basis: "jira_project_id" | "project_key" | "organization"; dropped: string[] } {
  const isWork = (t: string) => identityOf(t, cfg).identity === "work_item";
  const base = cfg.requirementDefault.filter(isWork);
  const match = policyFor(cfg, project);
  if (!match) return { types: base, policy: null, basis: "organization", dropped: cfg.requirementDefault.filter((t) => !isWork(t)) };
  const { policy } = match;
  const dropped = [...cfg.requirementDefault, ...policy.include].filter((t) => !isWork(t));
  const merged = [...base, ...policy.include.filter(isWork)];
  const types = merged.filter((t, i) => merged.findIndex((x) => norm(x) === norm(t)) === i && !has(policy.exclude, t));
  return { types, policy, basis: match.basis, dropped };
}

export function rolesOf(typeName: string | null | undefined, cfg: ClassificationConfig, project: { projectKey?: string | null; jiraProjectId?: string | null } = {}): Role[] {
  const t = (typeName ?? "").trim();
  const { identity } = identityOf(t, cfg);
  const roles: Role[] = [];
  if (identity === "work_item") {
    roles.push(CHILD_WORK.includes(norm(t)) ? "child_work" : "delivery_work");
    if (has(requirementTypesFor(cfg, project).types, t)) roles.push("requirement");
  } else if (identity === "defect") roles.push("defect_evidence");
  else if (identity === "test_case") roles.push("test_design_evidence");
  else if (identity === "test_execution") roles.push("test_execution_evidence");
  else if (identity === "container") {
    // Built-in defaults for the standard Jira container names; an administrator's Release Tracker role (Quality Sources) also counts.
    if (norm(t) === "epic") roles.push("initiative");
    else if (norm(t) === "test plan") roles.push("test_planning");
    else if (norm(t) === "test set") roles.push("test_grouping");
    else if (has(cfg.releaseTrackers, t) || norm(t) === "release tracker") roles.push("release_tracking");
    else if (norm(t) === "idea") roles.push("discovery");
    else roles.push("planning_container");
  }
  return roles;
}

export function classifyType(typeName: string | null | undefined, cfg: ClassificationConfig, project: { projectKey?: string | null; jiraProjectId?: string | null } = {}): TypeClassification {
  const { identity, conflict, warnings } = identityOf(typeName, cfg);
  return { typeName: (typeName ?? "").trim(), identity, source: identity === "unknown" ? "default" : "organization", roles: rolesOf(typeName, cfg, project), warnings, conflict };
}

// ---- Metric eligibility (PROPOSED semantics; nothing live reads this yet) -------------------------------------------------------------------------

const decision = (metric: Metric, identity: Identity, role: Role | "none", eligible: boolean, source: Source, reason: string, cfg: ClassificationConfig, warnings: string[] = []): EligibilityDecision =>
  ({ eligible, classification: identity, analyticalRole: role, metric, source, reason, policyVersion: cfg.policyVersion, warnings });

const WORK_LIKE: Identity[] = ["work_item", "defect"];

/** May this issue contribute to this metric, and why. The decision comes with its explanation; an unknown or conflicted type is never eligible. */
export function decide(metric: Metric, issue: IssueRef, cfg: ClassificationConfig, ctx: DecisionContext = {}): EligibilityDecision {
  const name = (issue.typeName ?? "").trim();
  const { identity, conflict, warnings } = identityOf(name, cfg);
  const no = (role: Role | "none", reason: string, source: Source = "organization") => decision(metric, identity, role, false, source, reason, cfg, warnings);
  const yes = (role: Role | "none", reason: string, source: Source = "organization") => decision(metric, identity, role, true, source, reason, cfg, warnings);
  if (conflict) return no("none", conflict);
  if (identity === "unknown") return no("none", name ? `"${name}" is not classified in the organisation settings.` : "The issue has no type.", "default");

  switch (metric) {
    case "requirement_coverage_denominator":
    case "requirement_coverage_numerator": {
      if (identity !== "work_item") return no("none", `${labelOf(identity)} issues are never requirements.`);
      const req = requirementTypesFor(cfg, issue);
      const isReq = has(req.types, name);
      const viaProject = req.policy !== null && (has(req.policy.include, name) || has(req.policy.exclude, name));
      const source: Source = viaProject ? "project" : "organization";
      if (!isReq) return no("delivery_work", viaProject && has(req.policy!.exclude, name) ? `Excluded as a requirement for project ${req.policy!.projectKey}.` : `"${name}" is delivery work here, not a requirement. A project can opt it in explicitly.`, source);
      if (metric === "requirement_coverage_denominator") return yes("requirement", viaProject ? `Eligible through the policy for project ${req.policy!.projectKey}.` : "A requirement candidate by the organisation default.", source);
      return ctx.evidence?.testEvidence === true
        ? yes("requirement", "A requirement with qualifying test evidence.", source)
        : no("requirement", "Not counted as covered: being a requirement type proves nothing about test coverage.", source);
    }
    case "defect_metrics":
      return identity === "defect" ? yes("defect_evidence", "An organisation defect or bug type. This does not show production impact.") : no("none", `${labelOf(identity)} issues are not defects.`);
    case "test_design_evidence":
      if (identity === "test_case") return yes("test_design_evidence", "An organisation test type assigned the test case role.");
      if (identity === "test_type") return no("none", "An organisation test type with no role assigned: evidence eligibility is unresolved.");
      return no("none", `${labelOf(identity)} issues are not test cases.`);
    case "test_execution_evidence":
      if (identity === "test_execution") return yes("test_execution_evidence", "An organisation test type assigned the test execution role. Done does not mean the tests passed.");
      if (identity === "test_type") return no("none", "An organisation test type with no role assigned: evidence eligibility is unresolved.");
      return no("none", identity === "container" ? "A planning container is not execution evidence." : `${labelOf(identity)} issues are not test executions.`);
    case "automation_coverage":
      return no("none", "No automation evidence source exists, so nothing is eligible.", "default");
    case "sprint_delivery_scope":
    case "release_scope":
    case "release_quality":
    case "workload_scope":
    case "capacity_demand":
      if (WORK_LIKE.includes(identity)) return yes(identity === "defect" ? "defect_evidence" : rolesOf(name, cfg, issue)[0] ?? "delivery_work", `${labelOf(identity)} issues are delivery work.`);
      return no("none", identity === "container" ? "A container groups work; its children carry the work." : `${labelOf(identity)} issues are not delivery work.`);
  }
}

const LABELS: Record<Identity, string> = { work_item: "Work item", defect: "Defect", test_case: "Test case", test_execution: "Test execution", test_type: "Unassigned test", container: "Container", other: "Other", unknown: "Unclassified" };
export const labelOf = (i: Identity) => LABELS[i];

// ---- Legacy semantics (what the live metrics do today), for read-only comparison ----------------------------------------------------------------

export type LegacyRules = { requirementMapped: string[]; defectNames: string[] };
/** Release Analytics (Phase 3) decides "defect" with this regular expression, not with the organisation lists. Recorded here so the difference is visible. */
export const RELEASE_ANALYTICS_DEFECT_REGEX = /\b(bug|defect)\b/i;

/** What each live consumer does today. Sprint, release, workload and capacity apply no issue-type filter; requirement and defect metrics use the Phase 6 mapping. */
export function legacyEligible(metric: Metric, typeName: string, rules: LegacyRules): boolean {
  switch (metric) {
    case "requirement_coverage_denominator": return has(rules.requirementMapped, typeName);
    case "defect_metrics": return has(rules.defectNames, typeName);
    case "sprint_delivery_scope": case "release_scope": case "release_quality": case "workload_scope": case "capacity_demand": return true;
    default: return false;
  }
}

export type CountRow = { projectKey: string | null; jiraProjectId?: string | null; typeName: string; count: number };
export type ComparisonRow = { metric: Metric; current: number; proposed: number; delta: number; description: string; byType: { typeName: string; current: number; proposed: number }[] };

const DESCRIBE: Partial<Record<Metric, string>> = {
  requirement_coverage_denominator: "Requirement coverage denominator: Phase 6 mapping today, organisation default plus project policies proposed.",
  sprint_delivery_scope: "Sprint delivery scope: every issue in the sprint today, work items and defects proposed.",
  release_scope: "Release scope: every issue linked to the version today, work items and defects proposed.",
  workload_scope: "Workload scope: every active issue today, work items and defects proposed.",
  capacity_demand: "Capacity demand: no type rule today, work items and defects proposed.",
  defect_metrics: "Defect metrics: the organisation defect and bug lists on both sides (Release Analytics differs, see the regex note).",
};

/** Read-only: how many of the given issues each metric would count today versus under the proposed classification. Applies nothing. */
export function compareEligibility(rows: CountRow[], cfg: ClassificationConfig, rules: LegacyRules, metrics: Metric[] = ["requirement_coverage_denominator", "sprint_delivery_scope", "release_scope", "workload_scope", "capacity_demand", "defect_metrics"]): ComparisonRow[] {
  return metrics.map((metric) => {
    const by = new Map<string, { current: number; proposed: number }>();
    let current = 0, proposed = 0;
    for (const r of rows) {
      const cur = legacyEligible(metric, r.typeName, rules) ? r.count : 0;
      const pro = decide(metric, { typeName: r.typeName, projectKey: r.projectKey, jiraProjectId: r.jiraProjectId ?? null }, cfg).eligible ? r.count : 0;
      current += cur; proposed += pro;
      const e = by.get(r.typeName) ?? { current: 0, proposed: 0 };
      e.current += cur; e.proposed += pro;
      by.set(r.typeName, e);
    }
    return { metric, current, proposed, delta: proposed - current, description: DESCRIBE[metric] ?? metric, byType: [...by.entries()].map(([typeName, v]) => ({ typeName, ...v })).filter((x) => x.current !== x.proposed).sort((a, b) => Math.abs(b.proposed - b.current) - Math.abs(a.proposed - a.current)) };
  });
}

// ---- Link evidence ----------------------------------------------------------------------------------------------------------------------------------

export type LinkEnd = { key: string; typeName: string | null; projectKey?: string | null; jiraProjectId?: string | null };
export type LinkDecision = { counts: boolean; evidence: "test_design" | "test_execution" | null; sourceKey: string | null; subjectKey: string | null; reason: string };

/**
 * Does a Jira link contribute coverage evidence? Only when ALL hold: the link type has verified "tests" semantics (an administrator mapped it), exactly one
 * end is a test (case or execution by organisation identity and Phase 6 role), the OTHER end is a requirement-eligible issue in ITS OWN project, and the
 * same (test, requirement) pair has not already been counted. Direction does not matter. A link that fails any step contributes nothing and says why.
 */
export function linkEvidence(link: { linkType: string; from: LinkEnd; to: LinkEnd }, cfg: ClassificationConfig, verifiedTestLinkTypes: string[], alreadyCounted: Set<string> = new Set()): LinkDecision {
  const no = (reason: string): LinkDecision => ({ counts: false, evidence: null, sourceKey: null, subjectKey: null, reason });
  if (!has(verifiedTestLinkTypes, link.linkType)) return no(`The "${link.linkType}" link type has no verified "tests" meaning.`);
  const kind = (e: LinkEnd) => { const i = identityOf(e.typeName, cfg).identity; return i === "test_execution" ? "test_execution" as const : i === "test_case" ? "test_design" as const : null; };
  const a = kind(link.from), b = kind(link.to);
  if (a && b) return no("Both ends are tests, so neither is the requirement.");
  if (!a && !b) return no("Neither end is a test, so this is not test evidence (for example Task to Story).");
  const [src, subject, evidence] = a ? [link.from, link.to, a] : [link.to, link.from, b!];
  const d = decide("requirement_coverage_denominator", subject, cfg);
  if (!d.eligible) return no(`The other end is not a requirement here: ${d.reason}`);
  const pair = `${src.key}|${subject.key}`;
  if (alreadyCounted.has(pair)) return no("This test is already counted for this requirement.");
  return { counts: true, evidence, sourceKey: src.key, subjectKey: subject.key, reason: "A verified tests link from a test to an eligible requirement." };
}
