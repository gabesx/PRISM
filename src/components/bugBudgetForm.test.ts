import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PRIORITY_MULTIPLIERS, DEFAULT_SEVERITY_MULTIPLIERS } from "@/lib/performance/bugBudget";
import {
  addFetchedProjects, defaultMultipliersForm, fetchProjects, loadConfig, multipliersDirty, multipliersFromConfig, projectsDirty, projectsFromConfig, saveMultipliers, saveProjects,
  toMultipliersBody, toProjectsBody, validateMultipliersForm, validateProjectsForm, type ConfigShape, type ProjectsForm,
} from "./bugBudgetForm";

const config: ConfigShape = {
  priority_multipliers: { ...DEFAULT_PRIORITY_MULTIPLIERS }, severity_multipliers: { ...DEFAULT_SEVERITY_MULTIPLIERS },
  project_budgets: { SWAT: 100, "Operation Upstream": 150 }, project_mappings: { AL: "SWAT", OPUS: "Operation Upstream" }, configured: { projects: true, multipliers: false },
};

describe("form <-> config", () => {
  it("projects round-trip through rows", () => {
    expect(projectsFromConfig(config)).toEqual({
      budgets: [{ name: "SWAT", amount: "100" }, { name: "Operation Upstream", amount: "150" }],
      mappings: [{ jira: "AL", display: "SWAT" }, { jira: "OPUS", display: "Operation Upstream" }],
    });
    expect(toProjectsBody(projectsFromConfig(config))).toEqual({
      budget_data: { projects: ["SWAT", "Operation Upstream"], amounts: [100, 150] },
      mapping_data: { jira_projects: ["AL", "OPUS"], display_names: ["SWAT", "Operation Upstream"] },
    });
  });

  it("never-filled rows are dropped from the save, not saved as blank entries (Momus saved a stray blank mapping)", () => {
    const f: ProjectsForm = { budgets: [{ name: "A", amount: "5" }, { name: "", amount: "" }], mappings: [{ jira: "", display: "" }, { jira: "AL", display: "A" }] };
    expect(toProjectsBody(f)).toEqual({ budget_data: { projects: ["A"], amounts: [5] }, mapping_data: { jira_projects: ["AL"], display_names: ["A"] } });
    expect(validateProjectsForm(f).errors).toEqual([]);
  });

  it("half-filled rows are errors, shown immediately", () => {
    const f: ProjectsForm = { budgets: [{ name: "A", amount: "" }], mappings: [{ jira: "AL", display: "" }] };
    expect(validateProjectsForm(f).errors.length).toBe(2);
  });

  it("multipliers come from the config over the defaults, and Reset to Defaults is the Momus defaults (form only)", () => {
    expect(multipliersFromConfig({ priority_multipliers: { highest: 3 }, severity_multipliers: {} })).toMatchObject({ priority_highest: "3", priority_high: "0.75", severity_critical: "75", severity_low: "1" });
    expect(defaultMultipliersForm()).toEqual({ priority_highest: "2", priority_high: "0.75", priority_medium: "0.5", priority_low: "0.25", priority_lowest: "0.1", severity_critical: "75", severity_major: "50", severity_moderate: "5", severity_minor: "2.5", severity_low: "1" });
  });

  it("multiplier validation uses the server's bounds", () => {
    const ok = defaultMultipliersForm();
    expect(validateMultipliersForm(ok)).toBeNull();
    expect(validateMultipliersForm({ ...ok, priority_low: "0.05" })).toMatch(/priority_low/);
    expect(validateMultipliersForm({ ...ok, severity_major: "1001" })).toMatch(/severity_major/);
    expect(validateMultipliersForm({ ...ok, severity_minor: "" })).toMatch(/severity_minor/);
    expect(toMultipliersBody(ok).priority_highest).toBe(2);
  });
});

describe("unsaved-change detection", () => {
  const saved = projectsFromConfig(config);
  it("unchanged, or only blank rows added, is not dirty", () => {
    expect(projectsDirty(saved, saved)).toBe(false);
    expect(projectsDirty(saved, { ...saved, budgets: [...saved.budgets, { name: "", amount: "" }], mappings: [...saved.mappings, { jira: "", display: "" }] })).toBe(false);
    expect(projectsDirty(saved, { ...saved, mappings: saved.mappings.map((m) => ({ ...m, jira: m.jira.toLowerCase() })) })).toBe(false); // keys compare upper-case
  });
  it("an edit, an addition or a removal is dirty", () => {
    expect(projectsDirty(saved, { ...saved, budgets: [{ name: "SWAT", amount: "101" }, saved.budgets[1]] })).toBe(true);
    expect(projectsDirty(saved, { ...saved, mappings: [...saved.mappings, { jira: "AO", display: "Ops" }] })).toBe(true);
    expect(projectsDirty(saved, { ...saved, budgets: saved.budgets.slice(1) })).toBe(true);
  });
  it("multipliers: changed or cleared is dirty, same is not", () => {
    const m = defaultMultipliersForm();
    expect(multipliersDirty(m, { ...m })).toBe(false);
    expect(multipliersDirty(m, { ...m, priority_high: "0.8" })).toBe(true);
    expect(multipliersDirty(m, { ...m, priority_high: "" })).toBe(true);
  });
});

