import { prisma } from "@/lib/db";
import { getSetting, invalidateSettingsSnapshot } from "@/lib/settings";
import {
  DEFAULT_PRIORITY_MULTIPLIERS,
  DEFAULT_SEVERITY_MULTIPLIERS,
  PRIORITY_KEYS,
  SEVERITY_KEYS,
  mergeMultipliers,
  multipliersToStored,
  type MultipliersPayload,
  type PriorityKey,
  type SeverityKey,
} from "./bugBudget";

// Persistence for the Bug Budget configuration, in Performance's own `settings` table (no dependency on Momus).
//
// The keys are namespaced under performance.bug_budget.* and are deliberately NOT registered in SETTING_DEFAULTS: that registry is what
// the generic General-settings save (POST /api/settings/config) accepts, so leaving these out means the ONLY way to change them is the
// validated endpoints built on this module. Same JSON shapes Momus keeps in bug_budget_config.

export const BUG_BUDGET_KEYS = {
  projectBudgets: "performance.bug_budget.project_budgets", // { "<team name>": <amount> }
  projectMappings: "performance.bug_budget.project_mappings", // { "<JIRA KEY>": "<team name>" }
  priorityMultipliers: "performance.bug_budget.priority_multipliers",
  severityMultipliers: "performance.bug_budget.severity_multipliers",
} as const;

export const ACTION_PROJECTS_SAVED = "performance.bug_budget.projects_saved";
export const ACTION_MULTIPLIERS_SAVED = "performance.bug_budget.multipliers_saved";

export type BugBudgetConfig = {
  priority_multipliers: Record<PriorityKey, number>;
  severity_multipliers: Record<SeverityKey, number>;
  project_budgets: Record<string, number>;
  project_mappings: Record<string, string>;
  /** false = nothing saved yet (the multipliers shown are the Momus defaults, and there are no budgets/mappings) */
  configured: { projects: boolean; multipliers: boolean };
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function sanitizeBudgets(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (isRecord(v)) for (const [k, n] of Object.entries(v)) if (typeof n === "number" && Number.isFinite(n)) out[k] = n;
  return out;
}
function sanitizeMappings(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isRecord(v)) for (const [k, n] of Object.entries(v)) if (typeof n === "string") out[k] = n;
  return out;
}

/** Stored config, falling back to Momus's defaults for the multipliers (as Momus does) and to empty for budgets/mappings (Momus never hardcodes tenant projects). */
export async function loadBugBudgetConfig(): Promise<BugBudgetConfig> {
  const [budgets, mappings, priority, severity] = await Promise.all([
    getSetting<unknown>(BUG_BUDGET_KEYS.projectBudgets),
    getSetting<unknown>(BUG_BUDGET_KEYS.projectMappings),
    getSetting<unknown>(BUG_BUDGET_KEYS.priorityMultipliers),
    getSetting<unknown>(BUG_BUDGET_KEYS.severityMultipliers),
  ]);
  return {
    priority_multipliers: mergeMultipliers(DEFAULT_PRIORITY_MULTIPLIERS, priority),
    severity_multipliers: mergeMultipliers(DEFAULT_SEVERITY_MULTIPLIERS, severity),
    project_budgets: sanitizeBudgets(budgets),
    project_mappings: sanitizeMappings(mappings),
    configured: { projects: isRecord(budgets) || isRecord(mappings), multipliers: isRecord(priority) || isRecord(severity) },
  };
}

type Writes = { key: string; value: unknown }[];

/** Upsert several settings rows and one audit row in ONE transaction: a save is all-or-nothing (Momus wrote its keys one by one). */
async function saveAtomically(writes: Writes, audit: { userId: number; action: string; resourceId: string; before: unknown; after: unknown; details: unknown }): Promise<void> {
  await prisma.$transaction(async (tx) => {
    for (const w of writes) {
      const value = JSON.stringify(w.value);
      await tx.setting.upsert({ where: { key: w.key }, update: { value }, create: { key: w.key, value } });
    }
    await tx.auditLog.create({
      data: {
        userId: audit.userId, action: audit.action, category: "general", resourceType: "settings", resourceId: audit.resourceId,
        details: JSON.stringify(audit.details), beforeState: JSON.stringify(audit.before), afterState: JSON.stringify(audit.after),
      },
    });
  });
  invalidateSettingsSnapshot(); // this process serves the new values immediately; others converge within the settings TTL
}

export async function saveProjectSettings(input: { budgets: Record<string, number>; mappings: Record<string, string> }, actorId: number): Promise<void> {
  const before = await loadBugBudgetConfig();
  await saveAtomically(
    [
      { key: BUG_BUDGET_KEYS.projectBudgets, value: input.budgets },
      { key: BUG_BUDGET_KEYS.projectMappings, value: input.mappings },
    ],
    {
      userId: actorId, action: ACTION_PROJECTS_SAVED, resourceId: "bug_budget.projects",
      before: { project_budgets: before.project_budgets, project_mappings: before.project_mappings },
      after: { project_budgets: input.budgets, project_mappings: input.mappings },
      details: { budgets: Object.keys(input.budgets).length, mappings: Object.keys(input.mappings).length },
    }
  );
}

export async function saveMultipliers(payload: MultipliersPayload, actorId: number): Promise<void> {
  const before = await loadBugBudgetConfig();
  const next = multipliersToStored(payload);
  await saveAtomically(
    [
      { key: BUG_BUDGET_KEYS.priorityMultipliers, value: next.priority },
      { key: BUG_BUDGET_KEYS.severityMultipliers, value: next.severity },
    ],
    {
      userId: actorId, action: ACTION_MULTIPLIERS_SAVED, resourceId: "bug_budget.multipliers",
      before: { priority_multipliers: before.priority_multipliers, severity_multipliers: before.severity_multipliers },
      after: { priority_multipliers: next.priority, severity_multipliers: next.severity },
      details: { keys: [...PRIORITY_KEYS.map((k) => `priority_${k}`), ...SEVERITY_KEYS.map((k) => `severity_${k}`)].length },
    }
  );
}
