// Reads CREATE TABLE statements out of a ```sql block so the document can show them as table cards. A small tolerant scanner, not a SQL parser:
// it understands columns (name, type, PRIMARY KEY / UNIQUE / REFERENCES) and table-level PRIMARY KEY / UNIQUE / FOREIGN KEY. Anything it does
// not understand is skipped, and a block with no CREATE TABLE returns [] so the caller falls back to the plain highlighted code.

export type SqlKey = "PK" | "FK" | "UK";
export type SqlColumn = { name: string; type: string; keys: SqlKey[] };
export type SqlTable = { name: string; columns: SqlColumn[] };

const MAX_CHARS = 100_000;
const MAX_TABLES = 50;
const MAX_COLUMNS = 200;
const STOP = new Set(["NOT", "NULL", "DEFAULT", "PRIMARY", "UNIQUE", "REFERENCES", "CHECK", "CONSTRAINT", "GENERATED", "COLLATE", "AS", "IDENTITY"]);
const TABLE_LEVEL = new Set(["CONSTRAINT", "PRIMARY", "FOREIGN", "UNIQUE", "CHECK", "INDEX", "KEY", "EXCLUDE", "FULLTEXT", "SPATIAL"]);

const stripComments = (sql: string) => sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
const unquote = (id: string) => id.replace(/^["`[]|["`\]]$/g, "");

/** Split on commas that are not inside parentheses or quotes. */
function splitTop(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (const ch of body) {
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/** The text between the parenthesis opening at `open` and its match, or null. */
function balanced(sql: string, open: number): { body: string; end: number } | null {
  let depth = 0;
  let quote = "";
  for (let i = open; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === "'" || ch === '"' || ch === "`") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return { body: sql.slice(open + 1, i), end: i };
  }
  return null;
}

const cols = (list: string) => splitTop(list).map((c) => unquote(c.trim().split(/\s+/)[0] ?? ""));

function parseColumn(item: string): SqlColumn | null {
  const m = /^\s*("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)\s+([\s\S]+)$/.exec(item);
  if (!m) return null;
  const rest = m[2];
  const tokens = rest.match(/[A-Za-z_][\w$]*(?:\s*\([^)]*\))?|\S+/g) ?? [];
  const type: string[] = [];
  for (const t of tokens) {
    if (STOP.has(t.toUpperCase())) break;
    type.push(t.replace(/\s+/g, ""));
  }
  if (type.length === 0) return null;
  const keys: SqlKey[] = [];
  if (/\bPRIMARY\s+KEY\b/i.test(rest)) keys.push("PK");
  if (/\bREFERENCES\b/i.test(rest)) keys.push("FK");
  if (/\bUNIQUE\b/i.test(rest)) keys.push("UK");
  return { name: unquote(m[1]), type: type.join(" "), keys };
}

export function parseCreateTables(sql: string): SqlTable[] {
  if (sql.length > MAX_CHARS) return [];
  const text = stripComments(sql);
  const tables: SqlTable[] = [];
  const re = /\bCREATE\s+(?:(?:GLOBAL\s+|LOCAL\s+)?(?:TEMP|TEMPORARY)\s+|UNLOGGED\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?((?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*)(?:\s*\.\s*(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][\w$]*))*)\s*\(/gi;
  for (let m = re.exec(text); m && tables.length < MAX_TABLES; m = re.exec(text)) {
    const open = m.index + m[0].length - 1;
    const b = balanced(text, open);
    if (!b) continue;
    re.lastIndex = b.end;
    const columns: SqlColumn[] = [];
    const tableKeys: { cols: string[]; key: SqlKey }[] = [];
    for (const item of splitTop(b.body)) {
      const first = item.trim().split(/[\s(]/)[0]?.toUpperCase() ?? "";
      if (TABLE_LEVEL.has(first)) {
        const pk = /PRIMARY\s+KEY\s*\(([^)]*)\)/i.exec(item);
        const fk = /FOREIGN\s+KEY\s*\(([^)]*)\)/i.exec(item);
        const uq = /\bUNIQUE\s*(?:KEY\s+\S+\s*|INDEX\s+\S+\s*)?\(([^)]*)\)/i.exec(item);
        if (pk) tableKeys.push({ cols: cols(pk[1]), key: "PK" });
        if (fk) tableKeys.push({ cols: cols(fk[1]), key: "FK" });
        if (uq) tableKeys.push({ cols: cols(uq[1]), key: "UK" });
        continue;
      }
      const c = parseColumn(item);
      if (c && columns.length < MAX_COLUMNS) columns.push(c);
    }
    for (const k of tableKeys) for (const name of k.cols) {
      const c = columns.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (c && !c.keys.includes(k.key)) c.keys.push(k.key);
    }
    if (columns.length) tables.push({ name: unquote(m[1].split(".").pop()!.trim()), columns });
  }
  return tables;
}
