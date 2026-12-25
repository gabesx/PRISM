import { describe, expect, it } from "vitest";
import { embeddedImagePaths } from "./references";
import { createSlugger } from "./slug";
import { imageContentType, isOpenableIn, nearestVisibleDir, parseTreeEntries, resolveTarget, safeRepoPath, visibleEntries, readmePath } from "./paths";

// A tree with nested folders, a folder with no Markdown anywhere below it, non-Markdown files next to Markdown, a symlink and a submodule.
const RAW = [
  { path: "README.md", type: "blob", mode: "100644" },
  { path: "LICENSE", type: "blob", mode: "100644" },
  { path: "docs", type: "tree" },
  { path: "docs/guide.md", type: "blob", mode: "100644" },
  { path: "docs/diagram.png", type: "blob", mode: "100644" },
  { path: "docs/deep", type: "tree" },
  { path: "docs/deep/er", type: "tree" },
  { path: "docs/deep/er/notes.MD", type: "blob", mode: "100644" },
  { path: "src", type: "tree" },
  { path: "src/index.ts", type: "blob", mode: "100644" },
  { path: "src/lib", type: "tree" },
  { path: "src/lib/util.ts", type: "blob", mode: "100644" },
  { path: "assets", type: "tree" },
  { path: "assets/logo.svg", type: "blob", mode: "100644" },
  { path: "link.md", type: "blob", mode: "120000" },
  { path: "vendor/sub", type: "commit" },
  { path: "../evil.md", type: "blob", mode: "100644" },
];
const entries = parseTreeEntries(RAW);
const names = (es: { path: string }[]) => es.map((e) => e.path);

describe("safeRepoPath", () => {
  it("accepts plain repository paths and refuses anything that could climb, hide or inject", () => {
    expect(safeRepoPath("docs/guide.md")).toBe("docs/guide.md");
    for (const bad of ["", "/etc/passwd", "../x.md", "a/../b.md", "a//b.md", "a/./b.md", "a\\b.md", "a/\u0000b.md", "docs/", ".git/config", "a/.git/x.md", "x".repeat(1025), 5, null, undefined]) {
      expect(safeRepoPath(bad as never), String(bad)).toBeNull();
    }
  });
});

describe("imageContentType", () => {
  it("images are an allow-list by extension", () => {
    expect(imageContentType("a/b.PNG")).toBe("image/png");
    expect(imageContentType("a/b.svg")).toBe("image/svg+xml");
    for (const p of ["a/b.html", "a/b.js", "a/b", "a/b.md", "png"]) expect(imageContentType(p), p).toBeNull();
  });
});

describe("parseTreeEntries", () => {
  it("drops unsafe paths, marks symlinks and submodules as never openable", () => {
    expect(names(entries)).not.toContain("../evil.md");
    expect(entries.find((e) => e.path === "link.md")).toMatchObject({ type: "other", openable: false });
    expect(entries.find((e) => e.path === "vendor/sub")).toMatchObject({ type: "other", openable: false });
    expect(entries.find((e) => e.path === "docs/deep/er/notes.MD")?.openable).toBe(true);
    expect(entries.find((e) => e.path === "docs/diagram.png")).toMatchObject({ openable: true, kind: "image" }); // pictures open too
    expect(entries.find((e) => e.path === "src/lib/util.ts")?.openable).toBe(false); // source code does not
  });
});

