// The little HTML that repository documents really use, turned into ordinary Markdown nodes. No HTML is ever passed on as HTML:
//   * a tag counts only when it is on the list below and well-formed; anything else (script, style, iframe, tables, a stray "<") stays visible as text;
//   * attributes are read, never copied: only href, src, alt, width, height, align and an anchor name are looked at. No style, class or event handler exists
//     past this point, because nothing here would carry one;
//   * <a> and <img> become the same link and image nodes Markdown makes, so their addresses meet the same rules (safe schemes only, repository pictures through
//     the authenticated endpoint, no picture from another site), and the link check and the image endpoint see them too (parse.ts);
//   * a tag that is not closed, or closed in the wrong order, is text. So is a block inside a paragraph, which a browser would rearrange.
// The page still runs its sanitiser over the result.

type Position = { start: { line: number }; end: { line: number } };
export type HtmlNode = { type: string; value?: string; url?: string; alt?: string; depth?: number; children?: HtmlNode[]; data?: Record<string, unknown>; position?: Position };
type Attrs = Record<string, string>;
type Token = { kind: "text"; value: string; line: number } | { kind: "open" | "close"; tag: string; attrs: Attrs; raw: string; line: number };

const VOID = new Set(["br", "hr", "img", "source"]);
const BLOCK = new Set(["p", "div", "center", "h1", "h2", "h3", "h4", "h5", "h6"]);
const INLINE = new Set(["a", "b", "strong", "i", "em", "s", "del", "ins", "kbd", "sub", "sup", "code", "samp", "var", "span", "picture"]);
const MAX_DEPTH = 20;
const MAX_TAGS = 5_000; // per document; the rest stays text
const MAX_BLOCK = 50_000; // characters of one HTML block

const TOKEN = /<!--[\s\S]*?-->|<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z_:@][a-z0-9_:@.-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/gi;
const ATTR = /([a-z_:@][a-z0-9_:@.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;
const WANTED = new Set(["href", "src", "alt", "width", "height", "align", "id", "name"]);
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "\u00a9", reg: "\u00ae", trade: "\u2122", mdash: "\u2014", ndash: "\u2013", hellip: "\u2026", middot: "\u00b7", bull: "\u2022", rarr: "\u2192", larr: "\u2190" };

function decode(s: string): string {
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return Object.prototype.hasOwnProperty.call(NAMED, name) ? NAMED[name] : all;
    const n = dec ? Number(dec) : parseInt(hex!, 16);
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : "\ufffd";
  });
}

function attributes(raw: string): Attrs {
  const out: Attrs = {};
  for (const m of raw.matchAll(ATTR)) {
    const name = m[1].toLowerCase();
    if (WANTED.has(name) && out[name] === undefined) out[name] = decode(m[2] ?? m[3] ?? m[4] ?? ""); // the first one wins, as in a browser
  }
  return out;
}

/** One raw HTML node as tags and text. Comments disappear; a tag that is not on the list is text. */
function tokens(html: string, line: number): Token[] {
  if (html.length > MAX_BLOCK) return [{ kind: "text", value: html, line }];
  const out: Token[] = [];
  let last = 0;
  const text = (to: number) => {
    if (to > last) out.push({ kind: "text", value: html.slice(last, to), line });
  };
  let counted = 0;
  for (const m of html.matchAll(TOKEN)) {
    const tag = m[2]?.toLowerCase();
    const known = tag === undefined || VOID.has(tag) || BLOCK.has(tag) || INLINE.has(tag);
    if (!known || (m[1] && VOID.has(tag!))) continue;
    text(m.index);
    for (; counted < m.index; counted++) if (html.charCodeAt(counted) === 10) line++;
    last = m.index + m[0].length;
    if (tag !== undefined) out.push({ kind: m[1] ? "close" : "open", tag, attrs: m[1] ? {} : attributes(m[3]), raw: m[0], line });
  }
  text(html.length);
  return out;
}

const FLOW_PARENT = new Set(["root", "blockquote", "listItem", "details", "footnoteDefinition"]);
const BLOCK_NODE = new Set(["paragraph", "heading", "thematicBreak", "blockquote", "list", "listItem", "code", "table", "math", "details", "definition", "footnoteDefinition", "htmlBlock", "yaml"]);
const LINKS = new Set(["link", "linkReference", "footnoteReference"]);
const contains = (nodes: readonly HtmlNode[], types: ReadonlySet<string>): boolean => nodes.some((n) => types.has(n.type) || contains(n.children ?? [], types));

const text = (value: string): HtmlNode => ({ type: "text", value });
const size = (v: string | undefined) => (v !== undefined && /^\d{1,4}(px)?$/.test(v.trim()) && parseInt(v, 10) > 0 ? parseInt(v, 10) : undefined);
const alignment = (v: string | undefined) => (v !== undefined && /^(left|center|right)$/i.test(v.trim()) ? { align: v.trim().toLowerCase() } : {});

/** `<a name="x">` and `id="x"`: a place to link to. Prefixed, so a document cannot take the id of something on the page (DocsWorkspace finds it for "#x"). */
export const HTML_ANCHOR = "user-content-";
function anchor(attrs: Attrs): HtmlNode[] {
  const id = attrs.id ?? attrs.name;
  return id !== undefined && /^[A-Za-z][\w.-]{0,99}$/.test(id) ? [{ type: "htmlInline", data: { hName: "span", hProperties: { id: HTML_ANCHOR + id } }, children: [] }] : [];
}

