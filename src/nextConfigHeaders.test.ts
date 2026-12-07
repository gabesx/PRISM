import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

describe("security headers (next.config.ts)", () => {
  it("every path gets the full header set exactly once, and branding images get the sandboxing CSP", async () => {
    // The compression rules (see nextConfigCompression.test.ts) carry only Content-Type, so scope this to the security rules.
    const rules = (await nextConfig.headers!()).filter((r) => r.headers.some((h) => h.key === "Content-Security-Policy"));
    expect(rules).toHaveLength(2);
    const [asset, rest] = rules;
    expect(asset.source).toBe("/api/public/brand/:path*");
    expect(rest.source).toBe("/((?!api/public/brand/).*)"); // the catch-all must not also match the asset path
    const keys = (r: typeof asset) => r.headers.map((h) => h.key).sort();
    expect(keys(asset)).toEqual(keys(rest));
    expect(keys(asset)).toEqual(["Content-Security-Policy", "Permissions-Policy", "Referrer-Policy", "Strict-Transport-Security", "X-Content-Type-Options", "X-Frame-Options"]);
    const csp = (r: typeof asset) => r.headers.find((h) => h.key === "Content-Security-Policy")!.value;
    expect(csp(asset)).toBe("default-src 'none'; style-src 'unsafe-inline'; sandbox");
    expect(csp(rest)).toContain("frame-ancestors 'none'");
    expect(csp(rest)).not.toContain("sandbox");
  });

  it("the catch-all pattern excludes only the branding prefix", () => {
    const re = new RegExp("^" + "/((?!api/public/brand/).*)".replace(/^\//, "/") + "$");
    for (const ok of ["/", "/login", "/api/public/login-config", "/api/settings/branding", "/api/public/brandx/logo"]) expect(re.test(ok), ok).toBe(true);
    for (const skipped of ["/api/public/brand/logo_light", "/api/public/brand/favicon"]) expect(re.test(skipped), skipped).toBe(false);
  });

  it("the OIDC callback's URL (it carries the authorization code and state) is not written to development request logs", () => {
    const ignore = (nextConfig.logging as { incomingRequests: { ignore: RegExp[] } }).incomingRequests.ignore;
    const logged = (path: string) => !ignore.some((re) => re.test(path));
    expect(logged("/api/auth/google/callback?code=4%2F0AbCd&state=xyz")).toBe(false);
    expect(logged("/api/auth/google/callback")).toBe(false);
    expect(logged("/api/auth/google/start")).toBe(true); // nothing secret in it: left to log normally
    expect(logged("/login")).toBe(true);
  });
});
