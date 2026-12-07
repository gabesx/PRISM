/**
 * Pure logic of the Regression Report dashboard: flatten releases into one entry per squad line, then filter, sort, page, summarise and export
 * them. No I/O and no imports from the TCMS integration (the dashboard is a client component and must not reach it), so it takes plain data.
 */

/** One squad's line of a release, as the server hands it over (a subset of the TCMS report line). */
export type DashLine = {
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
  /** Percent saved against the baseline (negative: slower than baseline). */
  reduction: number | null;
  baselineHours: number | null;
  passed: number | null;
  total: number | null;
  /** 0–1. */
  passRate: number | null;
  year: string | null;
};
export type DashRow = DashLine & { key: string; lines: DashLine[] };

export type RegressionEntry = DashLine & {
  id: string;
  /** "complete" once hours are recorded for the line; otherwise execution is still in progress. */
  status: "complete" | "in_progress";
  windowText: string;
  passRatePct: number | null;
};

export const DEFAULT_BASELINE_HOURS = 19;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n: number) => String(n).padStart(2, "0");

function parseYmd(s: string): { y: number; m: number; d: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? { y, m: mo, d } : null;
}

/** "20 Nov 2026", "12–14 Nov 2026", "28 Oct – 02 Nov 2026" or "30 Dec 2025 – 02 Jan 2026"; "—" when there are no dates. */
export function formatWindow(dates: string[]): string {
  const parsed = dates.map(parseYmd).filter((d): d is NonNullable<typeof d> => d !== null);
  if (parsed.length === 0) return dates.length > 0 ? dates.join(", ") : "—";
  const key = (d: { y: number; m: number; d: number }) => d.y * 10000 + d.m * 100 + d.d;
  const sorted = [...parsed].sort((a, b) => key(a) - key(b));
  const a = sorted[0];
  const b = sorted[sorted.length - 1];
  const one = (x: typeof a) => `${pad(x.d)} ${MONTHS[x.m - 1]} ${x.y}`;
  if (key(a) === key(b)) return one(a);
  if (a.y === b.y && a.m === b.m) return `${pad(a.d)}–${pad(b.d)} ${MONTHS[a.m - 1]} ${a.y}`;
  if (a.y === b.y) return `${pad(a.d)} ${MONTHS[a.m - 1]} – ${pad(b.d)} ${MONTHS[b.m - 1]} ${a.y}`;
  return `${one(a)} – ${one(b)}`;
}

export function initials(name: string | null): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  const first = Array.from(parts[0])[0] ?? "?";
  const last = parts.length > 1 ? (Array.from(parts[parts.length - 1])[0] ?? "") : (Array.from(parts[0])[1] ?? "");
  return (first + last).toUpperCase();
}

/** One entry per squad line (a release with no per-squad lines is its own single entry), in the order TCMS sent them. */
export function flattenEntries(rows: DashRow[]): RegressionEntry[] {
  const out: RegressionEntry[] = [];
  for (const row of rows) {
    const lines = row.lines.length > 0 ? row.lines : [row];
    lines.forEach((l, i) => {
      out.push({
        ...l,
        release: l.release || row.release,
        year: l.year ?? row.year ?? (parseYmd(l.dates[0] ?? "")?.y.toString() ?? null),
        id: `${row.key}-${i}`,
        status: l.averageHours != null ? "complete" : "in_progress",
        windowText: formatWindow(l.dates),
        passRatePct: l.total != null && l.total > 0 && l.passRate != null ? Math.round(l.passRate * 100) : null,
      });
    });
  }
  return out;
}

export type Kpis = {
  count: number;
  releases: number;
  measured: number;
  avgHours: number | null;
  /** Mean of (baseline − average hours); positive: faster than baseline. */
  deltaHours: number | null;
  avgReduction: number | null;
  avgPassRate: number | null;
  avgDays: number | null;
};

const mean = (xs: number[]): number | null => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const present = (xs: (number | null)[]): number[] => xs.filter((x): x is number => x !== null);

export function computeKpis(entries: RegressionEntry[], fallbackBaseline = DEFAULT_BASELINE_HOURS): Kpis {
  const measured = entries.filter((e) => e.averageHours !== null);
  return {
    count: entries.length,
    releases: new Set(entries.map((e) => e.release)).size,
    measured: measured.length,
    avgHours: mean(present(measured.map((e) => e.averageHours))),
    deltaHours: mean(measured.map((e) => (e.baselineHours ?? fallbackBaseline) - (e.averageHours as number))),
    avgReduction: mean(present(measured.map((e) => e.reduction))),
    avgPassRate: mean(present(entries.map((e) => e.passRatePct))),
    avgDays: mean(present(entries.map((e) => e.totalDays))),
  };
}

