import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { loadClassificationConfig } from "./config";
import { CONSUMERS, MODULES_BY_IDENTITY } from "./consumers";
import { norm, type ClassificationConfig } from "./model";
import { classifyType, compareEligibility, decide, requirementTypesFor, type CountRow } from "./resolve";
import { loadProjects } from "./policies";

// Read-only views for the Settings page. ORGANISATION-WIDE by design: this is administrator configuration (manage_settings), the same standing as the
// settings it explains. Restricted viewers never reach these loaders; Quality Sources gets its own reduced payload (see quality/sources/load.ts).

async function countRows(): Promise<(CountRow & { projectName: string })[]> {
  const rows = await prisma.$queryRaw<{ project_key: string; jira_project_id: string | null; name: string; type_name: string | null; n: bigint }[]>`
    SELECT p.project_key, p.jira_project_id, p.name, it.name type_name, count(*) n
    FROM jira_issues ji JOIN jira_projects p ON p.id = ji.project_id LEFT JOIN jira_issue_types it ON it.id = ji.issue_type_id
    WHERE ji.deleted_at IS NULL AND p.deleted_at IS NULL AND it.name IS NOT NULL
    GROUP BY 1, 2, 3, 4`;
  return rows.map((r) => ({ projectKey: r.project_key, jiraProjectId: r.jira_project_id, projectName: r.name, typeName: r.type_name as string, count: Number(r.n) }));
}

export type TypeRow = { typeName: string; issues: number; identity: string; roles: string[]; source: string; warnings: string[]; conflict: string | null; modules: string[] };
export type ProjectRow = { projectKey: string; name: string; jiraProjectId: string | null; hasStableId: boolean; issues: number; byType: { typeName: string; count: number; identity: string }[]; policy: { include: string[]; exclude: string[]; updatedAt: string; updatedByUserId: number | null; basis: string } | null; requirementTypes: string[] };

export async function loadClassificationOverview() {
  const [cfg, projects, rows] = await Promise.all([loadClassificationConfig({ withPhase6Roles: true }), loadProjects(), countRows()]);
  const byType = new Map<string, number>();
  for (const r of rows) byType.set(r.typeName, (byType.get(r.typeName) ?? 0) + r.count);
  const types: TypeRow[] = [...byType.entries()].sort((a, b) => b[1] - a[1]).map(([typeName, issues]) => {
    const c = classifyType(typeName, cfg);
    return { typeName, issues, identity: c.identity, roles: c.roles, source: c.source, warnings: c.warnings, conflict: c.conflict, modules: MODULES_BY_IDENTITY[c.identity] ?? [] };
  });
  const perProject = new Map<string, typeof rows>();
  for (const r of rows) perProject.set(norm(r.projectKey ?? ""), [...(perProject.get(norm(r.projectKey ?? "")) ?? []), r]);
  const projectRows: ProjectRow[] = projects.map((p) => {
    const mine = perProject.get(norm(p.projectKey)) ?? [];
    const req = requirementTypesFor(cfg, { projectKey: p.projectKey, jiraProjectId: p.jiraProjectId });
    return {
      projectKey: p.projectKey, name: p.name, jiraProjectId: p.jiraProjectId, hasStableId: !!p.jiraProjectId, issues: mine.reduce((s, r) => s + r.count, 0),
      byType: mine.map((r) => ({ typeName: r.typeName, count: r.count, identity: classifyType(r.typeName, cfg).identity })).filter((t) => t.identity === "work_item").sort((a, b) => b.count - a.count),
      policy: req.policy ? { include: req.policy.include, exclude: req.policy.exclude, updatedAt: req.policy.updatedAt, updatedByUserId: req.policy.updatedByUserId, basis: req.basis } : null,
      requirementTypes: req.types,
    };
  });
  const mappings = await (await import("@/lib/quality/mappings")).loadMappings();
  const comparison = compareEligibility(rows, cfg, { requirementMapped: mappings.requirement_type, defectNames: cfg.org.defect });
  return {
    policyVersion: cfg.policyVersion,
    org: cfg.org, requirementDefault: cfg.requirementDefault, conflicts: cfg.conflicts,
    types, projects: projectRows, comparison,
    projectIds: { withStableId: projects.filter((p) => p.jiraProjectId).length, total: projects.length },
    consumers: CONSUMERS,
    note: "Previews only: no metric reads these policies. Saving a policy changes no published number.",
  };
}

