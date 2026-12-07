import { NextRequest, NextResponse } from "next/server";
import { cspHeaders, cspMode, newNonce } from "@/lib/csp";

// SEC-01: a fresh nonce per request. Next reads it from the request's CSP header while rendering and puts it on its own scripts;
// the root layout reads `x-nonce` for the inline theme script. Every page here is rendered on demand, so nonces are possible.
// The incoming request is copied, never replaced: the identity headers from the catalogue pass through untouched.
export function proxy(request: NextRequest) {
  const mode = cspMode();
  if (mode === "off") return NextResponse.next();
  const nonce = newNonce();
  const headers = cspHeaders(mode, nonce, process.env.NODE_ENV === "development");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  for (const [k, v] of Object.entries(headers)) if (k.startsWith("Content-Security-Policy")) requestHeaders.set(k, v);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  for (const [k, v] of Object.entries(headers)) response.headers.set(k, v);
  return response;
}

export const config = {
  matcher: [
    {
      // Documents only: not the API, build assets, images or the favicon; not prefetches.
      source: "/((?!api|_next/static|_next/image|default-favicon.ico|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
