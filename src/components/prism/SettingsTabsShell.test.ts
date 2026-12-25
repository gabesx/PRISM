import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
const { tabFrom, tabHref } = await import("./SettingsTabsShell");

describe("the settings tab in the address", () => {
  it("reads a known tab, and the first one for anything else", () => {
    expect(tabFrom("users")).toBe("Users");
    expect(tabFrom("sidebar")).toBe("Sidebar");
    for (const v of [null, "", "nope", "Users"]) expect(tabFrom(v)).toBe("Integration");
  });
  it("writes the tab, keeps other parameters, and leaves the first tab and the fragment out", () => {
    expect(tabHref("https://x.test/settings?a=1#prism-conn", "Users")).toBe("/settings?a=1&tab=users");
    expect(tabHref("https://x.test/settings?tab=users", "Integration")).toBe("/settings");
  });
});
