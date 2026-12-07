import { isIP } from "node:net";
import type { NextRequest } from "next/server";

/**
 * Which client an abuse budget is charged to. Headers are written by whoever sent the request, so the only part of
 * `X-Forwarded-For` that can be believed is what OUR OWN proxies appended: the rightmost entries. How many proxies sit in
 * front of the app is therefore configuration, not something to guess from the request:
 *
 *   TRUSTED_PROXY_HOPS   how many proxies of ours append to X-Forwarded-For (default 1: the Tailscale Funnel, which is how
 *                        this app is published). The client address is the hop-th entry from the right. Entries to the
 *                        left of it are client-controlled and never used. 0 = no trusted proxy: forwarded headers are
 *                        ignored altogether.
 *
 * Anything that cannot be resolved to a valid IP address (no header, fewer entries than hops, a malformed entry) is NOT
 * guessed at and does NOT fall back to a client-controlled value: it is charged to one shared "unidentified" budget, and
 * a warning is logged once so a misconfiguration (a proxy added or removed) is noticed rather than silently weakening
 * protection. IPv4-mapped IPv6 addresses are reduced to IPv4, and IPv6 is bucketed by /64 so a client holding a whole
 * prefix cannot get a fresh budget per address.
 */

export const UNIDENTIFIED = "unidentified";

const MAX_HOPS = 10;
let warned = false;
const warnOnce = (message: string) => {
  if (warned) return;
  warned = true;
  console.warn(`[auth:config] ${message}`);
};
/** Test hook: let the one-time warning fire again. */
export const resetClientIpWarnings = () => {
  warned = false;
};

export function trustedProxyHops(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.TRUSTED_PROXY_HOPS;
  if (raw === undefined || raw.trim() === "") return 1;
  const n = Number(raw);
  if (Number.isInteger(n) && n >= 0 && n <= MAX_HOPS) return n;
  warnOnce(`TRUSTED_PROXY_HOPS=${JSON.stringify(raw).slice(0, 20)} is not an integer from 0 to ${MAX_HOPS}; using 1.`);
  return 1;
}

function expandIpv6(addr: string): string[] | null {
  const [head, tail = null, ...rest] = addr.split("::");
  if (rest.length > 0) return null;
  const side = (s: string) => (s === "" ? [] : s.split(":"));
  const h = side(head);
  const t = tail === null ? [] : side(tail);
  const fill = 8 - h.length - t.length;
  if ((tail === null && h.length !== 8) || fill < (tail === null ? 0 : 1)) return null;
  const groups = [...h, ...Array(Math.max(fill, 0)).fill("0"), ...t];
  return groups.length === 8 && groups.every((g) => /^[0-9a-f]{1,4}$/.test(g)) ? groups.map((g) => g.padStart(4, "0")) : null;
}

/** A valid address in canonical bucket form, or null. */
export function normalizeIp(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (s === "") return null;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(s); // [::1]:443
  if (bracketed) s = bracketed[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(s)) s = s.slice(0, s.lastIndexOf(":")); // 1.2.3.4:5678
  s = s.replace(/%[0-9a-z._-]+$/, ""); // zone id
  const kind = isIP(s);
  if (kind === 4) return s;
  if (kind !== 6) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (mapped && isIP(mapped[1]) === 4) return mapped[1];
  const groups = expandIpv6(s);
  return groups ? `${groups.slice(0, 4).join(":")}::/64` : null;
}

export function clientIp(req: NextRequest | { headers: Headers }): string {
  const hops = trustedProxyHops();
  if (hops === 0) {
    warnOnce("TRUSTED_PROXY_HOPS=0: forwarded headers are ignored, so every request shares the 'unidentified' abuse budget.");
    return UNIDENTIFIED;
  }
  const header = req.headers.get("x-forwarded-for");
  const entries = header ? header.split(",") : [];
  const candidate = entries.length >= hops ? entries[entries.length - hops] : undefined;
  const ip = candidate === undefined ? null : normalizeIp(candidate);
  if (ip) return ip;
  warnOnce(`X-Forwarded-For does not hold ${hops} trusted hop(s) with a valid address; charging this request to the shared 'unidentified' budget. Check TRUSTED_PROXY_HOPS.`);
  return UNIDENTIFIED;
}
