import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { cleanHidden, DEFAULT_HIDDEN } from "./sidebar";

describe("cleanHidden", () => {
  it("keeps only known hideable entries, once each, and never the Pull Request List", () => {
    expect(cleanHidden(["authored", "all", "docs", "docs", "nope", 3])).toEqual(["authored", "docs"]);
  });
  it("treats anything that is not a list as nothing hidden", () => {
    for (const v of [null, undefined, "authored", {}, 5]) expect(cleanHidden(v)).toEqual([]);
  });
  it("by default only Pull Request List, Authored by me and GitHub Docs are shown, and the stored default agrees", () => {
    expect(DEFAULT_HIDDEN).toEqual(["assigned", "review-requests"]);
    expect(readFileSync("src/lib/settings.ts", "utf8")).toContain('"prism.sidebar_hidden": ["assigned", "review-requests"]');
  });
});