describe("addFetchedProjects (Momus's add-selected behaviour)", () => {
  const projects = [{ key: "AL", name: "Allofresh Logistics" }, { key: "OD", name: "Operation Downstream" }, { key: "XT", name: "Cross Team" }];
  it("adds a mapping (key -> project name) and a budget named after it (100), only for what is not there", () => {
    const { form, added } = addFetchedProjects({ budgets: [{ name: "operation downstream", amount: "150" }], mappings: [{ jira: "al", display: "SWAT" }] }, ["AL", "OD", "XT"], projects);
    expect(added).toBe(3);
    expect(form.mappings).toEqual([{ jira: "al", display: "SWAT" }, { jira: "OD", display: "Operation Downstream" }, { jira: "XT", display: "Cross Team" }]); // AL already mapped (case-insensitive)
    expect(form.budgets).toEqual([{ name: "operation downstream", amount: "150" }, { name: "Allofresh Logistics", amount: "100" }, { name: "Cross Team", amount: "100" }]); // existing budget name kept
  });
  it("ignores keys that were not fetched and adds nothing twice", () => {
    expect(addFetchedProjects({ budgets: [], mappings: [] }, ["NOPE"], projects)).toEqual({ form: { budgets: [], mappings: [] }, added: 0 });
  });
});

describe("requests", () => {
  const reply = (status: number, body: unknown) => vi.fn(async () => ({ ok: status < 300, status, json: async () => body }) as Response) as unknown as typeof fetch;

  it("loadConfig: the config, or the server's message, or a network failure", async () => {
    expect(await loadConfig(reply(200, { success: true, config }))).toEqual({ ok: true, config });
    expect(await loadConfig(reply(403, { success: false, message: "Forbidden." }))).toEqual({ ok: false, message: "Forbidden." });
    expect(await loadConfig((async () => { throw new Error("x"); }) as unknown as typeof fetch)).toEqual({ ok: false, message: "Could not reach the server." });
  });

  it("saveProjects posts the Momus payload and returns warnings; surfaces every server error", async () => {
    const f = reply(200, { success: true, warnings: ["w1"] });
    expect(await saveProjects(projectsFromConfig(config), f)).toEqual({ ok: true, warnings: ["w1"] });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/settings/bug-budget/projects");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toHaveProperty("budget_data.projects", ["SWAT", "Operation Upstream"]);
    expect(await saveProjects(projectsFromConfig(config), reply(422, { success: false, message: "m", errors: ["e1", "e2"] }))).toEqual({ ok: false, message: "m", errors: ["e1", "e2"] });
    expect(await saveProjects(projectsFromConfig(config), reply(500, { success: false, message: "The save failed; nothing was changed." }))).toMatchObject({ ok: false });
  });

  it("saveMultipliers posts the flat Momus body", async () => {
    const f = reply(200, { success: true });
    expect(await saveMultipliers(defaultMultipliersForm(), f)).toEqual({ ok: true });
    const [url, init] = (f as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/settings/bug-budget/multipliers");
    expect(JSON.parse(init.body as string)).toEqual({ priority_highest: 2, priority_high: 0.75, priority_medium: 0.5, priority_low: 0.25, priority_lowest: 0.1, severity_critical: 75, severity_major: 50, severity_moderate: 5, severity_minor: 2.5, severity_low: 1 });
    expect(await saveMultipliers(defaultMultipliersForm(), reply(422, { success: false, message: "Invalid value for priority_low: must be between 0.1 and 1000" }))).toEqual({ ok: false, message: "Invalid value for priority_low: must be between 0.1 and 1000" });
  });

  it("fetchProjects returns the list and any warning", async () => {
    expect(await fetchProjects(reply(200, { success: true, projects: [{ key: "AL", name: "A" }], warning: "only synced" }))).toEqual({ ok: true, projects: [{ key: "AL", name: "A" }], warning: "only synced" });
    expect(await fetchProjects(reply(403, { success: false, message: "Forbidden." }))).toEqual({ ok: false, message: "Forbidden." });
  });
});
