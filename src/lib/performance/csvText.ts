// Pure CSV text helpers — no framework imports, so client components can use them too.

/** Escape a single CSV cell (RFC 4180-ish: quote when needed). */
export function escapeCsvCell(value: unknown): string {
  if (value == null) return "";
  let s = String(value);
  // Spreadsheet formula injection: a text cell starting with = + - @ (or a
  // tab/CR) is executed by Excel/Sheets. Jira summaries and leave notes are
  // user-typed, so defuse them with a leading apostrophe. Real numbers pass.
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s) && !/^[-+]?\d+(\.\d+)?$/.test(s)) {
    s = `'${s}`;
  }
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** Build a CSV document from ordered headers + row objects. */
export function toCsv(headers: string[], rows: Record<string, unknown>[]): string {
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(","));
  }
  // Excel/Sheets-friendly CRLF + trailing newline
  return `${lines.join("\r\n")}\r\n`;
}

/** Free-form rows (a form, not a table) as CSV, UTF-8 with a BOM so Excel reads accents correctly. */
export function rowsToCsv(rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): string {
  return `﻿${rows.map((r) => r.map(escapeCsvCell).join(",")).join("\r\n")}\r\n`;
}
