import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";

// Organisation-wide risk evaluation as an explicit SYSTEM operation (Phase 4 squad risks and Phase 6 release risks).
//
// Separation of two permissions that used to be one:
//   1. permission to PERFORM an organisation-wide evaluation and store its result: an explicit capability (risks.manage / quality.manage_risks), audited;
//   2. permission to VIEW what is stored: unchanged. Stored records are readable only by viewers who can see everyone; a restricted initiator gets
//      counts, never findings, and their own visibility is not changed by running it.
// The evaluation reads with an organisation-wide context built only inside the persist branch, after the capability check, and never handed back to the caller.

export type StatusCounts = { total: number; breached: number; approaching: number; ok: number; unknown: number };
export const countByStatus = (findings: { status: string }[]): StatusCounts => {
  const c: StatusCounts = { total: findings.length, breached: 0, approaching: 0, ok: 0, unknown: 0 };
  for (const f of findings) if (f.status === "breached" || f.status === "approaching" || f.status === "ok" || f.status === "unknown") c[f.status]++;
  return c;
};

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as object).sort(([a], [b]) => a.localeCompare(b))) : x));
/** A short, stable fingerprint of a rules configuration (the exact thresholds in force), recorded with every evaluation. */
export const configFingerprint = (config: unknown): string => createHash("sha256").update(stable(config)).digest("hex").slice(0, 12);

export type EvaluationAudit = {
  userId: number; category: "planning" | "quality"; kind: "risks" | "quality_risks"; initiatorRestricted: boolean; asOf: string;
  enabledRules: string[]; config: unknown;
};

/** Written BEFORE anything is evaluated or stored. If it cannot be written the evaluation does not happen (fail closed). */
export async function recordEvaluationStarted(a: EvaluationAudit): Promise<void> {
  await prisma.auditLog.create({ data: { userId: a.userId, action: `${a.kind}.evaluation_started`, category: a.category, resourceType: "risk_evaluation", resourceId: a.kind,
    details: JSON.stringify({ scope: "organisation", initiatorRestricted: a.initiatorRestricted, asOf: a.asOf, enabledRules: a.enabledRules, configFingerprint: configFingerprint(a.config) }) } });
}

/** Best-effort completion record: the counts of what was evaluated and what was stored. A failure here never undoes the stored records. */
export async function recordEvaluationFinished(a: EvaluationAudit, evaluated: StatusCounts, persisted: unknown): Promise<void> {
  await prisma.auditLog.create({ data: { userId: a.userId, action: `${a.kind}.evaluation_persisted`, category: a.category, resourceType: "risk_evaluation", resourceId: a.kind,
    details: JSON.stringify({ scope: "organisation", initiatorRestricted: a.initiatorRestricted, asOf: a.asOf, configFingerprint: configFingerprint(a.config), evaluated, persisted }) } }).then(() => undefined, () => undefined);
}
