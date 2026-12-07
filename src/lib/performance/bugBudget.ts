// Bug Budget configuration: priority/severity cost weights, per-team budgets, and the Jira-project -> team-name mapping.
//
// PORTED FROM MOMUS (packages/domain/src/budget/{cost,status}.ts, packages/domain/src/constants/defaults.ts,
// packages/infra/src/supabase/config.ts), not redesigned. What is identical to Momus:
//   * the cost formula (BB-CALC-01): cost = priorityMultiplier x severityMultiplier, keys compared lower-cased, unknown/missing -> 1
//   * the default multipliers and the default budget (100)
//   * the multiplier bounds (finite, 0.1 .. 1000) and their error wording
//   * the lookup rules: a project's display name is mappings[jiraKey] ?? jiraKey; its budget is budgets[displayName] ?? 100, exact match
//   * the shape of the stored config and of the save payloads
// What is deliberately different (approved): Momus validates nothing for budgets/mappings, so here blank keys/names, duplicates and
// non-finite or negative amounts are rejected (see parseProjectSettings). Pure module: no database, safe to import in the browser.

export const PRIORITY_KEYS = ["highest", "high", "medium", "low", "lowest"] as const;
export const SEVERITY_KEYS = ["critical", "major", "moderate", "minor", "low"] as const;
export type PriorityKey = (typeof PRIORITY_KEYS)[number];
export type SeverityKey = (typeof SEVERITY_KEYS)[number];

/** Momus defaults (PRD §4.5C there). */
export const DEFAULT_PRIORITY_MULTIPLIERS: Record<PriorityKey, number> = { highest: 2, high: 0.75, medium: 0.5, low: 0.25, lowest: 0.1 };
export const DEFAULT_SEVERITY_MULTIPLIERS: Record<SeverityKey, number> = { critical: 75, major: 50, moderate: 5, minor: 2.5, low: 1 };
export const DEFAULT_BUDGET = 100;
export const MULTIPLIER_BOUNDS = { min: 0.1, max: 1000 } as const;

export type CostMultipliers = { priority: Record<string, number>; severity: Record<string, number> };

/** BB-CALC-01 (verbatim from Momus): cost = priorityMultiplier x severityMultiplier (null/unknown -> 1). */
export function calculateCost(priority: string | null | undefined, severity: string | null | undefined, multipliers: CostMultipliers): number {
  const priorityKey = priority?.toLowerCase() ?? "";
  const severityKey = severity?.toLowerCase() ?? "";
  const priorityMultiplier = multipliers.priority[priorityKey] ?? 1;
  const severityMultiplier = multipliers.severity[severityKey] ?? 1;
  return priorityMultiplier * severityMultiplier;
}

/** A Jira project's display (team) name: its mapping, else its own key. */
export function resolveDisplayName(projectKey: string, mappings: Record<string, string>): string {
  return mappings[projectKey] ?? projectKey;
}

/** A team's budget: exact match on the display name, else the default. */
export function resolveBudget(displayName: string, budgets: Record<string, number>, defaultBudget = DEFAULT_BUDGET): number {
  return budgets[displayName] ?? defaultBudget;
}

// ---------------------------------------------------------------------------------------------------------------- multipliers

export type MultipliersPayload = { [K in `priority_${PriorityKey}` | `severity_${SeverityKey}`]: number };

export function validateMultiplier(field: string, value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < MULTIPLIER_BOUNDS.min || n > MULTIPLIER_BOUNDS.max) {
    throw new Error(`Invalid value for ${field}: must be between ${MULTIPLIER_BOUNDS.min} and ${MULTIPLIER_BOUNDS.max}`);
  }
  return n;
}

/** Validate the flat save body Momus uses ({priority_highest: 2, ..., severity_low: 1}). Throws the first problem, like Momus. */
export function parseMultipliers(body: Record<string, unknown>): MultipliersPayload {
  const out: Record<string, number> = {};
  for (const k of PRIORITY_KEYS) out[`priority_${k}`] = validateMultiplier(`priority_${k}`, body[`priority_${k}`]);
  for (const k of SEVERITY_KEYS) out[`severity_${k}`] = validateMultiplier(`severity_${k}`, body[`severity_${k}`]);
  return out as MultipliersPayload;
}

/** The stored shape (what Momus keeps under priority_multipliers / severity_multipliers). */
export function multipliersToStored(payload: MultipliersPayload): { priority: Record<PriorityKey, number>; severity: Record<SeverityKey, number> } {
  const priority = Object.fromEntries(PRIORITY_KEYS.map((k) => [k, payload[`priority_${k}`]])) as Record<PriorityKey, number>;
  const severity = Object.fromEntries(SEVERITY_KEYS.map((k) => [k, payload[`severity_${k}`]])) as Record<SeverityKey, number>;
  return { priority, severity };
}

