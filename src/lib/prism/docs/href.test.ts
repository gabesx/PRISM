import { describe, expect, it } from "vitest";
import { docHref } from "./href";

describe("docHref", () => {
  it("escapes each part of the path, the branch and the heading", () => {
    expect(docHref("42", "docs/two words#1.md")).toBe("/prism/docs/42/docs/two%20words%231.md");
    expect(docHref("42", "a.md", "x y", "feat/a&b")).toBe("/prism/docs/42/a.md?ref=feat%2Fa%26b#x%20y");
  });
});
