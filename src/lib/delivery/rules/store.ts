import type { User } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import { permissionsFor } from "@/lib/permissions";
import * as risks from "@/lib/risks/store";
import type { RiskFinding } from "@/lib/risks/engine";
import { can } from "../access";
import type { DeliveryScope } from "../scope";
import {
  DELIVERY_RULE_IDS, DELIVERY_RULES_KEY, defaultDeliveryConfig, parseDeliveryConfig, type DeliveryFinding, type DeliveryRuleId, type DeliveryRulesConfig,
} from "./engine";

// Persistence and lifecycle REUSE Phase 4's risk store (one alert system): scopeType "repository", scopeName = repository full name, so there is one
// live record per rule and repository and replaying an evaluation changes nothing but last_seen. Stored records describe repositories across the
// organisation, so only unrestricted viewers may persist or read them; a restricted viewer gets a live preview of visible repositories only.

export const RiskError = risks.RiskError;

/** Stored configuration; anything unreadable falls back to ALL RULES OFF. */
export async function loadDeliveryConfig(): Promise<DeliveryRulesConfig> {
  const parsed = parseDeliveryConfig(await getSetting<unknown>(DELIVERY_RULES_KEY).catch(() => null));
  return parsed.ok ? parsed.config : defaultDeliveryConfig();
}

type Actor = Pick<User, "id" | "role" | "extraPermissions">;

/** Partial updates are merged over the stored configuration so one rule can be changed without resending the others. Audited with before and after. */
export async function saveDeliveryConfig(user: Actor, raw: unknown): Promise<{ ok: true; config: DeliveryRulesConfig } | { ok: false; status: 403 | 422; message: string }> {
  if (!can(user as User, "delivery.configure")) return { ok: false, status: 403, message: "Forbidden." };
  const before = await loadDeliveryConfig();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, status: 422, message: "Expected an object." };
  const incoming = (raw as { rules?: unknown }).rules;
  if (incoming !== undefined && (typeof incoming !== "object" || incoming === null || Array.isArray(incoming))) return { ok: false, status: 422, message: "rules must be an object." };
  const merged: Record<string, unknown> = { ...before.rules };
  for (const [id, v] of Object.entries((incoming as Record<string, unknown>) ?? {})) merged[id] = typeof v === "object" && v !== null && !Array.isArray(v) && id in before.rules ? { ...before.rules[id as DeliveryRuleId], ...(v as object) } : v;
  const parsed = parseDeliveryConfig({ rules: merged });
  if (!parsed.ok) return { ok: false, status: 422, message: parsed.message };
  await setSetting(DELIVERY_RULES_KEY, parsed.config);
  await prisma.auditLog.create({ data: { userId: user.id, action: "delivery.rules_config_changed", category: "delivery", resourceType: "delivery_rules_config", resourceId: DELIVERY_RULES_KEY, beforeState: JSON.stringify(before), afterState: JSON.stringify(parsed.config) } });
  return { ok: true, config: parsed.config };
}

/**
 * The Phase 4 store checks Phase 4 capabilities (risks.view / risks.manage). The delivery gate has already checked delivery.manage_risks, so the
 * actor handed to it carries the equivalent Phase 4 grants. Nothing is widened: restriction is passed through and still blocks stored records.
 */
export function riskActor(user: User, scope: DeliveryScope): risks.RiskActor {
  return { user: { ...user, extraPermissions: JSON.stringify([...new Set([...permissionsFor(user), "risks_view", "risks_manage"])]) }, restricted: scope.restricted };
}

/** Persist findings (unrestricted viewers with delivery.manage_risks only). Records are keyed by dedupeKey = rule|repository|full name. */
export async function persistDeliveryFindings(user: User, scope: DeliveryScope, findings: DeliveryFinding[], now = new Date()) {
  if (!can(user, "delivery.manage_risks")) throw new RiskError(403, "Forbidden.");
  return risks.persistFindings(riskActor(user, scope), findings as unknown as RiskFinding[], now);
}

export const isDeliveryRuleId = (s: string): s is DeliveryRuleId => (DELIVERY_RULE_IDS as readonly string[]).includes(s);

export type DeliveryRiskFilter = { status?: string[]; ruleId?: string; repository?: string; includeResolved?: boolean };
/** Stored delivery risks, newest first, paginated. Restricted viewers get none (see the preview instead). */
export async function listDeliveryRisks(user: User, scope: DeliveryScope, f: DeliveryRiskFilter, page: number, pageSize: number) {
  if (scope.restricted) return { risks: [] as risks.RiskView[], total: 0, page, pageSize };
  const actor = riskActor(user, scope);
  const ids = f.ruleId ? (isDeliveryRuleId(f.ruleId) ? [f.ruleId] : []) : [...DELIVERY_RULE_IDS];
  const all = (await Promise.all(ids.map((ruleId) => risks.listRisks(actor, { ruleId, status: f.status, includeResolved: f.includeResolved, squad: f.repository })))).flat().sort((a, b) => b.id - a.id);
  return { risks: all.slice((page - 1) * pageSize, page * pageSize), total: all.length, page, pageSize };
}

async function assertDelivery(id: number) {
  const r = await prisma.riskRecord.findUnique({ where: { id }, select: { ruleId: true } });
  if (!r || !isDeliveryRuleId(r.ruleId)) throw new RiskError(404, "Risk not found.");
}

export type RiskAction = "acknowledge" | "dismiss" | "resolve" | "reopen";
export async function transitionDeliveryRisk(user: User, scope: DeliveryScope, a: { action: RiskAction; id: number; version: number; reason?: string | null; note?: string | null }) {
  if (!can(user, "delivery.manage_risks")) throw new RiskError(403, "Forbidden.");
  const actor = riskActor(user, scope);
  if (scope.restricted) throw new RiskError(403, "Stored risks are available only to viewers who can see everyone. A live preview is shown instead.");
  await assertDelivery(a.id);
  switch (a.action) {
    case "acknowledge": return risks.acknowledgeRisk(actor, a.id, a.version, a.note ?? null);
    case "dismiss": return risks.dismissRisk(actor, a.id, a.version, a.reason ?? "");
    case "resolve": return risks.resolveRisk(actor, a.id, a.version, a.note ?? null);
    case "reopen": return risks.reopenRisk(actor, a.id, a.version);
  }
}

export async function deliveryRiskHistory(user: User, scope: DeliveryScope, id: number) {
  if (scope.restricted) throw new RiskError(403, "Stored risks are available only to viewers who can see everyone.");
  await assertDelivery(id);
  return risks.riskHistory(riskActor(user, scope), id);
}
