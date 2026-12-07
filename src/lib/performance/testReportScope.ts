import { getAtlassianSiteCreds } from "./confluence";
import { jiraFetch, type JiraCreds } from "./jira";

export type ScopeDraft = { title: string; inScope: string[]; outOfScope: string[] };

type Block = { kind: "heading" | "bullet" | "text"; text: string };
type SourceLink = { kind: "jira"; key: string } | { kind: "confluence"; pageId: string };
type Child = { summary: string; labels: string[] };

const ITEM_CAP = 100;
const ITEM_MAX_LENGTH = 300;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{1,19}-\d{1,9}$/;
const OUT_HEADING = /^\s*(?:\d+[.)]?\s*)?(?:out[\s-]*of[\s-]*scope|non[\s-]*goals?)\s*:?\s*$/i;
const OUT_PREFIX = /^\s*(?:out[\s-]*of[\s-]*scope|non[\s-]*goals?)\s*[:\-–—]\s*(\S.*)$/i;
const OUT_LABEL = /^(?:out[\s_-]*of[\s_-]*scope|non[\s_-]*goals?)$/i;

export function parseScopeLink(raw: string, siteUrl: string): SourceLink | null {
  let link: URL;
  let site: URL;
  try {
    link = new URL(raw.trim());
    site = new URL(siteUrl);
  } catch {
    return null;
  }
  if (link.protocol !== "https:" || link.hostname !== site.hostname || link.port || link.username || link.password) {
    return null;
  }
  const jira = /^\/browse\/([A-Za-z][A-Za-z0-9_]*-\d+)\/?$/.exec(link.pathname);
  if (jira && ISSUE_KEY.test(jira[1].toUpperCase())) return { kind: "jira", key: jira[1].toUpperCase() };
  const page = /^\/wiki\/spaces\/[^/]+\/pages\/(\d{1,15})(?:\/|$)/.exec(link.pathname);
  if (page) return { kind: "confluence", pageId: page[1] };
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (s: string) =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, dec, hex, name) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return ENTITIES[name.toLowerCase()] ?? m;
  });

export function adfToBlocks(doc: unknown): Block[] {
  const blocks: Block[] = [];
  const textOf = (node: unknown): string => {
    const n = node as { type?: string; text?: string; content?: unknown[] };
    if (n?.type === "text") return n.text ?? "";
    if (n?.type === "hardBreak") return " ";
    return (n?.content ?? []).map(textOf).join("");
  };
  const walk = (node: unknown, inList: boolean) => {
    const n = node as { type?: string; content?: unknown[] };
    if (!n || typeof n !== "object") return;
    if (n.type === "heading") blocks.push({ kind: "heading", text: textOf(n).trim() });
    else if (n.type === "paragraph") blocks.push({ kind: inList ? "bullet" : "text", text: textOf(n).trim() });
    else if (n.type === "bulletList" || n.type === "orderedList" || n.type === "listItem") {
      for (const child of n.content ?? []) walk(child, true);
    } else for (const child of n.content ?? []) walk(child, inList);
  };
  walk(doc, false);
  return blocks.filter((b) => b.text);
}

export function htmlToBlocks(html: string): Block[] {
  const blocks: Block[] = [];
  let kind: Block["kind"] = "text";
  let buf = "";
  const flush = () => {
    const text = decodeEntities(buf).replace(/\s+/g, " ").trim();
    if (text) blocks.push({ kind, text });
    buf = "";
  };
  for (const part of html.split(/(<[^>]+>)/)) {
    const tag = /^<(\/?)([a-z0-9]+)\b/i.exec(part);
    if (!tag) {
      buf += part;
      continue;
    }
    const name = tag[2].toLowerCase();
    const closing = tag[1] === "/";
    if (/^h[1-6]$/.test(name)) {
      flush();
      kind = closing ? "text" : "heading";
    } else if (name === "li") {
      flush();
      kind = closing ? "text" : "bullet";
    } else if (["p", "br", "div", "tr", "ul", "ol"].includes(name)) {
      if (kind !== "bullet" && kind !== "heading") flush();
    }
  }
  flush();
  return blocks;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, ITEM_MAX_LENGTH);

