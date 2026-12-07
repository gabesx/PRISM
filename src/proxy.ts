import { NextRequest, NextResponse } from "next/server";
import { jwtVerify } from "jose";

// /api/cron/sync does its own CRON_SECRET check — Vercel Cron sends a Bearer
// token, not a session cookie, so it must bypass session auth here.
const PUBLIC_PATHS = [
  "/login",
  "/login/link",
  "/terms",
  "/api/auth/login",
  "/api/cron/sync",
  "/api/public/login-config",
  // Google sign-in: the visitor is not signed in yet. Each route enforces its own conditions (single-use browser-bound flow,
  // link challenge, throttles); the signed-in intents re-check the session themselves.
  "/api/auth/google/start",
  "/api/auth/google/callback",
  "/api/auth/google/link-confirm",
  // GitHub App webhooks: GitHub has no session. The route verifies the HMAC signature over the raw body before anything else.
  "/api/prism/webhooks/github",
];

// Public by prefix: branding images, which the login page loads before anyone is signed in. The route itself only serves
// the four known asset kinds.
const PUBLIC_PREFIXES = ["/api/public/brand/"];

// Reachable while an account is pending a forced password change. Everything
// else redirects to the account page until the change lands.
const PASSWORD_CHANGE_PATHS = [
  "/settings/account",
  "/api/auth/change-password",
  "/api/auth/logout",
];

/**
 * Session state read from the cookie alone. The proxy runs at the edge with no
 * database, so the forced-password-change flag has to travel in the signed
 * token; `/api/auth/change-password` re-mints the cookie with it cleared, so it
 * cannot go stale in the direction that matters.
 */
async function sessionState(
  req: NextRequest
): Promise<{ authed: boolean; mustChangePassword: boolean }> {
  const denied = { authed: false, mustChangePassword: false };
  const token = req.cookies.get("session")?.value;
  if (!token) return denied;
  const secret = process.env.SESSION_SECRET;
  if (!secret) return denied;
  try {
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret));
    return { authed: true, mustChangePassword: payload.mcp === true };
  } catch {
    return denied;
  }
}

// A signed-out request for a script, stylesheet or source map is a resource fetch, not a page visit: a redirect to /login
// would answer it with HTML (a "MIME type text/html is not executable" error in the browser) and a 200 after the redirect is
// followed. Answer 404 instead. Nothing is revealed: every such path gets the same answer whether or not it exists.
const RESOURCE_PATH = /\.(?:m?js|css|map)$/i;

/** The longest "where to go after sign-in" kept with the sign-in (the stored Google sign-in destination is limited to this). */
const NEXT_MAX_LENGTH = 200;

export async function proxy(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const { authed, mustChangePassword } = await sessionState(req);

  if (PUBLIC_PATHS.some((p) => pathname === p) || PUBLIC_PREFIXES.some((p) => pathname.startsWith(p))) {
    // already logged in → skip the login page
    // ...unless the app just said that cookie no longer matches an account (deleted, deactivated, password changed):
    // bouncing it to /performance would send it straight back here, forever.
    if (pathname === "/login" && authed && req.nextUrl.searchParams.get("session") !== "expired") {
      return NextResponse.redirect(new URL("/performance", req.url));
    }
    return NextResponse.next();
  }

  if (!authed) {
    if (!pathname.startsWith("/api/") && RESOURCE_PATH.test(pathname)) {
      return new NextResponse("Not Found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { success: false, message: "Unauthenticated." },
        { status: 401 }
      );
    }
    const loginUrl = new URL("/login", req.url);
    // Remember the query too, so a link like /qa/test-report-completion?id=2 lands on that report after sign-in, not on the list.
    // The destination is stored with a 200-character limit, so a link with an enormous query keeps just its path.
    const target = `${pathname}${req.nextUrl.search}`;
    loginUrl.searchParams.set("next", target.length <= NEXT_MAX_LENGTH ? target : pathname);
    return NextResponse.redirect(loginUrl);
  }

  if (mustChangePassword && !PASSWORD_CHANGE_PATHS.some((p) => pathname === p)) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { success: false, message: "Password change required." },
        { status: 403 }
      );
    }
    return NextResponse.redirect(new URL("/settings/account", req.url));
  }

  // Tell the server components which page this is (the authenticated layout checks the role's page access on a direct load or refresh). The header is
  // always SET here, so a value sent by the client is overwritten and cannot be used to spoof a different path.
  const forwarded = new Headers(req.headers);
  forwarded.set("x-pathname", pathname);
  return NextResponse.next({ request: { headers: forwarded } });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|ico)$).*)"],
};
