import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { passwordLoginForced, readAuthConfig, updateAuthConfig } from "@/lib/config/authConfig";
import { AUTH_SETTINGS_KEYS } from "@/lib/config/authSettingsKeys";
import { getGoogleProviderState, googleEnableBlockers, isGoogleOperational, ssoKilled } from "@/lib/oidc/googleConfig";

/**
 * Administrator-only (manage_settings): the sign-in methods and the session and lockout policy. Only the allow-listed keys can be
 * changed through this endpoint; the Google client ID, secret and allowed domains go through the provider endpoint (which also
 * resets verification), and nothing else in the configuration is reachable from here. Every change is validated, confirmed,
 * guarded against locking administrators out, and audited by the shared configuration writer.
 */

const noStore = { "Cache-Control": "no-store" };
const forbidden = () => NextResponse.json({ success: false, message: "Forbidden." }, { status: 403, headers: noStore });

export async function GET() {
  if (!(await requirePermission("manage_settings"))) return forbidden();
  const [cfg, provider, blockers, operational] = await Promise.all([readAuthConfig(), getGoogleProviderState(), googleEnableBlockers(), isGoogleOperational()]);
  return NextResponse.json(
    {
      success: true,
      values: Object.fromEntries(AUTH_SETTINGS_KEYS.map((k) => [k, cfg[k]])),
      provider,
      google: { operational, enableBlockers: blockers },
      // Environment overrides the page cannot change, shown so an administrator is not puzzled by what they see.
      overrides: { passwordLoginForced: passwordLoginForced(), ssoDisabled: ssoKilled() },
    },
    { headers: noStore }
  );
}

export async function PUT(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) return forbidden();

  let body: { changes?: unknown; confirmed?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400, headers: noStore });
  }
  const changes = body.changes;
  if (typeof changes !== "object" || changes === null || Array.isArray(changes)) {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400, headers: noStore });
  }
  const errors: Record<string, string> = {};
  for (const key of Object.keys(changes)) if (!(AUTH_SETTINGS_KEYS as readonly string[]).includes(key)) errors[key] = "This setting cannot be changed here.";
  if (Object.keys(errors).length > 0) return NextResponse.json({ success: false, message: "Nothing was saved.", errors }, { status: 422, headers: noStore });

  const result = await updateAuthConfig({ actorId: user.id, patch: changes as Record<string, unknown>, confirmed: body.confirmed === true });
  if (!result.ok) {
    return NextResponse.json({ success: false, message: result.status === 403 ? "This change needs to be confirmed." : "Nothing was saved.", errors: result.errors }, { status: result.status, headers: noStore });
  }
  return NextResponse.json({ success: true, changed: result.changed }, { headers: noStore });
}
