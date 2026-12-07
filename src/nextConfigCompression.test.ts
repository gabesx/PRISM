import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

/**
 * Guards the one place where API compression is switched on. Next's own gzip never engages for a route handler's JSON
 * (sendResponse appends the handler's Content-Type with appendHeader, which Node stores as an array, and the compression
 * filter only accepts a string: "[ 'application/json' ] not compressible"). A Content-Type already set on the response
 * as a string is not appended over, so pre-setting it for an endpoint lets Next's built-in gzip apply to it.
 *
 * It must stay narrow: a pre-set Content-Type WINS over whatever the handler returns, so putting it on a route that
 * serves anything but JSON (the CSV export, the PDF, branding images) would mislabel that response.
 */
const COMPRESSED_JSON_SOURCES = ["/api/performance/workload", "/api/qa/rituals"];

describe("next.config headers: API compression", () => {
  it("pre-sets Content-Type: application/json on exactly the endpoints that return large JSON", async () => {
    const rules = await nextConfig.headers!();
    const withContentType = rules.filter((r) => r.headers.some((h) => h.key.toLowerCase() === "content-type"));
    expect(withContentType.map((r) => r.source).sort()).toEqual(COMPRESSED_JSON_SOURCES);
    for (const rule of withContentType) {
      expect(rule.headers.filter((h) => h.key.toLowerCase() === "content-type")).toEqual([{ key: "Content-Type", value: "application/json" }]);
    }
  });

  it("does not touch a route that is not JSON (a wildcard Content-Type rule would override its real type)", async () => {
    const rules = await nextConfig.headers!();
    for (const rule of rules.filter((r) => r.headers.some((h) => h.key.toLowerCase() === "content-type"))) {
      expect(rule.source).not.toMatch(/[:*()?]/); // a literal path, never a pattern
    }
    expect(rules.some((r) => r.source.includes("export") || r.source.includes("pdf"))).toBe(false);
  });

  it("leaves the security-header rules in place", async () => {
    const rules = await nextConfig.headers!();
    const csp = rules.filter((r) => r.headers.some((h) => h.key === "Content-Security-Policy"));
    expect(csp.length).toBe(2); // the brand-asset rule and the catch-all, unchanged
  });
});
