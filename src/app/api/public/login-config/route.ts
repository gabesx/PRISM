import { NextRequest, NextResponse } from "next/server";
import { getPublicLoginConfig } from "@/lib/config/authConfig";
import { hitRateLimit } from "@/lib/rateLimit";
import { clientIp } from "@/lib/clientIp";

/**
 * What the login page needs, for visitors who are not signed in. The payload is the allow-listed
 * `getPublicLoginConfig` and nothing else; it is unauthenticated, so it is also rate limited per IP.
 */
export async function GET(req: NextRequest) {
  const limit = await hitRateLimit(`public-login-config:${clientIp(req)}`, 120, 60);
  if (!limit.allowed) {
    return NextResponse.json({ success: false, message: "Too many requests." }, { status: 429, headers: { "Retry-After": "60" } });
  }
  try {
    return NextResponse.json(
      { success: true, config: await getPublicLoginConfig() },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    // Never leak why (a database error message can name tables); the login page falls back to its built-in defaults.
    return NextResponse.json({ success: false, message: "Unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
