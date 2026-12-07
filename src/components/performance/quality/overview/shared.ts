// Pure client-side helpers for the Quality Overview. Nothing server-side is imported at runtime (types only).
export { api, fmtDateTime, fmtPct } from "@/components/performance/delivery/prs/shared";
export { EVIDENCE_CLASS, EVIDENCE_TEXT, EVIDENCE_TITLE } from "@/components/performance/quality/coverage/shared";

export type OverviewFilters = { from: string; to: string; project: string; squad: string; release: string };
const ymd = (d: Date) => d.toISOString().slice(0, 10);
/** Default period: the last 30 UTC days up to and including today. */
export const defaultFilters = (now = new Date()): OverviewFilters => ({ from: ymd(new Date(now.getTime() - 29 * 86_400_000)), to: ymd(now), project: "", squad: "", release: "" });

export function queryOf(f: OverviewFilters): string {
  const q = new URLSearchParams({ from: f.from, to: f.to });
  for (const k of ["project", "squad", "release"] as const) if (f[k]) q.set(k, f[k]);
  return q.toString();
}

/** A valid UTC range of at most 366 days (mirrors the server). */
export function validPeriod(f: Pick<OverviewFilters, "from" | "to">): string | null {
  const re = /^\d{4}-\d{2}-\d{2}$/;
  if (!re.test(f.from) || !re.test(f.to)) return "Choose a start and an end date.";
  const a = Date.parse(`${f.from}T00:00:00Z`), b = Date.parse(`${f.to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b) || b < a) return "The end date must not be before the start date.";
  return (b - a) / 86_400_000 + 1 > 366 ? "The period can be at most 366 days." : null;
}

export const SOURCES_HREF = "/performance/quality/sources";
export type NavTarget = { href: string; title: string; text: string };
export const NAV_TARGETS: NavTarget[] = [
  { href: "/performance/quality/coverage", title: "Test Coverage", text: "Requirement design and execution coverage, report snapshots, effectiveness." },
  { href: "/performance/quality/defects", title: "Defect Intelligence", text: "Defect volume, aging, reopen, discovery stage and confirmed escapes." },
  { href: "/performance/quality/release", title: "Release Quality", text: "Per-release quality evidence and risks." },
  { href: "/performance/releases", title: "Release Analytics", text: "Release scope, readiness and delivery." },
  { href: "/qa/test-report-completion", title: "Test Completion Reports", text: "The reports whose progress feeds report-based coverage." },
];

/**
 * Carries the selected period, project, squad and release to the page a card or link opens, so a drilldown starts from the same selection.
 * The Release Quality page takes only a release. Links to anything else (Sources, existing pages) are returned untouched.
 */
export function carryHref(href: string, f: OverviewFilters | undefined): string {
  if (!f) return href;
  const q = new URLSearchParams();
  if (href === "/performance/quality/coverage" || href === "/performance/quality/defects") {
    q.set("from", f.from); q.set("to", f.to);
    for (const k of ["project", "squad", "release"] as const) if (f[k]) q.set(k, f[k]);
  } else if (href === "/performance/quality/release") {
    if (f.release) q.set("release", f.release);
  } else return href;
  const s = q.toString();
  return s ? `${href}?${s}` : href;
}
