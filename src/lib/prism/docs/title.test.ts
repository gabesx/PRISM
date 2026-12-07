import { describe, expect, it } from "vitest";
import { docTitle } from "./title";

describe("docTitle", () => {
  it("is the open document's file name", () => {
    expect(docTitle(["docs", "prism", "architecture.md"])).toBe("architecture.md · GitHub Docs");
  });
  it("decodes the address and survives a malformed escape", () => {
    expect(docTitle(["a%20b.md"])).toBe("a b.md · GitHub Docs");
    expect(docTitle(["100%.md"])).toBe("100%.md · GitHub Docs");
  });
  it("falls back to GitHub Docs when no document is open", () => {
    expect(docTitle(undefined)).toBe("GitHub Docs");
    expect(docTitle([])).toBe("GitHub Docs");
  });
  it("caps a very long name", () => {
    expect(docTitle(["x".repeat(500)]).length).toBeLessThan(140);
  });
});
