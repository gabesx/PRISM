/**
 * Pure helper for the Regression Report page: coerce what te-tcms returned into rows the page can render. No I/O, so it is unit-tested directly.
 * te-tcms returns every release in one array (no server paging); the dashboard filters, sorts and pages them in the browser (lib/qa/regressionDashboard.ts).
 */
import type { TcmsRegressionLine } from "./types";

export type RegressionLine = {
  runId: number | null;
  release: string;
  squad: string;
  platformLabel: string;
  dates: string[];
  totalDays: number | null;
  iosHours: number | null;
  iosExecutor: string | null;
  androidHours: number | null;
  androidExecutor: string | null;
  averageHours: number | null;
  reduction: number | null;
  baselineHours: number | null;
  passed: number | null;
  total: number | null;
  passRate: number | null;
  year: string | null;
};
export type RegressionRow = RegressionLine & { key: string; lines: RegressionLine[] };

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readLine(v: unknown): RegressionLine | null {
  if (!isObject(v)) return null;
  const release = text(v.release);
  if (!release) return null;
  const o = v as Partial<Record<keyof TcmsRegressionLine, unknown>>;
  return {
    runId: num(o.runId),
    release,
    squad: text(o.squad) ?? "—",
    platformLabel: text(o.platformLabel) ?? "",
    dates: Array.isArray(o.dates) ? o.dates.filter((d): d is string => typeof d === "string") : [],
    totalDays: num(o.totalDays),
    iosHours: num(o.iosHours),
    iosExecutor: text(o.iosExecutor),
    androidHours: num(o.androidHours),
    androidExecutor: text(o.androidExecutor),
    averageHours: num(o.averageHours),
    reduction: num(o.reduction),
    baselineHours: num(o.baselineHours),
    passed: num(o.passed),
    total: num(o.total),
    passRate: num(o.passRate),
    year: text(o.year),
  };
}

/** Rows that are not objects or have no release name are dropped; the rest are coerced field by field. */
export function readRegressionRows(data: unknown): RegressionRow[] {
  if (!Array.isArray(data)) return [];
  const rows: RegressionRow[] = [];
  data.forEach((item, i) => {
    const line = readLine(item);
    if (!line) return;
    const rawLines = isObject(item) && Array.isArray(item.lines) ? item.lines : [];
    const lines = rawLines.map(readLine).filter((l): l is RegressionLine => l !== null);
    const id = isObject(item) ? num(item.id) : null;
    rows.push({ ...line, key: `${id ?? line.runId ?? "row"}-${i}`, lines });
  });
  return rows;
}
