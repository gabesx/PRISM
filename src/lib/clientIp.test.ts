import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNIDENTIFIED, clientIp, normalizeIp, resetClientIpWarnings, trustedProxyHops } from "./clientIp";

const req = (headers: Record<string, string>) => ({ headers: new Headers(headers) });
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  delete process.env.TRUSTED_PROXY_HOPS;
  resetClientIpWarnings();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  delete process.env.TRUSTED_PROXY_HOPS;
});

describe("one trusted proxy (the default: the Tailscale Funnel)", () => {
  it("takes the rightmost entry, the one our own proxy appended", () => {
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientIp(req({ "x-forwarded-for": "6.6.6.6, 7.7.7.7, 203.0.113.9" }))).toBe("203.0.113.9");
  });

  it("ignores everything the client wrote to the left, however it rotates it", () => {
    const seen = new Set(Array.from({ length: 50 }, (_, i) => clientIp(req({ "x-forwarded-for": `10.0.0.${i}, 203.0.113.9` }))));
    expect([...seen]).toEqual(["203.0.113.9"]);
  });

  it("never trusts x-real-ip or x-vercel-forwarded-for: the client can write both", () => {
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.9", "x-real-ip": "1.1.1.1", "x-vercel-forwarded-for": "2.2.2.2" }))).toBe("203.0.113.9");
    expect(clientIp(req({ "x-real-ip": "1.1.1.1", "x-vercel-forwarded-for": "2.2.2.2" }))).toBe(UNIDENTIFIED);
  });
});

describe("configured hops", () => {
  it("two trusted proxies: the client is the second entry from the right", () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    expect(clientIp(req({ "x-forwarded-for": "evil, 203.0.113.9, 10.1.1.1" }))).toBe("203.0.113.9");
    expect(clientIp(req({ "x-forwarded-for": "198.51.100.4, 203.0.113.9, 10.1.1.1" }))).toBe("203.0.113.9");
  });

  it("fewer entries than trusted hops means the chain is not what was configured: not guessed, charged to the shared budget, warned once", () => {
    process.env.TRUSTED_PROXY_HOPS = "2";
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.9" }))).toBe(UNIDENTIFIED);
    expect(clientIp(req({}))).toBe(UNIDENTIFIED);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("zero hops: no proxy is trusted, forwarded headers are ignored altogether", () => {
    process.env.TRUSTED_PROXY_HOPS = "0";
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.9" }))).toBe(UNIDENTIFIED);
  });

  it("a bad setting falls back to one hop and says so", () => {
    for (const bad of ["abc", "-1", "11", "1.5"]) {
      resetClientIpWarnings();
      process.env.TRUSTED_PROXY_HOPS = bad;
      expect(trustedProxyHops()).toBe(1);
    }
    expect(warn).toHaveBeenCalled();
  });
});

describe("what counts as an address", () => {
  it("an entry that is not an IP address is never used (no free-text keys, no fallback to a client-controlled value)", () => {
    for (const junk of ["not-an-ip", "999.1.1.1", "1.2.3", "'; DROP TABLE x;--", "", "   ", "unknown"]) {
      expect(clientIp(req({ "x-forwarded-for": `203.0.113.9, ${junk}` })), junk).toBe(UNIDENTIFIED);
    }
  });

  it("strips ports and brackets", () => {
    expect(normalizeIp("203.0.113.9:44321")).toBe("203.0.113.9");
    expect(normalizeIp("[2001:db8:1:2:3:4:5:6]:443")).toBe("2001:0db8:0001:0002::/64");
  });

  it("IPv4-mapped IPv6 is the same client as the IPv4 address", () => {
    expect(normalizeIp("::ffff:203.0.113.9")).toBe("203.0.113.9");
  });

  it("IPv6 is bucketed by /64, so a client holding a prefix cannot get a fresh budget per address", () => {
    const a = normalizeIp("2001:db8:aaaa:bbbb:1111:2222:3333:4444");
    const b = normalizeIp("2001:DB8:AAAA:BBBB::9");
    const c = normalizeIp("2001:db8:aaaa:cccc::9");
    expect(a).toBe("2001:0db8:aaaa:bbbb::/64");
    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });

  it("rejects malformed IPv6", () => {
    for (const bad of ["1:2:3:4:5:6:7:8:9", "::1::2", "g::1", "12345::1"]) expect(normalizeIp(bad), bad).toBeNull();
  });
});

describe("the documented proxy chain (docs/ops/runbook.md): Tailscale Funnel in front of web, one hop", () => {
  // What the Funnel is documented to do: it appends the connecting client's address as the LAST X-Forwarded-For entry.
  it("a plain visitor: one entry, the visitor", () => {
    expect(clientIp(req({ "x-forwarded-for": "203.0.113.9" }))).toBe("203.0.113.9");
  });
  it("an attacker who sends their own X-Forwarded-For: the Funnel appends the real address after it, and only that one is used", () => {
    expect(clientIp(req({ "x-forwarded-for": "1.1.1.1, 2.2.2.2, 203.0.113.9" }))).toBe("203.0.113.9");
  });
  it("an IPv6 visitor is charged by /64", () => {
    expect(clientIp(req({ "x-forwarded-for": "2001:db8:1:2:3:4:5:6" }))).toBe("2001:0db8:0001:0002::/64");
  });
  it("a request that reached web without passing the Funnel (no header) is not charged to a client-chosen identity", () => {
    expect(clientIp(req({}))).toBe(UNIDENTIFIED);
  });
  it("if a second proxy of ours is put in front, hops must be raised to 2; left at 1 it would charge the inner proxy (the address check tool warns about exactly this)", () => {
    const header = { "x-forwarded-for": "203.0.113.9, 10.0.0.2" }; // client, then our own front proxy's address
    expect(clientIp(req(header))).toBe("10.0.0.2"); // misconfigured: every visitor now shares one budget
    process.env.TRUSTED_PROXY_HOPS = "2";
    expect(clientIp(req(header))).toBe("203.0.113.9");
  });
});
