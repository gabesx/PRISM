
export const OAUTH_COOKIE = "prism_docs_oauth";

/** Where a person lands after the GitHub round trip by default: GitHub Docs, which shows the "linked" or error notice. (Linking itself starts from the profile menu in the sidebar.) */
export const RETURN_PATH = "/prism/docs";

/** Where to land after connecting: a GitHub Docs page of ours, never an arbitrary address. */
export function safeNext(v: string | null): string {
  if (v && /^\/prism\/docs(\/[A-Za-z0-9._~%/-]*)?$/.test(v) && !v.includes("//") && !v.includes("..")) return v;
  return RETURN_PATH;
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