describe("the two tabs", () => {
  it("Docs shows only openable Markdown, in its folder hierarchy, and hides folders with no Markdown below them", () => {
    expect(names(visibleEntries(entries, "docs")).sort()).toEqual(["README.md", "docs", "docs/deep", "docs/deep/er", "docs/deep/er/notes.MD", "docs/guide.md"].sort());
    expect(names(visibleEntries(entries, "docs"))).not.toContain("src");
    expect(names(visibleEntries(entries, "docs"))).not.toContain("assets");
    expect(names(visibleEntries(entries, "docs"))).not.toContain("link.md");
  });
  it("All files shows everything that is safe to show, with only the supported kinds openable", () => {
    const all = visibleEntries(entries, "files");
    expect(names(all)).toEqual(expect.arrayContaining(["LICENSE", "src", "src/lib/util.ts", "assets/logo.svg", "link.md", "vendor/sub"]));
    expect(all.filter((e) => e.openable).map((e) => e.path).sort()).toEqual(["README.md", "assets/logo.svg", "docs/deep/er/notes.MD", "docs/diagram.png", "docs/guide.md"]);
  });
  it("keeps the current folder when switching tabs, and steps up only when the folder has no Markdown", () => {
    expect(nearestVisibleDir(entries, "docs", "docs/deep")).toBe("docs/deep");
    expect(nearestVisibleDir(entries, "files", "src/lib")).toBe("src/lib");
    expect(nearestVisibleDir(entries, "docs", "src/lib")).toBe("");
    expect(nearestVisibleDir(entries, "docs", "does/not/exist")).toBe("");
    expect(nearestVisibleDir(entries, "docs", "")).toBe("");
  });
  it("only supported files of the tree are openable", () => {
    expect(isOpenableIn(entries, "docs/guide.md")).toBe(true);
    for (const p of ["LICENSE", "docs", "src/index.ts", "link.md", "nope.md"]) expect(isOpenableIn(entries, p), p).toBe(false);
  });
});

describe("resolveTarget (links and images inside docs/deep/er/notes.MD)", () => {
  const doc = "docs/deep/er/notes.MD";
  it("resolves relative paths against the document, and '/x' against the repository root", () => {
    expect(resolveTarget(doc, "../../guide.md")).toEqual({ kind: "repo", path: "docs/guide.md", fragment: "" });
    expect(resolveTarget(doc, "./sibling.md#Some%20Heading")).toEqual({ kind: "repo", path: "docs/deep/er/sibling.md", fragment: "Some Heading" });
    expect(resolveTarget(doc, "/README.md#install")).toEqual({ kind: "repo", path: "README.md", fragment: "install" });
    expect(resolveTarget(doc, "img/a%20b.png?raw=true")).toEqual({ kind: "repo", path: "docs/deep/er/img/a b.png", fragment: "" });
  });
  it("a heading link stays on the page; a link with a scheme is external", () => {
    expect(resolveTarget(doc, "#usage")).toEqual({ kind: "anchor", fragment: "usage" });
    expect(resolveTarget(doc, "https://example.com/x")).toEqual({ kind: "external", href: "https://example.com/x" });
    expect(resolveTarget(doc, "//evil.example/x.png")).toMatchObject({ kind: "external" });
    expect(resolveTarget(doc, "javascript:alert(1)")).toMatchObject({ kind: "external" }); // judged (and refused) by safeLink
  });
  it("a path that climbs out of the repository, or is malformed, resolves to nothing", () => {
    for (const bad of ["../../../../etc/passwd", "../../../../x.md", "", "   ", "a\\b.md", "%00.md", "docs/\u0000.md", "?x=1", null, undefined]) {
      expect(resolveTarget(doc, bad as never).kind, String(bad)).toBe("invalid");
    }
    expect(resolveTarget("top.md", "../x.md").kind).toBe("invalid");
    expect(resolveTarget(doc, "../../../x.md")).toEqual({ kind: "repo", path: "x.md", fragment: "" }); // exactly the root is still inside
  });
});

describe("readmePath", () => {
  const files = (...paths: string[]) => parseTreeEntries(paths.map((path) => ({ path, type: "blob", mode: "100644" })));
  it("is the README of the top folder, else of docs/, whatever its case", () => {
    expect(readmePath(files("a.md", "docs/README.md", "Readme.md"))).toBe("Readme.md");
    expect(readmePath(files("docs/README.md", "src/README.md"))).toBe("docs/README.md");
    expect(readmePath(files("src/README.md", "README.txt"))).toBeNull();
  });
});

