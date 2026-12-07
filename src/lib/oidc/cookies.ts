import type { NextResponse } from "next/server";
import { FLOW_TTL_MS } from "@/lib/oidc/googleConfig";

/** The browser-binding cookie: a random value only the browser that started a flow holds. HttpOnly, never readable by page script. */
export const BINDER_COOKIE = "oidc_flow";
// Lax, not Strict: the callback is a cross-site top-level GET (a redirect back from the provider), which Strict would not carry.
// Scoped to the one path that needs it, so it is not sent with any other request.
const PATH = "/api/auth/google";

export function setBinderCookie(res: NextResponse, binder: string): void {
  res.cookies.set(BINDER_COOKIE, binder, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: PATH, maxAge: Math.floor(FLOW_TTL_MS / 1000) });
}

export function clearBinderCookie(res: NextResponse): void {
  res.cookies.set(BINDER_COOKIE, "", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: PATH, maxAge: 0 });
}
