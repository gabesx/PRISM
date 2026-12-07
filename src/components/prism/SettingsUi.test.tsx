import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

const { SettingsCheckboxCard, SettingsSaveBar, SettingsTabs } = await import("./SettingsUi");

describe("SettingsTabs", () => {
  it("uses tab semantics with a roving tabindex", () => {
    const html = renderToStaticMarkup(createElement(SettingsTabs, { tabs: ["A", "B"] as const, active: "B", onSelect: () => {} }));
    expect(html).toContain('role="tablist"');
    expect(html).toMatch(/aria-selected="true"[^>]*tabindex="0"/);
    expect(html).toMatch(/aria-selected="false"[^>]*tabindex="-1"/);
  });
});

describe("SettingsSaveBar", () => {
  const render = (state: "saved" | "unsaved" | "saving" | "error", message?: string) =>
    renderToStaticMarkup(createElement(SettingsSaveBar, { state, message, scope: "Saves every tab.", onSave: () => {} }));
  it("announces status politely and states the real save scope", () => {
    const html = render("saved");
    expect(html).toContain('role="status"');
    expect(html).toContain("Saves every tab.");
  });
  it("flags unsaved changes", () => {
    expect(render("unsaved")).toContain("Unsaved changes");
  });
  it("disables the button while saving to block duplicate submits", () => {
    expect(render("saving")).toMatch(/<button[^>]*disabled=""/);
    expect(render("unsaved")).not.toMatch(/<button[^>]*disabled=""/);
  });
  it("shows the failure message", () => {
    expect(render("error", "Failed to save settings.")).toContain("Failed to save settings.");
  });
});

describe("SettingsCheckboxCard", () => {
  it("labels the checkbox and reflects checked/disabled", () => {
    const html = renderToStaticMarkup(createElement(SettingsCheckboxCard, { id: "x", label: "Query Jira live", hint: "h", checked: true, disabled: true, onChange: () => {} }));
    expect(html).toContain('for="x"');
    expect(html).toContain("checked");
    expect(html).toContain("disabled");
  });
});
