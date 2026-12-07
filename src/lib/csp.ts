// SEC-01: nonce-based script policy. Pure functions so the policy is unit-tested; src/proxy.ts applies it per request.
//
// The existing static policy in next.config.ts (frame-ancestors, base-uri, form-action, object-src) stays exactly as it is and is always enforced.
// This module adds the missing piece, script-src. It starts as Content-Security-Policy-Report-Only: violations are reported to /api/csp-report
// and nothing is blocked. CSP_MODE=enforce promotes the same policy to an enforced header once the reports are clean; CSP_MODE=off removes it.
//
// Not a loosening: no 'unsafe-inline', no host allow-list, no 'unsafe-eval' outside development (React needs it there for debugging).

export type CspMode = "report-only" | "enforce" | "off";
export const CSP_REPORT_PATH = "/api/csp-report";
export const CSP_REPORT_GROUP = "csp";

export function cspMode(env: Record<string, string | undefined> = process.env): CspMode {
  const v = env.CSP_MODE?.trim().toLowerCase();
  return v === "enforce" || v === "off" ? v : "report-only";
}

/** 128 bits from the platform CSPRNG, base64: unguessable and different for every request. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

export function buildScriptPolicy(nonce: string, dev = false): string {
  return [
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "script-src-attr 'none'", // no inline event-handler attributes
    "object-src 'none'",
    "base-uri 'self'",
    `report-uri ${CSP_REPORT_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ].join("; ");
}

/** The response headers for a mode. `Reporting-Endpoints` serves `report-to`; `report-uri` covers browsers without it. */
export function cspHeaders(mode: CspMode, nonce: string, dev = false): Record<string, string> {
  if (mode === "off") return {};
  const name = mode === "enforce" ? "Content-Security-Policy" : "Content-Security-Policy-Report-Only";
  return { [name]: buildScriptPolicy(nonce, dev), "Reporting-Endpoints": `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"` };
}
