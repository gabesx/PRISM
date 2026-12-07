import type { Prisma, RiskRecord, User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { can } from "@/lib/capacity/access";
import type { RiskFinding } from "./engine";
import { recordAction } from "./engine";

// Phase 4D persistence. At most ONE live (not resolved) record exists per rule and scope (partial unique index), so evaluating the same condition again
// updates that record instead of adding another. Every transition writes a risk_events row and an audit row in the same transaction.
// Records describe whole squads, so only viewers who can see every person may persist or read them (see risks/run.ts for the restricted-viewer preview).

export class RiskError extends Error {
  constructor(readonly status: 403 | 404 | 409 | 422, message: string) {
    super(message);
  }
}

/** JSON with sorted keys: jsonb does not preserve key order, so equal evidence must compare equal whatever order it was stored in. */
const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

export type RiskStatus = "open" | "acknowledged" | "dismissed" | "resolved";
const LIVE: RiskStatus[] = ["open", "acknowledged", "dismissed"];

const toView = (r: RiskRecord) => ({
  id: r.id, ruleId: r.ruleId, scope: { type: r.scopeType, name: r.scopeName }, severity: r.severity, status: r.status as RiskStatus, value: r.value, threshold: r.threshold, unit: r.unit,
  explanation: r.explanation, evidence: r.evidence as { issueKeys: string[]; facts: Record<string, string | number | null> }, evaluationPeriod: r.evaluationPeriod,
  dataFreshness: { asOf: r.dataAsOf.toISOString().slice(0, 10), dataAgeHours: r.dataAgeHours }, recommendation: r.recommendation, occurrences: r.occurrences, version: r.version,
  dismissedReason: r.dismissedReason, handledAt: r.handledAt?.toISOString() ?? null, firstSeenAt: r.firstSeenAt.toISOString(), lastSeenAt: r.lastSeenAt.toISOString(), resolvedAt: r.resolvedAt?.toISOString() ?? null,
});
export type RiskView = ReturnType<typeof toView>;

export type RiskActor = { user: User; restricted: boolean };
function need(actor: RiskActor, capability: "risks.view" | "risks.manage") {
  if (!can(actor.user, capability)) throw new RiskError(403, "Forbidden.");
  if (actor.restricted) throw new RiskError(403, "Stored risks describe whole squads, so they are available only to viewers who can see everyone. A live preview is shown instead.");
}
const auditRow = (tx: Prisma.TransactionClient, userId: number | null, action: string, id: number, before: unknown, after: unknown) =>
  tx.auditLog.create({ data: { userId, action, category: "planning", resourceType: "risk_record", resourceId: String(id), beforeState: before == null ? null : JSON.stringify(before), afterState: after == null ? null : JSON.stringify(after) } });

/**
 * Apply evaluation results. Breached -> raise or update the one live record. Ok -> resolve a live record (the condition cleared). Unknown/approaching ->
 * leave any record exactly as it is: missing data neither closes a risk nor creates a reassuring state. Replaying the same evaluation changes nothing but last_seen.
 */
export async function persistFindings(actor: RiskActor, findings: RiskFinding[], now = new Date()): Promise<{ raised: number; updated: number; resolved: number; unchanged: number }> {
  need(actor, "risks.manage");
  const tally = { raised: 0, updated: 0, resolved: 0, unchanged: 0 };
  for (const f of findings) {
    const action = recordAction(f);
    if (action === "keep") { tally.unchanged++; continue; }
    try {
      await prisma.$transaction(async (tx) => {
        const live = await tx.riskRecord.findFirst({ where: { dedupeKey: f.dedupeKey, status: { not: "resolved" } } });
        if (action === "clear") {
          if (!live) { tally.unchanged++; return; }
          const row = await tx.riskRecord.update({ where: { id: live.id }, data: { status: "resolved", resolvedAt: now, version: { increment: 1 } } });
          await tx.riskEvent.create({ data: { riskId: live.id, kind: "resolved", fromStatus: live.status, toStatus: "resolved", note: "The condition no longer holds in the latest evaluation." } });
          await auditRow(tx, null, "risk.resolved", live.id, toView(live), toView(row));
          tally.resolved++;
          return;
        }
        const data = { severity: f.severity === "critical" ? "critical" : "warning", value: f.value, threshold: f.threshold, unit: f.unit, explanation: f.explanation, evidence: JSON.parse(JSON.stringify(f.evidence)), evaluationPeriod: f.evaluationPeriod.slice(0, 100), dataAsOf: new Date(`${f.dataFreshness.asOf}T00:00:00.000Z`), dataAgeHours: f.dataFreshness.dataAgeHours, recommendation: f.recommendation };
        if (!live) {
          const row = await tx.riskRecord.create({ data: { ...data, dedupeKey: f.dedupeKey, ruleId: f.ruleId, scopeType: f.scope.type, scopeName: f.scope.name, firstSeenAt: now, lastSeenAt: now } });
          await tx.riskEvent.create({ data: { riskId: row.id, kind: "raised", toStatus: "open", toSeverity: data.severity, note: f.explanation.slice(0, 500) } });
          await auditRow(tx, null, "risk.raised", row.id, null, toView(row));
          tally.raised++;
          return;
        }
        const sameDay = live.dataAsOf.toISOString().slice(0, 10) === f.dataFreshness.asOf;
        const changed = live.severity !== data.severity || live.value !== data.value || stable(live.evidence) !== stable(data.evidence);
        await tx.riskRecord.update({ where: { id: live.id }, data: { ...data, lastSeenAt: now, occurrences: sameDay ? live.occurrences : live.occurrences + 1, version: changed ? { increment: 1 } : undefined } });
        if (live.severity !== data.severity) {
          await tx.riskEvent.create({ data: { riskId: live.id, kind: "severity_changed", fromSeverity: live.severity, toSeverity: data.severity } });
          await auditRow(tx, null, "risk.severity_changed", live.id, { severity: live.severity }, { severity: data.severity });
        }
        if (changed) tally.updated++;
        else tally.unchanged++;
      });
    } catch (e) {
      // Two evaluations racing to create the same live record: the unique index lets one win; the loser's result is equivalent, so it counts as unchanged.
      if ((e as { code?: string }).code === "P2002") tally.unchanged++;
      else throw e;
    }
  }
  return tally;
}

async function transition(actor: RiskActor, id: number, expectedVersion: number, from: RiskStatus[], to: RiskStatus, kind: "acknowledged" | "dismissed" | "resolved" | "reopened", note: string | null, extra: Prisma.RiskRecordUpdateManyMutationInput = {}) {
  need(actor, "risks.manage");
  return prisma.$transaction(async (tx) => {
    const cur = await tx.riskRecord.findUnique({ where: { id } });
    if (!cur) throw new RiskError(404, "Risk not found.");
    if (!from.includes(cur.status as RiskStatus)) throw new RiskError(409, `A risk that is ${cur.status} cannot be ${kind}.`);
    const res = await tx.riskRecord.updateMany({ where: { id, version: expectedVersion, status: cur.status }, data: { status: to, handledByUserId: actor.user.id, handledAt: new Date(), version: { increment: 1 }, ...extra } });
    if (res.count === 0) throw new RiskError(409, "This risk was changed by someone else. Reload it and try again.");
    const row = await tx.riskRecord.findUniqueOrThrow({ where: { id } });
    await tx.riskEvent.create({ data: { riskId: id, actorUserId: actor.user.id, kind, fromStatus: cur.status, toStatus: to, note } });
    await auditRow(tx, actor.user.id, `risk.${kind}`, id, toView(cur), toView(row));
    return toView(row);
  });
}

export const acknowledgeRisk = (a: RiskActor, id: number, version: number, note: string | null) => transition(a, id, version, ["open"], "acknowledged", "acknowledged", note?.slice(0, 500) ?? null);
export async function dismissRisk(a: RiskActor, id: number, version: number, reason: string) {
  const r = reason.trim();
  if (r.length < 10 || r.length > 500) throw new RiskError(422, "A reason of 10 to 500 characters is required to dismiss a risk.");
  return transition(a, id, version, ["open", "acknowledged"], "dismissed", "dismissed", r, { dismissedReason: r });
}
export const resolveRisk = (a: RiskActor, id: number, version: number, note: string | null) => transition(a, id, version, LIVE, "resolved", "resolved", note?.slice(0, 500) ?? null, { resolvedAt: new Date() });
export const reopenRisk = (a: RiskActor, id: number, version: number) => transition(a, id, version, ["acknowledged", "dismissed"], "open", "reopened", null, { dismissedReason: null });

export type RiskFilter = { severity?: string[]; status?: string[]; squad?: string; includeResolved?: boolean; ruleId?: string };
export async function listRisks(actor: RiskActor, f: RiskFilter = {}) {
  need(actor, "risks.view");
  const rows = await prisma.riskRecord.findMany({
    where: {
      ...(f.severity?.length ? { severity: { in: f.severity } } : {}),
      ...(f.squad ? { scopeName: f.squad } : {}), ...(f.ruleId ? { ruleId: f.ruleId } : {}),
      status: f.status?.length ? { in: f.status } : f.includeResolved ? undefined : { not: "resolved" },
    },
    orderBy: [{ id: "desc" }], take: 500,
  });
  return rows.map(toView);
}

export async function riskHistory(actor: RiskActor, id: number) {
  need(actor, "risks.view");
  const ev = await prisma.riskEvent.findMany({ where: { riskId: id }, orderBy: { id: "asc" } });
  const users = await prisma.user.findMany({ where: { id: { in: ev.map((e) => e.actorUserId).filter((x): x is number => x !== null) } }, select: { id: true, name: true } });
  const name = new Map(users.map((u) => [u.id, u.name]));
  return ev.map((e) => ({ id: e.id, at: e.at.toISOString(), kind: e.kind, by: e.actorUserId === null ? "Evaluation" : name.get(e.actorUserId) ?? null, fromStatus: e.fromStatus, toStatus: e.toStatus, fromSeverity: e.fromSeverity, toSeverity: e.toSeverity, note: e.note }));
}

/** Counts per squad, severity and status of LIVE risks (squad risk distribution). */
export async function riskDistribution(actor: RiskActor) {
  need(actor, "risks.view");
  const rows = await prisma.riskRecord.groupBy({ by: ["scopeName", "severity", "status"], where: { status: { in: LIVE } }, _count: { _all: true } });
  return rows.map((r) => ({ squad: r.scopeName, severity: r.severity, status: r.status, count: r._count._all }));
}
