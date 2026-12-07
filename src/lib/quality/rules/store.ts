import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { permissionsFor } from "@/lib/permissions";
import * as risks from "@/lib/risks/store";
import type { RiskFinding } from "@/lib/risks/engine";
import { can } from "../access";
import type { QualityScope } from "../scope";
import { defaultQualityConfig, parseQualityConfig, QUALITY_RULE_IDS, QUALITY_RULES_KEY, storable, type QualityFinding, type QualityRuleId, type QualityRulesConfig } from "./engine";

// Persistence and lifecycle REUSE Phase 4's risk store (one alert system): scopeType "release", scopeName "<project>: <version name>" (100 characters at
// most), dedupe key rule|release|<jira version id>, so there is one live record per rule and release and replaying an evaluation changes nothing but
// last_seen. Stored records describe releases across the organisation, so only unrestricted viewers may persist or read them; a restricted viewer
// gets a live preview of what they can see, which is never saved.

export const RiskError = risks.RiskError;

/** Stored configuration; anything unreadable falls back to ALL RULES OFF. */
export async function loadQualityConfig(): Promise<QualityRulesConfig> {
  const parsed = parseQualityConfig(await getSetting<unknown>(QUALITY_RULES_KEY).catch(() => null));
  return parsed.ok ? parsed.config : defaultQualityConfig();
}

type Actor = Pick<User, "id" | "role" | "extraPermissions">;

/** Partial updates are merged over the stored configuration so one rule can be changed without resending the others. Audited with before and after. */
export async function saveQualityConfig(user: Actor, raw: unknown): Promise<{ ok: true; config: QualityRulesConfig } | { ok: false; status: 403 | 422; message: string }> {
  if (!can(user as User, "quality.configure")) return { ok: false, status: 403, message: "Forbidden." };
  const before = await loadQualityConfig();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, status: 422, message: "Expected an object." };
  const incoming = (raw as { rules?: unknown }).rules;
  if (incoming !== undefined && (typeof incoming !== "object" || incoming === null || Array.isArray(incoming))) return { ok: false, status: 422, message: "rules must be an object." };
  const merged: Record<string, unknown> = { ...storable(before).rules };
  for (const [id, v] of Object.entries((incoming as Record<string, unknown>) ?? {})) merged[id] = typeof v === "object" && v !== null && !Array.isArray(v) && id in merged ? { ...(merged[id] as object), ...(v as object) } : v; // start from the storable form: a rule without a sample size must not inherit a default minSample
  const parsed = parseQualityConfig({ rules: merged });
  if (!parsed.ok) return { ok: false, status: 422, message: parsed.message };
  await setSetting(QUALITY_RULES_KEY, storable(parsed.config));
  await prisma.auditLog.create({ data: { userId: user.id, action: "quality.rules_config_changed", category: "quality", resourceType: "quality_rules_config", resourceId: QUALITY_RULES_KEY, beforeState: JSON.stringify(storable(before)), afterState: JSON.stringify(storable(parsed.config)) } });
  return { ok: true, config: parsed.config };
}

/**
 * The Phase 4 store checks Phase 4 capabilities (risks.view / risks.manage). The quality gate has already checked quality.manage_risks, so the actor
 * handed to it carries the equivalent Phase 4 grants. Nothing is widened: restriction is passed through and still blocks stored records.
 */
export function riskActor(user: User, scope: Pick<QualityScope, "restricted">): risks.RiskActor {
  return { user: { ...user, extraPermissions: JSON.stringify([...new Set([...permissionsFor(user), "risks_view", "risks_manage"])]) }, restricted: scope.restricted };
}

/** Persist findings (unrestricted viewers with quality.manage_risks only). Records are keyed by dedupeKey = rule|release|jira version id. */
export async function persistQualityFindings(user: User, scope: Pick<QualityScope, "restricted">, findings: QualityFinding[], now = new Date()) {
  if (!can(user, "quality.manage_risks")) throw new RiskError(403, "Forbidden.");
  return risks.persistFindings(riskActor(user, scope), findings as unknown as RiskFinding[], now);
}

export const isQualityRuleId = (s: string): s is QualityRuleId => (QUALITY_RULE_IDS as readonly string[]).includes(s);

export type QualityRiskFilter = { status?: string[]; ruleId?: string; releaseId?: number; includeResolved?: boolean };
const factsReleaseId = (r: risks.RiskView): number | null => {
  const v = r.evidence?.facts?.releaseId;
  return typeof v === "number" ? v : null;
};

