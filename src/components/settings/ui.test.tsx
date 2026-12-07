import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const path = { current: "/settings" };
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));

const { SettingsCheckboxCard, SettingsSaveBar, SettingsTabs } = await import("./ui");
const { default: SettingsNav } = await import("../SettingsNav");

const items = [
  { label: "General", href: "/settings" },
  { label: "Branding & Appearance", href: "/settings/branding" },
  { label: "Team Roster", href: "/settings/squad" },
  { label: "Quality Sources", href: "/performance/quality/sources" },
  { label: "Roles & Access", href: "/settings/roles" },
];
const nav = (p: string) => {
  path.current = p;
  return renderToStaticMarkup(createElement(SettingsNav, { items }, "content"));
};

describe("SettingsNav sidebar", () => {
  it("marks the current page (sidebar link + breadcrumb) and lists the grouped headings", () => {
    const html = nav("/settings/branding");
    expect(html.match(/aria-current="page"/g)).toHaveLength(2);
    for (const h of ["Application", "Data &amp; Sources", "Security &amp; Access"]) expect(html).toContain(h);
  });
  it("does not mark General active on a sub-page", () => {
    const html = nav("/settings/roles");
    expect(html).not.toMatch(/href="\/settings"[^>]*aria-current|aria-current="page"[^>]*href="\/settings"/);
  });
  it("renders every item as a real link and the page content beside it", () => {
    const html = nav("/settings");
    for (const it of items) expect(html).toContain(`href="${it.href}"`);
    expect(html).toContain("content");
  });
  it("renders My account without the sidebar", () => {
    expect(nav("/settings/account")).not.toContain('aria-label="Settings"');
  });
});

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
