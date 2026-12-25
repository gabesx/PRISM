import { describe, expect, it } from "vitest";
import type { HtmlNode } from "./htmlSubset";
import { parseDocument } from "./parse";

/** The tree in short: type(children) or "text". */
const short = (n: HtmlNode): string => (n.type === "text" ? JSON.stringify(n.value) : `${(n.data?.hName as string) ?? n.type}${n.url !== undefined ? `<${n.url}>` : ""}${n.value !== undefined ? `=${n.value}` : ""}${n.children?.length ? `(${n.children.map(short).join(" ")})` : ""}`);
const tree = (md: string) => (parseDocument(md) as unknown as HtmlNode).children!.map(short).join(" ");

describe("the HTML subset", () => {
  it("covers the usual README heads", () => {
    expect(tree('<h1 align="center">\n  <a href="https://x.example"><img src="logo.png" alt="L"></a>\n  <br>Name &amp; co\n</h1>')).toBe('heading(link<https://x.example>(image<logo.png>) "\\n  " break "Name & co\\n")');
    expect(tree('<div align="center">\n\n# Title\n\ntext **b**\n\n</div>')).toBe('div(heading("Title") paragraph("text " strong("b")))');
    expect(tree('<p align="center">\n\n![a](b.png)\n\n</p>')).toBe("paragraph(image<b.png>)"); // Markdown inside <p>: one paragraph, not two nested ones
  });
  it("works inside a line, a list and a table cell", () => {
    expect(tree("H<sub>2</sub>O, x<sup>2</sup>")).toBe('paragraph("H" sub("2") "O, x" sup("2"))');
    expect(tree("- <kbd>A</kbd>")).toBe('list(listItem(paragraph(kbd("A"))))');
    expect(tree("| a |\n|-|\n| <b>x</b><br>y |")).toContain('tableCell(strong("x") break "y")');
  });
  it("leaves unclosed, crossed, misplaced and unknown tags as text", () => {
    expect(tree("a <b>x")).toBe('paragraph("a " "<b>" "x")');
    expect(tree("a <b><i>x</b></i>")).toBe('paragraph("a " "<b>" emphasis("x" "</b>"))');
    expect(tree("a <div>x</div>")).toBe('paragraph("a " "<div>" "x" "</div>")'); // a block inside a paragraph
    expect(tree("<table><tr><td>x</td></tr></table>")).toBe('paragraph("<table><tr><td>x</td></tr></table>")');
  });
  it("never puts a link inside a link", () => {
    expect(tree('<a href="a.md">x [y](b.md) z</a>')).not.toMatch(/link<[^>]*>\([^)]*link/);
    expect(tree('[x <a href="b.md">y</a>](a.md)')).toBe('paragraph(link<a.md>("x " "y"))');
  });
  it("hands on only its own short list of elements and attributes, before the sanitiser even looks", () => {
    const seen = new Set<string>();
    const look = (n: HtmlNode) => {
      if (n.type === "html") seen.add("raw html");
      if (n.data?.hName) seen.add(String(n.data.hName));
      for (const k of Object.keys((n.data?.hProperties as object) ?? {})) seen.add(`@${k}`);
      n.children?.forEach(look);
    };
    const attrs = 'onclick=x onerror=x style="x" class="x" srcset="x" target=x data-x=1 id="top" align=center width=5 height=5 href=x src=x';
    for (const t of ["p", "div", "center", "h1", "a", "kbd", "span", "img", "br", "hr", "picture", "code", "script", "style", "iframe", "svg", "form", "input", "object", "embed", "video", "base", "meta", "link", "table", "button"]) look(parseDocument(`<div>\n<${t} ${attrs}>x</${t}>\n</div>\n\ny <${t} ${attrs}>x</${t}> z`) as unknown as HtmlNode);
    expect([...seen].sort()).toEqual(["@align", "@height", "@id", "@width", "div", "kbd", "span"]);
  });
  it("prefixes the names of places, so a document cannot take over an id of the page", () => {
    const ids: unknown[] = [];
    const look = (n: HtmlNode) => { const id = (n.data?.hProperties as { id?: unknown } | undefined)?.id; if (id) ids.push(id); n.children?.forEach(look); };
    look(parseDocument('<a name="setup"></a> <a id="__next"></a> <a id="a b"></a> <a id=location></a>') as unknown as HtmlNode);
    expect(ids).toEqual(["user-content-setup", "user-content-location"]);
  });
  it("stays quick on input made to be slow", () => {
    const start = process.cpuUsage(); // processor time, not the clock: a busy machine must not fail this
    for (const s of ["<a ".repeat(15_000), `<a${" x".repeat(20_000)}`, `<a${" ".repeat(45_000)}`, '<a x="'.repeat(8_000), "<div>".repeat(9_000), "<b>".repeat(9_000), "<!--".repeat(10_000), "a <kbd>b</kbd> ".repeat(8_000), `<a href=${"b".repeat(45_000)}`]) parseDocument(s);
    expect(process.cpuUsage(start).user / 1000).toBeLessThan(4_000);
  }, 30_000);
});
