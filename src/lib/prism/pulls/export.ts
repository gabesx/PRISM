import { prisma } from "@/lib/db";
import { GITHUB_WEB_URL } from "../constants";
import { MAX_EXPORT_ROWS } from "./http";
import { ORDER, resolveSearch, select, toItem, type ListView, type PrListItem } from "./list";
import { stateOf } from "./listWhere";

// The current list as a CSV file: the same search, the same repositories, the same tab. Capped, and the file itself says so when it was cut off.

const COLUMNS: readonly [string, (i: PrListItem) => string | number | null][] = [
  ["Repository", (i) => i.repository],
  ["Number", (i) => i.number],
  ["Title", (i) => i.title],
  ["State", (i) => i.state],
  ["Draft", (i) => (i.isDraft ? "yes" : "no")],
  ["Author", (i) => i.authorLogin],
  ["Done by", (i) => i.executorName ?? i.authorLogin],
  ["Reviews", (i) => i.reviewState],
  ["Checks", (i) => i.checkState ?? "none"],
  ["Comments", (i) => i.commentCount],
  ["Labels", (i) => i.labels.map((l) => l.name).join(", ")],
  ["Assignees", (i) => i.assignees.join(", ")],
  ["Requested reviewers", (i) => i.requestedReviewers.join(", ")],
  ["Requested teams", (i) => i.requestedTeams.join(", ")],
  ["Source branch", (i) => i.headRef],
  ["Target branch", (i) => i.baseRef],
  ["Created", (i) => i.createdAt],
  ["Updated", (i) => i.updatedAt],
  ["Closed", (i) => i.closedAt],
  ["Merged", (i) => i.mergedAt],
  ["GitHub", (i) => `${GITHUB_WEB_URL}/${i.repository}/pull/${i.number}`],
];

/**
 * One cell. Text that a spreadsheet would run as a formula (it starts with = + - @, also after spaces or control characters, or in the full-width forms some
 * programs accept) gets a leading apostrophe, which makes it plain text. Titles, branches and names come from GitHub, so anyone could have written them.
 */
export function csvCell(v: string | number | null): string {
  if (v === null) return "";
  if (typeof v === "number") return String(v);
  const s = /^[\s\u0000-\u001f]*[=+\-@\uff1d\uff0b\uff0d\uff20]/.test(v) || /^[\t\r\n]/.test(v) ? `'${v}` : v;
  return /[",\r\n;\t]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(items: PrListItem[], total: number): string {
  const lines = [COLUMNS.map(([name]) => name), ...items.map((i) => COLUMNS.map(([, get]) => get(i)))].map((r) => r.map(csvCell).join(","));
  if (total > items.length) lines.push(csvCell(`Cut off: this file holds the first ${items.length} of ${total} pull requests. Narrow the search to export the rest.`));
  return `\ufeff${lines.join("\r\n")}\r\n`; // the mark at the start makes Excel read it as UTF-8
}

/** The file, or null when the view needs a linked GitHub account that is not there. */
export async function exportPullRequests(user: { id: number; email: string }, params: { view: ListView; q: string; tab?: "open" | "closed" }): Promise<{ csv: string; rows: number; total: number } | null> {
  const { query, base, needsLink } = await resolveSearch(user, params.view, params.q);
  if (needsLink) return null;
  const where = { ...base, ...stateOf(query, params.tab ?? "open").where };
  const [rows, total] = await Promise.all([
    prisma.prismPullRequest.findMany({ where, select: select(user.id), orderBy: ORDER[query.sort ?? "updated-desc"], take: MAX_EXPORT_ROWS }),
    prisma.prismPullRequest.count({ where }),
  ]);
  return { csv: toCsv(rows.map(toItem), total), rows: rows.length, total };
}
