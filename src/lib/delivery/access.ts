import type { User } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";
import { getSetting } from "@/lib/settings";

// Phase 5 authorization. Like Phase 4 it only ADDS capabilities; existing roles, permissions and visibility scopes are untouched. Every capability
// still requires the existing "access_performance" permission, and every read is additionally limited server-side by the viewer's repository scope
// (scope.ts). Extra grants can be given per user through extraPermissions, e.g. "delivery_configure".

export const DELIVERY_CAPABILITIES = [
  "delivery.view", // aggregate delivery metrics for repositories in scope
  "delivery.view_evidence", // drilldown to individual PRs, pipeline runs, deployments, incidents
  "delivery.manage_risks", // acknowledge, dismiss, resolve delivery risks
  "delivery.configure", // repository-to-squad mapping, production environment names, rule thresholds
  "delivery.ingest", // start a bounded ingestion run
] as const;
export type DeliveryCapability = (typeof DELIVERY_CAPABILITIES)[number];

type U = Pick<User, "role" | "extraPermissions">;

const BY_ROLE: Record<string, readonly DeliveryCapability[]> = {
  admin: DELIVERY_CAPABILITIES,
  manager: ["delivery.view", "delivery.view_evidence", "delivery.manage_risks"],
  supervisor: ["delivery.view"],
  user: [],
};

export const grantName = (c: DeliveryCapability): string => c.replace(".", "_");

export function can(user: U, capability: DeliveryCapability): boolean {
  if (!hasPermission(user, "access_performance")) return false;
  if ((BY_ROLE[user.role] ?? []).includes(capability)) return true;
  return hasPermission(user, grantName(capability));
}

export type DeliveryFlag = "metrics" | "reliability" | "ingestion";
export const DELIVERY_FLAG_KEYS: Record<DeliveryFlag, string> = {
  metrics: "delivery.metrics_enabled", // Delivery Overview, DORA, PR & Review Flow, CI/CD Health
  reliability: "delivery.reliability_enabled", // Reliability and delivery risks
  ingestion: "delivery.ingestion_enabled", // the admin ingestion run; nothing is ever fetched while this is off
};
export async function deliveryEnabled(flag: DeliveryFlag): Promise<boolean> {
  try {
    return (await getSetting<unknown>(DELIVERY_FLAG_KEYS[flag])) === true;
  } catch {
    return false; // an unreadable setting means OFF, never on
  }
}
