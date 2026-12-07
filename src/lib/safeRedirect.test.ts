import { describe, expect, it } from "vitest";
import { safeRedirectPath } from "./safeRedirect";

const ORIGIN = "https://performance.allofresh.id";

describe("safeRedirectPath", () => {
  it("keeps the in-app paths the proxy actually sets", () => {
    expect(safeRedirectPath("/performance/people/42", ORIGIN)).toBe("/performance/people/42");
    expect(safeRedirectPath("/settings/account", ORIGIN)).toBe("/settings/account");
  });

  it("preserves the query and hash on a same-origin path", () => {
    expect(safeRedirectPath("/performance/people/42?start_date=2026-08-01#tasks", ORIGIN)).toBe(
      "/performance/people/42?start_date=2026-08-01#tasks"
    );
  });

  it("falls back when there is no next at all", () => {
    expect(safeRedirectPath(null, ORIGIN)).toBe("/performance");
    expect(safeRedirectPath("", ORIGIN)).toBe("/performance");
    expect(safeRedirectPath(undefined, ORIGIN)).toBe("/performance");
  });

  // The original defect: startsWith("/") admits every one of these, and each
  // one navigates the browser to another host after a successful sign-in.
  it("rejects the off-origin spellings that still start with a slash", () => {
    for (const evil of [
      "//evil.com",
      "//evil.com/performance",
      "/\\evil.com",
      "/\\\\evil.com",
      "//user:pass@evil.com",
    ]) {
      expect(safeRedirectPath(evil, ORIGIN)).toBe("/performance");
    }
  });

  it("rejects absolute URLs to another origin", () => {
    expect(safeRedirectPath("https://evil.com/performance", ORIGIN)).toBe("/performance");
    expect(safeRedirectPath("http://performance.allofresh.id", ORIGIN)).toBe("/performance");
    expect(safeRedirectPath("javascript:alert(1)", ORIGIN)).toBe("/performance");
  });

  it("reduces a same-origin absolute URL to its path", () => {
    expect(safeRedirectPath(`${ORIGIN}/performance/trends`, ORIGIN)).toBe("/performance/trends");
  });

  it("does not treat a path that merely begins with slashes-then-text as a host", () => {
    expect(safeRedirectPath("/performance//people", ORIGIN)).toBe("/performance//people");
  });
});
