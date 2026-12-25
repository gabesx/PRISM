import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { GITHUB_WEB_URL } from "../constants";

// Small remark plugins that give GitHub's own Markdown extras without ever passing raw HTML on:
//   remarkCallouts  "> [!NOTE]" (also TIP, IMPORTANT, WARNING, CAUTION) becomes a labelled callout
//   remarkDetails   "<details><summary>Title</summary> ... </details>" becomes a collapsible section. Only that exact shape is recognised, and the
//                   summary is kept as plain text
// Other raw HTML is the business of htmlSubset.ts.

type Point = { line: number };
type Node = { type: string; value?: string; children?: Node[]; data?: Record<string, unknown>; position?: { start: Point; end: Point } };

/** The syntax every reader of a document must agree on (parse.ts and the page): GitHub-flavoured Markdown, and math in double dollars only. */
export const MATH_OPTIONS = { singleDollarTextMath: false } as const;

const CALLOUT = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*\n?/i;

function callouts(node: Node) {
  for (const child of node.children ?? []) {
    if (child.type === "blockquote") {
      const para = child.children?.[0];
      const text = para?.type === "paragraph" ? para.children?.[0] : undefined;
      const m = text?.type === "text" && text.value ? CALLOUT.exec(text.value) : null;
      if (text && m) {
        text.value = (text.value ?? "").slice(m[0].length);
        child.data = { ...child.data, hProperties: { dataCallout: m[1].toLowerCase() } };
        if (!text.value && (para!.children?.length ?? 0) === 1) child.children!.shift(); // the marker was the whole first paragraph
        else if (!text.value) para!.children!.shift();
      }
    }
    callouts(child);
  }
}
export function remarkCallouts() {
  return (tree: Node) => callouts(tree);
}