/** The baseline to draw: the first line that carries one, else the default. */
export function pickBaseline(entries: RegressionEntry[]): number {
  return entries.find((e) => e.baselineHours != null && e.baselineHours > 0)?.baselineHours ?? DEFAULT_BASELINE_HOURS;
}

export type Filters = { q: string; platform: "" | "iOS" | "Android"; squad: string; year: string };
export const NO_FILTERS: Filters = { q: "", platform: "", squad: "", year: "" };
export const isFiltering = (f: Filters): boolean => Object.values(f).some(Boolean);

export function filterOptions(entries: RegressionEntry[]): { squads: string[]; years: string[] } {
  const squads = new Set<string>();
  const years = new Set<string>();
  for (const e of entries) {
    if (e.squad && e.squad !== "—") squads.add(e.squad);
    if (e.year) years.add(e.year);
  }
  return { squads: [...squads].sort((a, b) => a.localeCompare(b)), years: [...years].sort().reverse() };
}

export function filterEntries(entries: RegressionEntry[], f: Filters): RegressionEntry[] {
  const q = f.q.trim().toLowerCase();
  return entries.filter((e) => {
    if (q && !e.release.toLowerCase().includes(q) && !e.squad.toLowerCase().includes(q)) return false;
    if (f.platform === "iOS" && e.iosHours === null) return false;
    if (f.platform === "Android" && e.androidHours === null) return false;
    if (f.squad && e.squad !== f.squad) return false;
    if (f.year && e.year !== f.year) return false;
    return true;
  });
}

export type SortField = "release" | "squad" | "totalDays" | "iosHours" | "androidHours" | "averageHours" | "passRatePct";
export type SortDirection = "asc" | "desc";

/** Missing values always sort last, whichever the direction. Release names compare by number ("2026.10.4" before "2026.10.12"). */
export function sortEntries(entries: RegressionEntry[], field: SortField | null, direction: SortDirection): RegressionEntry[] {
  if (!field) return entries;
  const sign = direction === "asc" ? 1 : -1;
  return [...entries].sort((a, b) => {
    const x = a[field];
    const y = b[field];
    if (x === null || x === undefined) return y === null || y === undefined ? 0 : 1;
    if (y === null || y === undefined) return -1;
    if (typeof x === "string" && typeof y === "string") return sign * x.localeCompare(y, undefined, { numeric: true });
    return sign * ((x as number) - (y as number));
  });
}

export const PAGE_SIZES = [10, 25, 50] as const;
export const DEFAULT_PAGE_SIZE = 10;

export function paginate<T>(items: T[], page: number, pageSize: number): { page: number; pageCount: number; from: number; to: number; items: T[] } {
  const size = Math.max(1, Math.floor(pageSize));
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const p = Math.min(Math.max(1, Math.floor(Number.isFinite(page) ? page : 1)), pageCount);
  const start = (p - 1) * size;
  const slice = items.slice(start, start + size);
  return { page: p, pageCount, from: items.length === 0 ? 0 : start + 1, to: start + slice.length, items: slice };
}

/** The page numbers to show: always first and last, a window around the current page, "gap" where numbers are skipped. */
export function pageWindow(page: number, pageCount: number): (number | "gap")[] {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, i) => i + 1);
  const keep = new Set([1, pageCount, page - 1, page, page + 1].filter((n) => n >= 1 && n <= pageCount));
  const out: (number | "gap")[] = [];
  let last = 0;
  for (const n of [...keep].sort((a, b) => a - b)) {
    if (n - last > 1) out.push("gap");
    out.push(n);
    last = n;
  }
  return out;
}

/** A CSV cell: quoted, quotes doubled, and a leading = + - @ (or tab/CR) neutralised so a spreadsheet never runs TCMS text as a formula. */
export function csvCell(v: string | number | null): string {
  if (v === null) return "";
  const s = String(v);
  const safe = typeof v === "string" && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function entriesToCsv(entries: RegressionEntry[]): string {
  const header = ["Release", "Squad", "Year", "Status", "Execution window", "Total days", "iOS hours", "iOS executor", "Android hours", "Android executor", "Average hours", "Baseline hours", "Reduction %", "Pass rate %", "Passed", "Total"];
  const body = entries.map((e) =>
    [
      e.release,
      e.squad,
      e.year,
      e.status === "complete" ? "Complete" : "In progress",
      e.windowText,
      e.totalDays,
      e.iosHours,
      e.iosExecutor,
      e.androidHours,
      e.androidExecutor,
      e.averageHours,
      e.baselineHours,
      e.reduction === null ? null : Math.round(e.reduction * 100) / 100,
      e.passRatePct,
      e.passed,
      e.total,
    ]
      .map(csvCell)
      .join(","),
  );
  return [header.map(csvCell).join(","), ...body].join("\n");
}
