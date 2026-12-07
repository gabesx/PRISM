import type { Thread } from "./conversation";

// Unified-diff handling for the Files changed tab. PURE: it turns the `patch` text GitHub returns for one file into numbered lines, pairs them for the
// side-by-side view, and decides where each review thread belongs. Nothing here reads a file, fetches anything or builds a URL.
//
// Placement rule (the only one): a thread is shown under a diff line only when GitHub still gives it a `line` (it is not outdated) and a side, and a
// line with that number really exists on that side of the diff we hold. In every other case (outdated, no line, line outside the shown hunks, file
// without a text diff) the thread is NOT attached to some guessed line: it is listed for its file as "not placed", with the reason.

export type DiffLineKind = "ctx" | "add" | "del" | "hunk" | "note";
export type DiffLine = { kind: DiffLineKind; oldNo: number | null; newNo: number | null; text: string };
export type ParsedPatch = { lines: DiffLine[]; truncated: boolean; malformed: boolean };

export const MAX_DIFF_LINES = 5000; // per file, beyond this the rest is not shown
export const MAX_LINE_CHARS = 2000; // per line, beyond this the line is cut
const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export function parsePatch(patch: string | null | undefined): ParsedPatch {
  const out: DiffLine[] = [];
  if (!patch) return { lines: out, truncated: false, malformed: false };
  const rows = patch.split("\n");
  if (rows.length && rows[rows.length - 1] === "") rows.pop();
  let oldNo = 0;
  let newNo = 0;
  let oldLeft = 0;
  let newLeft = 0;
  let inHunk = false;
  let truncated = false;
  let malformed = false;
  const cut = (s: string) => (s.length > MAX_LINE_CHARS ? s.slice(0, MAX_LINE_CHARS) : s);
  for (const raw of rows.map((r) => (r.endsWith("\r") ? r.slice(0, -1) : r))) {
    if (out.length >= MAX_DIFF_LINES) {
      truncated = true;
      break;
    }
    const h = HUNK.exec(raw);
    if (h && (!inHunk || (oldLeft <= 0 && newLeft <= 0))) {
      oldNo = Number(h[1]);
      newNo = Number(h[3]);
      oldLeft = h[2] === undefined ? 1 : Number(h[2]);
      newLeft = h[4] === undefined ? 1 : Number(h[4]);
      inHunk = true;
      out.push({ kind: "hunk", oldNo: null, newNo: null, text: cut(raw) });
      continue;
    }
    if (!inHunk) {
      malformed = true;
      continue;
    }
    if (raw.startsWith("\\")) {
      out.push({ kind: "note", oldNo: null, newNo: null, text: cut(raw.replace(/^\\\s*/, "")) });
      continue;
    }
    const c = raw[0];
    if (c === "+") {
      out.push({ kind: "add", oldNo: null, newNo, text: cut(raw.slice(1)) });
      newNo++;
      newLeft--;
    } else if (c === "-") {
      out.push({ kind: "del", oldNo, newNo: null, text: cut(raw.slice(1)) });
      oldNo++;
      oldLeft--;
    } else if (c === " " || raw === "") {
      out.push({ kind: "ctx", oldNo, newNo, text: cut(raw.slice(1)) });
      oldNo++;
      newNo++;
      oldLeft--;
      newLeft--;
    } else {
      malformed = true; // a line that is none of the above inside a hunk: keep what we have, flag it
      out.push({ kind: "ctx", oldNo, newNo, text: cut(raw) });
      oldNo++;
      newNo++;
      oldLeft--;
      newLeft--;
    }
  }
  return { lines: out, truncated, malformed };
}

export type SplitRow = { left: DiffLine | null; right: DiffLine | null; hunk?: DiffLine; note?: DiffLine; leftIndex: number | null; rightIndex: number | null };

/**
 * Side-by-side rows. A run of removed lines followed by a run of added lines is paired line by line (the longer run leaves the other side blank);
 * context lines appear on both sides. `leftIndex` / `rightIndex` are the positions of the row's two lines in the unified list (null for a blank side), used
 * to attach threads: a thread on a removed line belongs under the row's left side, one on an added line under its right side.
 */
