// Jira description -> readable plain text.
//
// Jira Cloud's REST v3 returns a description as Atlassian Document Format (a JSON tree); older/server-style
// payloads and some integrations return a plain string. Both end up as the same thing here: a text string that
// keeps the meaningful structure (paragraphs, headings, lists, code blocks, quotes, tables) and never throws.
//
// Contract of `descriptionToText`:
//   * null / undefined / empty / whitespace-only  -> ""   (Jira genuinely has no description)
//   * a string                                    -> that string, normalised
//   * an ADF document                             -> flattened text
//   * anything malformed                          -> best effort: every `text` leaf we can still find is kept
// It never returns null, so callers can tell "no description" ("") from "not fetched" (the field was absent).

/** Search field that carries the description. Requested only by callers that persist it (sync, description backfill). */
export const DESCRIPTION_FIELD = "description";

/** A description is capped so one pathological issue cannot bloat a row; the cut is announced, never silent. */
export const MAX_DESCRIPTION_CHARS = 200_000;
const TRUNCATION_MARK = "\n\n[… description truncated]";
const MAX_DEPTH = 60;

type Node = { type?: unknown; text?: unknown; attrs?: Record<string, unknown>; content?: unknown; marks?: unknown };

const isNode = (v: unknown): v is Node => typeof v === "object" && v !== null && !Array.isArray(v);
const children = (n: Node): Node[] => (Array.isArray(n.content) ? n.content.filter(isNode) : []);
const attr = (n: Node, key: string): unknown => (n.attrs && typeof n.attrs === "object" ? n.attrs[key] : undefined);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

function linkHref(n: Node): string {
  if (!Array.isArray(n.marks)) return "";
  for (const m of n.marks) {
    if (isNode(m) && m.type === "link") return str(attr(m, "href"));
  }
  return "";
}

/** Inline content of one block, as a single string (hard breaks become newlines). */
function inline(nodes: Node[], depth: number): string {
  let out = "";
  for (const n of nodes) out += inlineNode(n, depth + 1);
  return out;
}

function inlineNode(n: Node, depth: number): string {
  if (depth > MAX_DEPTH) return "";
  switch (n.type) {
    case "text": {
      const text = str(n.text);
      const href = linkHref(n);
      return href && href !== text ? `${text} (${href})` : text;
    }
    case "hardBreak":
      return "\n";
    case "mention":
      return str(attr(n, "text")) || `@${str(attr(n, "id"))}`;
    case "emoji":
      return str(attr(n, "text")) || str(attr(n, "shortName"));
    case "status":
      return `[${str(attr(n, "text"))}]`;
    case "date": {
      const ts = Number(attr(n, "timestamp"));
      return Number.isFinite(ts) && ts > 0 ? new Date(ts).toISOString().slice(0, 10) : "";
    }
    case "inlineCard":
      return str(attr(n, "url")) || str(attr(n, "text"));
    case "media":
    case "mediaInline":
      return mediaPlaceholder(n);
    default:
      // Unknown inline node: keep whatever text it carries rather than dropping it.
      return typeof n.text === "string" ? n.text : inline(children(n), depth);
  }
}

function mediaPlaceholder(n: Node): string {
  const alt = str(attr(n, "alt"));
  const kind = attr(n, "type") === "file" ? "attachment" : "image";
  return alt ? `[${kind}: ${alt}]` : `[${kind}]`;
}

const indent = (text: string, pad: string): string =>
  text
    .split("\n")
    .map((line) => (line ? pad + line : line))
    .join("\n");

function listItem(n: Node, marker: string, depth: number): string {
  // The first block sits after the marker; any further block (nested list, extra paragraph) hangs under it.
  const parts = children(n).map((c) => block(c, depth + 1)).filter((p) => p !== "");
  if (parts.length === 0) return marker;
  const [first, ...rest] = parts;
  const pad = " ".repeat(marker.length);
  const head = `${marker}${first.split("\n")[0]}`;
  const firstTail = first.split("\n").slice(1).join("\n");
  const tail = [firstTail, ...rest].filter(Boolean).join("\n");
  return tail ? `${head}\n${indent(tail, pad)}` : head;
}

function list(n: Node, ordered: boolean, depth: number): string {
  const start = Number(attr(n, "order"));
  let i = Number.isFinite(start) && start > 0 ? start : 1;
  return children(n)
    .map((item) => listItem(item, ordered ? `${i++}. ` : "- ", depth))
    .join("\n");
}

function taskList(n: Node, depth: number): string {
  return children(n)
    .map((item) => {
      if (item.type === "taskList") return indent(taskList(item, depth + 1), "  ");
      const done = attr(item, "state") === "DONE";
      const body = Array.isArray(item.content) ? inline(children(item), depth + 1) : "";
      return `[${done ? "x" : " "}] ${body}`;
    })
    .join("\n");
}

