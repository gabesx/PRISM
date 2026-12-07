import { NextRequest, NextResponse } from "next/server";
import type { User } from "@prisma/client";
import { getCurrentUser, hasPermission } from "@/lib/auth";

/** JSON response for the administrator tracker endpoints: never cached. */
export const adminJson = (body: Record<string, unknown>, status: number) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * The gate every administrator tracker endpoint passes first: a signed-in user who holds access_performance AND whose role is "admin".
 * Writes (`write: true`) additionally refuse a cross-site request and anything but a JSON body: the session cookie is SameSite=Lax and a
 * JSON body cannot be sent cross-site without a CORS preflight this server never answers; these make that explicit and fail closed.
 * Returns the user, or the response to send back.
 */
export async function requireTrackerAdmin(req: NextRequest, opts: { write: boolean }): Promise<{ user: User } | { response: NextResponse }> {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, "access_performance") || user.role !== "admin") {
    return { response: adminJson({ success: false, message: "Forbidden." }, 403) };
  }
  if (opts.write) {
    if (req.headers.get("sec-fetch-site") === "cross-site") return { response: adminJson({ success: false, message: "Forbidden." }, 403) };
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
      return { response: adminJson({ success: false, message: "Send application/json." }, 415) };
    }
  }
  return { user };
}
