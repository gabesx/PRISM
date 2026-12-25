import { timingSafeEqual } from "node:crypto";

export const OAUTH_COOKIE = "prism_docs_oauth";

/** Where a person lands after the GitHub round trip by default: GitHub Docs, which shows the "linked" or error notice. (Linking itself starts from the profile menu in the sidebar.) */
export const RETURN_PATH = "/prism/docs";

const MAX_NEXT = 2000; // it travels in a cookie, which a browser drops beyond about 4 KB
/**
 * Where to land after connecting: a GitHub Docs page of ours (and the branch being read), never an arbitrary address. A percent-encoded dot is refused
 * because URL parsing treats "%2e%2e" as "..", which would leave /prism/docs; encodeURIComponent never writes one.
 */
export function safeNext(v: string | null): string {
  if (v && v.length <= MAX_NEXT && /^\/prism\/docs(\/[A-Za-z0-9._~%!'()*/-]*)?(\?ref=[A-Za-z0-9._~%!'()*-]+)?$/.test(v) && !v.includes("//") && !v.includes("..") && !/%2e/i.test(v)) return v;
  return RETURN_PATH;
}

/** Compare the returned state with ours in constant time. By bytes: the two can have equal length as text and not as bytes. */
export function sameState(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function readOauthCookie(raw: string | undefined): { s: string; v: string; u: number; n: string } | null {
  if (!raw) return null;
  try {
    const o = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Record<string, unknown>;
    return typeof o.s === "string" && typeof o.v === "string" && typeof o.u === "number" && typeof o.n === "string" ? { s: o.s, v: o.v, u: o.u, n: safeNext(o.n) } : null;
  } catch {
    return null;
  }
}
