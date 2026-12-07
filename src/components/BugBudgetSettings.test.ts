import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DEFAULT_PRIORITY_MULTIPLIERS, DEFAULT_SEVERITY_MULTIPLIERS } from "@/lib/performance/bugBudget";
import BugBudgetSettings, { type BugBudgetSettingsProps } from "./BugBudgetSettings";
import type { ConfigShape } from "./bugBudgetForm";

const base: ConfigShape = { priority_multipliers: { ...DEFAULT_PRIORITY_MULTIPLIERS }, severity_multipliers: { ...DEFAULT_SEVERITY_MULTIPLIERS }, project_budgets: {}, project_mappings: {}, configured: { projects: false, multipliers: false } };
const html = (initial?: BugBudgetSettingsProps["initial"]) => renderToStaticMarkup(createElement(BugBudgetSettings, { initial }));

describe("BugBudgetSettings states", () => {
  it("loading: a busy placeholder, no form", () => {
    const out = html();
    expect(out).toContain('aria-busy="true"');
    expect(out).not.toContain("Save Changes");
  });

  it("error: shows the message with a way to retry", () => {
    const out = html({ error: "Forbidden." });
    expect(out).toContain('role="alert"');
    expect(out).toContain("Forbidden.");
    expect(out).toContain("Try again");
  });

  it("empty: says nothing is configured, offers Fetch from Jira, and shows the Momus default multipliers", () => {
    const out = html({ config: base });
    expect(out).toContain("Nothing is configured yet");
    expect(out).toContain("Fetch from Jira");
    expect(out).toContain("Reset to Defaults");
    expect(out).toContain("Nothing is saved yet: these are the defaults.");
    for (const v of ["0.75", "0.25", "75", "2.5"]) expect(out).toContain(`value="${v}"`);
    expect(out).toContain('min="0.1"');
    expect(out).toContain('max="1000"');
    expect(out).toContain('step="0.1"');
  });

  it("populated: budgets and mappings as editable rows, a warning for a mapping with no budget, and no unsaved-changes banner", () => {
    const out = html({ config: { ...base, project_budgets: { SWAT: 100 }, project_mappings: { AL: "SWAT", CSE: "Shopping Experience" }, configured: { projects: true, multipliers: true } } });
    expect(out).toContain('value="SWAT"');
    expect(out).toContain('value="AL"');
    expect(out).toContain("+ Add Budget");
    expect(out).toContain("+ Add Mapping");
    expect(out).toContain('CSE maps to &quot;Shopping Experience&quot;, which has no budget');
    expect(out).not.toContain("unsaved changes");
    expect(out).not.toContain("Nothing is configured yet");
    expect(out).not.toContain("Nothing is saved yet");
  });

  it("Save and Cancel start disabled: nothing to save until something changes", () => {
    const out = html({ config: { ...base, project_budgets: { SWAT: 100 }, project_mappings: { AL: "SWAT" }, configured: { projects: true, multipliers: true } } });
    expect(out.match(/disabled=""[^>]*>Save Changes/) || out.match(/>Save Changes/)).toBeTruthy();
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Save Changes<\/button>/);
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>Save Settings<\/button>/);
  });

  it("has both sections, named as in Momus", () => {
    const out = html({ config: base });
    expect(out).toContain("Project Budget &amp; Mapping");
    expect(out).toContain("Bug Cost Multiplier Settings");
    expect(out).toContain("Project / Squad Budgets");
    expect(out).toContain("Project Name Mappings");
  });
});
