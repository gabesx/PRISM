import { createHash } from "node:crypto";
import { getSetting } from "@/lib/settings";
import { norm, type ClassificationConfig, type ConfigConflict, type ProjectPolicy } from "./model";

// Where the classification inputs live. The organisation settings that already exist stay authoritative; three new ones cover identities that had
// no setting before (work items, explicitly "other" types, the default requirement candidates). Project policies are stored under an INTERNAL key
// that is not registered in SETTING_DEFAULTS, so the generic settings endpoint cannot write it: only the validated policy endpoint can.

export const KEYS = {
  defect: "performance.defect_issue_type_names",
  bug: "performance.bug_issue_type_names",
  test: "performance.digest.project.test_issue_types",
  container: "performance.digest.project.container_issue_types",
  workItem: "performance.jira_classification.work_item_types",
  other: "performance.jira_classification.other_types",
  requirementDefault: "performance.jira_classification.requirement_default_types",
  projectPolicies: "performance.jira_classification.project_policies", // internal: NOT in SETTING_DEFAULTS
} as const;

export const CLASSIFICATION_LIST_KEYS = [KEYS.defect, KEYS.bug, KEYS.test, KEYS.container, KEYS.workItem, KEYS.other, KEYS.requirementDefault] as const;

const strList = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim()).filter(Boolean))] : []);
const has = (xs: string[], v: string) => xs.some((x) => norm(x) === norm(v));

export function parsePolicies(raw: unknown): ProjectPolicy[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectPolicy[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const key = typeof o.projectKey === "string" ? o.projectKey.trim() : "";
    if (!key) continue; // a policy with no project to attach to is ignored, never applied everywhere
    out.push({
      jiraProjectId: typeof o.jiraProjectId === "string" && o.jiraProjectId.trim() ? o.jiraProjectId.trim() : null,
      projectKey: key, include: strList(o.include), exclude: strList(o.exclude),
      updatedAt: typeof o.updatedAt === "string" ? o.updatedAt : "", updatedByUserId: typeof o.updatedByUserId === "number" ? o.updatedByUserId : null,
    });
  }
  return out;
}

export type RawClassificationInputs = {
  defect: unknown; bug: unknown; test: unknown; container: unknown; workItem: unknown; other: unknown; requirementDefault: unknown; policies: unknown;
  testRoles?: { testCase?: string[]; testExecution?: string[]; releaseTrackers?: string[] };
};

/** Pure: normalise the raw inputs and find overlaps between identity lists. */
export function buildConfig(raw: RawClassificationInputs): ClassificationConfig {
  const org = { defect: strList([...strList(raw.defect), ...strList(raw.bug)]), test: strList(raw.test), container: strList(raw.container), workItem: strList(raw.workItem), other: strList(raw.other) };
  const lists: [string, string[]][] = [["defect/bug types", org.defect], ["test issue types", org.test], ["container types", org.container], ["work item types", org.workItem], ["other types", org.other]];
  const seen = new Map<string, { name: string; lists: string[] }>();
  for (const [label, xs] of lists) for (const x of xs) {
    const k = norm(x);
    const e = seen.get(k) ?? { name: x, lists: [] };
    e.lists.push(label);
    seen.set(k, e);
  }
  const conflicts: ConfigConflict[] = [...seen.values()].filter((e) => e.lists.length > 1).map((e) => ({ type: e.name, lists: e.lists, message: `"${e.name}" is listed as ${e.lists.join(" and ")}. A type can have only one identity, so it is treated as Unknown until this is fixed.` }));
  const requirementDefault = strList(raw.requirementDefault);
  const projectPolicies = parsePolicies(raw.policies);
  const testRoles = { testCase: strList(raw.testRoles?.testCase), testExecution: strList(raw.testRoles?.testExecution) };
  const releaseTrackers = strList(raw.testRoles?.releaseTrackers);
  const policyVersion = createHash("sha256").update(JSON.stringify({ org, requirementDefault, projectPolicies: projectPolicies.map((p) => [p.jiraProjectId, p.projectKey, p.include, p.exclude]), testRoles, releaseTrackers })).digest("hex").slice(0, 12);
  return { org, requirementDefault, projectPolicies, testRoles, releaseTrackers, conflicts, policyVersion };
}

/**
 * Read the live configuration. Settings reads go through the shared 15 s snapshot, so this is cheap enough to call per request, and the result
 * is a plain object: build it ONCE and pass it to the resolver for every issue (the resolver never reads settings or the database itself).
 * `withPhase6Roles` also reads the admin's Phase 6 test and release-tracker roles; leave it off where only identities are needed.
 */
export async function loadClassificationConfig(opts: { withPhase6Roles?: boolean } = {}): Promise<ClassificationConfig> {
  const [defect, bug, test, container, workItem, other, requirementDefault, policies] = await Promise.all(
    [KEYS.defect, KEYS.bug, KEYS.test, KEYS.container, KEYS.workItem, KEYS.other, KEYS.requirementDefault, KEYS.projectPolicies].map((k) => getSetting(k)),
  );
  let testRoles: RawClassificationInputs["testRoles"];
  if (opts.withPhase6Roles) {
    const { loadStoredMappings } = await import("@/lib/quality/mappings");
    const m = await loadStoredMappings();
    testRoles = { testCase: m.test_type, testExecution: m.test_execution_type, releaseTrackers: m.release_tracker_type };
  }
  return buildConfig({ defect, bug, test, container, workItem, other, requirementDefault, policies, testRoles });
}

export { has };
