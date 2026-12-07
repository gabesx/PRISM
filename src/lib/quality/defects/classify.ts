import { Prisma, type User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can } from "../access";
import type { QualityMappings } from "../mappings";
import { issueScopeSql, type QualityScope } from "../scope";
import { DEFECT_KEY, parseClassification } from "./rules";
export { BASIS_MAX, BASIS_MIN, CLASSIFY_IMPACTS, CLASSIFY_STAGES, parseClassification, type ClassifyImpact, type ClassifyStage, type ClassificationValues } from "./rules";

// Defect classification workflow. The stage rules mirror the database CHECK constraints exactly (the database is the last line of defence):
//   production_escape  needs production_impact = confirmed AND a release; pre_release cannot have confirmed impact; basis is 10-500 characters.
// A new classification supersedes the current row in ONE transaction under a per-defect advisory lock (namespace 7060); the audit row (category
// `quality`, quality.defect.classified) commits in the same transaction and carries only the classification before/after, never other defect fields.

export const LOCK_CLASSIFY = 7060;
export class ClassifyError extends Error {
  constructor(readonly status: 403 | 404 | 422, message: string) { super(message); }
}
export type ClassificationView = { id: number; stage: string; productionImpact: string; releaseVersionId: number | null; releaseName: string | null; basis: string; decidedBy: string | null; decidedAt: string; supersededAt: string | null; current: boolean };

/** True when the defect exists, has a mapped defect issue type, is not deleted and is in the viewer's scope. Otherwise "missing" (never "hidden"). */
export async function visibleDefect(scope: QualityScope, mappings: QualityMappings, key: string): Promise<boolean> {
  if (mappings.defect_type.length === 0) return false;
  const types = [...new Set(mappings.defect_type.map((x) => x.trim().toLowerCase()))];
  const rows = await prisma.$queryRaw<Array<{ one: number }>>(Prisma.sql`
    SELECT 1 one FROM jira_issues ji JOIN jira_issue_types it ON it.id = ji.issue_type_id
    WHERE ji.issue_key = ${key} AND ji.deleted_at IS NULL AND lower(it.name) = ANY(${types}::text[]) AND ${issueScopeSql(scope)} LIMIT 1`);
  return rows.length > 0;
}

type Actor = { user: User; scope: QualityScope; mappings: QualityMappings };

export async function classifyDefect(a: Actor, raw: Record<string, unknown>): Promise<ClassificationView> {
  if (!can(a.user, "quality.classify")) throw new ClassifyError(403, "Forbidden.");
  const p = parseClassification(raw);
  if (!p.ok) throw new ClassifyError(422, p.message);
  const v = p.value;
  // A hidden defect is indistinguishable from a missing one, and is answered before anything else about the request is checked.
  if (!(await visibleDefect(a.scope, a.mappings, v.defectKey))) throw new ClassifyError(404, "Defect not found.");
  const row = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${LOCK_CLASSIFY}::int, hashtext(${v.defectKey}))`;
    if (v.releaseVersionId !== null && !(await tx.jiraVersion.findUnique({ where: { jiraVersionId: v.releaseVersionId }, select: { jiraVersionId: true } }))) throw new ClassifyError(422, "The release does not exist.");
    const before = await tx.qualityDefectClassification.findFirst({ where: { defectKey: v.defectKey, supersededAt: null } });
    const now = new Date();
    if (before) await tx.qualityDefectClassification.update({ where: { id: before.id }, data: { supersededAt: now } });
    const created = await tx.qualityDefectClassification.create({
      data: { defectKey: v.defectKey, stage: v.stage, productionImpact: v.productionImpact, releaseVersionId: v.releaseVersionId, basis: v.basis, decidedByUserId: a.user.id, decidedAt: now },
    });
    const shape = (c: { stage: string; productionImpact: string; releaseVersionId: number | null; basis: string }) => ({ stage: c.stage, productionImpact: c.productionImpact, releaseVersionId: c.releaseVersionId, basis: c.basis });
    await tx.auditLog.create({
      data: { userId: a.user.id, action: "quality.defect.classified", category: "quality", resourceType: "defect", resourceId: v.defectKey, beforeState: before ? JSON.stringify(shape(before)) : null, afterState: JSON.stringify(shape(created)) },
    });
    return created;
  });
  return { id: row.id, stage: row.stage, productionImpact: row.productionImpact, releaseVersionId: row.releaseVersionId, releaseName: null, basis: row.basis, decidedBy: a.user.name ?? null, decidedAt: row.decidedAt.toISOString(), supersededAt: null, current: true };
}

/** Classification history of one visible defect, newest first (bounded). A hidden or unmapped defect is "not found". */
export async function classificationHistory(scope: QualityScope, mappings: QualityMappings, key: string): Promise<ClassificationView[] | null> {
  if (!DEFECT_KEY.test(key) || !(await visibleDefect(scope, mappings, key))) return null;
  const rows = await prisma.qualityDefectClassification.findMany({ where: { defectKey: key }, orderBy: [{ decidedAt: "desc" }, { id: "desc" }], take: 100, include: { release: { select: { name: true } } } });
  const users = rows.length === 0 ? [] : await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.decidedByUserId))] } }, select: { id: true, name: true } });
  const nameOf = new Map(users.map((u) => [u.id, u.name]));
  return rows.map((r) => ({ id: r.id, stage: r.stage, productionImpact: r.productionImpact, releaseVersionId: r.releaseVersionId, releaseName: r.release?.name ?? null, basis: r.basis, decidedBy: nameOf.get(r.decidedByUserId) ?? null, decidedAt: r.decidedAt.toISOString(), supersededAt: r.supersededAt?.toISOString() ?? null, current: r.supersededAt === null }));
}
