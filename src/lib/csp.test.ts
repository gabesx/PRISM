import { describe, expect, it } from "vitest";
import { buildScriptPolicy, cspHeaders, cspMode, newNonce } from "./csp";

describe("script policy", () => {
  it("uses a nonce and strict-dynamic, and never allows inline or eval in production", () => {
    const p = buildScriptPolicy("abc", false);
    expect(p).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(p).toContain("script-src-attr 'none'");
    expect(p).toContain("object-src 'none'");
    expect(p).toContain("base-uri 'self'");
    expect(p).not.toContain("unsafe-inline");
    expect(p).not.toContain("unsafe-eval");
    expect(p).not.toMatch(/https?:|\*/); // no host allow-list, no wildcard
  });
  it("allows unsafe-eval only in development", () => {
    expect(buildScriptPolicy("n", true)).toContain("'unsafe-eval'");
  });
  it("makes a different 128-bit nonce each time", () => {
    const seen = new Set(Array.from({ length: 200 }, newNonce));
    expect(seen.size).toBe(200);
    for (const n of seen) expect(atob(n)).toHaveLength(16);
  });
});

describe("mode", () => {
  it("defaults to report-only, and only the exact words change it", () => {
    expect(cspMode({})).toBe("report-only");
    expect(cspMode({ CSP_MODE: "" })).toBe("report-only");
    expect(cspMode({ CSP_MODE: "typo" })).toBe("report-only"); // a typo must never silently enforce or disable
    expect(cspMode({ CSP_MODE: " Enforce " })).toBe("enforce");
    expect(cspMode({ CSP_MODE: "off" })).toBe("off");
  });
  it("sends Report-Only by default, the enforced header only when asked, nothing when off", () => {
    const ro = cspHeaders("report-only", "n");
    expect(Object.keys(ro)).toEqual(["Content-Security-Policy-Report-Only", "Reporting-Endpoints"]);
    expect(ro["Reporting-Endpoints"]).toBe('csp="/api/csp-report"');
    expect(Object.keys(cspHeaders("enforce", "n"))).toContain("Content-Security-Policy");
    expect(Object.keys(cspHeaders("enforce", "n"))).not.toContain("Content-Security-Policy-Report-Only");
    expect(cspHeaders("off", "n")).toEqual({});
  });
});