/** Stored quality risks, newest first, paginated. Restricted viewers get none (see the preview instead). */
export async function listQualityRisks(user: User, scope: Pick<QualityScope, "restricted">, f: QualityRiskFilter, page: number, pageSize: number) {
  if (scope.restricted) return { risks: [] as risks.RiskView[], total: 0, page, pageSize };
  const actor = riskActor(user, scope);
  const ids = f.ruleId ? (isQualityRuleId(f.ruleId) ? [f.ruleId] : []) : [...QUALITY_RULE_IDS];
  let all = (await Promise.all(ids.map((ruleId) => risks.listRisks(actor, { ruleId, status: f.status, includeResolved: f.includeResolved })))).flat();
  if (f.releaseId !== undefined) all = all.filter((r) => factsReleaseId(r) === f.releaseId);
  all.sort((a, b) => b.id - a.id);
  return { risks: all.slice((page - 1) * pageSize, page * pageSize), total: all.length, page, pageSize };
}

async function assertQuality(id: number) {
  const r = await prisma.riskRecord.findUnique({ where: { id }, select: { ruleId: true } });
  if (!r || !isQualityRuleId(r.ruleId)) throw new RiskError(404, "Risk not found.");
}

export type RiskAction = "acknowledge" | "dismiss" | "resolve" | "reopen";
export async function transitionQualityRisk(user: User, scope: Pick<QualityScope, "restricted">, a: { action: RiskAction; id: number; version: number; reason?: string | null; note?: string | null }) {
  if (!can(user, "quality.manage_risks")) throw new RiskError(403, "Forbidden.");
  const actor = riskActor(user, scope);
  if (scope.restricted) throw new RiskError(403, "Stored risks are available only to viewers who can see everyone. A live preview is shown instead.");
  await assertQuality(a.id);
  switch (a.action) {
    case "acknowledge": return risks.acknowledgeRisk(actor, a.id, a.version, a.note ?? null);
    case "dismiss": return risks.dismissRisk(actor, a.id, a.version, a.reason ?? "");
    case "resolve": return risks.resolveRisk(actor, a.id, a.version, a.note ?? null);
    case "reopen": return risks.reopenRisk(actor, a.id, a.version);
  }
}

export async function qualityRiskHistory(user: User, scope: Pick<QualityScope, "restricted">, id: number) {
  if (scope.restricted) throw new RiskError(403, "Stored risks are available only to viewers who can see everyone.");
  await assertQuality(id);
  return risks.riskHistory(riskActor(user, scope), id);
}

export type ReleaseRiskTimeline = {
  id: number; ruleId: string; status: string; severity: string; value: number | null; threshold: number; unit: string; explanation: string;
  occurrences: number; firstSeenAt: string; lastSeenAt: string; resolvedAt: string | null;
  events: { at: string; kind: string; fromStatus: string | null; toStatus: string | null; note: string | null }[];
}[];

/** Every stored quality risk of ONE release over time, resolved ones included, with their lifecycle events. Unrestricted viewers only. */
export async function releaseRiskTimeline(user: User, scope: Pick<QualityScope, "restricted">, releaseId: number): Promise<ReleaseRiskTimeline> {
  if (!can(user, "quality.view_evidence")) throw new RiskError(403, "Forbidden.");
  if (scope.restricted) throw new RiskError(403, "Stored risks are available only to viewers who can see everyone.");
  const rows = await prisma.riskRecord.findMany({ where: { dedupeKey: { endsWith: `|release|${releaseId}` }, ruleId: { in: [...QUALITY_RULE_IDS] } }, orderBy: { id: "desc" }, take: 200 });
  const events = rows.length ? await prisma.riskEvent.findMany({ where: { riskId: { in: rows.map((r) => r.id) } }, orderBy: { id: "asc" }, take: 2000 }) : [];
  return rows.map((r) => ({
    id: r.id, ruleId: r.ruleId, status: r.status, severity: r.severity, value: r.value, threshold: r.threshold, unit: r.unit, explanation: r.explanation, occurrences: r.occurrences,
    firstSeenAt: r.firstSeenAt.toISOString(), lastSeenAt: r.lastSeenAt.toISOString(), resolvedAt: r.resolvedAt?.toISOString() ?? null,
    events: events.filter((e) => e.riskId === r.id).map((e) => ({ at: e.at.toISOString(), kind: e.kind, fromStatus: e.fromStatus, toStatus: e.toStatus, note: e.note })),
  }));
}
