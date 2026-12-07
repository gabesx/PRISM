import type { ForecastResponse } from "@/lib/forecast/run";
import type { ConfidenceLevel, Outlook } from "@/lib/forecast/engine";

export const fmt = (v: number | null | undefined, digits = 1): string => (v === null || v === undefined ? "Unknown" : Number.isInteger(v) ? String(v) : v.toFixed(digits));
export const signed = (v: number | null | undefined): string => (v === null || v === undefined ? "Unknown" : `${v > 0 ? "+" : ""}${Number.isInteger(v) ? v : v.toFixed(1)}`);

export const OUTLOOK_TEXT: Record<Outlook, string> = {
  fits_all_scenarios: "Demand fits even the lowest observed rate",
  fits_typical: "Demand fits the typical rate but not the lowest",
  needs_best_case: "Demand only fits if the best observed rate repeats",
  exceeds_all_scenarios: "Demand exceeds every observed rate",
};

export const CONFIDENCE_TEXT: Record<ConfidenceLevel, string> = {
  high: "High confidence",
  medium: "Medium confidence",
  low: "Low confidence",
  insufficient_data: "Insufficient data",
};

export const SCENARIO_LABEL = { low: "Low (lowest observed rate)", typical: "Typical (median rate)", high: "High (highest observed rate)" } as const;

const csvCell = (v: string | number | boolean | null): string => {
  if (v === null) return "";
  let s = String(v);
  // Neutralise spreadsheet formula injection from Jira-sourced names.
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvRow = (cells: (string | number | boolean | null)[]) => cells.map(csvCell).join(",");

/** Baseline scenarios plus history, built in the browser. Units are story points; nothing is converted to hours. */
export function forecastCsv(f: ForecastResponse): string {
  const lines: string[] = [];
  lines.push(csvRow(["Squad", f.squad]), csvRow(["As of", f.asOf]), csvRow(["Generated at", f.generatedAt]));
  if (f.target) lines.push(csvRow(["Target start", f.target.start]), csvRow(["Target end", f.target.end]), csvRow(["Target sprint", f.target.sprint?.name ?? "Custom period"]));
  const b = f.baseline;
  lines.push(csvRow(["Status", b?.status ?? "no forecast"]), csvRow(["Confidence", b ? b.confidence.level : "insufficient_data"]), csvRow(["Demand (story points)", b?.demand.points ?? null]));
  if (b && b.status === "insufficient_data") for (const r of b.reasons) lines.push(csvRow(["Reason", r]));
  lines.push("", csvRow(["Scenario (observed rates, not statistical intervals)", "Rate (story points per delivery hour)", "Completable story points", "Surplus (+) or shortfall (-) in story points", "Demand reached by (week end)"]));
  if (b?.scenarios) for (const s of b.scenarios) lines.push(csvRow([s.name, s.rate, s.completablePoints, s.surplusPoints, s.reachedBy ?? "Not reached within the period"]));
  lines.push("", csvRow(["Sprint", "End date", "Committed (story points)", "Delivered (story points)", "Delivery hours", "Capacity complete", "Evidence"]));
  for (const h of f.history) lines.push(csvRow([h.name, h.endDate, h.committedPoints, h.deliveredPoints, h.deliveryHours === null ? "Unknown" : h.deliveryHours, h.capacityComplete, h.evidence]));
  return lines.join("\r\n");
}
