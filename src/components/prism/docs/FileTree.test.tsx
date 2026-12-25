import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import FileTree from "./FileTree";
import { buildTree } from "@/lib/prism/docs/paths";

const e = (path: string, type: "blob" | "tree", openable = false) => ({ path, type, openable });
const nodes = buildTree([e("docs", "tree"), e("docs/guide.md", "blob", true), e("docs/logo.png", "blob"), e("README.md", "blob", true), e("src", "tree"), e("src/a.ts", "blob")]);
const html = (active: string | null, open: string[]) => renderToStaticMarkup(<FileTree nodes={nodes} activePath={active} open={new Set(open)} href={(p) => `/open?p=${p}`} />);

describe("FileTree", () => {
  it("links Markdown files, marks the open one, and mutes everything else", () => {
    const out = html("docs/guide.md", ["docs"]);
    expect(out).toContain('href="/open?p=docs/guide.md"');
    expect(out).toContain('aria-current="page"');
    expect(out).not.toContain('href="/open?p=docs/logo.png"');
    expect(out).not.toContain('href="/open?p=src/a.ts"');
    expect(out).toContain("cannot be opened");
    // A11Y-07: the muted rows are announced through their visually hidden text; `aria-disabled` is not valid on a role-less <li>.
    expect(out).toContain("(this file type cannot be opened)");
  });
  it("opens only the folders it is told to open", () => {
    expect(html(null, ["docs"])).toMatch(/<details data-folder="[^"]*" open=""[^>]*>\s*<summary[\s\S]*?<span class="truncate">docs/);
    const closed = html(null, []);
    expect(closed).not.toContain("<details open");
  });

  // A11Y-07: an ARIA tree promises Arrow/Home/End navigation. Folders are native <details> and files are links, which do not give that, so no tree roles.
  it("is a labelled nested list, not an ARIA tree", () => {
    const out = html("docs/guide.md", ["docs"]);
    expect(out).not.toMatch(/role="(tree|treeitem|group|none)"/);
    expect(out).not.toContain("aria-selected");
    expect(out).toContain('aria-label="Repository files"');
    expect(out).toContain("<details");
    expect(out.match(/<ul/g)!.length).toBeGreaterThan(1); // the root list and a nested one for the open folder
  });
});
