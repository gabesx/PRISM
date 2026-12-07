// Turns both report formats (legacy `report-uri`: {"csp-report":{...}}; Reporting API `report-to`: [{type:"csp-violation",body:{...}}]) into one short, safe record.
export type CspViolation = { directive: string; blocked: string; document: string; source: string; line: number | null; sample: string; disposition: string };

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\r\n\t]+/g, " ").slice(0, max) : "");
/** origin + path only; a non-URL value such as "inline" or "eval" is kept as is. */
function bare(v: unknown): string {
  const s = str(v, 400);
  try {
    const u = new URL(s);
    return `${u.origin}${u.pathname}`.slice(0, 200);
  } catch {
    return s.slice(0, 40);
  }
}
const pick = (o: Record<string, unknown>, ...keys: string[]) => keys.map((k) => o[k]).find((v) => v !== undefined);

function one(o: unknown): CspViolation | null {
  if (!o || typeof o !== "object") return null;
  const r = o as Record<string, unknown>;
  const directive = str(pick(r, "effectiveDirective", "effective-directive", "violatedDirective", "violated-directive"), 80);
  if (!directive) return null;
  const line = pick(r, "lineNumber", "line-number");
  return {
    directive,
    blocked: bare(pick(r, "blockedURL", "blocked-uri", "blockedUri")),
    document: bare(pick(r, "documentURL", "document-uri", "documentUri")),
    source: bare(pick(r, "sourceFile", "source-file")),
    line: typeof line === "number" && Number.isFinite(line) ? line : null,
    sample: str(pick(r, "sample", "script-sample"), 80),
    disposition: str(r.disposition, 10),
  };
}

export function parseCspReports(body: unknown): CspViolation[] {
  const items = Array.isArray(body) ? body.slice(0, 10) : [body];
  const out: CspViolation[] = [];
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const o = it as Record<string, unknown>;
    const v = one("csp-report" in o ? o["csp-report"] : o.type === "csp-violation" ? o.body : null);
    if (v) out.push(v);
  }
  return out;
}
