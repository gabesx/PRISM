import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Markdown from "./Markdown";

const html = (md: string) => renderToStaticMarkup(<Markdown>{md}</Markdown>);
const LS = String.fromCharCode(0x2028);

/**
 * Nothing executable, nothing that loads anything, nothing that styles outside its box, whatever the input. Escaped TEXT that merely mentions a
 * dangerous word (inside a code block, say) is fine: what must never appear is a dangerous ELEMENT or ATTRIBUTE.
 */
function expectInert(out: string, input: string) {
  const lower = out.toLowerCase();
  const what = JSON.stringify(input).slice(0, 80);
  for (const tag of ["script", "iframe", "object", "embed", "style", "svg", "img", "form", "input", "link", "meta", "base", "video", "audio", "source", "math", "noscript", "template", "frame"]) {
    // `input` is allowed only as GitHub's disabled task-list checkbox
    const re = new RegExp(`<${tag}[\\s>/]`, "i");
    if (tag === "input") expect(lower.replace(/<input type="checkbox"[^>]*disabled=""[^>]*\/?>/g, ""), `<input> for ${what}`).not.toMatch(re);
    else expect(lower, `<${tag}> for ${what}`).not.toMatch(re);
  }
  expect(lower, `event handler attribute for ${what}`).not.toMatch(/<[a-z][^>]*\son[a-z]+\s*=/);
  expect(lower, `style attribute for ${what}`).not.toMatch(/<[a-z][^>]*\sstyle\s*=/);
  expect(lower, `script URL for ${what}`).not.toMatch(/<[a-z][^>]*\s(href|src|action|formaction|srcdoc|xlink:href)\s*=\s*["']?\s*(javascript|vbscript|data)\s*:/);
  expect(lower, `srcdoc for ${what}`).not.toContain("srcdoc");
}

describe("Markdown: hostile input stays inert", () => {
  const corpus = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "<IMG SRC=javascript:alert(1)>",
    "<svg onload=alert(1)>",
    "<iframe src=\"https://evil.example\"></iframe>",
    "<style>body{display:none}</style>",
    "<a href=\"javascript:alert(1)\">click</a>",
    "<form action=\"https://evil.example\"><input name=p></form>",
    "<details open ontoggle=alert(1)><summary>x</summary></details>",
    "<div style=\"position:fixed;top:0\">overlay</div>",
    "[x](javascript:alert(1))",
    "[x](JaVaScRiPt:alert(1))",
    "[x](  javascript:alert(1))",
    "[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
    "[x](vbscript:msgbox(1))",
    "[x](//evil.example/x)",
    "[ref]\n\n[ref]: javascript:alert(1)",
    "<javascript:alert(1)>",
    "![x](https://evil.example/pixel.png)",
    "![x](javascript:alert(1))",
    "![](data:image/svg+xml,<svg onload=alert(1)>)",
    "[![x](https://evil.example/p.png)](https://evil.example)",
    "&#106;avascript:alert(1)",
    "[x](&#106;avascript:alert(1))",
    "[x](jav&#x09;ascript:alert(1))",
    "```html\n<script>alert(1)</script>\n```",
    "`<img src=x onerror=alert(1)>`",
    "<math><mtext></mtext><mglyph><svg><title><style></style><img src=x onerror=alert(1)>",
    "<a href=\"https://trusted.example@evil.example\">x</a>",
    `[x](javascript:${LS}alert(1))`,
    "[x](https://example.com \"title\" onclick=\"alert(1)\")",
    "| a | b |\n|---|---|\n| <script>x</script> | [y](javascript:alert(1)) |",
    "- [ ] <img src=x onerror=alert(1)>",
    "***<script>alert(1)</script>***",
    "<!-- --><script>alert(1)</script>",
    "<noscript><p title=\"</noscript><img src=x onerror=alert(1)>\">",
  ];
  for (const input of corpus) {
    it(`renders ${JSON.stringify(input).slice(0, 70)} inertly`, () => expectInert(html(input), input));
  }
  it("does not interpret raw HTML: the tags are shown as text and never become elements", () => {
    const out = html("<b>bold?</b> and <script>alert(1)</script>");
    expect(out).not.toContain("<b>");
    expect(out).not.toContain("<script");
    expect(out).toContain("&lt;b&gt;bold?&lt;/b&gt;");
    expect(out).toContain("&lt;script&gt;");
  });
  it("shows a block of raw HTML as its source instead of dropping it without a word", () => {
    const out = html('before\n\n<p align="center">Release <b>notes</b></p>\n\nafter');
    expect(out).toContain("&lt;p align=&quot;center&quot;&gt;Release &lt;b&gt;notes&lt;/b&gt;&lt;/p&gt;");
    expect(out).toContain("after");
  });
  it("leaves comments out, as GitHub does, but never what stands beside them", () => {
    const out = html("<!-- describe your change -->\n\nDone <!-- x -->here\n\n<!-- a --><u>kept</u>");
    expect(out).not.toMatch(/describe your change|&lt;!--/);
    expect(out).toContain("Done here");
    expect(out).toContain("&lt;u&gt;kept&lt;/u&gt;");
  });
  it("breaks the line at <br>, and only at a bare one", () => {
    expect(html("a<br>b")).toMatch(/a<br\/?>\s*b/);
    expect(html('a<br onclick="x">b')).toContain("&lt;br onclick");
  });
});

describe("Markdown: links", () => {
  it("turns only http, https and mailto into links, opening safely in a new tab", () => {
    const out = html("[ok](https://github.com/x) [mail](mailto:a@b.co) [bad](javascript:alert(1)) [rel](/relative) [proto](//evil.example)");
    expect(out.match(/<a /g)?.length).toBe(2);
    expect(out).toContain('href="https://github.com/x"');
    expect(out).toContain('rel="noopener noreferrer nofollow"');
    expect(out).toContain('target="_blank"');
    expect(out).toContain("bad");
    expect(out).not.toContain("javascript");
    expect(out).not.toMatch(/href="\/relative"|href="\/\/evil/);
  });
  it("makes plain URLs clickable (GitHub-flavoured autolinks) but never an unsafe one", () => {
    expect(html("see https://example.com/a ok")).toContain('href="https://example.com/a"');
  });
  it("does not make a link out of a URL that hides credentials", () => {
    expect(html("[x](https://trusted.example@evil.example/)")).not.toContain("<a ");
  });
});

describe("Markdown: images are never loaded", () => {
  it("shows a labelled note and a link instead of an image, and never an img element", () => {
    const out = html("![diagram of the flow](https://example.com/flow.png)");
    expect(out).not.toContain("<img");
    expect(out).toContain("Image: diagram of the flow");
    expect(out).toContain("(not loaded)");
    expect(out).toContain('href="https://example.com/flow.png"');
  });
  it("gives no link at all for an image with an unsafe source", () => {
    const out = html("![x](javascript:alert(1)) ![y](data:image/png;base64,AAAA)");
    expect(out).not.toContain("<a ");
    expect(out).not.toContain("<img");
  });
});

describe("Markdown: links that hold or point to something", () => {
  it("never puts a link inside a link: a linked badge is one link with the picture's description", () => {
    for (const md of ["[![build](https://img.example/b.svg)](https://ci.example/)", "[![build][i]][l]\n\n[i]: https://img.example/b.svg\n[l]: https://ci.example/"]) {
      const out = html(md);
      expect(out.match(/<a /g), md).toHaveLength(1);
      expect(out).toContain('href="https://ci.example/"');
      expect(out).toContain("Image: build (not loaded)</a>");
    }
  });
  it("links a footnote to its text and back, with ids that differ between two comments on one page", () => {
    const page = renderToStaticMarkup(<><Markdown>{"a[^1]\n\n[^1]: one"}</Markdown><Markdown>{"b[^1]\n\n[^1]: two"}</Markdown></>);
    const ids = [...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
    const targets = [...page.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
    expect(targets).toHaveLength(4);
    for (const t of targets) expect(ids.filter((i) => i === t), t).toHaveLength(1);
  });
  it("still refuses a link to a place on the page that the text made up", () => {
    expect(html("[x](#main-content)")).not.toContain("<a ");
  });
});

describe("Markdown: rendering", () => {
  it("renders GitHub-flavoured Markdown: headings, emphasis, lists, tables, strikethrough, task lists, quotes", () => {
    const out = html("# Title\n\n**bold** *it* ~~gone~~\n\n- a\n- b\n\n1. x\n\n> quoted\n\n| h1 | h2 |\n|---|---|\n| c1 | c2 |\n\n- [x] done\n- [ ] todo");
    expect(out).toContain("<h1");
    expect(out).toContain("<strong>bold</strong>");
    expect(out).toContain("<del>gone</del>");
    expect(out).toContain("<ul");
    expect(out).toContain("<blockquote");
    expect(out).toContain("<table");
    expect(out).toContain('type="checkbox"');
    expect(out).toContain("disabled");
  });
  it("highlights fenced code in a known language, with the source text escaped", () => {
    const out = html("```js\nconst a = '<b>' + 1;\n```");
    expect(out).toContain("hljs");
    expect(out).toContain("hljs-keyword");
    expect(out).toContain("&lt;b&gt;");
    expect(out).not.toContain("<b>");
  });
  it("leaves code without a language, and unknown languages, as plain escaped text", () => {
    expect(html("```\n<i>x</i>\n```")).toContain("&lt;i&gt;x&lt;/i&gt;");
    expect(html("```nosuchlang\nfoo()\n```")).toContain("foo()");
    expect(html("`inline <x>`")).toContain("inline &lt;x&gt;");
  });
  it("copes with nothing, and caps very long text", () => {
    expect(html("")).toContain("<div");
    expect(renderToStaticMarkup(<Markdown>{null}</Markdown>)).toContain("<div");
    expect(html("a".repeat(100_000)).length).toBeLessThan(70_000);
  });
});
