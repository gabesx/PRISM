import { toString } from "mdast-util-to-string";
import { visit } from "unist-util-visit";
import { HTML_ANCHOR } from "./htmlSubset";
import { parseDocument } from "./parse";
import { fileKind, resolveTarget, type TreeEntry } from "./paths";
import { createSlugger } from "./slug";

// A broken-links check over a repository's Markdown. For each document it looks at the relative links and images (and `[x](#heading)` links to the same
// document) and says which ones point at nothing. A link to a heading of another document is checked against that document when it was read in the same run. It never contacts any other site: web addresses are not followed or judged.

export type LinkIssue = { doc: string; line: number | null; kind: "link" | "image" | "anchor"; target: string; reason: "missing" | "outside" | "no_heading" };
export const MAX_DOCS = 60;

type Pos = { position?: { start?: { line?: number } } };

/** A link to a heading of another document: judged once that document has been read too (`crossIssues`). */
export type SectionLink = { doc: string; line: number | null; target: string; path: string; fragment: string };
export type Inspection = { issues: LinkIssue[]; headings: ReadonlySet<string>; sections: SectionLink[] };
const NOT_A_HEADING = /^(fn|fnref|user-content)/;

/** Heading links between documents that lead nowhere. A target that was not read (`headings` has no entry for it) is not judged. */
export function crossIssues(sections: readonly SectionLink[], headings: ReadonlyMap<string, ReadonlySet<string>>): LinkIssue[] {
  return sections.filter((s) => headings.get(s.path)?.has(s.fragment) === false).map((s) => ({ doc: s.doc, line: s.line, kind: "anchor" as const, target: s.target, reason: "no_heading" as const }));
}

export const checkDocument = (markdown: string, docPath: string, paths: ReadonlySet<string> | null): LinkIssue[] => inspectDocument(markdown, docPath, paths).issues;

/** `paths` is every path of the repository, or null when the list is incomplete: then a target that is not listed is not reported. */
export function inspectDocument(markdown: string, docPath: string, paths: ReadonlySet<string> | null): Inspection {
  const tree = parseDocument(markdown);
  const slug = createSlugger();
  const headings = new Set<string>();
  visit(tree, "heading", (h) => void headings.add(slug(toString(h))));
  visit(tree, (n) => {
    const id = (n.data as { hProperties?: { id?: unknown } } | undefined)?.hProperties?.id; // <a name="x">
    if (typeof id === "string" && id.startsWith(HTML_ANCHOR)) headings.add(id.slice(HTML_ANCHOR.length).toLowerCase());
  });
  const sections: SectionLink[] = [];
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
      if (paths && !paths.has(t.path)) add({ doc: docPath, line, kind, target: url.slice(0, 200), reason: "missing" });
      else if (kind === "link" && t.fragment && fileKind(t.path) === "markdown" && !NOT_A_HEADING.test(t.fragment) && sections.length < 500) sections.push({ doc: docPath, line, target: url.slice(0, 200), path: t.path, fragment: t.fragment.toLowerCase() });
    } else if (t.kind === "anchor") {
      const wanted = t.fragment.toLowerCase();
      if (wanted && !headings.has(wanted) && !NOT_A_HEADING.test(wanted)) add({ doc: docPath, line, kind: "anchor", target: url.slice(0, 200), reason: "no_heading" });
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
  return { issues, headings, sections };
}

/** Every path of the tree, files and folders, so a link to a folder is not "missing". */
export const pathSet = (entries: readonly TreeEntry[]): Set<string> => new Set(entries.map((e) => e.path));
