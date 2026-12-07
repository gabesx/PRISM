import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import DocMarkdown from "./DocMarkdown";

// DEP-01 / DEP-02: the markup comes from the katex that rehype-katex and micromark-extension-math resolve, the stylesheet from the app's own katex.
// If they are different versions the class names drift (0.19 renamed base/strut/sizing) and formulas render wrongly. package.json "overrides" keeps them one copy.
const appRequire = createRequire(import.meta.url);
const nestedKatex = (pkg: string) => existsSync(join(process.cwd(), "node_modules", pkg, "node_modules", "katex"));
const ctx = { repoId: "1", docPath: "a.md", openable: new Set<string>() };
const html = (md: string) => renderToStaticMarkup(<DocMarkdown markdown={md} ctx={ctx} />);

describe("KaTeX renderer and stylesheet", () => {
  it("rehype-katex and micromark-extension-math have no nested katex of their own (they resolve the app's)", () => {
    expect(nestedKatex("rehype-katex")).toBe(false);
    expect(nestedKatex("micromark-extension-math")).toBe(false);
  });

  it("emits the class names the shipped stylesheet defines", () => {
    const css = readFileSync(appRequire.resolve("katex/dist/katex.min.css"), "utf8") as string;
    const samples = ["$$\\frac{a}{b}$$", "$$x_1^2+y_{ij}$$", "$$\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}$$", "$$\\sqrt{n^2+1}$$", "$$\n\\sum_{i=0}^{n} i\n$$"];
    for (const md of samples) {
      const out = html(md);
      expect(out, md).toContain("katex");
      expect(out, md).not.toContain("katex-error");
      const classes = new Set([...out.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)).filter((c) => c.startsWith("k")));
      for (const c of classes) if (c.startsWith("katex") || c === "mathnormal") expect(css, `${c} in ${md}`).toContain(`.${c}`);
    }
    expect(html("$$x_1$$")).toContain("katex-base");
    expect(html("$$x_1$$")).not.toMatch(/class="base"/);
  });
});
