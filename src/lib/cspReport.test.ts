import { describe, expect, it } from "vitest";
import { parseCspReports } from "./cspReport";

describe("parseCspReports", () => {
  it("reads the legacy report-uri format and drops query strings and fragments", () => {
    const [r] = parseCspReports({ "csp-report": { "document-uri": "https://app.example/prism/x?token=secret#frag", "violated-directive": "script-src-elem", "blocked-uri": "https://evil.example/a.js?x=1", "line-number": 7, "script-sample": "alert(1)", disposition: "report" } });
    expect(r.directive).toBe("script-src-elem");
    expect(r.document).toBe("https://app.example/prism/x");
    expect(r.blocked).toBe("https://evil.example/a.js");
    expect(r.line).toBe(7);
    expect(JSON.stringify(r)).not.toContain("secret");
  });
  it("reads the Reporting API format (an array)", () => {
    const out = parseCspReports([{ type: "csp-violation", body: { effectiveDirective: "script-src-elem", blockedURL: "inline", documentURL: "https://app.example/", disposition: "report" } }, { type: "deprecation", body: {} }]);
    expect(out).toHaveLength(1);
    expect(out[0].blocked).toBe("inline");
  });
  it("ignores junk, caps the list and the field lengths", () => {
    expect(parseCspReports(null)).toEqual([]);
    expect(parseCspReports("x")).toEqual([]);
    expect(parseCspReports({ "csp-report": {} })).toEqual([]);
    const many = Array.from({ length: 50 }, () => ({ type: "csp-violation", body: { effectiveDirective: "d", sample: "x".repeat(5000) } }));
    const out = parseCspReports(many);
    expect(out).toHaveLength(10);
    expect(out[0].sample).toHaveLength(80);
    expect(parseCspReports({ "csp-report": { "violated-directive": "a\nb[csp:violation] forged" } })[0].directive).not.toContain("\n");
  });
});
