import { describe, expect, it } from "vitest";
import { buildConfig, parsePolicies } from "./config";
import { classifyType, compareEligibility, decide, identityOf, legacyEligible, linkEvidence, policyFor, requirementTypesFor, rolesOf } from "./resolve";
import { newClassificationConflicts, validatePolicy } from "./validate";

// Production-like organisation settings.
const PROD = {
  defect: ["Defect", "Defect Sub-task", "Defect Task"], bug: ["Bug"], test: ["Test Execution", "Sub Test Execution", "Test"], container: ["Epic", "Release Tracker", "Test Plan", "Test Set", "Idea"],
  workItem: ["Story", "Task", "Sub-task", "Subtask"], other: [] as string[], requirementDefault: ["Story"], policies: [] as unknown,
};
const cfgOf = (over: Partial<typeof PROD & { testRoles: { testCase?: string[]; testExecution?: string[]; releaseTrackers?: string[] } }> = {}) => buildConfig({ ...PROD, ...over });
const ROLES = { testCase: ["Test"], testExecution: ["Test Execution"], releaseTrackers: ["Release Tracker"] };
const pol = (projectKey: string, o: Record<string, unknown> = {}) => ({ projectKey, jiraProjectId: null, include: [], exclude: [], updatedAt: "2026-11-06T00:00:00Z", updatedByUserId: 1, ...o });

describe("identity: organisation settings are authoritative", () => {
  const c = cfgOf({ testRoles: ROLES });
  it.each([
    ["Bug", "defect"], ["Defect", "defect"], ["Defect Task", "defect"], ["Defect Sub-task", "defect"],
    ["Story", "work_item"], ["Task", "work_item"], ["Sub-task", "work_item"],
    ["Epic", "container"], ["Test Plan", "container"], ["Test Set", "container"], ["Release Tracker", "container"], ["Idea", "container"],
    ["Test", "test_case"], ["Test Execution", "test_execution"], ["Sub Test Execution", "test_type"],
  ])("%s is %s", (name, identity) => expect(identityOf(name, c).identity).toBe(identity));
  it("is case-insensitive and an unlisted, empty or missing type is Unknown, never guessed", () => {
    expect(identityOf("bug", c).identity).toBe("defect");
    for (const t of ["Initiative", "Spike", "", null, undefined]) expect(identityOf(t, c).identity, String(t)).toBe("unknown");
  });
  it("an organisation test type with no role stays unresolved and warns (Sub Test Execution)", () => {
    const r = identityOf("Sub Test Execution", c);
    expect(r.identity).toBe("test_type");
    expect(r.warnings[0]).toMatch(/no test role assigned/);
    expect(decide("test_execution_evidence", { typeName: "Sub Test Execution" }, c)).toMatchObject({ eligible: false });
    expect(decide("test_execution_evidence", { typeName: "Sub Test Execution" }, c).reason).toMatch(/unresolved/);
  });
  it("a type in two identity lists is a conflict: Unknown and ineligible for everything", () => {
    const x = cfgOf({ workItem: [...PROD.workItem, "Bug"] });
    expect(x.conflicts).toHaveLength(1);
    expect(identityOf("Bug", x)).toMatchObject({ identity: "unknown" });
    for (const m of ["defect_metrics", "sprint_delivery_scope", "requirement_coverage_denominator"] as const) expect(decide(m, { typeName: "Bug" }, x).eligible, m).toBe(false);
    expect(decide("defect_metrics", { typeName: "Bug" }, x).reason).toMatch(/defect\/bug types and work item types/);
  });
  it("a test role mapped as both case and execution is a conflict", () => {
    expect(identityOf("Test", cfgOf({ testRoles: { testCase: ["Test"], testExecution: ["Test"] } })).identity).toBe("unknown");
  });
  it("an explicitly 'other' type is Other and not eligible for delivery", () => {
    const x = cfgOf({ other: ["Spike"] });
    expect(identityOf("Spike", x).identity).toBe("other");
    expect(decide("sprint_delivery_scope", { typeName: "Spike" }, x).eligible).toBe(false);
  });
});

