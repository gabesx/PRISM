/**
 * The `next` parameter the proxy attaches when it bounces an unauthenticated
 * request to /login. It is always a bare pathname on the way in, but it is
 * attacker-controllable on the way out, so it has to be re-checked before any
 * redirect follows it.
 *
 * `raw.startsWith("/")` is not enough: "//evil.com" is a protocol-relative URL
 * and "/\evil.com" is one too, because the URL parser normalizes backslashes
 * for special schemes. Rather than blacklist those spellings, resolve the value
 * against our own origin and keep it only if it stays there — the parser
 * already knows every way a string can name another host.
 */
export function safeRedirectPath(raw: string | null | undefined, origin: string): string {
  const fallback = "/performance";
  if (!raw) return fallback;
  try {
    const url = new URL(raw, origin);
    if (url.origin !== new URL(origin).origin) return fallback;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return fallback;
  }
}
