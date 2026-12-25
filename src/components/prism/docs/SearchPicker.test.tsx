import { describe, expect, it } from "vitest";
import { moveActive } from "./SearchPicker";
import { filterPaths } from "./filterPaths";
import { branchHref, refLabel } from "./refLabel";

describe("moveActive", () => {
  it("moves through the list and around its ends", () => {
    expect([moveActive("ArrowDown", 0, 3), moveActive("ArrowDown", 2, 3), moveActive("ArrowUp", 0, 3), moveActive("Home", 2, 3), moveActive("End", 0, 3)]).toEqual([1, 0, 2, 0, 2]);
  });
  it("leaves every other key, and an empty list, alone", () => {
    expect(moveActive("a", 0, 3)).toBeNull();
    expect(moveActive("ArrowDown", 0, 0)).toBeNull();
  });
});

describe("refLabel", () => {
  it("shortens a full commit SHA only", () => {
    expect(refLabel("a".repeat(40))).toBe("commit aaaaaaa");
    expect(refLabel("feature/x")).toBe("feature/x");
    expect(refLabel("deadbeef")).toBe("deadbeef");
  });
});

describe("branchHref", () => {
  it("keeps the open document on the other branch, and leaves the default branch out of the address", () => {
    expect(branchHref("42", "docs/a b.md", "feat/x")).toBe("/prism/docs/42/docs/a%20b.md?ref=feat%2Fx");
    expect(branchHref("42", "docs/a.md", null)).toBe("/prism/docs/42/docs/a.md");
    expect(branchHref("42", null, "dev")).toBe("/prism/docs/42?ref=dev");
  });
});

describe("filterPaths", () => {
  it("wants every word somewhere in the path and puts file-name matches first", () => {
    expect(filterPaths(["api/readme.md", "docs/api.md", "docs/API-errors.md", "x.md"], "API")).toEqual(["docs/api.md", "docs/API-errors.md", "api/readme.md"]);
    expect(filterPaths(["docs/api.md", "src/api.md"], "docs api")).toEqual(["docs/api.md"]);
    expect(filterPaths(["a.md"], "  ")).toEqual([]);
  });
});