describe("analytical roles are separate from identity, and can overlap", () => {
  const c = cfgOf({ testRoles: ROLES });
  it("Story is delivery work AND a requirement; Task is delivery work only; Sub-task is child work", () => {
    expect(rolesOf("Story", c)).toEqual(["delivery_work", "requirement"]);
    expect(rolesOf("Task", c)).toEqual(["delivery_work"]);
    expect(rolesOf("Sub-task", c)).toEqual(["child_work"]);
  });
  it("containers get their planning roles; Release Tracker is release tracking and never a requirement", () => {
    expect(rolesOf("Epic", c)).toEqual(["initiative"]);
    expect(rolesOf("Test Plan", c)).toEqual(["test_planning"]);
    expect(rolesOf("Test Set", c)).toEqual(["test_grouping"]);
    expect(rolesOf("Release Tracker", c)).toEqual(["release_tracking"]);
    expect(rolesOf("Idea", c)).toEqual(["discovery"]);
    expect(rolesOf("Release Tracker", c)).not.toContain("requirement");
  });
  it("defect and test identities carry only evidence roles", () => {
    expect(rolesOf("Bug", c)).toEqual(["defect_evidence"]);
    expect(rolesOf("Test", c)).toEqual(["test_design_evidence"]);
    expect(rolesOf("Test Execution", c)).toEqual(["test_execution_evidence"]);
    expect(rolesOf("Sub Test Execution", c)).toEqual([]);
  });
  it("classifyType bundles identity, roles, warnings and the conflict", () => {
    expect(classifyType("Sub Test Execution", c)).toMatchObject({ identity: "test_type", roles: [], source: "organization" });
    expect(classifyType("Spike", c)).toMatchObject({ identity: "unknown", source: "default" });
  });
});

describe("project-specific Task requirement eligibility (default OFF)", () => {
  const A = pol("PRJA"); // Task stays delivery work
  const B = pol("PRJB", { include: ["Task"] }); // Task counts as a requirement
  const c = cfgOf({ policies: [A, B] });
  it("Story is a requirement everywhere by default; Task is not", () => {
    const none = cfgOf();
    expect(decide("requirement_coverage_denominator", { typeName: "Story", projectKey: "ANY" }, none).eligible).toBe(true);
    const t = decide("requirement_coverage_denominator", { typeName: "Task", projectKey: "ANY" }, none);
    expect(t.eligible).toBe(false);
    expect(t.analyticalRole).toBe("delivery_work");
    expect(t.reason).toMatch(/delivery work here/);
  });
  it("the same Task is a requirement in project B and not in project A", () => {
    expect(decide("requirement_coverage_denominator", { typeName: "Task", projectKey: "PRJB" }, c)).toMatchObject({ eligible: true, source: "project", analyticalRole: "requirement" });
    expect(decide("requirement_coverage_denominator", { typeName: "Task", projectKey: "PRJA" }, c)).toMatchObject({ eligible: false });
    expect(decide("requirement_coverage_denominator", { typeName: "Task", projectKey: "OTHER" }, c)).toMatchObject({ eligible: false });
  });
  it("an explicit project exclusion overrides the organisation default", () => {
    const x = cfgOf({ policies: [pol("PRJX", { exclude: ["Story"] })] });
    expect(decide("requirement_coverage_denominator", { typeName: "Story", projectKey: "PRJX" }, x)).toMatchObject({ eligible: false, source: "project" });
    expect(decide("requirement_coverage_denominator", { typeName: "Story", projectKey: "PRJZ" }, x).eligible).toBe(true);
  });
  it("exclude wins when the same type is somehow in both lists", () => {
    const x = cfgOf({ policies: [pol("PRJX", { include: ["Task"], exclude: ["Task"] })] });
    expect(decide("requirement_coverage_denominator", { typeName: "Task", projectKey: "PRJX" }, x).eligible).toBe(false);
  });
  it("a project can never opt a defect, test or container type in", () => {
    const x = cfgOf({ policies: [pol("PRJX", { include: ["Bug", "Test Execution", "Epic", "Test Plan"] })] });
    const r = requirementTypesFor(x, { projectKey: "PRJX" });
    expect(r.types).toEqual(["Story"]);
    expect(r.dropped.sort()).toEqual(["Bug", "Epic", "Test Execution", "Test Plan"]);
    for (const t of ["Bug", "Epic", "Test Execution"]) expect(decide("requirement_coverage_denominator", { typeName: t, projectKey: "PRJX" }, x).eligible, t).toBe(false);
  });
  it("matches by stable Jira id when both sides have one, so a project key rename does not break the policy", () => {
    const x = cfgOf({ policies: [pol("OLDKEY", { jiraProjectId: "10042", include: ["Task"] })] });
    expect(policyFor(x, { projectKey: "NEWKEY", jiraProjectId: "10042" })).toMatchObject({ basis: "jira_project_id" });
    expect(decide("requirement_coverage_denominator", { typeName: "Task", projectKey: "NEWKEY", jiraProjectId: "10042" }, x).eligible).toBe(true);
  });
  it("a reused key with a DIFFERENT id is a different project and gets no policy", () => {
    const x = cfgOf({ policies: [pol("PRJ", { jiraProjectId: "10042", include: ["Task"] })] });
    expect(policyFor(x, { projectKey: "PRJ", jiraProjectId: "99999" })).toBeNull();
  });
  it("falls back to the exact project key when an id is missing on either side (the case in production today), and says it did", () => {
    const x = cfgOf({ policies: [pol("PRJB", { jiraProjectId: "10042", include: ["Task"] })] });
    expect(policyFor(x, { projectKey: "prjb", jiraProjectId: null })).toMatchObject({ basis: "project_key" });
    expect(policyFor(x, { projectKey: "OTHER", jiraProjectId: null })).toBeNull();
  });
  it("a missing project fails safe: no policy, the organisation default applies", () => {
    expect(decide("requirement_coverage_denominator", { typeName: "Task" }, c).eligible).toBe(false);
    expect(decide("requirement_coverage_denominator", { typeName: "Story" }, c).eligible).toBe(true);
  });
  it("a policy with no project key is ignored, never applied everywhere", () => {
    expect(parsePolicies([{ include: ["Task"] }, null, "x", { projectKey: "  " }])).toEqual([]);
  });
  it("the numerator needs qualifying test evidence: a requirement type alone proves nothing", () => {
    expect(decide("requirement_coverage_numerator", { typeName: "Story" }, c)).toMatchObject({ eligible: false });
    expect(decide("requirement_coverage_numerator", { typeName: "Story" }, c, { evidence: { testEvidence: true } })).toMatchObject({ eligible: true });
    expect(decide("requirement_coverage_numerator", { typeName: "Task", projectKey: "PRJA" }, c, { evidence: { testEvidence: true } }).eligible).toBe(false);
  });
});

