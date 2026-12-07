import type { User } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";
import { getSetting } from "@/lib/settings";

// Phase 6 authorization. It only ADDS capabilities: existing roles, permissions, visibility scopes and the Test Completion Report permissions are
// untouched. Every capability still requires access_performance. Per-user grants: extraPermissions "quality_<name>".

export const QUALITY_CAPABILITIES = [
  "quality.view", // aggregate coverage, defect and release-quality figures within the viewer's scope
  "quality.view_evidence", // drilldown to individual issues, tests, executions
  "quality.classify", // classify a defect (stage, production impact) with written evidence
  "quality.snapshot", // save an immutable quality snapshot (unrestricted viewers only)
  "quality.manage_risks", // acknowledge, dismiss, resolve quality risks
  "quality.configure", // source mappings, rule thresholds
  "quality.ingest", // start a bounded evidence-materialisation run
] as const;
export type QualityCapability = (typeof QUALITY_CAPABILITIES)[number];

type U = Pick<User, "role" | "extraPermissions">;
const BY_ROLE: Record<string, readonly QualityCapability[]> = {
  admin: QUALITY_CAPABILITIES,
  manager: ["quality.view", "quality.view_evidence", "quality.classify", "quality.snapshot", "quality.manage_risks"],
  supervisor: ["quality.view"],
  user: [],
};
export const grantName = (c: QualityCapability): string => c.replace(".", "_");

export function can(user: U, capability: QualityCapability): boolean {
  if (!hasPermission(user, "access_performance")) return false;
  if ((BY_ROLE[user.role] ?? []).includes(capability)) return true;
  return hasPermission(user, grantName(capability));
}

export type QualityFlag = "metrics" | "release" | "ingestion";
export const QUALITY_FLAG_KEYS: Record<QualityFlag, string> = {
  metrics: "quality.metrics_enabled", // Quality Overview, Test Coverage, Defect Intelligence
  release: "quality.release_enabled", // Release Quality and quality risks
  ingestion: "quality.ingestion_enabled", // the manual evidence-materialisation run
};
export async function qualityEnabled(flag: QualityFlag): Promise<boolean> {
  try {
    return (await getSetting<unknown>(QUALITY_FLAG_KEYS[flag])) === true;
  } catch {
    return false; // an unreadable setting means OFF
  }
}
