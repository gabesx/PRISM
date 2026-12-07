import { CLASSIFICATION_LIST_KEYS, buildConfig, KEYS, type RawClassificationInputs } from "./config";
import { identityOf } from "./resolve";
import { norm, type ConfigConflict, type ProjectPolicy } from "./model";

const has = (xs: string[], v: string) => xs.some((x) => norm(x) === norm(v));

/** Raw setting values keyed by setting key (what the Settings form posts / what is stored). */
export type RawListSettings = Partial<Record<(typeof CLASSIFICATION_LIST_KEYS)[number], unknown>>;

const toInputs = (s: RawListSettings, policies: unknown = []): RawClassificationInputs => ({
  defect: s[KEYS.defect], bug: s[KEYS.bug], test: s[KEYS.test], container: s[KEYS.container], workItem: s[KEYS.workItem], other: s[KEYS.other], requirementDefault: s[KEYS.requirementDefault], policies,
});

/**
 * Save-time check for the organisation lists. Rejects only conflicts the change would INTRODUCE (a type that ends up in two identity lists, or a default
 * requirement type that is not a work item), so a legacy overlap that already exists never blocks an unrelated settings save.
 */
export function newClassificationConflicts(stored: RawListSettings, candidate: RawListSettings): ConfigConflict[] {
  const before = buildConfig(toInputs(stored));
  const after = buildConfig(toInputs({ ...stored, ...candidate }));
  const existing = new Set(before.conflicts.map((c) => norm(c.type)));
  const introduced = after.conflicts.filter((c) => !existing.has(norm(c.type)));
  const asWork = (cfg: ReturnType<typeof buildConfig>) => cfg.requirementDefault.filter((t) => identityOf(t, cfg).identity !== "work_item").map((t) => norm(t));
  const badBefore = new Set(asWork(before));
  for (const t of after.requirementDefault) {
    if (identityOf(t, after).identity !== "work_item" && !badBefore.has(norm(t))) introduced.push({ type: t, lists: ["requirement default types"], message: `"${t}" cannot be a default requirement type because it is not a work item type.` });
  }
  return introduced;
}

export type PolicyInput = { jiraProjectId: string | null; projectKey: string; include: string[]; exclude: string[] };
export type PolicyProblem = { field: "project" | "include" | "exclude"; message: string };

/** Validate a project policy against the current configuration. Server-side; the UI check is a convenience only. */
export function validatePolicy(input: PolicyInput, known: { jiraProjectId: string | null; projectKey: string } | null, cfg: ReturnType<typeof buildConfig>): PolicyProblem[] {
  const problems: PolicyProblem[] = [];
  if (!known) problems.push({ field: "project", message: "That Jira project is not known to the application." });
  else {
    if (norm(known.projectKey) !== norm(input.projectKey)) problems.push({ field: "project", message: "The project key does not match the project." });
    if (known.jiraProjectId && input.jiraProjectId && known.jiraProjectId !== input.jiraProjectId) problems.push({ field: "project", message: "The Jira project id does not match the project." });
  }
  for (const [field, list] of [["include", input.include], ["exclude", input.exclude]] as const) {
    if (list.length > 20) problems.push({ field, message: "At most 20 issue types per list." });
    for (const t of list) {
      if (!t.trim() || t.length > 120 || /[\u0000-\u001f<>]/.test(t)) problems.push({ field, message: "Issue type names must be 1 to 120 characters without control characters." });
    }
  }
  for (const t of input.include) {
    const id = identityOf(t, cfg);
    if (id.conflict) problems.push({ field: "include", message: id.conflict });
    else if (id.identity !== "work_item") problems.push({ field: "include", message: `"${t}" is ${id.identity === "unknown" ? "not classified" : `a ${id.identity.replace("_", " ")} type`} in the organisation settings, so it cannot be a requirement. Only work item types can.` });
  }
  for (const t of input.include) if (has(input.exclude, t)) problems.push({ field: "exclude", message: `"${t}" is both included and excluded.` });
  return problems;
}

export const asPolicyRecord = (p: PolicyInput, userId: number, now: Date): ProjectPolicy => ({
  jiraProjectId: p.jiraProjectId, projectKey: p.projectKey.trim(), include: [...new Set(p.include.map((x) => x.trim()))], exclude: [...new Set(p.exclude.map((x) => x.trim()))], updatedAt: now.toISOString(), updatedByUserId: userId,
});
