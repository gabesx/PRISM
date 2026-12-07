import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetRateLimitMemory } from "@/lib/rateLimit";
import { POST } from "./route";

const post = (body: string, ip = "203.0.113.5") => POST(new NextRequest("http://localhost/api/csp-report", { method: "POST", body, headers: { "content-type": "application/csp-report", "x-forwarded-for": ip } }));
const report = JSON.stringify({ "csp-report": { "violated-directive": "script-src-elem", "blocked-uri": "inline", "document-uri": "https://x.example/p?q=1" } });

describe("POST /api/csp-report", () => {
  beforeEach(() => {
    resetRateLimitMemory();
    vi.restoreAllMocks();
  });
  it("answers 204 with no body, and logs one cleaned line per violation", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await post(report);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('"document":"https://x.example/p"');
  });
  it("answers 204 and logs nothing for junk, oversize bodies and a flooding client", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect((await post("not json")).status).toBe(204);
    expect((await post("x".repeat(20_000))).status).toBe(204);
    expect(warn).not.toHaveBeenCalled();
    for (let i = 0; i < 70; i++) await post(report, "198.51.100.9");
    expect(warn.mock.calls.length).toBe(60); // the 61st and later from one client are dropped
  });
});