export type PreviewInput = { projectKey: string; include: string[]; exclude: string[] };

/** What a prospective policy would do to ONE project's requirement denominator. Read-only; applies nothing. */
export async function previewPolicy(input: PreviewInput) {
  const cfg: ClassificationConfig = await loadClassificationConfig({ withPhase6Roles: true });
  const projects = await loadProjects();
  const project = projects.find((p) => norm(p.projectKey) === norm(input.projectKey));
  if (!project) return null;
  const rows = (await countRows()).filter((r) => norm(r.projectKey ?? "") === norm(project.projectKey));
  const proposedCfg: ClassificationConfig = { ...cfg, projectPolicies: [...cfg.projectPolicies.filter((p) => norm(p.projectKey) !== norm(project.projectKey)), { jiraProjectId: project.jiraProjectId, projectKey: project.projectKey, include: input.include, exclude: input.exclude, updatedAt: "", updatedByUserId: null }] };
  const ref = { projectKey: project.projectKey, jiraProjectId: project.jiraProjectId };
  const perType = rows.map((r) => ({ typeName: r.typeName, count: r.count, now: decide("requirement_coverage_denominator", { typeName: r.typeName, ...ref }, cfg).eligible, proposed: decide("requirement_coverage_denominator", { typeName: r.typeName, ...ref }, proposedCfg).eligible })).filter((t) => t.now || t.proposed);
  const currentTotal = perType.filter((t) => t.now).reduce((s, t) => s + t.count, 0);
  const proposedTotal = perType.filter((t) => t.proposed).reduce((s, t) => s + t.count, 0);

  // Qualifying evidence exists only after Phase 6 materialisation. Without it these figures are Unavailable, never zero.
  const [{ n: refRows }] = await prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) n FROM quality_evidence_refs`;
  let withEvidence: { now: number; proposed: number } | null = null;
  if (Number(refRows) > 0) {
    const eligibleNow = perType.filter((t) => t.now).map((t) => t.typeName), eligibleProposed = perType.filter((t) => t.proposed).map((t) => t.typeName);
    const count = async (types: string[]) => types.length === 0 ? 0 : Number((await prisma.$queryRaw<{ n: bigint }[]>(Prisma.sql`
      SELECT count(DISTINCT ji.issue_key) n FROM jira_issues ji JOIN jira_issue_types it ON it.id = ji.issue_type_id JOIN quality_evidence_refs r ON r.subject_key = ji.issue_key AND r.state <> 'cancelled'
      WHERE ji.project_id = ${project.id} AND ji.deleted_at IS NULL AND it.name = ANY(${types}::text[])`))[0].n);
    withEvidence = { now: await count(eligibleNow), proposed: await count(eligibleProposed) };
  }
  const pct = (a: number | null, b: number) => (a === null || b === 0 ? null : Math.round((a / b) * 1000) / 10);
  return {
    project: { projectKey: project.projectKey, name: project.name, hasStableId: !!project.jiraProjectId },
    requirementTypes: { now: requirementTypesFor(cfg, ref).types, proposed: requirementTypesFor(proposedCfg, ref).types },
    denominator: { now: currentTotal, proposed: proposedTotal, additional: proposedTotal - currentTotal },
    byType: perType,
    evidence: withEvidence === null
      ? { available: false as const, note: "Unavailable: no test evidence has been materialised yet, so coverage cannot be previewed." }
      : { available: true as const, withEvidenceNow: withEvidence.now, withEvidenceProposed: withEvidence.proposed, withoutEvidenceNow: currentTotal - withEvidence.now, withoutEvidenceProposed: proposedTotal - withEvidence.proposed, coveragePctNow: pct(withEvidence.now, currentTotal), coveragePctProposed: pct(withEvidence.proposed, proposedTotal) },
    note: "Counts are issue totals before the live metric's own exclusions (deleted and cancelled work). A requirement type alone proves no coverage. Nothing is applied.",
  };
}
