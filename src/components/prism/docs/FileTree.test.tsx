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
    expect(out).toContain('aria-disabled="true"');
    expect(out).toContain("cannot be opened");
  });
  it("opens only the folders it is told to open", () => {
    expect(html(null, ["docs"])).toMatch(/<details open=""[^>]*>\s*<summary[\s\S]*?<span class="truncate">docs/);
    const closed = html(null, []);
    expect(closed).not.toContain("<details open");
  });
});
