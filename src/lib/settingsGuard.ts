import { NextRequest, NextResponse } from "next/server";
import type { User } from "@prisma/client";
import { getCurrentUser, hasPermission } from "@/lib/auth";

/** JSON response for settings endpoints: never cached. */
export const settingsJson = (body: Record<string, unknown>, status: number) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * The gate for a settings endpoint: a signed-in user who holds `permission` (default manage_settings: admins, and roles given General in
 * Roles & Access). There is no read-only tier, as in Momus: whoever may open the settings may change them; everyone else gets 403.
 * Writes additionally refuse a cross-site request and anything but a JSON body (the session cookie is SameSite=Lax and a JSON body cannot
 * be sent cross-site without a CORS preflight this server never answers; these make that explicit and fail closed).
 */
export async function requireSettingsPermission(req: NextRequest, opts: { write: boolean; permission?: string }): Promise<{ user: User } | { response: NextResponse }> {
  const user = await getCurrentUser();
  if (!user || !hasPermission(user, opts.permission ?? "manage_settings")) {
    return { response: settingsJson({ success: false, message: "Forbidden." }, 403) };
  }
  if (opts.write) {
    if (req.headers.get("sec-fetch-site") === "cross-site") return { response: settingsJson({ success: false, message: "Forbidden." }, 403) };
    if (!(req.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
      return { response: settingsJson({ success: false, message: "Send application/json." }, 415) };
    }
  }
  return { user };
}
