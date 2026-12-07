import {
  DEFAULT_BUDGET,
  DEFAULT_PRIORITY_MULTIPLIERS,
  DEFAULT_SEVERITY_MULTIPLIERS,
  PRIORITY_KEYS,
  SEVERITY_KEYS,
  parseMultipliers,
  parseProjectSettings,
  type JiraProjectRef,
} from "@/lib/performance/bugBudget";

// Form logic of the Bug Budget settings, free of React so it can be tested without a DOM. Mirrors the Momus form: parallel rows of
// budgets ({name, amount}) and mappings ({jira, display}), and one number per priority/severity.

export type BudgetRow = { name: string; amount: string };
export type MappingRow = { jira: string; display: string };
export type ProjectsForm = { budgets: BudgetRow[]; mappings: MappingRow[] };
export type MultipliersForm = Record<string, string>; // keys: "priority_highest" ... "severity_low"

export type ConfigShape = {
  priority_multipliers: Record<string, number>;
  severity_multipliers: Record<string, number>;
  project_budgets: Record<string, number>;
  project_mappings: Record<string, string>;
  configured: { projects: boolean; multipliers: boolean };
};

export function projectsFromConfig(c: Pick<ConfigShape, "project_budgets" | "project_mappings">): ProjectsForm {
  return {
    budgets: Object.entries(c.project_budgets).map(([name, amount]) => ({ name, amount: String(amount) })),
    mappings: Object.entries(c.project_mappings).map(([jira, display]) => ({ jira, display })),
  };
}

export function multipliersFromConfig(c: Pick<ConfigShape, "priority_multipliers" | "severity_multipliers">): MultipliersForm {
  const out: MultipliersForm = {};
  for (const k of PRIORITY_KEYS) out[`priority_${k}`] = String(c.priority_multipliers[k] ?? DEFAULT_PRIORITY_MULTIPLIERS[k]);
  for (const k of SEVERITY_KEYS) out[`severity_${k}`] = String(c.severity_multipliers[k] ?? DEFAULT_SEVERITY_MULTIPLIERS[k]);
  return out;
}

/** "Reset to Defaults" fills the FORM with the Momus defaults; nothing is saved until Save Settings (as in Momus). */
export function defaultMultipliersForm(): MultipliersForm {
  return multipliersFromConfig({ priority_multipliers: DEFAULT_PRIORITY_MULTIPLIERS, severity_multipliers: DEFAULT_SEVERITY_MULTIPLIERS });
}

const blank = (s: string) => s.trim() === "";

/** A row the user added but never filled in is not data: it is dropped instead of being saved as a blank entry (Momus saved a stray "" -> ""). */
export function toProjectsBody(f: ProjectsForm) {
  const budgets = f.budgets.filter((b) => !(blank(b.name) && blank(b.amount)));
  const mappings = f.mappings.filter((m) => !(blank(m.jira) && blank(m.display)));
  return {
    budget_data: { projects: budgets.map((b) => b.name), amounts: budgets.map((b) => (blank(b.amount) ? "" : Number(b.amount))) },
    mapping_data: { jira_projects: mappings.map((m) => m.jira), display_names: mappings.map((m) => m.display) },
  };
}

export function toMultipliersBody(f: MultipliersForm): Record<string, number> {
  const body: Record<string, number> = {};
  for (const [k, v] of Object.entries(f)) body[k] = blank(v) ? NaN : Number(v);
  return body;
}

/** The same validation the server runs, for instant feedback. The server remains the authority. */
export function validateProjectsForm(f: ProjectsForm): { errors: string[]; warnings: string[] } {
  const parsed = parseProjectSettings(toProjectsBody(f));
  return parsed.ok ? { errors: [], warnings: parsed.warnings } : { errors: parsed.errors, warnings: [] };
}

export function validateMultipliersForm(f: MultipliersForm): string | null {
  try {
    parseMultipliers(toMultipliersBody(f));
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "Invalid multipliers";
  }
}

