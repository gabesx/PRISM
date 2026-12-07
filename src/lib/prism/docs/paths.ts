import { posix } from "node:path";

// Pure rules for GitHub Docs: which repository paths are acceptable, which files are documents, how the two tabs filter a tree and how links and
// images inside a document resolve. Nothing here talks to GitHub or the database. The server applies these rules to every request; the page only
// uses the tree helpers to draw what the server already allowed.

const MAX_PATH_LENGTH = 1024;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\\]/;

/** A repository path (no leading slash, no `.`/`..` segments, no control characters or backslashes), or null. */
export function safeRepoPath(input: unknown): string | null {
  if (typeof input !== "string" || input === "" || input.length > MAX_PATH_LENGTH) return null;
  if (CONTROL.test(input) || input.startsWith("/") || input.endsWith("/")) return null;
  const parts = input.split("/");
  if (parts.some((p) => p === "" || p === "." || p === ".." || p === ".git")) return null;
  return input;
}

/** Case-insensitive on the extension; a bare ".md" file name is not a document. */
export function isMarkdownPath(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.length > 3 && name.toLowerCase().endsWith(".md");
}

/** What a file can be opened as. Anything else cannot be opened at all (the server refuses it before GitHub is asked). */
export type FileKind = "markdown" | "json" | "yaml" | "csv" | "sql" | "image" | "pdf";
const KIND_BY_EXT: Readonly<Record<string, FileKind>> = { md: "markdown", json: "json", yaml: "yaml", yml: "yaml", csv: "csv", tsv: "csv", sql: "sql", png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", avif: "image", svg: "image", pdf: "pdf" };
export function fileKind(path: string): FileKind | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  if (dot < 1) return null; // no extension, or a dotfile such as ".md"
  return KIND_BY_EXT[name.slice(dot + 1).toLowerCase()] ?? null;
}
/** Text kinds are read as text; images and PDFs are served as bytes by the file endpoint. */
export const isTextKind = (k: FileKind): boolean => k !== "image" && k !== "pdf";

/** Images a document may embed. SVG is allowed but is always served sandboxed (see the image route). */
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
};
export function imageContentType(path: string): string | null {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return path.includes(".") ? (IMAGE_TYPES[ext] ?? null) : null;
}

export type LinkTarget =
  | { kind: "anchor"; fragment: string } // "#heading" in the same document
  | { kind: "external"; href: string } // anything with a scheme: judged by safeLink elsewhere
  | { kind: "repo"; path: string; fragment: string } // a path inside the same repository
  | { kind: "invalid" };

/** Resolve a link or image target written in the document at `docPath`. Relative to the document; a leading "/" is relative to the repository root. */
export function resolveTarget(docPath: string, raw: string | null | undefined): LinkTarget {
  if (typeof raw !== "string") return { kind: "invalid" };
  const t = raw.trim();
  if (t === "" || t.length > 2000 || CONTROL.test(t)) return { kind: "invalid" };
  if (t.startsWith("#")) return { kind: "anchor", fragment: decodePart(t.slice(1)) };
  if (t.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(t)) return { kind: "external", href: t };
  const hashAt = t.indexOf("#");
  const beforeHash = hashAt === -1 ? t : t.slice(0, hashAt);
  const fragment = hashAt === -1 ? "" : decodePart(t.slice(hashAt + 1));
  const pathPart = beforeHash.split("?")[0];
  if (pathPart === "") return { kind: "invalid" };
  const decoded = decodePart(pathPart);
  const joined = decoded.startsWith("/") ? posix.normalize(decoded.slice(1)) : posix.normalize(posix.join(posix.dirname(docPath), decoded));
  if (joined.startsWith("..") || joined === "." || joined.startsWith("/")) return { kind: "invalid" }; // escapes the repository root
  const safe = safeRepoPath(joined.replace(/\/$/, ""));
  return safe ? { kind: "repo", path: safe, fragment } : { kind: "invalid" };
}