describe("resolveTarget and the repository root", () => {
  it("the root itself is a real place, not a path outside the repository", () => {
    for (const [doc, t] of [["docs/a.md", "/"], ["docs/a.md", ".."], ["docs/a.md", "../"], ["a.md", "."], ["a.md", "./"]]) expect(resolveTarget(doc, t), t).toEqual({ kind: "root" });
    expect(resolveTarget("a.md", "../").kind).toBe("invalid");
  });
  it("a name that only starts with two dots is a name", () => {
    expect(resolveTarget("a.md", "..notes.md")).toEqual({ kind: "repo", path: "..notes.md", fragment: "" });
  });
});

describe("embeddedImagePaths", () => {
  it("sees the pictures the page draws inside a <details> written as one block", () => {
    expect([...embeddedImagePaths("<details><summary>S</summary>\n![a](b.png)\n</details>", "docs/a.md")]).toEqual(["docs/b.png"]);
  });
  it("collects only repository images that the document really embeds (inline and reference style)", () => {
    const md = [
      "![a](img/one.png) and ![b](../shared/two.PNG \"title\")",
      "![ref][r] ![ext](https://example.com/x.png) ![up](../../../../secret.png) ![notimg](notes.txt) [link](not-an-image.png)",
      "```",
      "![in code](img/hidden.png)",
      "```",
      "[r]: img/three.webp",
    ].join("\n");
    expect([...embeddedImagePaths(md, "docs/a.md")].sort()).toEqual(["docs/img/one.png", "docs/img/three.webp", "shared/two.PNG"]);
  });
});

describe("createSlugger", () => {
  it("matches GitHub anchors: lower-case, punctuation dropped, spaces to hyphens, repeats numbered", () => {
    const s = createSlugger();
    expect([s("Getting Started"), s("What's new?"), s("Getting Started"), s("Getting Started"), s("API & SDK"), s("日本語")]).toEqual(["getting-started", "whats-new", "getting-started-1", "getting-started-2", "api--sdk", "日本語"]);
  });
});

import { buildTree } from "./paths";
describe("buildTree", () => {
  const e = (path: string, type: "blob" | "tree", openable = false) => ({ path, type, openable });
  it("nests entries, folders before files, each by name", () => {
    const t = buildTree([e("z.md", "blob", true), e("docs/b.md", "blob", true), e("docs", "tree"), e("docs/a/x.md", "blob", true), e("docs/a", "tree"), e("a.txt", "blob")]);
    expect(t.map((n) => n.name)).toEqual(["docs", "a.txt", "z.md"]);
    expect(t[0].children.map((n) => n.name)).toEqual(["a", "b.md"]);
    expect(t[0].children[0].children.map((n) => n.path)).toEqual(["docs/a/x.md"]);
    expect(t[1].openable).toBe(false);
  });
  it("keeps an unopenable file unopenable and tolerates an empty list", () => {
    expect(buildTree([])).toEqual([]);
    expect(buildTree([e("x.png", "blob")])[0]).toMatchObject({ kind: "file", openable: false });
  });
});

import { fileKind, isTextKind } from "./paths";
describe("fileKind", () => {
  it("knows the supported kinds by extension, any case, and nothing else", () => {
    expect(["a.md", "b.JSON", "c.yml", "c.yaml", "d.csv", "d.tsv", "e.sql", "f.PNG", "f.svg", "g.pdf"].map((p) => fileKind(p))).toEqual(["markdown", "json", "yaml", "yaml", "csv", "csv", "sql", "image", "image", "pdf"]);
    for (const p of [".md", "a/.json", "README", "a.ts", "a.json.bak", "a.exe", "docs/"]) expect(fileKind(p), p).toBeNull();
  });
  it("reads everything except pictures and PDFs as text", () => {
    expect(isTextKind("json")).toBe(true);
    expect(isTextKind("image")).toBe(false);
    expect(isTextKind("pdf")).toBe(false);
  });
});