export function toSplitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.kind === "hunk") rows.push({ left: null, right: null, hunk: l, leftIndex: i, rightIndex: i++ });
    else if (l.kind === "note") rows.push({ left: null, right: null, note: l, leftIndex: i, rightIndex: i++ });
    else if (l.kind === "ctx") rows.push({ left: l, right: l, leftIndex: i, rightIndex: i++ });
    else {
      const dels: number[] = [];
      const adds: number[] = [];
      while (i < lines.length && lines[i].kind === "del") dels.push(i++);
      while (i < lines.length && lines[i].kind === "add") adds.push(i++);
      const n = Math.max(dels.length, adds.length);
      for (let k = 0; k < n; k++) rows.push({ left: k < dels.length ? lines[dels[k]] : null, right: k < adds.length ? lines[adds[k]] : null, leftIndex: k < dels.length ? dels[k] : null, rightIndex: k < adds.length ? adds[k] : null });
    }
  }
  return rows;
}

export type NotPlacedReason = "outdated" | "no_line" | "not_in_diff" | "no_diff";
export type Placement = { byLine: Map<number, Thread[]>; notPlaced: { thread: Thread; reason: NotPlacedReason }[] };

/** Attach each thread to the diff line it belongs to (see the rule at the top), or list it as not placed with the reason. */
export function placeThreads(lines: DiffLine[], threads: Thread[]): Placement {
  const right = new Map<number, number>();
  const left = new Map<number, number>();
  lines.forEach((l, i) => {
    if (l.newNo !== null && l.kind !== "del") right.set(l.newNo, i);
    if (l.oldNo !== null && l.kind !== "add") left.set(l.oldNo, i);
  });
  const byLine = new Map<number, Thread[]>();
  const notPlaced: Placement["notPlaced"] = [];
  for (const t of threads) {
    const loc = t.location;
    if (lines.length === 0) notPlaced.push({ thread: t, reason: "no_diff" });
    else if (loc.outdated) notPlaced.push({ thread: t, reason: "outdated" });
    else if (loc.line === null || loc.side === null) notPlaced.push({ thread: t, reason: "no_line" });
    else {
      const idx = (loc.side === "LEFT" ? left : right).get(loc.line);
      if (idx === undefined) notPlaced.push({ thread: t, reason: "not_in_diff" });
      else byLine.set(idx, [...(byLine.get(idx) ?? []), t]);
    }
  }
  return { byLine, notPlaced };
}

// ---- file helpers ----------------------------------------------------------------------------------------------------------------------------

export type FileStatus = "added" | "removed" | "modified" | "renamed" | "copied" | "changed";
export const normaliseStatus = (s: unknown): FileStatus => (s === "added" || s === "removed" || s === "modified" || s === "renamed" || s === "copied" ? s : "changed");

/** A stable, URL-safe anchor for a file path (cyrb53 hash: 53 bits, so a collision inside one pull request is not a practical concern). Used only as an `id`. */
export function fileAnchor(path: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < path.length; i++) {
    const ch = path.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `diff-${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)}`;
}

const LANG: Record<string, string> = {
  ts: "typescript", tsx: "typescript", js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", json: "json", css: "css", scss: "scss", html: "xml", xml: "xml", svg: "xml",
  md: "markdown", py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin", php: "php", sh: "bash", bash: "bash", zsh: "bash", yml: "yaml", yaml: "yaml", sql: "sql",
  c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp", cs: "csharp", swift: "swift", prisma: "plaintext", toml: "ini", ini: "ini", dockerfile: "dockerfile",
};
/** The highlight.js language for a path, by extension only (never by content), or null. */
export function languageForPath(path: string): string | null {
  const base = path.split("/").pop() ?? "";
  if (base.toLowerCase() === "dockerfile") return "dockerfile";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  return LANG[base.slice(dot + 1).toLowerCase()] ?? null;
}

export type TreeNode = { name: string; path: string; children: TreeNode[]; file: { anchor: string } | null };
/** The directory tree of a list of files (directories first, then files, each alphabetical). Single-child directory chains are folded (`a/b/c`). */
export function buildTree(files: { path: string; anchor: string }[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", children: [], file: null };
  for (const f of files) {
    const parts = f.path.split("/").filter(Boolean);
    let cur = root;
    parts.forEach((name, i) => {
      const path = parts.slice(0, i + 1).join("/");
      let next = cur.children.find((c) => c.name === name && (i === parts.length - 1) === (c.file !== null));
      if (!next) {
        next = { name, path, children: [], file: i === parts.length - 1 ? { anchor: f.anchor } : null };
        cur.children.push(next);
      }
      cur = next;
    });
  }
  const fold = (n: TreeNode): TreeNode => {
    n.children = n.children.map(fold);
    n.children.sort((a, b) => Number(a.file !== null) - Number(b.file !== null) || a.name.localeCompare(b.name));
    if (n.file === null && n.name && n.children.length === 1 && n.children[0].file === null) {
      const only = n.children[0];
      return { ...only, name: `${n.name}/${only.name}` };
    }
    return n;
  };
  return fold(root).children;
}