function cellText(cell: Node, depth: number): string {
  // A cell holds blocks; a table row is one line, so blocks are joined with a space and `|` is escaped.
  return children(cell)
    .map((c) => block(c, depth + 1).replace(/\s*\n+\s*/g, " "))
    .filter(Boolean)
    .join(" ")
    .replace(/\|/g, "\\|");
}

function table(n: Node, depth: number): string {
  const rows = children(n).filter((r) => r.type === "tableRow");
  if (rows.length === 0) return "";
  const lines: string[] = [];
  rows.forEach((row, index) => {
    const cells = children(row);
    lines.push(`| ${cells.map((c) => cellText(c, depth)).join(" | ")} |`);
    // Markdown-style rule under a header row, so the table keeps its shape as plain text.
    if (index === 0 && cells.some((c) => c.type === "tableHeader")) {
      lines.push(`| ${cells.map(() => "---").join(" | ")} |`);
    }
  });
  return lines.join("\n");
}

function blocks(nodes: Node[], depth: number): string {
  return nodes.map((n) => block(n, depth + 1)).filter((p) => p !== "").join("\n\n");
}

function block(n: Node, depth: number): string {
  if (depth > MAX_DEPTH) return "";
  switch (n.type) {
    case "doc":
      return blocks(children(n), depth);
    case "paragraph":
      return inline(children(n), depth).trim();
    case "heading": {
      const level = Math.min(6, Math.max(1, Number(attr(n, "level")) || 1));
      const text = inline(children(n), depth).trim();
      return text ? `${"#".repeat(level)} ${text}` : "";
    }
    case "bulletList":
      return list(n, false, depth);
    case "orderedList":
      return list(n, true, depth);
    case "taskList":
      return taskList(n, depth);
    case "listItem":
      return listItem(n, "- ", depth);
    case "codeBlock": {
      const lang = str(attr(n, "language"));
      const code = children(n).map((c) => str(c.text)).join("");
      return `\`\`\`${lang}\n${code}\n\`\`\``;
    }
    case "blockquote":
      return blocks(children(n), depth)
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
    case "panel": {
      const kind = str(attr(n, "panelType"));
      const body = blocks(children(n), depth);
      return kind ? `[${kind}] ${body}` : body;
    }
    case "expand":
    case "nestedExpand": {
      const title = str(attr(n, "title"));
      const body = blocks(children(n), depth);
      return [title, body].filter(Boolean).join("\n");
    }
    case "rule":
      return "---";
    case "table":
      return table(n, depth);
    case "mediaSingle":
    case "mediaGroup":
      return children(n).map(mediaPlaceholder).join(" ");
    case "blockCard":
    case "embedCard":
      return str(attr(n, "url"));
    default: {
      // Unknown node: keep its text/children instead of silently dropping content we do not model.
      if (typeof n.text === "string") return n.text;
      const inner = children(n);
      if (inner.length === 0) return "";
      const hasBlocks = inner.some((c) => ["paragraph", "heading", "bulletList", "orderedList", "codeBlock", "table"].includes(String(c.type)));
      return hasBlocks ? blocks(inner, depth) : inline(inner, depth).trim();
    }
  }
}

function normalise(text: string): string {
  const cleaned = text
    .replace(/\u0000/g, "") // PostgreSQL text rejects NUL
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (cleaned.length <= MAX_DESCRIPTION_CHARS) return cleaned;
  return cleaned.slice(0, MAX_DESCRIPTION_CHARS - TRUNCATION_MARK.length) + TRUNCATION_MARK;
}

/** Flatten a Jira description (ADF object, plain string, or garbage) to text. Never throws, never returns null. */
export function descriptionToText(input: unknown): string {
  try {
    if (input == null) return "";
    if (typeof input === "string") return normalise(input);
    if (isNode(input)) {
      // A bare node without a doc wrapper is tolerated; `block` handles both.
      const text = normalise(block(input, 0));
      // Structure we could not walk (e.g. `content` not an array) may still carry text: keep it.
      return text !== "" ? text : normalise(collectText(input, 0).join("\n"));
    }
    if (Array.isArray(input)) return normalise(blocks(input.filter(isNode), 0));
    return "";
  } catch {
    // Last resort: dump any string leaves so useful content is not lost to a converter bug.
    try {
      return normalise(collectText(input, 0).join("\n"));
    } catch {
      return "";
    }
  }
}

function collectText(v: unknown, depth: number): string[] {
  if (depth > MAX_DEPTH) return [];
  if (typeof v === "string") return [v];
  if (Array.isArray(v)) return v.flatMap((x) => collectText(x, depth + 1));
  if (isNode(v)) {
    return [...(typeof v.text === "string" ? [v.text] : []), ...collectText(v.content, depth + 1)];
  }
  return [];
}

/** Length of the preview shown in the tracker list. */
export const DESCRIPTION_PREVIEW_CHARS = 240;
