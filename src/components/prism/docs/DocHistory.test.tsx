import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChangeView } from "./DocHistory";

const change = { status: "modified", previousPath: null, additions: 1, deletions: 1, truncated: false, lines: [{ kind: "hunk" as const, oldNo: null, newNo: null, text: "@@ -1 +1 @@" }, { kind: "del" as const, oldNo: 1, newNo: null, text: "<b>old</b>" }, { kind: "add" as const, oldNo: null, newNo: 1, text: "new" }] };

describe("ChangeView", () => {
  it("says in words what was added and removed, not by colour alone, and never as markup", () => {
    const out = renderToStaticMarkup(<ChangeView change={change} />);
    expect(out).toContain("Removed: </span>&lt;b&gt;old&lt;/b&gt;");
    expect(out).toContain("Added: </span>new");
  });
  it("says when there is nothing to compare, and where a renamed file came from", () => {
    const out = renderToStaticMarkup(<ChangeView change={{ ...change, lines: null, previousPath: "old.md" }} />);
    expect(out).toContain("no text comparison");
    expect(out).toContain("old.md");
  });
});