function voidNode(tag: string, attrs: Attrs, position: Position): HtmlNode {
  if (tag === "br") return { type: "break" };
  if (tag === "hr") return { type: "thematicBreak" };
  const width = size(attrs.width);
  const height = size(attrs.height);
  return { type: "image", url: attrs.src ?? "", alt: attrs.alt ?? "", position, data: { hProperties: { ...(width ? { width } : {}), ...(height ? { height } : {}) } } };
}

/** The node for an element with its content, or just the content when the tag adds nothing. */
function element(tag: string, attrs: Attrs, kids: HtmlNode[], position: Position, inLink: boolean): HtmlNode[] {
  const inline = (hName: string): HtmlNode[] => [{ type: "htmlInline", data: { hName }, children: kids }];
  if (tag === "a") {
    const at = anchor(attrs);
    // A link inside a link is not possible: the inner one stays.
    return attrs.href === undefined || inLink || contains(kids, LINKS) ? [...at, ...kids] : [...at, { type: "link", url: attrs.href, children: kids, position }];
  }
  if (tag === "span" || tag === "picture") return [...anchor(attrs), ...kids];
  if (tag === "b" || tag === "strong") return [{ type: "strong", children: kids }];
  if (tag === "i" || tag === "em") return [{ type: "emphasis", children: kids }];
  if (tag === "s" || tag === "del") return [{ type: "delete", children: kids }];
  if (tag === "code" && kids.every((k) => k.type === "text")) return [{ type: "inlineCode", value: kids.map((k) => k.value ?? "").join("") }];
  if (INLINE.has(tag)) return inline(tag);
  const all = [...anchor(attrs), ...kids];
  const hProperties = tag === "center" ? { align: "center" } : alignment(attrs.align);
  if (tag !== "div" && tag !== "center") {
    // Markdown inside <p> or <h1> arrives as paragraphs, which cannot nest there: their content moves up. Anything bigger needs a <div>.
    const flat = all.flatMap((k) => (k.type === "paragraph" ? (k.children ?? []) : [k]));
    if (!contains(flat, BLOCK_NODE)) {
      const box = trim(flat);
      if (box.length === 0) return [];
      return [tag === "p" ? { type: "paragraph", children: box, data: { hProperties } } : { type: "heading", depth: Number(tag[1]), children: box, position, data: { hProperties } }];
    }
  }
  return [{ type: "htmlBlock", data: { hName: "div", hProperties }, children: paragraphs(all) }];
}

const blank = (n: HtmlNode) => n.type === "text" && (n.value ?? "").trim() === "";
function trim(nodes: HtmlNode[]): HtmlNode[] {
  let a = 0;
  let b = nodes.length;
  while (a < b && blank(nodes[a])) a++;
  while (b > a && blank(nodes[b - 1])) b--;
  return nodes.slice(a, b);
}
/** Where blocks belong, loose text and inline nodes get a paragraph of their own. */
function paragraphs(nodes: HtmlNode[]): HtmlNode[] {
  const out: HtmlNode[] = [];
  let run: HtmlNode[] = [];
  const flush = () => {
    const kids = trim(run);
    if (kids.length) out.push({ type: "paragraph", children: kids });
    run = [];
  };
  for (const n of nodes) {
    if (BLOCK_NODE.has(n.type) || contains(n.children ?? [], BLOCK_NODE)) {
      flush();
      out.push(n);
    } else run.push(n);
  }
  flush();
  return out;
}

export function remarkHtmlSubset() {
  let budget = 0;
  const convert = (children: HtmlNode[], parentFlow: boolean, inLink: boolean): HtmlNode[] => {
    type Frame = { tag: string; attrs: Attrs; raw: string; line: number; flow: boolean; kids: HtmlNode[] };
    const out: HtmlNode[] = [];
    const stack: Frame[] = [];
    const kids = () => stack.at(-1)?.kids ?? out;
    const flow = () => stack.at(-1)?.flow ?? parentFlow;
    const at = (line: number): Position => ({ start: { line }, end: { line } });
    for (const n of children) {
      if (n.type !== "html") {
        kids().push(n);
        continue;
      }
      for (const t of tokens(n.value ?? "", n.position?.start.line ?? 1)) {
        if (t.kind === "text") {
          kids().push(text(decode(t.value)));
          continue;
        }
        const block = BLOCK.has(t.tag) || t.tag === "hr";
        if (t.kind === "close" && stack.at(-1)?.tag === t.tag) {
          const f = stack.pop()!;
          kids().push(...element(f.tag, f.attrs, f.kids, at(f.line), inLink));
        } else if (t.kind === "close" || ++budget > MAX_TAGS || (block && !flow())) kids().push(text(t.raw));
        else if (t.tag === "source") {
          if (!stack.some((f) => f.tag === "picture")) kids().push(text(t.raw)); // inside <picture>: only another version of the <img> that follows
        } else if (VOID.has(t.tag)) kids().push(voidNode(t.tag, t.attrs, at(t.line)));
        else if (stack.length >= MAX_DEPTH) kids().push(text(t.raw));
        else stack.push({ tag: t.tag, attrs: t.attrs, raw: t.raw, line: t.line, flow: BLOCK.has(t.tag) ? t.tag === "div" || t.tag === "center" : flow(), kids: [] });
      }
    }
    while (stack.length) {
      const f = stack.pop()!; // never closed
      kids().push(text(f.raw), ...f.kids);
    }
    return parentFlow ? paragraphs(out) : out;
  };
  const walk = (node: HtmlNode, inLink: boolean) => {
    if (!node.children) return;
    const link = inLink || LINKS.has(node.type);
    for (const c of node.children) walk(c, link);
    if (node.children.some((c) => c.type === "html")) node.children = convert(node.children, FLOW_PARENT.has(node.type), link);
  };
  return (tree: HtmlNode) => {
    budget = 0;
    walk(tree, false);
  };
}