const decode = (s: string) => s.replace(/<[^>]*>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&").trim().slice(0, 300);
const FULL = /^<details(\s+open)?\s*>\s*(?:<summary>([\s\S]*?)<\/summary>)?([\s\S]*?)<\/details>\s*$/i;
const OPEN = /^<details(\s+open)?\s*>\s*(?:<summary>([\s\S]*?)<\/summary>)?\s*$/i;
const CLOSE = /^<\/details>\s*$/i;
const MAX_DEPTH = 6;

function section(open: boolean, summary: string | undefined, body: Node[]): Node {
  const head: Node = { type: "summary", data: { hName: "summary" }, children: [{ type: "text", value: summary !== undefined ? decode(summary) || "Details" : "Details" }] };
  return { type: "details", data: { hName: "details", ...(open ? { hProperties: { open: true } } : {}) }, children: [head, ...body] };
}

function shiftLines(node: Node, by: number) {
  if (node.position) node.position = { start: { ...node.position.start, line: node.position.start.line + by }, end: { ...node.position.end, line: node.position.end.line + by } };
  for (const c of node.children ?? []) shiftLines(c, by);
}

function details(children: Node[], depth: number): Node[] {
  const out: Node[] = [];
  const stack: { open: boolean; summary?: string; kids: Node[]; opener: Node }[] = [];
  const push = (n: Node) => (stack.length ? stack[stack.length - 1].kids : out).push(n);
  for (const n of children) {
    const html = n.type === "html" ? (n.value ?? "").trim() : null;
    let m: RegExpExecArray | null;
    if (html !== null && depth < MAX_DEPTH && (m = FULL.exec(html))) {
      const body = unified().use(remarkParse).use(remarkGfm).use(remarkMath, MATH_OPTIONS).parse(m[3]) as Node;
      const before = html.slice(0, html.lastIndexOf(m[3] + "</")); // the body was parsed on its own: put its line numbers back where they are in the file
      shiftLines(body, (n.position?.start.line ?? 1) - 1 + (before.match(/\n/g)?.length ?? 0));
      push(section(Boolean(m[1]), m[2], details(body.children ?? [], depth + 1)));
    } else if (html !== null && stack.length < MAX_DEPTH && (m = OPEN.exec(html))) {
      stack.push({ open: Boolean(m[1]), summary: m[2], kids: [], opener: n });
    } else if (html !== null && CLOSE.test(html) && stack.length) {
      const f = stack.pop()!;
      push(section(f.open, f.summary, f.kids));
    } else push(n);
  }
  while (stack.length) { // never closed: put it back as it was, shown as text
    const f = stack.pop()!;
    push(f.opener);
    for (const k of f.kids) push(k);
  }
  return out;
}
function walk(node: Node) {
  if (node.children) {
    node.children = details(node.children, 0);
    for (const c of node.children) if (c.type !== "details") walk(c);
  }
}
export function remarkDetails() {
  return (tree: Node) => walk(tree);
}

// ---- #123, @user and commit SHAs -----------------------------------------------------------------------------------------------------------

export type AutolinkOptions = {
  /** "owner/name" of the repository the document is in. */
  repo: string;
  /** Pull request number -> PRISM's own id, for the pull requests PRISM has synchronised. Anything else links to GitHub. */
  prs: Readonly<Record<number, number>>;
};

const LOGIN = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?";
// #123 | @login (not an e-mail address, not @org/team) | a 7-40 character hex string that has both digits and letters (so words and plain numbers are left alone)
const AUTOLINK = new RegExp(`(?<![\\w&/#@.])#(\\d{1,7})(?!\\w)|(?<![\\w@/.])@(${LOGIN})(?![\\w@/-])|(?<![\\w/])([0-9a-f]{7,40})(?![\\w])`, "gi");
const SKIP = new Set(["link", "linkReference", "image", "imageReference", "inlineCode", "code", "html", "definition", "footnoteReference", "footnoteDefinition", "math", "inlineMath", "heading"]);
const MAX_LINKS = 200;

/** The plain-text search for the PR numbers a document mentions, so the caller can look them up before rendering. */
export function mentionedPullRequests(markdown: string, limit = 50): number[] {
  const out = new Set<number>();
  for (const m of markdown.matchAll(/(?<![\w&/#@.])#(\d{1,7})(?!\w)/g)) {
    out.add(Number(m[1]));
    if (out.size >= limit) break;
  }
  return [...out];
}

export function remarkAutolinks(opts: AutolinkOptions) {
  let made = 0;
  const link = (url: string, text: string): Node => ({ type: "link", children: [{ type: "text", value: text }], ...({ url } as object) });
  const split = (value: string): Node[] | null => {
    const parts: Node[] = [];
    let last = 0;
    AUTOLINK.lastIndex = 0;
    for (let m = AUTOLINK.exec(value); m && made < MAX_LINKS; m = AUTOLINK.exec(value)) {
      let node: Node | null = null;
      if (m[1]) {
        const n = Number(m[1]);
        const id = opts.prs[n];
        node = link(id ? `/prism/pull-requests/${id}` : `${GITHUB_WEB_URL}/${opts.repo}/issues/${n}`, m[0]);
      } else if (m[2]) node = link(`${GITHUB_WEB_URL}/${m[2]}`, m[0]);
      else if (m[3] && /\d/.test(m[3]) && /[a-f]/i.test(m[3])) node = link(`${GITHUB_WEB_URL}/${opts.repo}/commit/${m[3].toLowerCase()}`, m[3].length > 12 ? m[3].slice(0, 7) : m[3]);
      if (!node) continue;
      if (m.index > last) parts.push({ type: "text", value: value.slice(last, m.index) });
      parts.push(node);
      made++;
      last = m.index + m[0].length;
    }
    if (!parts.length) return null;
    if (last < value.length) parts.push({ type: "text", value: value.slice(last) });
    return parts;
  };
  const walk = (node: Node) => {
    if (!node.children) return;
    const next: Node[] = [];
    for (const c of node.children) {
      if (c.type === "text" && c.value) next.push(...(split(c.value) ?? [c]));
      else {
        if (!SKIP.has(c.type)) walk(c);
        next.push(c);
      }
    }
    node.children = next;
  };
  return (tree: Node) => { made = 0; walk(tree); };
}
