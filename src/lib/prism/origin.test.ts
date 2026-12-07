import { describe, expect, it } from "vitest";
import { requestOriginAllowed } from "./origin";

const h = (o: Record<string, string>) => new Headers(o);

// SEC-04 evidence: what the existing same-origin check accepts and rejects. It is used by one route today (DELETE /api/prism/docs/connection).
describe("requestOriginAllowed", () => {
  it("accepts a same-origin browser request (Origin matches Host)", () => {
    expect(requestOriginAllowed(h({ origin: "https://prism.example.com", host: "prism.example.com" }))).toBe(true);
  });
  it("accepts it behind a proxy that forwards the public host (the last X-Forwarded-Host entry)", () => {
    expect(requestOriginAllowed(h({ origin: "https://prism.example.com", host: "prism-app:3000", "x-forwarded-host": "evil.test, prism.example.com" }))).toBe(true);
  });
  it("rejects another site, and a look-alike host", () => {
    expect(requestOriginAllowed(h({ origin: "https://evil.test", host: "prism.example.com" }))).toBe(false);
    expect(requestOriginAllowed(h({ origin: "https://prism.example.com.evil.test", host: "prism.example.com" }))).toBe(false);
  });
  it("rejects an unparseable or opaque Origin", () => {
    expect(requestOriginAllowed(h({ origin: "null", host: "prism.example.com" }))).toBe(false);
    expect(requestOriginAllowed(h({ origin: "not a url", host: "prism.example.com" }))).toBe(false);
  });
  it("without an Origin header, relies on Sec-Fetch-Site: same-origin passes, cross-site fails, absent (non-browser clients) passes", () => {
    expect(requestOriginAllowed(h({ "sec-fetch-site": "same-origin" }))).toBe(true);
    expect(requestOriginAllowed(h({ "sec-fetch-site": "cross-site" }))).toBe(false);
    expect(requestOriginAllowed(h({ "sec-fetch-site": "same-site" }))).toBe(false);
    expect(requestOriginAllowed(h({}))).toBe(true);
  });
  it("rejects when behind a proxy that rewrites Host and sends no X-Forwarded-Host (the deployment condition to confirm before using it on more routes)", () => {
    expect(requestOriginAllowed(h({ origin: "https://prism.example.com", host: "prism-app:3000" }))).toBe(false);
  });
});
