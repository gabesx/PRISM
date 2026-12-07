import { describe, expect, it } from "vitest";
import { resolveDestination, withOutcome } from "./destination";

describe("resolveDestination: the server decides where the browser goes afterwards", () => {
  it("defaults to the settings area for the administrator's test", () => {
    expect(resolveDestination("test", null)).toBe("/settings");
    expect(resolveDestination("test", undefined)).toBe("/settings");
    expect(resolveDestination("test", "")).toBe("/settings");
  });

  it("keeps a path inside the intent's own area", () => {
    expect(resolveDestination("test", "/settings/branding")).toBe("/settings/branding");
    expect(resolveDestination("test", "/settings")).toBe("/settings");
  });

  it.each([
    ["another site", "https://evil.example/settings"],
    ["a protocol-relative URL", "//evil.example/settings"],
    ["a backslash trick", "/\\evil.example"],
    ["a javascript URL", "javascript:alert(1)"],
    ["a data URL", "data:text/html,<script>alert(1)</script>"],
    ["an API route", "/settings/../api/settings/users"],
    ["the API directly", "/api/auth/logout"],
    ["the login page (a loop)", "/login"],
    ["the callback itself (a loop)", "/api/auth/google/callback"],
    ["a different area", "/performance"],
    ["the site root", "/"],
    ["a prefix look-alike", "/settingsx"],
    ["a path with a query (flags are the callback's to add)", "/settings?google_test=ok"],
    ["a fragment", "/settings#x"],
    ["a CRLF injection", "/settings%0d%0aSet-Cookie:x=1"],
    ["something very long", `/settings/${"a".repeat(500)}`],
    ["whitespace tricks", " /settings"],
    ["a null byte", "/settings/\u0000evil"],
  ])("refuses %s and falls back to the default", (_n, requested) => {
    const out = resolveDestination("test", requested);
    expect(out).toBe("/settings");
    expect(out).not.toMatch(/evil|api|login|:/i);
  });

  it("never returns anything but a bare same-origin path", () => {
    for (const r of ["/settings/branding", "https://x.test/settings", "//x.test", "/settings/a b", "/settings/%2e%2e/x", "/settings//x"]) {
      expect(resolveDestination("test", r)).toMatch(/^\/[A-Za-z0-9/_%.-]*$/);
    }
  });

  it("every intent has a safe default, including the ones not yet usable", () => {
    for (const intent of ["login", "link", "reauth", "test"] as const) {
      const d = resolveDestination(intent, "https://evil.example");
      expect(d.startsWith("/")).toBe(true);
      expect(d.startsWith("//")).toBe(false);
    }
  });
});

describe("resolveDestination for signing in: back to the page that was asked for, query included", () => {
  it("keeps the query on a same-origin page", () => {
    expect(resolveDestination("login", "/qa/test-report-completion?id=2")).toBe("/qa/test-report-completion?id=2");
    expect(resolveDestination("login", "/qa/test-report-completion?id=2&squad=CSE&status=Draft")).toBe("/qa/test-report-completion?id=2&squad=CSE&status=Draft");
    expect(resolveDestination("login", "/performance/workload")).toBe("/performance/workload");
  });

  it.each([
    ["another site", "https://evil.example/x?id=2"],
    ["a protocol-relative URL", "//evil.example/x?id=2"],
    ["a backslash trick", "/\\evil.example?id=2"],
    ["the API", "/api/auth/logout?id=2"],
    ["the login page (a loop)", "/login?next=/x"],
    ["a fragment", "/qa/test-report-completion?id=2#x"],
    ["a control character in the query", "/qa/test-report-completion?id=2%0d%0aSet-Cookie:x=1"],
    ["a null byte in the query", "/qa/test-report-completion?id=%00"],
    ["something over the stored limit", `/qa/test-report-completion?q=${"a".repeat(200)}`],
  ])("refuses %s and goes to the default", (_n, requested) => {
    expect(resolveDestination("login", requested)).toBe("/performance");
  });

  it("does not let any other flow carry a query", () => {
    expect(resolveDestination("test", "/settings?google_test=ok")).toBe("/settings");
    expect(resolveDestination("link", "/settings/account?x=1")).toBe("/settings/account");
    expect(resolveDestination("reauth", "/settings/account?x=1")).toBe("/settings/account");
  });
});

describe("withOutcome", () => {
  it("adds only the outcome flag and an enum-shaped reason", () => {
    expect(withOutcome("/settings", "ok")).toBe("/settings?google_test=ok");
    expect(withOutcome("/settings", "failed", "email_unverified")).toBe("/settings?google_test=failed&reason=email_unverified");
  });
});
