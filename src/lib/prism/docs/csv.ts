// A small CSV / TSV reader for display: quoted fields, doubled quotes, newlines inside quotes. Bounded, so a huge file cannot stall the page.

export type Csv = { rows: string[][]; truncated: boolean };
const MAX_ROWS = 1000;
const MAX_COLS = 100;

export function parseCsv(text: string, delimiter: "," | "\t" = ","): Csv {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let truncated = false;
  const endField = () => { if (row.length < MAX_COLS) row.push(field); else truncated = true; field = ""; };
  const endRow = () => { endField(); if (row.some((f) => f !== "") || row.length > 1) rows.push(row); row = []; };
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < s.length; i++) {
    if (rows.length >= MAX_ROWS) { truncated = true; break; }
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) endField();
    else if (ch === "\n") endRow();
    else if (ch === "\r") { if (s[i + 1] === "\n") i++; endRow(); }
    else field += ch;
  }
  if (rows.length < MAX_ROWS && (field !== "" || row.length)) endRow();
  return { rows, truncated };
}
