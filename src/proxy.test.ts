import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config, proxy } from "./proxy";

afterEach(() => vi.unstubAllEnvs());
const req = (h: Record<string, string> = {}) => new NextRequest("http://localhost/prism", { headers: h });

describe("proxy (CSP nonce)", () => {
  it("sends a Report-Only policy with a nonce, a different one each request, and does not enforce it", () => {
    const a = proxy(req());
    const b = proxy(req());
    const pa = a.headers.get("content-security-policy-report-only") ?? "";
    expect(pa).toMatch(/'nonce-[A-Za-z0-9+/=]{24}'/);
    expect(pa).not.toBe(b.headers.get("content-security-policy-report-only"));
    expect(a.headers.get("content-security-policy")).toBeNull();
    expect(a.headers.get("reporting-endpoints")).toBe('csp="/api/csp-report"');
  });
  it("hands the same nonce to the render through the forwarded request headers, and keeps every incoming header (identity included)", () => {
    const r = proxy(req({ "x-forwarded-email": "a@b.example", cookie: "k=v" }));
    const nonce = /'nonce-([^']+)'/.exec(r.headers.get("content-security-policy-report-only") ?? "")?.[1];
    expect(nonce).toBeTruthy();
    expect(r.headers.get("x-middleware-request-x-nonce")).toBe(nonce);
    expect(r.headers.get("x-middleware-request-x-forwarded-email")).toBe("a@b.example");
    expect(r.headers.get("x-middleware-request-cookie")).toBe("k=v");
  });
  it("CSP_MODE=enforce sends the enforced header; off sends none", () => {
    vi.stubEnv("CSP_MODE", "enforce");
    expect(proxy(req()).headers.get("content-security-policy")).toContain("script-src");
    vi.stubEnv("CSP_MODE", "off");
    const off = proxy(req());
    expect(off.headers.get("content-security-policy")).toBeNull();
    expect(off.headers.get("content-security-policy-report-only")).toBeNull();
  });
  it("runs for documents, not for the API, build assets or prefetches", () => {
    const re = new RegExp(`^${(config.matcher[0].source as string).replace("/(", "/(")}$`);
    expect(re.test("/prism")).toBe(true);
    expect(re.test("/prism/pull-requests/1")).toBe(true);
    expect(re.test("/api/prism/health")).toBe(false);
    expect(re.test("/_next/static/chunks/a.js")).toBe(false);
    expect(config.matcher[0].missing?.map((m) => m.key)).toContain("next-router-prefetch");
  });
});
