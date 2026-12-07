import { randomUUID } from "crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";

const STATE_COOKIE = "github_oauth_state";

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not configured`);
  return v;
}

export async function GET(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  try {
    const clientId = requiredEnv("GITHUB_OAUTH_CLIENT_ID");
    const callbackUrl =
      process.env.GITHUB_OAUTH_CALLBACK_URL ??
      `${req.nextUrl.origin}/api/settings/github/oauth/callback`;
    const state = randomUUID();
    const cookieStore = await cookies();
    cookieStore.set(STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: 60 * 10,
      path: "/",
    });

    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      scope: "repo read:org user:email",
      state,
    });
    return NextResponse.redirect(`https://github.com/login/oauth/authorize?${params.toString()}`);
  } catch (error) {
    return NextResponse.json(
      { success: false, message: `OAuth start failed: ${(error as Error).message}` },
      { status: 500 }
    );
  }
}