/** Stored (possibly partial or corrupt) multipliers over the defaults, as Momus's settings page does ({...DEFAULT, ...stored}). */
export function mergeMultipliers<K extends string>(defaults: Record<K, number>, stored: unknown): Record<K, number> {
  const out = { ...defaults };
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    for (const k of Object.keys(defaults) as K[]) {
      const v = (stored as Record<string, unknown>)[k];
      if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- budgets & mappings

export const MAX_ROWS = 500;
export const MAX_NAME_LENGTH = 100;
export const MAX_BUDGET = 1_000_000;
const JIRA_KEY = /^[A-Z][A-Z0-9_]{0,19}$/;

export type ProjectSettingsBody = {
  budget_data?: unknown; // { projects: string[]; amounts: number[] } (or the same as a JSON string, as Momus accepts)
  mapping_data?: unknown; // { jira_projects: string[]; display_names: string[] }
};

export type ParsedProjectSettings =
  | { ok: true; budgets: Record<string, number>; mappings: Record<string, string>; warnings: string[] }
  | { ok: false; errors: string[] };

const asObject = (v: unknown): Record<string, unknown> | null => {
  let value = v;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
};

/**
 * Validate the save payload for "Project Budget & Mapping". Same payload shape as Momus (parallel arrays). Strictness added on top of
 * Momus (approved): names/keys must be non-blank, no duplicates (a Jira key maps to ONE team name; budget names are unique ignoring
 * case), amounts must be finite and within 0..MAX_BUDGET. Mapping a Jira key to a name with no budget is NOT an error (Momus applies the
 * default budget); it is reported as a warning so the silent fallback is visible.
 */
export function parseProjectSettings(body: ProjectSettingsBody): ParsedProjectSettings {
  const errors: string[] = [];
  const budget = asObject(body.budget_data);
  const mapping = asObject(body.mapping_data);
  if (!budget || !Array.isArray(budget.projects) || !Array.isArray(budget.amounts)) errors.push("budget_data.projects and amounts are required");
  if (!mapping || !Array.isArray(mapping.jira_projects) || !Array.isArray(mapping.display_names)) errors.push("mapping_data.jira_projects and display_names are required");
  if (errors.length > 0) return { ok: false, errors };

  const names = budget!.projects as unknown[];
  const amounts = budget!.amounts as unknown[];
  const keys = mapping!.jira_projects as unknown[];
  const displays = mapping!.display_names as unknown[];
  if (names.length !== amounts.length) errors.push("Each budget needs a name and an amount");
  if (keys.length !== displays.length) errors.push("Each mapping needs a Jira key and a display name");
  if (names.length > MAX_ROWS || keys.length > MAX_ROWS) errors.push(`At most ${MAX_ROWS} budgets and ${MAX_ROWS} mappings`);
  if (errors.length > 0) return { ok: false, errors };

  const budgets: Record<string, number> = {};
  const seenNames = new Map<string, string>();
  names.forEach((raw, i) => {
    const row = `Budget ${i + 1}`;
    const name = typeof raw === "string" ? raw.trim() : "";
    if (!name) return void errors.push(`${row}: the name is required`);
    if (name.length > MAX_NAME_LENGTH) return void errors.push(`${row}: the name is longer than ${MAX_NAME_LENGTH} characters`);
    const lower = name.toLowerCase();
    if (seenNames.has(lower)) return void errors.push(`${row}: "${name}" is a duplicate of "${seenNames.get(lower)}"`);
    seenNames.set(lower, name);
    const a = amounts[i];
    const amount = typeof a === "number" ? a : typeof a === "string" && a.trim() !== "" ? Number(a) : NaN;
    if (!Number.isFinite(amount)) return void errors.push(`${row} ("${name}"): the amount must be a number`);
    if (amount < 0 || amount > MAX_BUDGET) return void errors.push(`${row} ("${name}"): the amount must be between 0 and ${MAX_BUDGET}`);
    budgets[name] = amount;
  });

  const mappings: Record<string, string> = {};
  const seenKeys = new Set<string>();
  keys.forEach((raw, i) => {
    const row = `Mapping ${i + 1}`;
    const key = typeof raw === "string" ? raw.trim().toUpperCase() : "";
    if (!key) return void errors.push(`${row}: the Jira key is required`);
    if (!JIRA_KEY.test(key)) return void errors.push(`${row}: "${key}" is not a Jira project key (letters, digits and underscores, starting with a letter)`);
    if (seenKeys.has(key)) return void errors.push(`${row}: ${key} is mapped more than once (a Jira project maps to one team name)`);
    seenKeys.add(key);
    const d = displays[i];
    const display = typeof d === "string" ? d.trim() : "";
    if (!display) return void errors.push(`${row} (${key}): the display name is required`);
    if (display.length > MAX_NAME_LENGTH) return void errors.push(`${row} (${key}): the display name is longer than ${MAX_NAME_LENGTH} characters`);
    mappings[key] = display;
  });
  if (errors.length > 0) return { ok: false, errors };

  const warnings: string[] = [];
  const mapped = new Set(Object.values(mappings));
  for (const [key, display] of Object.entries(mappings)) {
    if (!(display in budgets)) warnings.push(`${key} maps to "${display}", which has no budget, so the default budget of ${DEFAULT_BUDGET} applies.`);
  }
  for (const name of Object.keys(budgets)) {
    if (!mapped.has(name)) warnings.push(`The budget "${name}" is not used by any Jira project mapping.`);
  }
  return { ok: true, budgets, mappings, warnings };
}

// ---------------------------------------------------------------------------------------------------------------- Jira projects

export type JiraProjectRef = { key: string; name: string };

/** Momus's mergeProjectSources, with one extension: projects already synced into Performance carry their name too (Momus had only keys). Jira's name wins on a key clash. */
export function mergeProjectSources(fromJira: JiraProjectRef[], fromSynced: JiraProjectRef[]): JiraProjectRef[] {
  const byKey = new Map<string, JiraProjectRef>();
  for (const p of fromJira) {
    const key = p.key.trim();
    if (!key) continue;
    byKey.set(key.toUpperCase(), { key, name: (p.name || key).trim() || key });
  }
  for (const p of fromSynced) {
    const key = p.key.trim();
    if (!key) continue;
    const id = key.toUpperCase();
    if (!byKey.has(id)) byKey.set(id, { key, name: (p.name || key).trim() || key });
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}
