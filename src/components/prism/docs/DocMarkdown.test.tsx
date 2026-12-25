import { readFileSync } from "node:fs";
import { embeddedImagePaths } from "@/lib/prism/docs/references";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import DocMarkdown, { shownSize } from "./DocMarkdown";

const ctx = { repoId: "42", docPath: "docs/guide/intro.md", openable: new Set(["README.md", "docs/other.md", "docs/guide/intro.md", "docs/guide/two words.md"]) };
const html = (md: string) => renderToStaticMarkup(<DocMarkdown markdown={md} ctx={ctx} />);

describe("DocMarkdown", () => {
  it("renders GitHub-flavoured Markdown: headings with anchors, tables, task lists and highlighted code", () => {
    const out = html(["# Title", "", "## Getting Started", "## Getting Started", "", "| a | b |", "|---|---|", "| 1 | 2 |", "", "- [x] done", "- [ ] todo", "", "```ts", "const x: number = 1;", "```"].join("\n"));
    expect(out).toContain('<h1 id="title"');
    expect(out).toContain('id="getting-started"');
    expect(out).toContain('id="getting-started-1"'); // a repeated heading is numbered, like GitHub
    expect(out).toContain('href="#getting-started"'); // the heading's own anchor link
    expect(out).toContain("<table");
    const boxes = out.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toContain('checked=""');
    expect(boxes[1]).not.toContain("checked");
    expect(boxes.every((b) => b.includes('disabled=""'))).toBe(true); // read-only: a reader cannot tick anything
    expect(out).toContain("hljs-keyword");
  });

  it("relative links to Markdown files in the tree become PRISM routes (same repository), with heading fragments", () => {
    const out = html("[a](../other.md) [b](../../README.md#install) [c](/README.md) [d](./two%20words.md#x-y)");
    expect(out).toContain('href="/prism/docs/42/docs/other.md"');
    expect(out).toContain('href="/prism/docs/42/README.md#install"');
    expect(out).toContain('href="/prism/docs/42/README.md"');
    expect(out).toContain('href="/prism/docs/42/docs/guide/two%20words.md#x-y"');
  });

  it("a heading link stays on the page", () => {
    expect(html("[jump](#Some%20Heading)")).toContain('href="#Some%20Heading"');
  });

  it("anything else relative is text, never a link: source files, folders, missing documents, paths that leave the repository", () => {
    const out = html("[src](../../src/index.ts) [dir](../) [gone](missing.md) [up](../../../../etc/passwd) [img](pic.png)");
    expect(out).not.toContain("<a ");
    for (const t of ["src", "dir", "gone", "up", "img"]) expect(out).toContain(`<span>${t}</span>`);
  });

  it("external links open safely in a new tab; dangerous schemes are plain text", () => {
    const out = html("[ok](https://example.com/x) [mail](mailto:a@b.c) [js](javascript:alert(1)) [data](data:text/html,x) [proto](//evil.example/x)");
    expect(out).toContain('href="https://example.com/x" target="_blank" rel="noopener noreferrer nofollow"');
    expect(out).toContain('href="mailto:a@b.c"');
    expect(out).not.toMatch(/href="(javascript|data):/);
    expect(out).not.toContain("evil.example");
  });

  it("a repository image loads through the authenticated endpoint, scoped to this document; another host's image is never loaded", () => {
    const out = html("![shot](img/a%20b.png) ![remote](https://tracker.example/pixel.png) ![bad](../../../../x.png) ![notimage](a.txt)");
    expect(out).toContain('src="/api/prism/docs/image?repositoryId=42&amp;doc=docs%2Fguide%2Fintro.md&amp;path=docs%2Fguide%2Fimg%2Fa+b.png"');
    expect(out).not.toMatch(/<img[^>]*src="https?:/); // nothing is loaded from another host: only a labelled link is offered
    expect(out).toContain("Image: remote");
    expect(out.match(/<img /g)).toHaveLength(1);
  });

  it("raw HTML is text and scripts, handlers and styles never reach the page", () => {
    const out = html('<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">\n\n<a href="javascript:alert(3)" onclick="x()">hi</a>\n\n<div style="position:fixed">z</div>');
    expect(out).not.toContain("<script");
    expect(out).not.toMatch(/<img[^>]*onerror/);
    expect(out).not.toMatch(/<a[^>]*onclick/);
    expect(out).not.toContain("<div style");
  });
});

describe("DocMarkdown raw HTML and linked pictures", () => {
  it("draws the safe part of HTML with the ordinary rules, shows the rest as its own source, and leaves comments out", () => {
    const out = html('<p align="center"><img src="logo.png" width="120"></p>\n\nPress <kbd>Ctrl</kbd> now<!-- hidden -->.\n\n<!-- a\nnote -->\n\n<video src="x.mp4"></video>\n\n| a |\n|---|\n| x<br>y |');
    expect(out).toMatch(/<p class="[^"]*text-center[^"]*">.*<img src="\/api\/prism\/docs\/image\?[^"]*path=docs%2Fguide%2Flogo\.png[^"]*"[^>]*width="120"/);
    expect(out).toMatch(/Press <kbd[^>]*>Ctrl<\/kbd> now\./);
    expect(out).toContain("&lt;video src=&quot;x.mp4&quot;&gt;&lt;/video&gt;");
    expect(out).not.toMatch(/hidden|note --/);
    expect(out).toMatch(/x<br\/>\s*y/);
  });
  it("hostile HTML: no script, handler, style, frame, form, foreign address or foreign picture reaches the page", () => {
    const hostile = [
      "<script>alert(1)</script>", "<img src=x onerror=alert(1)>", '<img src="https://evil.example/p.png">', '<img src="//evil.example/p.png">', '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
      '<a href="javascript:alert(1)">a</a>', '<a href="java&#115;cript:alert(1)">b</a>', '<a href="&#x6A;avascript&colon;alert(1)">c</a>', '<a href=" javascript:alert(1)">d</a>', '<a href="data:text/html,x">e</a>', '<a href="vbscript:x">f</a>',
      '<p style="position:fixed;inset:0" class="fixed" onclick="x()">g</p>', '<div onmouseover=alert(1) align="center;x">h</div>', '<iframe src="https://evil.example"></iframe>', '<form action="https://evil.example"><input name=q></form>', '<svg onload=alert(1)></svg>', "<style>*{display:none}</style>",
      '<base href="https://evil.example/">', '<meta http-equiv=refresh content="0;url=https://evil.example">', '<link rel=stylesheet href="https://evil.example/x.css">', '<object data="x"></object>', '<a href="x.md" target="_top" download ping="https://evil.example">i</a>',
      '<img src="x.png" srcset="https://evil.example/2.png 2x">', '<picture><source srcset="https://evil.example/3.png"><img src="x.png"></picture>', '<scr<script>ipt>alert(1)</script>', '<a name="x" id="__next" onfocus=alert(1) autofocus>j</a>', '<kbd/onclick=alert(1)>k</kbd>', "<math><mtext></p><img src=x onerror=alert(1)>",
    ];
    for (const block of [...hostile, ...hostile.map((h) => `text ${h} text`), ...hostile.map((h) => `<div>${h}</div>`), ...hostile.map((h) => `<details><summary>${h}</summary>\n\n${h}\n</details>`)]) {
      const out = html(block);
      const tags = [...out.matchAll(/<([a-z][a-z0-9]*)((?:\s+[a-zA-Z-]+(?:="[^"]*")?)*)\s*\/?>/g)]; // React escapes text, so whatever looks like a tag here is one
      for (const [, tag, attrs] of tags) {
        expect(["a", "p", "div", "span", "img", "button", "kbd", "details", "summary", "br"], block).toContain(tag);
        expect(attrs, block).not.toMatch(/\s(on[a-z]+|style|srcset|srcSet|target="_top"|ping|download|autofocus|action|name)\b/i);
        for (const [, url] of attrs.matchAll(/\s(?:href|src)="([^"]*)"/g)) {
          if (tag === "img") expect(url, block).toMatch(/^\/api\/prism\/docs\/image\?repositoryId=/);
          else expect(url, block).toMatch(/^(#|\/prism\/docs\/|https:\/\/evil\.example)/); // a visible link to a web address is allowed, as in Markdown
        }
        expect(attrs, block).not.toMatch(/class="fixed"|id="__next"/);
      }
    }
  });
  it("a picture named in HTML is one the image endpoint will serve, and only a repository picture is", () => {
    expect([...embeddedImagePaths('<p><img src="a.png"></p>\n\nx <img src="../b.png"> <img src="https://e.example/c.png"> <img src="../../../../etc/d.png">\n\n`<img src="e.png">`', "docs/x/y.md")]).toEqual(["docs/x/a.png", "docs/b.png"]);
  });
  it("never puts a button or a second link inside a link: a badge and a linked picture follow the link", () => {
    const out = html("[![build](https://img.example/x.svg)](https://ci.example/) [![pic](b.png)](https://ci.example/)");
    for (const [link] of out.matchAll(/<a [\s\S]*?<\/a>/g)) expect(link.slice(2)).not.toMatch(/<a |<button/);
    expect(out.match(/<a /g)).toHaveLength(2);
    expect(out).toContain("Image: build (not loaded)");
    expect(out).toMatch(/<img[^>]*path=docs%2Fguide%2Fb\.png/);
  });
});

describe("DocMarkdown SQL tables", () => {
  it("uses no colour that the dark theme turns light: the cards are dark in both themes", () => {
    const card = html("```sql\nCREATE TABLE a (id INT PRIMARY KEY, b INT);\n```").match(/<table[\s\S]*<\/table>/)![0];
    const css = readFileSync("src/app/globals.css", "utf8").match(/\n\.dark \{[\s\S]*?\n\}/)![0];
    const remapped = [...css.matchAll(/--color-([a-z]+-\d+):/g)].map((m) => m[1]);
    expect(remapped).toContain("slate-900");
    for (const c of remapped) expect(card, c).not.toMatch(new RegExp(`-${c}(?![0-9])`));
  });
  it("shows a CREATE TABLE as a table card with key badges, and keeps the SQL behind a details toggle", () => {
    const out = renderToStaticMarkup(<DocMarkdown markdown={["```sql", "CREATE TABLE events (", "  id UUID PRIMARY KEY,", "  code VARCHAR(6) UNIQUE NOT NULL,", "  title TEXT NOT NULL", ");", "```"].join("\n")} ctx={ctx} />);
    expect(out).toContain("<caption");
    expect(out).toContain(">events</caption>");
    expect(out).toContain("VARCHAR(6)");
    expect(out).toContain(">PK<");
    expect(out).toContain(">UK<");
    expect(out).toContain("<details");
  });
  it("leaves other SQL as ordinary highlighted code", () => {
    const out = renderToStaticMarkup(<DocMarkdown markdown={"```sql\nSELECT 1;\n```"} ctx={ctx} />);
    expect(out).not.toContain("<caption");
    expect(out).toContain("hljs");
  });
});

describe("DocMarkdown Mermaid", () => {
  it("renders a mermaid block through the diagram component (placeholder on the server) with its source kept", () => {
    const out = renderToStaticMarkup(<DocMarkdown markdown={"```mermaid\nsequenceDiagram\n  A->>B: hi\n```"} ctx={ctx} />);
    expect(out).toContain("Drawing diagram");
    expect(out).toContain("Show source");
    expect(out).toContain("A-&gt;&gt;B: hi");
  });
});

describe("DocMarkdown callouts, collapsible sections and code copy", () => {
  it("turns > [!WARNING] into a labelled callout without the marker text", () => {
    const out = html("> [!WARNING]\n> Do not **deploy** on Friday.\n\n> a plain quote");
    expect(out).toContain('role="note"');
    expect(out).toContain('aria-label="Warning"');
    expect(out).toContain("<strong>deploy</strong>");
    expect(out).not.toContain("[!WARNING]");
    expect(out).toContain("<blockquote"); // the ordinary quote stays a quote
  });
  it("turns <details><summary> into a collapsible section, in one block or split by blank lines, and keeps the body as Markdown", () => {
    const split = html("<details>\n<summary>More **info**</summary>\n\nBody with `code`.\n\n</details>");
    expect(split).toContain("<details");
    expect(split).toContain("<summary");
    expect(split).toContain("More **info**"); // the summary is kept as plain text, never interpreted
    expect(split).toContain("<code");
    const one = html("<details open><summary>Open</summary>\nInline body\n</details>");
    expect(one).toContain("<details");
    expect(one).toContain("open");
    expect(one).toContain("Inline body");
  });
  it("still drops any other raw HTML, and an unclosed <details> is not a section", () => {
    const out = html('<script>alert(1)</script>\n\n<img src="https://evil.example/x.png" onerror="x()">\n\n<details>\n<summary>never closed</summary>');
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<details");
  });
  it("puts a copy button on code blocks and opens repository images through the zoom wrapper", () => {
    const out = html("```ts\nconst a = 1;\n```\n\n![pic](pic.png)");
    expect(out).toContain('aria-label="Copy code"');
    expect(out).toContain('aria-label="Enlarge: pic"');
  });
});

describe("DocMarkdown footnotes, math and autolinks", () => {
  const rctx = { ...ctx, repoFullName: "allofresh/web", prs: { 12: 345 } };
  const rhtml = (md: string) => renderToStaticMarkup(<DocMarkdown markdown={md} ctx={rctx} />);

  it("renders footnotes with a reference and a list that links back", () => {
    const out = html("Claim[^1].\n\n[^1]: The source.");
    expect(out).toContain("<sup>");
    expect(out).toContain("The source.");
    for (const [, target] of out.matchAll(/href="#([^"]*fn[^"]*)"/g)) expect(out, target).toContain(`id="${target}"`); // every link has somewhere to go
    expect(out.match(/href="#[^"]*fn[^"]*"/g)).toHaveLength(2);
    expect(out).toContain('aria-describedby="footnote-label"');
    expect(out).toContain('id="footnote-label"');
  });
  it("typesets $$ math, ```math blocks and display math with KaTeX, and leaves a price like $5 and $10 alone", () => {
    expect(html("Inline $$x^2$$ here")).toContain("katex");
    expect(html("$$\n\\int_0^1 x\\,dx\n$$")).toContain("katex-display");
    expect(html("```math\na^2+b^2=c^2\n```")).toContain("katex");
    const prices = html("It costs $5 and $10 today.");
    expect(prices).not.toContain("katex");
    expect(prices).toContain("$5 and $10");
  });
  it("refuses KaTeX's link and url commands", () => {
    const out = html("$$\\href{javascript:alert(1)}{x}$$");
    expect(out).not.toContain("<a "); // the command is shown as an error, never as a link
    expect(out).not.toMatch(/href="javascript/i);
  });
  it("links #123 to the synchronised pull request in PRISM, other numbers to GitHub, @users and commit-looking hashes to GitHub", () => {
    const out = rhtml("See #12 and #99, thanks @octo-cat. Fixed in a1b2c3d4e5f6a7b8. Not a link: mail me@x.com, 1234567, deadbeef, `#12`, C#5.");
    expect(out).toContain('href="/prism/pull-requests/345"');
    expect(out).toContain('href="https://github.com/allofresh/web/issues/99"');
    expect(out).toContain('href="https://github.com/octo-cat"');
    expect(out).toContain('href="https://github.com/allofresh/web/commit/a1b2c3d4e5f6a7b8"');
    expect(out).toContain(">a1b2c3d<"); // long hashes are shown short
    expect(out).not.toContain("github.com/x.com");
    expect(out).not.toContain("commit/1234567");
    expect(out).not.toContain("commit/deadbeef");
    expect(out).toContain("<code");
    expect(out.match(/\/prism\/pull-requests\/345/g)).toHaveLength(1); // the #12 inside `code` is not linked
  });
  it("does nothing special without a repository name (no ctx.repoFullName)", () => {
    expect(html("See #12")).not.toContain("<a ");
  });
});

describe("DocMarkdown SQL relationships", () => {
  it("adds a relationship diagram below the table cards when tables reference each other", () => {
    const sql = "```sql\nCREATE TABLE users (id UUID PRIMARY KEY);\nCREATE TABLE events (id UUID PRIMARY KEY, owner UUID REFERENCES users(id));\n```";
    const out = renderToStaticMarkup(<DocMarkdown markdown={sql} ctx={ctx} />);
    expect(out).toContain(">users</caption>");
    expect(out).toContain(">events</caption>");
    expect(out).toContain("Drawing diagram"); // the Mermaid ER diagram, drawn in the browser
    expect(out).toContain("erDiagram");
  });
  it("adds no diagram when nothing references anything", () => {
    const out = renderToStaticMarkup(<DocMarkdown markdown={"```sql\nCREATE TABLE a (x int);\nCREATE TABLE b (y int);\n```"} ctx={ctx} />);
    expect(out).not.toContain("erDiagram");
  });
});

import OpenApiView from "./OpenApiView";
import DocMeta from "./DocMeta";
import { readOpenApi } from "@/lib/prism/docs/openapi";

describe("OpenApiView and DocMeta", () => {
  const spec = { openapi: "3.0.0", info: { title: "Pets <b>", version: "2" }, paths: { "/pets": { get: { tags: ["pets"], summary: "List", responses: { "200": { description: "ok" } } } } }, components: { schemas: { Pet: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } } };
  it("draws endpoints grouped by tag and the schemas, with the file's text escaped", () => {
    const view = readOpenApi(JSON.stringify(spec), "json")!;
    const out = renderToStaticMarkup(<OpenApiView view={view} />);
    expect(out).toContain("Pets &lt;b&gt;");
    expect(out).not.toContain("<b>");
    expect(out).toContain(">GET<");
    expect(out).toContain("/pets");
    expect(out).toContain(">pets<");
    expect(out).toContain(">Pet<");
    expect(out).toContain("<details");
  });
  it("shows who last changed a file, when, and links to the commit on GitHub", () => {
    const out = renderToStaticMarkup(<DocMeta repo="allofresh/web" commit={{ sha: "abcdef1234567", message: "Tidy the guide", date: "2026-12-01T10:00:00Z", authorName: "Ayu", authorLogin: "ayu-dev" }} />);
    expect(out).toContain("@ayu-dev");
    expect(out).toContain("Tidy the guide");
    expect(out).toContain('href="https://github.com/allofresh/web/commit/abcdef1234567"');
    expect(out).toContain(">abcdef1<");
    expect(renderToStaticMarkup(<DocMeta repo="a/b" commit={{ sha: "abcdef1", message: "", date: null, authorName: "Ayu", authorLogin: null }} />)).toContain("Ayu");
  });

  it("gives a picture width and height when its size is known, and none (no default ratio) when it is not", () => {
    const withSize = renderToStaticMarkup(<DocMarkdown markdown="![a](pic.png) ![b](other.png)" ctx={{ ...ctx, imageSizes: { "docs/guide/pic.png": { width: 640, height: 480 } } }} />);
    const imgs = withSize.match(/<img[^>]*>/g) ?? [];
    expect(imgs).toHaveLength(2);
    expect(imgs[0]).toContain('width="640"');
    expect(imgs[0]).toContain('height="480"');
    expect(imgs[1]).not.toMatch(/ (width|height)=/);
    expect(imgs[1]).not.toContain("aspect-ratio");
    expect(html("![a](pic.png)")).not.toMatch(/<img[^>]* (width|height)=/);
  });
});

describe("shownSize", () => {
  const real = { width: 800, height: 400 };
  it("follows the size asked for in the picture's own proportions, and guesses nothing", () => {
    expect(shownSize({ width: 200, height: 999 }, real)).toEqual({ width: 200, height: 100 });
    expect(shownSize({ height: 100 }, real)).toEqual({ width: 200, height: 100 });
    expect(shownSize({ width: 200 }, undefined)).toEqual({ width: 200, height: undefined });
    expect(shownSize({}, real)).toEqual(real);
    expect(shownSize({ width: "1e9;x" }, undefined)).toEqual({ width: undefined, height: undefined });
  });
});
