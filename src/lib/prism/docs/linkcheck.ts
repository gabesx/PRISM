import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { toString } from "mdast-util-to-string";
import { visit } from "unist-util-visit";
import { resolveTarget, type TreeEntry } from "./paths";
import { createSlugger } from "./slug";

// A broken-links check over a repository's Markdown. For each document it looks at the relative links and images (and `[x](#heading)` links to the same
// document) and says which ones point at nothing. It never contacts any other site: web addresses are not followed or judged.

export type LinkIssue = { doc: string; line: number | null; kind: "link" | "image" | "anchor"; target: string; reason: "missing" | "outside" | "no_heading" };
export const MAX_DOCS = 60;

type Pos = { position?: { start?: { line?: number } } };

export function checkDocument(markdown: string, docPath: string, paths: ReadonlySet<string>): LinkIssue[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  const slug = createSlugger();
  const headings = new Set<string>();
  visit(tree, "heading", (h) => void headings.add(slug(toString(h))));
  const issues: LinkIssue[] = [];
  const seen = new Set<string>();
  const add = (i: LinkIssue) => {
    const key = `${i.kind}|${i.target}|${i.line}`;
    if (!seen.has(key) && issues.length < 200) { seen.add(key); issues.push(i); }
  };
  const look = (url: unknown, node: Pos, kind: "link" | "image") => {
    if (typeof url !== "string") return;
    const line = node.position?.start?.line ?? null;
    const t = resolveTarget(docPath, url);
    if (t.kind === "repo") {
      if (!paths.has(t.path)) add({ doc: docPath, line, kind, target: url.slice(0, 200), reason: "missing" });
    } else if (t.kind === "anchor") {
      const wanted = t.fragment.toLowerCase();
      if (wanted && !headings.has(wanted) && !headings.has(slug(wanted)) && !/^(fn|fnref|user-content)/.test(wanted)) add({ doc: docPath, line, kind: "anchor", target: url.slice(0, 200), reason: "no_heading" });
    } else if (t.kind === "invalid" && url.trim() !== "" && !/^[a-z][a-z0-9+.-]*:/i.test(url.trim()) && !url.trim().startsWith("//")) {
      add({ doc: docPath, line, kind, target: url.slice(0, 200), reason: "outside" });
    }
  };
  visit(tree, (n) => {
    const node = n as { type: string; url?: string } & Pos;
    if (node.type === "link") look(node.url, node, "link");
    else if (node.type === "image") look(node.url, node, "image");
    else if (node.type === "definition") look(node.url, node, "link");
  });
  return issues;
}

/** Every path of the tree, files and folders, so a link to a folder is not "missing". */
export const pathSet = (entries: readonly TreeEntry[]): Set<string> => new Set(entries.map((e) => e.path));