function decodePart(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ---- the tree ------------------------------------------------------------------------------------------------------------------------------

export type TreeEntry = { path: string; type: "blob" | "tree" | "other"; size?: number; openable?: boolean; kind?: FileKind };
export type DocsTab = "docs" | "files";

/** GitHub's recursive tree -> entries. Submodules and symlinks are listed (All files) but are never openable. */
export function parseTreeEntries(raw: unknown): TreeEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: TreeEntry[] = [];
  for (const e of raw as { path?: unknown; type?: unknown; mode?: unknown; size?: unknown }[]) {
    const path = safeRepoPath(e?.path);
    if (!path) continue;
    const type = e.type === "tree" ? "tree" : e.type === "blob" ? "blob" : "other";
    const plainFile = type === "blob" && e.mode !== "120000";
    const kind = plainFile ? fileKind(path) : null;
    out.push({ path, type: plainFile || type === "tree" ? type : "other", ...(typeof e.size === "number" ? { size: e.size } : {}), openable: kind !== null, ...(kind ? { kind } : {}) });
  }
  return out;
}

/** Docs tab: only Markdown files, and only the folders that hold one somewhere below them. All files: everything (every openable kind is a link). */
export function visibleEntries(entries: readonly TreeEntry[], tab: DocsTab): TreeEntry[] {
  if (tab === "files") return [...entries];
  const docs = entries.filter((e) => e.openable && e.kind === "markdown");
  const folders = new Set<string>();
  for (const d of docs) for (let i = d.path.lastIndexOf("/"); i > 0; i = d.path.lastIndexOf("/", i - 1)) folders.add(d.path.slice(0, i));
  return entries.filter((e) => (e.openable && e.kind === "markdown") || (e.type === "tree" && folders.has(e.path)));
}

export type DirListing = { dir: string; folders: TreeEntry[]; files: TreeEntry[] };

/** The direct children of `dir` ("" = root) in the given tab: folders first, each group by name. */
export function listDirectory(entries: readonly TreeEntry[], tab: DocsTab, dir: string): DirListing {
  const prefix = dir === "" ? "" : `${dir}/`;
  const kids = visibleEntries(entries, tab).filter((e) => e.path.startsWith(prefix) && !e.path.slice(prefix.length).includes("/") && e.path.length > prefix.length);
  const by = (a: TreeEntry, b: TreeEntry) => a.path.localeCompare(b.path, undefined, { sensitivity: "base" });
  return { dir, folders: kids.filter((e) => e.type === "tree").sort(by), files: kids.filter((e) => e.type !== "tree").sort(by) };
}

/** Keep the current folder when switching tabs: if it is not visible in the new tab (a folder with no Markdown), step up to the nearest one that is. */
export function nearestVisibleDir(entries: readonly TreeEntry[], tab: DocsTab, dir: string): string {
  if (dir === "") return "";
  const visible = new Set(visibleEntries(entries, tab).filter((e) => e.type === "tree").map((e) => e.path));
  let d = dir;
  while (d !== "" && !visible.has(d)) d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "";
  return d;
}

/** True when the path is a file the server will preview, judged against the repository's own tree. */
export function isOpenableIn(entries: readonly TreeEntry[], path: string): boolean {
  return entries.some((e) => e.path === path && e.openable === true);
}

export type TreeNode = { name: string; path: string; kind: "folder" | "file"; openable: boolean; children: TreeNode[] };

/** The visible entries of a tab as a nested tree: folders first, then files, each group by name. Pure; the caller decides what is visible. */
export function buildTree(entries: readonly TreeEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const folders = new Map<string, TreeNode>();
  const by = (a: TreeNode, b: TreeNode) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) : a.kind === "folder" ? -1 : 1);
  const parentList = (path: string): TreeNode[] => (path.includes("/") ? folders.get(path.slice(0, path.lastIndexOf("/")))?.children ?? root : root);
  // Folders first, shortest path first, so a parent always exists before its children.
  for (const e of [...entries].filter((x) => x.type === "tree").sort((a, b) => a.path.length - b.path.length)) {
    const node: TreeNode = { name: e.path.slice(e.path.lastIndexOf("/") + 1), path: e.path, kind: "folder", openable: false, children: [] };
    folders.set(e.path, node);
    parentList(e.path).push(node);
  }
  for (const e of entries) if (e.type !== "tree") parentList(e.path).push({ name: e.path.slice(e.path.lastIndexOf("/") + 1), path: e.path, kind: "file", openable: e.openable === true, children: [] });
  const sortAll = (list: TreeNode[]) => { list.sort(by); for (const n of list) sortAll(n.children); };
  sortAll(root);
  return root;
}