const norm = (rows: unknown[][]) => JSON.stringify(rows.map((r) => r.map((c) => String(c).trim())));
/** True when the form differs from the saved state (blank, never-filled rows do not count as a change). */
export function projectsDirty(saved: ProjectsForm, now: ProjectsForm): boolean {
  const clean = (f: ProjectsForm) => ({
    b: norm(f.budgets.filter((b) => !(blank(b.name) && blank(b.amount))).map((b) => [b.name, Number(b.amount)])),
    m: norm(f.mappings.filter((m) => !(blank(m.jira) && blank(m.display))).map((m) => [m.jira.trim().toUpperCase(), m.display])),
  });
  const a = clean(saved);
  const b = clean(now);
  return a.b !== b.b || a.m !== b.m;
}

export function multipliersDirty(saved: MultipliersForm, now: MultipliersForm): boolean {
  return Object.keys({ ...saved, ...now }).some((k) => Number(saved[k]) !== Number(now[k]) || (saved[k] ?? "") === "" !== ((now[k] ?? "") === ""));
}

/**
 * Momus's "add selected Jira projects": each selected project gets a mapping (key -> project name) unless that key is already mapped
 * (compared upper-case), and a budget named after the project (default 100) unless a budget of that name already exists (compared
 * lower-case). Nothing is saved; the user reviews and presses Save.
 */
export function addFetchedProjects(form: ProjectsForm, selected: Iterable<string>, projects: JiraProjectRef[]): { form: ProjectsForm; added: number } {
  const byKey = new Map(projects.map((p) => [p.key, p]));
  const mappings = [...form.mappings];
  const budgets = [...form.budgets];
  const mappedKeys = new Set(mappings.map((m) => m.jira.toUpperCase()));
  const budgetNames = new Set(budgets.map((b) => b.name.toLowerCase()));
  let added = 0;
  for (const key of selected) {
    const p = byKey.get(key);
    if (!p) continue;
    if (!mappedKeys.has(p.key.toUpperCase())) {
      mappings.push({ jira: p.key, display: p.name });
      mappedKeys.add(p.key.toUpperCase());
    }
    if (!budgetNames.has(p.name.toLowerCase())) {
      budgets.push({ name: p.name, amount: String(DEFAULT_BUDGET) });
      budgetNames.add(p.name.toLowerCase());
    }
    added += 1;
  }
  return { form: { budgets, mappings }, added };
}

// ---- requests ---------------------------------------------------------------------------------------------------------------------

type Json = { success?: boolean; message?: string; errors?: string[]; warnings?: string[]; config?: ConfigShape; projects?: JiraProjectRef[]; warning?: string };
async function call(url: string, init: RequestInit | undefined, fetchImpl: typeof fetch): Promise<{ ok: boolean; body: Json; status: number }> {
  try {
    const res = await fetchImpl(url, init);
    const body = (await res.json().catch(() => ({}))) as Json;
    return { ok: res.ok && body.success === true, body, status: res.status };
  } catch {
    return { ok: false, body: { message: "Could not reach the server." }, status: 0 };
  }
}
const post = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export async function loadConfig(fetchImpl: typeof fetch = fetch) {
  const r = await call("/api/settings/bug-budget", undefined, fetchImpl);
  return r.ok && r.body.config ? ({ ok: true, config: r.body.config } as const) : ({ ok: false, message: r.body.message ?? `Could not load the configuration (${r.status}).` } as const);
}
export async function saveProjects(f: ProjectsForm, fetchImpl: typeof fetch = fetch) {
  const r = await call("/api/settings/bug-budget/projects", post(toProjectsBody(f)), fetchImpl);
  return r.ok ? ({ ok: true, warnings: r.body.warnings ?? [] } as const) : ({ ok: false, message: r.body.message ?? "Save failed", errors: r.body.errors ?? [] } as const);
}
export async function saveMultipliers(f: MultipliersForm, fetchImpl: typeof fetch = fetch) {
  const r = await call("/api/settings/bug-budget/multipliers", post(toMultipliersBody(f)), fetchImpl);
  return r.ok ? ({ ok: true } as const) : ({ ok: false, message: r.body.message ?? "Save failed" } as const);
}
export async function fetchProjects(fetchImpl: typeof fetch = fetch) {
  const r = await call("/api/settings/bug-budget/fetch-projects", post({}), fetchImpl);
  return r.ok ? ({ ok: true, projects: r.body.projects ?? [], warning: r.body.warning } as const) : ({ ok: false, message: r.body.message ?? "Failed to fetch projects" } as const);
}