describe("policy validation (server side)", () => {
  const c = cfgOf({ testRoles: ROLES });
  const known = { jiraProjectId: null, projectKey: "PRJB" };
  it("accepts Task for a known project", () => expect(validatePolicy({ jiraProjectId: null, projectKey: "PRJB", include: ["Task"], exclude: [] }, known, c)).toEqual([]));
  it.each([
    [["Bug"], "defect type"], [["Epic"], "container type"], [["Test"], "test case type"], [["Spike"], "not classified"],
  ])("rejects including %j (%s)", (include) => {
    const p = validatePolicy({ jiraProjectId: null, projectKey: "PRJB", include, exclude: [] }, known, c);
    expect(p).toHaveLength(1);
    expect(p[0].field).toBe("include");
  });
  it("rejects an unknown project, a mismatched key or id, an include that is also excluded, and bad names", () => {
    expect(validatePolicy({ jiraProjectId: null, projectKey: "NOPE", include: [], exclude: [] }, null, c)[0].field).toBe("project");
    expect(validatePolicy({ jiraProjectId: null, projectKey: "OTHER", include: [], exclude: [] }, known, c)[0].message).toMatch(/does not match/);
    expect(validatePolicy({ jiraProjectId: "1", projectKey: "PRJB", include: [], exclude: [] }, { jiraProjectId: "2", projectKey: "PRJB" }, c)[0].message).toMatch(/id does not match/);
    expect(validatePolicy({ jiraProjectId: null, projectKey: "PRJB", include: ["Task"], exclude: ["task"] }, known, c).some((x) => /both included and excluded/.test(x.message))).toBe(true);
    expect(validatePolicy({ jiraProjectId: null, projectKey: "PRJB", include: ["<b>"], exclude: [] }, known, c).length).toBeGreaterThan(0);
    expect(validatePolicy({ jiraProjectId: null, projectKey: "PRJB", include: [], exclude: Array.from({ length: 21 }, (_, i) => `T${i}`) }, known, c)[0].message).toMatch(/At most 20/);
  });
});

