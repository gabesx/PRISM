import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { getGoogleProviderState, saveGoogleProviderConfig } from "@/lib/oidc/googleConfig";

/**
 * Administrator-only (manage_settings): the Google provider's configuration and verification state. The client secret is
 * write-only; it is never returned, only whether one is saved. Saving a change to the client ID, the secret or the allowed
 * domains clears any verification. Nothing here enables Google sign-in: that is a separate, later, guarded step.
 */
const noStore = { "Cache-Control": "no-store" };
const forbidden = () => NextResponse.json({ success: false, message: "Forbidden." }, { status: 403, headers: noStore });

export async function GET() {
  if (!(await requirePermission("manage_settings"))) return forbidden();
  return NextResponse.json({ success: true, provider: await getGoogleProviderState() }, { headers: noStore });
}

export async function PUT(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) return forbidden();

  let body: { clientId?: unknown; clientSecret?: unknown; allowedDomains?: unknown; allowedEmails?: unknown; confirmed?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400, headers: noStore });
  }
  const text = (v: unknown) => (typeof v === "string" ? v : v === undefined ? undefined : "\u0000invalid");
  const result = await saveGoogleProviderConfig({
    actorId: user.id,
    clientId: text(body.clientId),
    clientSecret: text(body.clientSecret),
    allowedDomains: body.allowedDomains,
    allowedEmails: body.allowedEmails,
    confirmed: body.confirmed === true,
  });
  if (!result.ok) {
    return NextResponse.json({ success: false, message: result.status === 403 ? "This change needs to be confirmed." : "Nothing was saved.", errors: result.errors }, { status: result.status, headers: noStore });
  }
  return NextResponse.json({ success: true, changed: result.changed, verification_reset: result.verificationReset, provider: await getGoogleProviderState() }, { headers: noStore });
}
