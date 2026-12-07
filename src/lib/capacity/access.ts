import type { User } from "@prisma/client";
import { hasPermission } from "@/lib/permissions";
import { getSetting } from "@/lib/settings";

// Phase 4 authorization. This only ADDS capabilities: the existing roles, permissions and visibility scopes are untouched. Every capability
// below still requires the existing "access_performance" permission, and every read/write is additionally limited server-side to the people in
// the viewer's visibility scope (see load.ts / store.ts). Extra grants can be given per user through the existing extraPermissions field.

export const CAPACITY_CAPABILITIES = [
  "capacity.view_squad", // squad-level capacity, workload aggregates
  "capacity.view_individual", // one person's schedule, leave days, allocation
  "capacity.edit", // memberships, schedules, non-delivery and planned hours
  "capacity.override", // authorised override of computed hours (always with a justification)
  "capacity.snapshot", // save a capacity snapshot (unrestricted viewers only)
  "forecast.run", // run forecasts and what-if scenarios (read-only calculations)
  "forecast.save_scenario", // persist a scenario for others to open
  "risks.view",
  "risks.manage", // acknowledge, dismiss, resolve
  "workforce.scenario", // run hypothetical in-memory Workforce Analysis scenarios (nothing is saved). Managers by default; planning leads by per-user grant
] as const;
export type CapacityCapability = (typeof CAPACITY_CAPABILITIES)[number];

type U = Pick<User, "role" | "extraPermissions">;

const BY_ROLE: Record<string, readonly CapacityCapability[]> = {
  admin: CAPACITY_CAPABILITIES,
  manager: ["capacity.view_squad", "capacity.view_individual", "capacity.edit", "capacity.snapshot", "forecast.run", "forecast.save_scenario", "risks.view", "risks.manage", "workforce.scenario"],
  supervisor: ["capacity.view_squad", "forecast.run", "risks.view"],
  user: [],
};

/** The extraPermissions string that grants a capability to one user, e.g. "capacity_override" for "capacity.override". */
export const grantName = (c: CapacityCapability): string => c.replace(".", "_");

export function can(user: U, capability: CapacityCapability): boolean {
  if (!hasPermission(user, "access_performance")) return false;
  if ((BY_ROLE[user.role] ?? []).includes(capability)) return true;
  return hasPermission(user, grantName(capability));
}

export type PlanningFlag = "capacity" | "forecast" | "risks";
const FLAG_KEY: Record<PlanningFlag, string> = {
  capacity: "planning.capacity_enabled",
  forecast: "planning.forecast_enabled",
  risks: "planning.risks_enabled",
};
export async function planningEnabled(flag: PlanningFlag): Promise<boolean> {
  try {
    return (await getSetting<unknown>(FLAG_KEY[flag])) === true;
  } catch {
    return false; // an unreadable setting means OFF, never on
  }
}
export const PLANNING_FLAG_KEYS = FLAG_KEY;
