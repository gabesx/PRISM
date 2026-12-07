import type { FlowIntent } from "@/lib/oidc/flows";
import { safeRedirectPath } from "@/lib/safeRedirect";

/**
 * Where the browser is sent after an authorization round trip. The destination is decided by the SERVER when the flow starts,
 * validated, stored with the flow, and read back from there: the callback URL carries no destination, so nothing in it (or in
 * the identity provider's response) can steer the redirect. Whatever was asked for is reduced to a same-origin path inside the
 * area that intent belongs to; anything else becomes that area's default.
 */
const AREAS: Record<FlowIntent, { prefix: string; fallback: string }> = {
  test: { prefix: "/settings", fallback: "/settings" },
  // The later steps' areas, so a flow created for them cannot be sent somewhere unrelated either.
  login: { prefix: "/", fallback: "/performance" },
  link: { prefix: "/settings/account", fallback: "/settings/account" },
  reauth: { prefix: "/settings/account", fallback: "/settings/account" },
};

const MAX_LENGTH = 200;
const ORIGIN = "http://destination.invalid"; // a throwaway origin: only the PATH of the result is used

export function resolveDestination(intent: FlowIntent, requested: string | null | undefined): string {
  const { prefix, fallback } = AREAS[intent];
  if (!requested || requested.length > MAX_LENGTH) return fallback;
  const path = safeRedirectPath(requested, ORIGIN); // drops other origins, //host, backslash tricks
  const [pathname] = path.split(/[?#]/);
  // Never an API route, never a login/callback loop, and inside the intent's own area.
  if (pathname.startsWith("/api/") || pathname === "/login" || pathname.startsWith("/login/")) return fallback;
  // No percent-encoded control characters (NUL, CR, LF, ...): nothing legitimate needs them, and they are how header and log
  // injection are attempted.
  if (/%(?:[01][0-9a-f]|7f)/i.test(pathname)) return fallback;
  if (prefix !== "/" && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) return fallback;
  if (path.length > MAX_LENGTH) return fallback;
  // Signing in is the one flow that goes back to a page the person asked for, query included (a link to one report, a filtered
  // list). It never has a fragment, and its query is held to the same no-control-characters rule as the path. Every other flow
  // carries no query at all: the result flags (?google_test=...) are the callback's to add, not the requester's.
  if (intent === "login") {
    if (path.includes("#") || /%(?:[01][0-9a-f]|7f)/i.test(path)) return fallback;
    return path;
  }
  if (path !== pathname) return fallback;
  return pathname;
}

/** The destination with the outcome flag the settings page reads. `reason` is an enum code, never provider text. */
export function withOutcome(destination: string, outcome: "ok" | "failed", reason?: string, key = "google_test"): string {
  const q = new URLSearchParams({ [key]: outcome });
  if (reason) q.set("reason", reason);
  return `${destination}?${q.toString()}`;
}