function pushUnique(list: string[], seen: Set<string>, raw: string) {
  const text = clean(raw);
  const key = text.toLowerCase();
  if (!text || seen.has(key) || list.length >= ITEM_CAP) return;
  seen.add(key);
  list.push(text);
}

export function buildScopeDraft(title: string, blocks: Block[], children: Child[]): ScopeDraft {
  const inScope: string[] = [];
  const outOfScope: string[] = [];
  const seenIn = new Set<string>();
  const seenOut = new Set<string>();

  pushUnique(inScope, seenIn, title);
  for (const child of children) {
    const out = child.labels.some((label) => OUT_LABEL.test(label.trim()));
    pushUnique(out ? outOfScope : inScope, out ? seenOut : seenIn, child.summary);
  }

  let inOutSection = false;
  for (const block of blocks) {
    if (block.kind === "heading") {
      inOutSection = OUT_HEADING.test(block.text);
      continue;
    }
    const prefixed = OUT_PREFIX.exec(block.text);
    if (prefixed) pushUnique(outOfScope, seenOut, prefixed[1]);
    else if (inOutSection) pushUnique(outOfScope, seenOut, block.text);
  }
  return { title: clean(title), inScope, outOfScope };
}

async function fetchJiraDraft(creds: JiraCreds, key: string): Promise<ScopeDraft> {
  const res = await jiraFetch(creds, `/rest/api/3/issue/${key}?fields=summary,description,issuetype`);
  if (res.status === 404) throw new Error("Jira issue not found, or the Jira account cannot see it.");
  if (!res.ok) throw new Error(`Jira responded ${res.status}`);
  const issue = (await res.json()) as {
    fields?: { summary?: string; description?: unknown; issuetype?: { name?: string } };
  };
  const children: Child[] = [];
  if (issue.fields?.issuetype?.name === "Epic") {
    const search = await jiraFetch(creds, "/rest/api/3/search/jql", {
      method: "POST",
      body: JSON.stringify({ jql: `parent = ${key} ORDER BY key ASC`, fields: ["summary", "labels"], maxResults: ITEM_CAP }),
    });
    if (!search.ok) throw new Error(`Jira search responded ${search.status}`);
    const data = (await search.json()) as { issues?: Array<{ fields?: { summary?: string; labels?: string[] } }> };
    for (const child of data.issues ?? []) {
      if (child.fields?.summary) children.push({ summary: child.fields.summary, labels: child.fields.labels ?? [] });
    }
  }
  return buildScopeDraft(issue.fields?.summary ?? key, adfToBlocks(issue.fields?.description), children);
}

async function fetchConfluenceDraft(creds: JiraCreds, pageId: string): Promise<ScopeDraft> {
  const res = await jiraFetch(creds, `/wiki/api/v2/pages/${pageId}?body-format=storage`);
  if (res.status === 404) throw new Error("Confluence page not found, or the account cannot see it.");
  if (!res.ok) throw new Error(`Confluence responded ${res.status}`);
  const page = (await res.json()) as { title?: string; body?: { storage?: { value?: string } } };
  return buildScopeDraft(page.title ?? pageId, htmlToBlocks(page.body?.storage?.value ?? ""), []);
}

export type ScopeDraftResult =
  | { ok: true; draft: ScopeDraft; projectKey: string }
  | { ok: false; status: number; message: string };

export async function fetchScopeDraft(rawLink: string): Promise<ScopeDraftResult> {
  const creds = await getAtlassianSiteCreds();
  if (!creds) return { ok: false, status: 422, message: "Jira credentials are not configured." };
  const link = parseScopeLink(rawLink, creds.url);
  if (!link) {
    return {
      ok: false,
      status: 422,
      message: "Paste a Jira link (…/browse/ABC-123) or a Confluence page link (…/wiki/spaces/…/pages/…) from the configured site.",
    };
  }
  try {
    const draft = link.kind === "jira" ? await fetchJiraDraft(creds, link.key) : await fetchConfluenceDraft(creds, link.pageId);
    return { ok: true, draft, projectKey: link.kind === "jira" ? link.key.split("-")[0] : "" };
  } catch (error) {
    return { ok: false, status: 502, message: (error as Error).message };
  }
}
