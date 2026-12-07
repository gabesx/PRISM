import { NextRequest, NextResponse } from "next/server";
import { prismGate } from "@/lib/prism/gate";
import { authorizeUrl, newState, pkcePair } from "@/lib/prism/docs/userAuth";
import { buildCallbackUrl, requestOriginOf } from "@/lib/prism/docs/credentials";
import { docsLinkingEnabled } from "@/lib/prism/flags";
import { docsScope } from "@/lib/prism/docs/service";
import { INTEGRATIONS_PATH, OAUTH_COOKIE, safeNext } from "@/lib/prism/docs/oauthCookie";

// Start "Connect GitHub": a GitHub App user authorization with PKCE. The state and verifier live in a short-lived httpOnly cookie bound to this
// PRISM user; the callback refuses anything that does not match. GitHub Apps take no `scope`: what the token can read is the App's own
// permissions (Metadata + Contents, read-only) intersected with what this person can read.

export async function GET(req: NextRequest) {
  const gate = await prismGate("prism_access");
  if (!gate.ok) return gate.response;
  if (!(await docsLinkingEnabled())) return NextResponse.redirect(new URL("/settings/account?connect_error=disabled", req.url)); // switched off: no new links
  const scope = await docsScope(); // saved credentials + the trusted organisation's installation, or null
  const callback = buildCallbackUrl(requestOriginOf(req.headers)); // the same builder the admin status and the code exchange use
  if (!scope || !callback.ok) return NextResponse.redirect(new URL(`${INTEGRATIONS_PATH}&connect_error=not_configured`, req.url));
  const state = newState();
  const { verifier, challenge } = pkcePair();
  const res = NextResponse.redirect(authorizeUrl(scope.cfg, callback.url, state, challenge));
  res.cookies.set(OAUTH_COOKIE, Buffer.from(JSON.stringify({ s: state, v: verifier, u: gate.user.id, n: safeNext(req.nextUrl.searchParams.get("next")) })).toString("base64url"), {
    httpOnly: true,
    sameSite: "lax", // the return from github.com is a top-level GET navigation, which Lax sends
    secure: process.env.NODE_ENV === "production",
    maxAge: 600,
    path: "/api/prism/docs/connect",
  });
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}