describe("saving the organisation lists", () => {
  const stored = { "performance.defect_issue_type_names": PROD.defect, "performance.bug_issue_type_names": PROD.bug, "performance.digest.project.test_issue_types": PROD.test, "performance.digest.project.container_issue_types": PROD.container, "performance.jira_classification.work_item_types": PROD.workItem, "performance.jira_classification.other_types": [], "performance.jira_classification.requirement_default_types": ["Story"] };
  it("accepts a consistent change", () => expect(newClassificationConflicts(stored, { "performance.jira_classification.work_item_types": [...PROD.workItem, "Spike"] })).toEqual([]));
  it("rejects a change that gives a type two identities", () => {
    const r = newClassificationConflicts(stored, { "performance.jira_classification.work_item_types": [...PROD.workItem, "Bug"] });
    expect(r).toHaveLength(1);
    expect(r[0].message).toMatch(/only one identity/);
  });
  it("rejects a default requirement type that is not a work item", () => {
    expect(newClassificationConflicts(stored, { "performance.jira_classification.requirement_default_types": ["Story", "Epic"] })[0].message).toMatch(/not a work item type/);
  });
  it("does not block an unrelated save because of a conflict that already exists", () => {
    const legacy = { ...stored, "performance.jira_classification.work_item_types": [...PROD.workItem, "Bug"] };
    expect(newClassificationConflicts(legacy, { "performance.jira_classification.other_types": ["Spike"] })).toEqual([]);
  });
});

describe("read-only comparison with the live behaviour (nothing is applied)", () => {
  const rows = [
    { projectKey: "PRJA", typeName: "Story", count: 100 }, { projectKey: "PRJA", typeName: "Task", count: 400 }, { projectKey: "PRJB", typeName: "Story", count: 50 }, { projectKey: "PRJB", typeName: "Task", count: 300 },
    { projectKey: "PRJA", typeName: "Epic", count: 20 }, { projectKey: "PRJA", typeName: "Bug", count: 30 }, { projectKey: "PRJA", typeName: "Test Execution", count: 60 }, { projectKey: "PRJA", typeName: "Release Tracker", count: 5 },
  ];
  const cfg = cfgOf({ policies: [pol("PRJB", { include: ["Task"] })], testRoles: ROLES });
  const rules = { requirementMapped: ["Story"], defectNames: [...PROD.defect, "Bug"] };
  const by = (m: string) => compareEligibility(rows, cfg, rules).find((r) => r.metric === m)!;
  it("requirement denominator: Story only today; the project policy adds only project B's Tasks", () => {
    expect(by("requirement_coverage_denominator")).toMatchObject({ current: 150, proposed: 450, delta: 300 });
    expect(by("requirement_coverage_denominator").byType).toEqual([{ typeName: "Task", current: 0, proposed: 300 }]);
  });
  it("sprint, release, workload and capacity: no type filter today; containers and tests drop out of the proposal", () => {
    for (const m of ["sprint_delivery_scope", "release_scope", "workload_scope", "capacity_demand"]) {
      expect(by(m), m).toMatchObject({ current: 965, proposed: 880, delta: -85 });
      expect(by(m).byType.map((t) => t.typeName).sort(), m).toEqual(["Epic", "Release Tracker", "Test Execution"]);
    }
  });
  it("defect metrics agree when both sides read the organisation lists", () => expect(by("defect_metrics")).toMatchObject({ current: 30, proposed: 30, delta: 0 }));
  it("the comparison never mutates the configuration or the inputs", () => {
    const before = JSON.stringify([cfg, rows]);
    compareEligibility(rows, cfg, rules);
    expect(JSON.stringify([cfg, rows])).toBe(before);
  });
  it("legacy rules are exactly what the live consumers do", () => {
    expect(legacyEligible("sprint_delivery_scope", "Epic", rules)).toBe(true);
    expect(legacyEligible("requirement_coverage_denominator", "Task", rules)).toBe(false);
    expect(legacyEligible("automation_coverage", "Test", rules)).toBe(false);
  });
});

