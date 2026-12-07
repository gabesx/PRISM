
export const OAUTH_COOKIE = "prism_docs_oauth";

/** The one place a person links their GitHub account: My account > Integrations. */
export const INTEGRATIONS_PATH = "/settings/account?tab=integrations";

/** Where to land after connecting: that tab or a GitHub Docs page of ours, never an arbitrary address. */
export function safeNext(v: string | null): string {
  if (v === INTEGRATIONS_PATH) return v;
  if (v && /^\/prism\/docs(\/[A-Za-z0-9._~%/-]*)?$/.test(v) && !v.includes("//") && !v.includes("..")) return v;
  return INTEGRATIONS_PATH;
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
