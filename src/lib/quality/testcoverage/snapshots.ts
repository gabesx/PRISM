import { createHash } from "node:crypto";
import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can } from "../access";
import type { QualityScope } from "../scope";
import type { QualityEvidence } from "../types";
import type { Analysis, CoverageSummary } from "./engine";
import { snapshotScope, type CoverageFilters } from "./params";
import { loadCoverageInput } from "./load";
import { analyse } from "./engine";

// Saving a coverage snapshot. Insert-only: a stored row is never updated (a trigger enforces it) and the same inputs give the same row (unique hash),
// so saving twice adds nothing. Only unrestricted viewers may save: the figures then cover everything, not a viewer's slice.

export const SNAPSHOT_METRICS = ["requirement_design_coverage", "requirement_execution_coverage", "test_execution_coverage"] as const;
export type SnapshotMetric = (typeof SNAPSHOT_METRICS)[number];

export class SnapshotError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export type SnapshotDraft = { metric: SnapshotMetric; value: { value: number; numerator: number; denominator: number; unit: "ratio" }; evidence: QualityEvidence; inputsHash: string };

export const hashInputs = (parts: unknown): string => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/** Pure: the snapshot rows this analysis would store, and the metrics skipped because they are Unknown (an Unknown is never stored as a number). */
export function draftSnapshots(a: Analysis, scope: { kind: string; ref: string }, f: Pick<CoverageFilters, "period" | "basis">): { drafts: SnapshotDraft[]; skipped: { metric: SnapshotMetric; reason: string }[] } {
  const s: CoverageSummary = a.summary;
  const period = f.period ? { from: f.period.from.toISOString().slice(0, 10), to: f.period.to.toISOString().slice(0, 10), basis: f.basis } : null;
  const eligible = a.rows.map((r) => r.key).sort();
  const drafts: SnapshotDraft[] = [], skipped: { metric: SnapshotMetric; reason: string }[] = [];
  const req = (metric: SnapshotMetric, rate: CoverageSummary["requirements"]["design"], pick: (r: Analysis["rows"][number]) => boolean) => {
    if (rate.value.status !== "ok" || rate.numerator === null || rate.denominator === null) { skipped.push({ metric, reason: rate.value.status === "unknown" ? rate.value.reason : "Not measured." }); return; }
    const numerator = a.rows.filter(pick).map((r) => r.key).sort();
    drafts.push({ metric, value: { value: rate.value.value, numerator: rate.numerator, denominator: rate.denominator, unit: "ratio" }, evidence: rate.evidence, inputsHash: hashInputs({ metric, scope, period, eligible, numerator, counts: [rate.numerator, rate.denominator] }) });
  };
  req("requirement_design_coverage", s.requirements.design, (r) => r.designCovered);
  req("requirement_execution_coverage", s.requirements.execution, (r) => r.executionCovered);
  const t = s.snapshotCoverage;
  if (t.state === "ok" && t.rate.status === "ok" && t.ran !== null && t.planned !== null) {
    drafts.push({ metric: "test_execution_coverage", value: { value: t.rate.value, numerator: t.ran, denominator: t.planned, unit: "ratio" }, evidence: t.evidence, inputsHash: hashInputs({ metric: "test_execution_coverage", scope, snapshotIds: [...t.snapshotIds].sort((x, y) => x - y), counts: [t.ran, t.planned] }) });
  } else skipped.push({ metric: "test_execution_coverage", reason: t.reason ?? "Not measured." });
  return { drafts, skipped };
}

export type SaveResult = { scope: { kind: string; ref: string }; saved: { metric: SnapshotMetric; created: boolean; id: number | null }[]; skipped: { metric: SnapshotMetric; reason: string }[] };

export async function saveCoverageSnapshots(user: User, scope: QualityScope, f: CoverageFilters, now: Date): Promise<SaveResult> {
  if (!can(user, "quality.snapshot")) throw new SnapshotError(403, "Forbidden.");
  if (scope.restricted) throw new SnapshotError(403, "Snapshots can be saved by viewers with unrestricted visibility only.");
  const target = snapshotScope(f);
  if ("error" in target) throw new SnapshotError(422, target.error);
  const loaded = await loadCoverageInput(scope, f, true, now);
  if (f.release !== null && !loaded.release) throw new SnapshotError(404, "Release not found.");
  const a = analyse(loaded.input);
  const { drafts, skipped } = draftSnapshots(a, target, f);
  if (drafts.length === 0) throw new SnapshotError(422, `Nothing can be saved: ${skipped.map((s) => s.reason).join(" ")}`);
  return prisma.$transaction(async (tx) => {
    const saved: SaveResult["saved"] = [];
    for (const d of drafts) {
      const data = {
        scopeKind: target.kind, scopeRef: target.ref, metric: d.metric, periodFrom: f.period ? f.period.from : null, periodTo: f.period ? new Date(f.period.to.getTime() - 86_400_000) : null,
        value: d.value, evidence: d.evidence, inputsHash: d.inputsHash, takenAt: now, takenByUserId: user.id,
      };
      const r = await tx.qualityMetricSnapshot.createMany({ data: [data], skipDuplicates: true });
      const row = await tx.qualityMetricSnapshot.findFirst({ where: { scopeKind: target.kind, scopeRef: target.ref, metric: d.metric, inputsHash: d.inputsHash }, select: { id: true } });
      saved.push({ metric: d.metric, created: r.count > 0, id: row?.id ?? null });
    }
    if (saved.some((x) => x.created)) {
      await tx.auditLog.create({ data: { userId: user.id, action: "quality.coverage_snapshot.saved", category: "quality", resourceType: "quality_metric_snapshot", resourceId: `${target.kind}:${target.ref}`.slice(0, 64), afterState: JSON.stringify({ metrics: saved.filter((x) => x.created).map((x) => x.metric) }) } });
    }
    return { scope: target, saved, skipped };
  });
}
