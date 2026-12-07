// Display rules for Workforce Analysis, kept pure so they are tested without a browser. The sign of a gap is never carried by colour alone: it has a
// symbol AND a word. A missing figure is a word ("Unknown", "Incomplete", "Not comparable"), never a zero.

import type { Gap, TeamRow } from "./analysis";

export const fmtHours = (h: number | null | undefined): string => (h == null ? "Unknown" : `${Number.isInteger(h) ? h : h.toFixed(1)} h`);

export function gapText(g: Gap): { symbol: string; word: string; value: string } {
  if (g.kind === "not_comparable") return { symbol: "–", word: "Not comparable", value: "Not comparable" };
  const abs = Math.abs(g.hours);
  if (g.sign === "headroom") return { symbol: "▲", word: "Headroom", value: `+${fmtHours(abs)}` };
  if (g.sign === "shortfall") return { symbol: "▼", word: "Shortfall", value: `−${fmtHours(abs)}` };
  return { symbol: "=", word: "Balanced", value: "0 h" };
}

/** A row's figure as the table shows it: "Unknown" when nothing is recorded, "Incomplete ≥ N h" for a lower bound, "Suppressed" for a hidden small group. */
export function netText(r: Pick<TeamRow, "status" | "netHours">): string {
  if (r.status === "suppressed") return "Suppressed";
  if (r.status === "empty") return "No members";
  if (r.netHours == null) return "Unknown";
  return r.status === "incomplete" ? `Incomplete (≥ ${fmtHours(r.netHours)})` : fmtHours(r.netHours);
}

/** Delivery capacity as the table shows it (the figure the gap is measured against): same unknown / lower-bound wording as net. */
export function deliveryText(r: Pick<TeamRow, "status" | "deliveryHours">): string {
  if (r.status === "suppressed") return "Suppressed";
  if (r.status === "empty") return "No members";
  if (r.deliveryHours == null) return "Unknown";
  return r.status === "incomplete" ? `Incomplete (≥ ${fmtHours(r.deliveryHours)})` : fmtHours(r.deliveryHours);
}

export const committedText = (r: Pick<TeamRow, "status" | "committedHours">): string => (r.status === "suppressed" ? "Suppressed" : r.committedHours == null ? "Not recorded" : fmtHours(r.committedHours));

export type SortKey = "team" | "net" | "delivery" | "committed" | "gap" | "confidence";
const CONF_RANK = { none: 0, low: 1, medium: 2, high: 3 } as const;

/** Sort team rows. Rows without a value for the key always go last, in either direction, so "Unknown" is never mistaken for the smallest or largest figure. */
export function sortTeamRows(rows: TeamRow[], key: SortKey, dir: "asc" | "desc"): TeamRow[] {
  const val = (r: TeamRow): number | string | null =>
    key === "team" ? r.team.toLowerCase()
    : key === "net" ? r.netHours
    : key === "delivery" ? r.deliveryHours
    : key === "committed" ? r.committedHours
    : key === "gap" ? (r.gap.kind === "value" ? r.gap.hours : null)
    : CONF_RANK[r.confidence];
  const m = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = val(a), y = val(b);
    if (x == null && y == null) return a.team.localeCompare(b.team);
    if (x == null) return 1;
    if (y == null) return -1;
    return (x < y ? -1 : x > y ? 1 : a.team.localeCompare(b.team)) * m;
  });
}

const cell = (v: string | number | null | undefined): string => {
  const s = v == null ? "" : String(v);
  // Quote everything with a separator, a quote or a line break; neutralise spreadsheet formulas.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export type CsvContext = { period: { start: string; end: string }; teams: string[]; roles: string[]; generatedAt: string; hypothetical?: boolean };

/** The export is the same rows the screen shows (already filtered), with the active filters and the refresh time in a header, and unknowns as words. */
export function teamPeriodCsv(periods: { label: string; rows: TeamRow[] }[], ctx: CsvContext): string {
  const head = [
    `# Workforce Analysis${ctx.hypothetical ? " (HYPOTHETICAL SCENARIO)" : ""}`,
    `# Period: ${ctx.period.start} to ${ctx.period.end}`,
    `# Teams: ${ctx.teams.length === 0 ? "all" : ctx.teams.join("; ")}`,
    `# Roles: ${ctx.roles.length === 0 ? "all" : ctx.roles.join("; ")}`,
    `# Generated: ${ctx.generatedAt}`,
    "# Units: hours. Gap = delivery capacity (net available - non-delivery hours) - committed delivery demand (positive = headroom, negative = shortfall). Unknown/Not comparable are not zero.",
  ];
  const cols = ["Period", "Team", "Status", "Members", "Gross hours", "Unavailable hours", "Net available hours", "Non-delivery hours", "Delivery capacity hours", "Committed demand hours", "Gap hours", "Gap", "Completeness %", "Confidence"];
  const lines = [cols.join(",")];
  for (const p of periods) {
    for (const r of p.rows) {
      const g = gapText(r.gap);
      lines.push([
        p.label, r.team, r.status, r.status === "suppressed" ? "" : r.members,
        r.grossHours ?? "Unknown", r.unavailableHours ?? "Unknown", r.netHours ?? "Unknown", r.nonDeliveryHours ?? "Unknown", r.deliveryHours ?? "Unknown",
        r.committedHours ?? "Not recorded", r.gap.kind === "value" ? r.gap.hours : "Not comparable", g.word, r.completenessPct ?? "", r.confidence,
      ].map(cell).join(","));
    }
  }
  return `${head.join("\n")}\n${lines.join("\n")}\n`;
}
