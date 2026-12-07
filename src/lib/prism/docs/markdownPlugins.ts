import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";

// Two small remark plugins that give GitHub's own Markdown extras without ever interpreting raw HTML:
//   remarkCallouts  "> [!NOTE]" (also TIP, IMPORTANT, WARNING, CAUTION) becomes a labelled callout
//   remarkDetails   "<details><summary>Title</summary> ... </details>" becomes a collapsible section. Only that exact shape is recognised, and the
//                   summary is kept as plain text; any other raw HTML is still shown as text.

type Node = { type: string; value?: string; children?: Node[]; data?: Record<string, unknown> };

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

function details(children: Node[], depth: number): Node[] {
  const out: Node[] = [];
  const stack: { open: boolean; summary?: string; kids: Node[]; opener: Node }[] = [];
  const push = (n: Node) => (stack.length ? stack[stack.length - 1].kids : out).push(n);
  for (const n of children) {
    const html = n.type === "html" ? (n.value ?? "").trim() : null;
    let m: RegExpExecArray | null;
    if (html !== null && depth < MAX_DEPTH && (m = FULL.exec(html))) {
      const body = unified().use(remarkParse).use(remarkGfm).parse(m[3]) as Node;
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
