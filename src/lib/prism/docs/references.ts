import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { visit } from "unist-util-visit";
import { imageContentType, resolveTarget } from "./paths";

// Which repository images does a document embed? The image endpoint serves a file only when it is one of these, so it can never be used to read
// an arbitrary file of the repository. The same parser (remark + GFM) and the same resolver as the page, so the two always agree.

export function embeddedImagePaths(markdown: string, docPath: string): Set<string> {
  const out = new Set<string>();
  const tree = unified().use(remarkParse).use(remarkGfm).parse(markdown);
  visit(tree, (node) => {
    const n = node as { type: string; url?: string; identifier?: string };
    if (n.type !== "image" || typeof n.url !== "string") return;
    const t = resolveTarget(docPath, n.url);
    if (t.kind === "repo" && imageContentType(t.path)) out.add(t.path);
  });
  // Reference-style images: ![alt][id] with [id]: path
  const defs = new Map<string, string>();
  visit(tree, "definition", (d: { identifier: string; url: string }) => void defs.set(d.identifier, d.url));
  visit(tree, "imageReference", (r: { identifier: string }) => {
    const url = defs.get(r.identifier);
    if (!url) return;
    const t = resolveTarget(docPath, url);
    if (t.kind === "repo" && imageContentType(t.path)) out.add(t.path);
  });
  return out;
}
