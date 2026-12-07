import { createHash } from "node:crypto";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can } from "../access";
import type { QualityScope } from "../scope";
import type { QualityEvidence } from "../types";
import { loadReleaseQuality, READINESS_METRIC } from "./load";
import { DISCLAIMER, type QualityReadiness } from "./readiness";

// Readiness snapshots: the full assessed readiness of a release, stored append-only (quality_metric_snapshots, metric release_readiness, scope release,
// scope ref = Jira version id) so a published picture never changes. A stored snapshot is never recomputed or edited (a trigger forbids it); a
// correction is a NEW row. The same inputs give the same hash, so saving twice adds nothing. Only unrestricted viewers may save or read them.

export class SnapshotError extends Error {
  constructor(public status: 403 | 404 | 422, message: string) { super(message); }
}

export type StoredReadiness = {
  advisory: true; disclaimer: string; verdict: string; baseVerdict: string;
  release: { id: number; name: string; projectKey: string };
  factors: QualityReadiness["factors"]; reasons: string[]; notAssessed: string[]; inputsHash: string;
};

/**
 * Hash of what the assessment rests on: the release, the verdict and every factor's status, evidence class, required flag and detail. The freshness
 * factor's detail is left out because it only counts hours since the last sync; including it would store a new row every hour for an unchanged picture.
 */
export function readinessInputsHash(releaseId: number, r: Pick<QualityReadiness, "verdict" | "factors">): string {
  const parts = { releaseId, verdict: r.verdict, factors: r.factors.map((f) => [f.id, f.status, f.evidence, f.required, f.id === "freshness" ? "" : f.detail]) };
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function draftReadinessSnapshot(release: { id: number; name: string; projectKey: string }, r: QualityReadiness): { value: StoredReadiness; evidence: QualityEvidence; inputsHash: string } {
  const inputsHash = readinessInputsHash(release.id, r);
  const evidence: QualityEvidence = r.factors.some((f) => f.status !== "unknown" && f.evidence === "reported") ? "reported" : "observed";
  return { inputsHash, evidence, value: { advisory: true, disclaimer: DISCLAIMER, verdict: r.verdict, baseVerdict: r.baseVerdict, release, factors: r.factors, reasons: r.reasons, notAssessed: r.notAssessed, inputsHash } };
}

export type SaveResult = { created: boolean; id: number | null; verdict: string; inputsHash: string };

export async function saveReadinessSnapshot(user: User, scope: QualityScope, versionId: number, now: Date): Promise<SaveResult> {
  if (!can(user, "quality.snapshot")) throw new SnapshotError(403, "Forbidden.");
  if (scope.restricted) throw new SnapshotError(403, "Readiness snapshots can be saved by viewers with unrestricted visibility only.");
  const view = await loadReleaseQuality(scope, versionId, now);
  if (!view) throw new SnapshotError(404, "Release not found.");
  const d = draftReadinessSnapshot({ id: versionId, name: view.version.name, projectKey: view.version.projectKey }, view.readiness);
  return prisma.$transaction(async (tx) => {
    const r = await tx.qualityMetricSnapshot.createMany({
      data: [{ scopeKind: "release", scopeRef: String(versionId), metric: READINESS_METRIC, value: JSON.parse(JSON.stringify(d.value)), evidence: d.evidence, inputsHash: d.inputsHash, takenAt: now, takenByUserId: user.id }],
      skipDuplicates: true,
    });
    const row = await tx.qualityMetricSnapshot.findFirst({ where: { scopeKind: "release", scopeRef: String(versionId), metric: READINESS_METRIC, inputsHash: d.inputsHash }, select: { id: true } });
    if (r.count > 0) await tx.auditLog.create({ data: { userId: user.id, action: "quality.release_readiness_snapshot.saved", category: "quality", resourceType: "quality_metric_snapshot", resourceId: `release:${versionId}`.slice(0, 64), afterState: JSON.stringify({ verdict: d.value.verdict, inputsHash: d.inputsHash }) } });
    return { created: r.count > 0, id: row?.id ?? null, verdict: d.value.verdict, inputsHash: d.inputsHash };
  });
}

export type SnapshotListItem = { id: number; takenAt: string; evidence: string; takenBy: string | null; snapshot: StoredReadiness | null };

/** Stored snapshots of one release, newest first, exactly as stored. Unrestricted viewers only. */
export async function listReadinessSnapshots(user: User, scope: QualityScope, versionId: number, page: number, pageSize: number): Promise<{ rows: SnapshotListItem[]; total: number; page: number; pageSize: number }> {
  if (!can(user, "quality.view")) throw new SnapshotError(403, "Forbidden.");
  if (scope.restricted) throw new SnapshotError(403, "Readiness snapshots are available to viewers with unrestricted visibility only.");
  const where = { scopeKind: "release", scopeRef: String(versionId), metric: READINESS_METRIC };
  const [total, rows] = await Promise.all([
    prisma.qualityMetricSnapshot.count({ where }),
    prisma.qualityMetricSnapshot.findMany({ where, orderBy: [{ takenAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize }),
  ]);
  const users = await prisma.user.findMany({ where: { id: { in: rows.map((r) => r.takenByUserId).filter((x): x is number => x !== null) } }, select: { id: true, name: true } });
  const name = new Map(users.map((u) => [u.id, u.name]));
  return { total, page, pageSize, rows: rows.map((r) => ({ id: r.id, takenAt: r.takenAt.toISOString(), evidence: r.evidence, takenBy: r.takenByUserId === null ? null : name.get(r.takenByUserId) ?? null, snapshot: (r.value ?? null) as StoredReadiness | null })) };
}