describe("eligibility per metric and double counting", () => {
  const c = cfgOf({ testRoles: ROLES });
  it("containers and defects are never requirements; defects are not test evidence; containers are not execution evidence", () => {
    for (const t of ["Epic", "Test Plan", "Release Tracker", "Idea", "Bug"]) expect(decide("requirement_coverage_denominator", { typeName: t }, c).eligible, t).toBe(false);
    expect(decide("test_execution_evidence", { typeName: "Test Plan" }, c).reason).toMatch(/planning container is not execution evidence/);
    expect(decide("test_design_evidence", { typeName: "Test" }, c).eligible).toBe(true);
    expect(decide("test_execution_evidence", { typeName: "Test Execution" }, c)).toMatchObject({ eligible: true, analyticalRole: "test_execution_evidence" });
  });
  it("a defect identity does not establish a production escape or any outcome", () => {
    const d = decide("defect_metrics", { typeName: "Defect" }, c);
    expect(d).toMatchObject({ eligible: true, analyticalRole: "defect_evidence" });
    expect(d.reason).toMatch(/does not show production impact/);
  });
  it("automation coverage is never eligible: there is no evidence source", () => {
    expect(decide("automation_coverage", { typeName: "Test" }, c).eligible).toBe(false);
  });
  it("every decision carries its explanation and the policy version", () => {
    const d = decide("sprint_delivery_scope", { typeName: "Story" }, c);
    expect(d.reason.length).toBeGreaterThan(5);
    expect(d.policyVersion).toBe(c.policyVersion);
    expect(cfgOf({ workItem: [...PROD.workItem, "Spike"] }).policyVersion).not.toBe(c.policyVersion);
  });
});

describe("Jira links count as evidence only when verified", () => {
  const c = cfgOf({ testRoles: ROLES, policies: [pol("PRJB", { include: ["Task"] })] });
  const end = (key: string, typeName: string, projectKey = "PRJA") => ({ key, typeName, projectKey });
  const L = ["Test"];
  it("a verified tests link from an execution to a Story counts, in either direction, once", () => {
    const seen = new Set<string>();
    const a = linkEvidence({ linkType: "Test", from: end("E-1", "Test Execution"), to: end("S-1", "Story") }, c, L, seen);
    expect(a).toMatchObject({ counts: true, evidence: "test_execution", sourceKey: "E-1", subjectKey: "S-1" });
    seen.add("E-1|S-1");
    expect(linkEvidence({ linkType: "Test", from: end("S-1", "Story"), to: end("E-1", "Test Execution") }, c, L, seen)).toMatchObject({ counts: false, reason: expect.stringMatching(/already counted/) });
  });
  it("Task to Story and Task to Task 'tests' links are NOT evidence (neither end is a test)", () => {
    expect(linkEvidence({ linkType: "Test", from: end("T-1", "Task"), to: end("S-1", "Story") }, c, L)).toMatchObject({ counts: false, reason: expect.stringMatching(/Neither end is a test/) });
    expect(linkEvidence({ linkType: "Test", from: end("T-1", "Task"), to: end("T-2", "Task") }, c, L).counts).toBe(false);
  });
  it("an unverified link type never counts (created, causes, ...)", () => {
    for (const lt of ["Defect", "Problem/Incident", "Blocks"]) expect(linkEvidence({ linkType: lt, from: end("E-1", "Test Execution"), to: end("S-1", "Story") }, c, L).counts, lt).toBe(false);
  });
  it("the requirement end must be eligible IN ITS OWN PROJECT", () => {
    expect(linkEvidence({ linkType: "Test", from: end("E-1", "Test Execution"), to: end("T-1", "Task", "PRJA") }, c, L).counts).toBe(false);
    expect(linkEvidence({ linkType: "Test", from: end("E-1", "Test Execution"), to: end("T-1", "Task", "PRJB") }, c, L).counts).toBe(true);
  });
  it("a defect, a container or a test on the other end is not a requirement; two tests cancel out", () => {
    for (const t of ["Defect Task", "Epic", "Release Tracker"]) expect(linkEvidence({ linkType: "Test", from: end("E-1", "Test Execution"), to: end("X-1", t) }, c, L).counts, t).toBe(false);
    expect(linkEvidence({ linkType: "Test", from: end("E-1", "Test Execution"), to: end("T-1", "Test") }, c, L).reason).toMatch(/Both ends are tests/);
  });
  it("an organisation test type with no role gives no evidence (Sub Test Execution)", () => {
    expect(linkEvidence({ linkType: "Test", from: end("E-1", "Sub Test Execution"), to: end("S-1", "Story") }, c, L).counts).toBe(false);
  });
});
