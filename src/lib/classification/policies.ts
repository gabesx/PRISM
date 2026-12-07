import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { bumpCacheVersion, invalidateSettingsSnapshot } from "@/lib/settings";
import { KEYS, loadClassificationConfig, parsePolicies } from "./config";
import { asPolicyRecord, validatePolicy, type PolicyInput } from "./validate";
import { norm, type ProjectPolicy } from "./model";

// Project policies live in ONE internal setting row (not registered in SETTING_DEFAULTS, so the generic settings endpoint cannot write it). Every write
// validates against the live organisation classification, takes a transaction-scoped advisory lock so two admins cannot overwrite each other, and
// writes its audit row (before and after) in the same transaction. A policy only STORES intent: no metric reads it, so saving one changes no number.

export class PolicyError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type KnownProject = { id: number; jiraProjectId: string | null; projectKey: string; name: string };

export async function loadProjects(): Promise<KnownProject[]> {
  const rows = await prisma.jiraProject.findMany({ where: { deletedAt: null }, select: { id: true, jiraProjectId: true, projectKey: true, name: true }, orderBy: { projectKey: "asc" }, take: 2000 });
  return rows;
}

const LOCK = "jira_classification_policies";

type Change = { next: ProjectPolicy[]; before: ProjectPolicy | null; after: ProjectPolicy | null; action: string };

/** `change` returns null when there is nothing to do: then nothing is written and nothing is audited. */
async function mutate(userId: number, projectKey: string, change: (current: ProjectPolicy[], now: Date) => Change | null): Promise<Change | null> {
  const now = new Date();
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${LOCK}))`);
    const row = await tx.setting.findUnique({ where: { key: KEYS.projectPolicies } });
    let current: ProjectPolicy[] = [];
    try { current = row ? parsePolicies(JSON.parse(row.value)) : []; } catch { current = []; }
    const r = change(current, now);
    if (r === null) return null;
    const encoded = JSON.stringify(r.next);
    await tx.setting.upsert({ where: { key: KEYS.projectPolicies }, update: { value: encoded }, create: { key: KEYS.projectPolicies, value: encoded } });
    await tx.auditLog.create({ data: { userId, action: r.action, category: "general", resourceType: "jira_project", resourceId: projectKey.slice(0, 64), beforeState: r.before ? JSON.stringify(r.before) : null, afterState: r.after ? JSON.stringify(r.after) : null, details: JSON.stringify({ projectKey }) } });
    return r;
  });
  invalidateSettingsSnapshot();
  await bumpCacheVersion();
  return result;
}

/** Create or replace the policy for one project. */
export async function savePolicy(userId: number, input: PolicyInput): Promise<ProjectPolicy> {
  const projects = await loadProjects();
  const known = projects.find((p) => (input.jiraProjectId && p.jiraProjectId === input.jiraProjectId) || norm(p.projectKey) === norm(input.projectKey)) ?? null;
  const cfg = await loadClassificationConfig({ withPhase6Roles: true });
  const problems = validatePolicy(input, known ? { jiraProjectId: known.jiraProjectId, projectKey: known.projectKey } : null, cfg);
  if (problems.length > 0) throw new PolicyError(422, problems.map((p) => p.message).join(" "));
  // The stable id comes from the project record when it has one; a policy never invents an id.
  const record = asPolicyRecord({ ...input, projectKey: known!.projectKey, jiraProjectId: known!.jiraProjectId ?? input.jiraProjectId }, userId, new Date());
  const out = await mutate(userId, record.projectKey, (current) => {
    const same = (p: ProjectPolicy) => (record.jiraProjectId && p.jiraProjectId ? p.jiraProjectId === record.jiraProjectId : norm(p.projectKey) === norm(record.projectKey));
    const before = current.find(same) ?? null;
    const sameLists = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.some((y) => norm(y) === norm(x)));
    if (before && sameLists(before.include, record.include) && sameLists(before.exclude, record.exclude)) return null;
    return { next: [...current.filter((p) => !same(p)), record].sort((a, b) => a.projectKey.localeCompare(b.projectKey)), before, after: record, action: before ? "classification.project_policy.updated" : "classification.project_policy.created" };
  });
  if (out === null) return (await loadClassificationConfig()).projectPolicies.find((p) => norm(p.projectKey) === norm(record.projectKey)) ?? record;
  return out.after!;
}

/** Remove a project's policy (the project goes back to the organisation default). */
export async function removePolicy(userId: number, projectKey: string): Promise<void> {
  if (!projectKey.trim()) throw new PolicyError(422, "A project key is required.");
  const out = await mutate(userId, projectKey, (current) => {
    const before = current.find((p) => norm(p.projectKey) === norm(projectKey)) ?? null;
    if (!before) return null;
    return { next: current.filter((p) => norm(p.projectKey) !== norm(projectKey)), before, after: null, action: "classification.project_policy.removed" };
  });
  if (out === null) throw new PolicyError(404, "That project has no policy.");
}
