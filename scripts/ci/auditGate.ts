/**
 * Decide whether `npm audit --omit=dev --json` should fail CI.
 *
 * Every high or critical finding fails the build unless it is a specific, accepted
 * advisory (below) that has not passed its review date. The exception is keyed by
 * advisory id and package, so a different advisory on the same package, or on
 * any other package, is not covered. A critical finding is never accepted here.
 *
 * Every accepted entry is written up in docs/security-exceptions.md.
 */

export type AcceptedAdvisory = {
  /** GitHub advisory id, e.g. GHSA-xxxx-xxxx-xxxx. */
  advisory: string;
  /** The package the advisory is filed against. */
  package: string;
  /** YYYY-MM-DD. After this date the exception stops applying and the audit fails again. */
  reviewBy: string;
};

export const ACCEPTED: AcceptedAdvisory[] = [
  // Reached only through the Prisma CLI's config loader (prisma -> @prisma/config -> deepmerge-ts),
  // which is not in the deployed bundle. See docs/security-exceptions.md.
  { advisory: "GHSA-ggr8-5vv4-36mx", package: "deepmerge-ts", reviewBy: "2027-01-25" },
  // ReDoS in effect's Schema.TemplateLiteral, reached only through the same Prisma CLI config loader
  // (prisma -> @prisma/config -> effect, pinned to 3.21.0), which is not in the deployed bundle and never uses
  // Schema.TemplateLiteral. A patched effect (3.22.1) exists, so the review date is short. See docs/security-exceptions.md.
  { advisory: "GHSA-7589-6fvf-x4pw", package: "effect", reviewBy: "2026-12-20" },
];

type Via = string | { source?: number; name?: string; url?: string; severity?: string; title?: string };
type Vulnerability = { name: string; severity: string; via: Via[] };
export type AuditReport = {
  auditReportVersion?: number;
  vulnerabilities?: Record<string, Vulnerability>;
  metadata?: { vulnerabilities?: Partial<Record<"info" | "low" | "moderate" | "high" | "critical" | "total", number>> };
  error?: unknown;
  message?: unknown;
};

export type Finding = { package: string; severity: string; advisories: string[]; accepted: boolean; reason: string };

// GitHub's canonical spelling: upper-case prefix, lower-case body.
const canonical = (id: string) => `GHSA-${id.slice(5).toLowerCase()}`;
const advisoryId = (url: string | undefined): string | null => {
  const m = /GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/i.exec(url ?? "");
  return m ? canonical(m[0]) : null;
};

/** The advisories a package is exposed to, following "via" links through the packages that pull it in. */
function rootAdvisories(name: string, vulns: Record<string, Vulnerability>, seen = new Set<string>()): Array<{ id: string | null; package: string }> {
  if (seen.has(name)) return [];
  seen.add(name);
  const out: Array<{ id: string | null; package: string }> = [];
  for (const via of vulns[name]?.via ?? []) {
    if (typeof via === "string") out.push(...rootAdvisories(via, vulns, seen));
    else out.push({ id: advisoryId(via.url), package: via.name ?? name });
  }
  return out;
}

export function evaluateAudit(report: AuditReport, today: string, accepted: AcceptedAdvisory[] = ACCEPTED): { failures: Finding[]; allowed: Finding[] } {
  const vulns = report.vulnerabilities ?? {};
  const failures: Finding[] = [];
  const allowed: Finding[] = [];
  for (const [name, v] of Object.entries(vulns)) {
    if (v.severity !== "high" && v.severity !== "critical") continue;
    const roots = rootAdvisories(name, vulns);
    const ids = roots.map((r) => r.id ?? "unknown-advisory");
    let reason = "";
    const covered =
      v.severity !== "critical" &&
      roots.length > 0 &&
      roots.every((root) => {
        const entry = accepted.find((a) => canonical(a.advisory) === root.id && a.package === root.package);
        if (!entry) {
          reason = `${root.id ?? "an advisory"} on ${root.package} is not an accepted exception`;
          return false;
        }
        if (entry.reviewBy < today) {
          reason = `the exception for ${entry.advisory} expired on ${entry.reviewBy}; review docs/security-exceptions.md`;
          return false;
        }
        return true;
      });
    const finding: Finding = { package: name, severity: v.severity, advisories: [...new Set(ids)], accepted: covered, reason: covered ? "accepted exception" : reason || (v.severity === "critical" ? "critical findings are never accepted" : "no advisory found") };
    (covered ? allowed : failures).push(finding);
  }
  return { failures, allowed };
}

/**
 * Whether the text npm printed is a real audit report. Anything else (HTML from a proxy, an npm error
 * object from an unreachable registry, an empty reply, a report with the counts but not the findings) is
 * a failure to audit, never a clean bill of health: the gate must not pass because it saw nothing.
 */
export function parseAuditOutput(stdout: string): { ok: true; report: AuditReport } | { ok: false; reason: string } {
  let report: AuditReport;
  try {
    report = JSON.parse(stdout);
  } catch {
    return { ok: false, reason: "npm audit did not return JSON (registry unreachable, or npm failed)" };
  }
  if (!report || typeof report !== "object" || Array.isArray(report)) return { ok: false, reason: "npm audit returned something that is not a report" };
  if (report.error) return { ok: false, reason: `npm audit reported an error: ${JSON.stringify(report.error).slice(0, 300)}` };
  if (typeof report.auditReportVersion !== "number" || typeof report.vulnerabilities !== "object" || report.vulnerabilities === null || typeof report.metadata?.vulnerabilities !== "object") {
    return { ok: false, reason: "npm audit output is missing auditReportVersion, vulnerabilities or metadata" };
  }
  const counts = report.metadata.vulnerabilities ?? {};
  const listed = Object.values(report.vulnerabilities);
  for (const severity of ["high", "critical"] as const) {
    const said = counts[severity] ?? 0;
    const seen = listed.filter((v) => v.severity === severity).length;
    if (said !== seen) return { ok: false, reason: `npm audit counts ${said} ${severity} finding(s) but lists ${seen}` };
  }
  return { ok: true, report };
}

/** The whole decision for one npm audit run: what to print, and the exit code. Pure, so it can be tested. */
export function runGate(output: { stdout: string; stderr: string; spawnError?: Error | null }, today: string): { exitCode: number; lines: string[] } {
  if (output.spawnError) return { exitCode: 1, lines: [`::error::could not run npm audit: ${output.spawnError.message}`] };
  const parsed = parseAuditOutput(output.stdout);
  if (!parsed.ok) return { exitCode: 1, lines: [`::error::${parsed.reason}. Failing closed.`, ...(output.stderr ? [output.stderr.slice(0, 500)] : [])] };
  const { failures, allowed } = evaluateAudit(parsed.report, today);
  const lines = [
    ...allowed.map((f) => `accepted: ${f.package} (${f.severity}) ${f.advisories.join(", ")}`),
    ...failures.map((f) => `::error::${f.package} (${f.severity}) ${f.advisories.join(", ")}: ${f.reason}`),
  ];
  if (failures.length > 0) {
    lines.push(`${failures.length} production dependency finding(s) not covered by docs/security-exceptions.md.`);
    return { exitCode: 1, lines };
  }
  lines.push(`audit gate passed (${allowed.length} accepted exception(s)).`);
  return { exitCode: 0, lines };
}
