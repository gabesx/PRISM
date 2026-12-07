import { describe, expect, it } from "vitest";
import { requestOriginAllowed } from "./origin";

const allowed = (headers: Record<string, string>) => requestOriginAllowed(new Headers(headers));

describe("requestOriginAllowed", () => {
  it("accepts an Origin whose host equals Host", () => {
    expect(allowed({ origin: "https://performance.example.ts.net", host: "performance.example.ts.net" })).toBe(true);
    expect(allowed({ origin: "http://localhost:3000", host: "localhost:3000" })).toBe(true);
  });

  it("falls back to the last X-Forwarded-Host entry when Host is the internal name", () => {
    expect(allowed({ origin: "https://performance.example.ts.net", host: "web:3000", "x-forwarded-host": "performance.example.ts.net" })).toBe(true);
    expect(allowed({ origin: "https://performance.example.ts.net", host: "web:3000", "x-forwarded-host": "evil.test, performance.example.ts.net" })).toBe(true);
  });

  it("rejects a foreign, null, malformed or port-mismatched Origin", () => {
    const host = "performance.example.ts.net";
    expect(allowed({ origin: "https://evil.test", host })).toBe(false);
    expect(allowed({ origin: "null", host })).toBe(false);
    expect(allowed({ origin: "not a url", host })).toBe(false);
    expect(allowed({ origin: "https://performance.example.ts.net:8443", host })).toBe(false);
    expect(allowed({ origin: "https://evil.test", host: "web:3000", "x-forwarded-host": host })).toBe(false);
    expect(allowed({ origin: "https://performance.example.ts.net", host: "web:3000", "x-forwarded-host": "evil.test, other.test" })).toBe(false);
  });

  it("accepts a missing Origin only for same-origin or absent Sec-Fetch-Site", () => {
    expect(allowed({ host: "x" })).toBe(true);
    expect(allowed({ host: "x", "sec-fetch-site": "same-origin" })).toBe(true);
    expect(allowed({ host: "x", "sec-fetch-site": "cross-site" })).toBe(false);
    expect(allowed({ host: "x", "sec-fetch-site": "same-site" })).toBe(false);
    expect(allowed({ host: "x", "sec-fetch-site": "none" })).toBe(false);
  });
});
