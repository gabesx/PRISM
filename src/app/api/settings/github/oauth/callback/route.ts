import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { bumpCacheVersion, setSetting } from "@/lib/settings";

const STATE_COOKIE = "github_oauth_state";

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not configured`);
  return v;
}

export async function GET(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) return NextResponse.redirect(new URL("/login", req.url));

  const q = req.nextUrl.searchParams;
  const err = q.get("error");
  if (err) {
    // Provider-supplied text is attacker-influenced and ends up in browser
    // history, referers, and access logs — log it, redirect with a fixed code.
    console.warn("GitHub OAuth provider error:", err);
    return NextResponse.redirect(new URL("/settings?github_oauth=error&reason=provider_error", req.url));
  }

  const state = q.get("state") ?? "";
  const code = q.get("code") ?? "";
  const cookieStore = await cookies();
  const expected = cookieStore.get(STATE_COOKIE)?.value ?? "";
  cookieStore.delete(STATE_COOKIE);

  if (!state || !code || !expected || state !== expected) {
    return NextResponse.redirect(new URL("/settings?github_oauth=error&reason=state_mismatch", req.url));
  }

  try {
    const clientId = requiredEnv("GITHUB_OAUTH_CLIENT_ID");
    const clientSecret = requiredEnv("GITHUB_OAUTH_CLIENT_SECRET");
    const callbackUrl =
      process.env.GITHUB_OAUTH_CALLBACK_URL ??
      `${req.nextUrl.origin}/api/settings/github/oauth/callback`;

    const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: callbackUrl,
      }),
    });
    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      scope?: string;
      error?: string;
      error_description?: string;
    };
    if (!tokenRes.ok || !tokenData.access_token) {
      throw new Error(tokenData.error_description ?? tokenData.error ?? `token exchange failed (${tokenRes.status})`);
    }

    const meRes = await fetch("https://api.github.com/user", {
      headers: {
        Authorization: `Bearer ${tokenData.access_token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
    });
    if (!meRes.ok) throw new Error(`failed to load GitHub user (${meRes.status})`);
    const me = (await meRes.json()) as { login?: string; email?: string };

    await setSetting("github.oauth_access_token", tokenData.access_token);
    await setSetting("github.oauth_scope", tokenData.scope ?? "");
    await setSetting("github.oauth_connected_account", me.login ?? me.email ?? "");
    await setSetting("github.auth_mode", "oauth");
    await setSetting("github.enabled", true);
    const version = await bumpCacheVersion();

    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: "settings.github_oauth_connected",
        details: JSON.stringify({
          account: me.login ?? me.email ?? null,
          scope: tokenData.scope ?? "",
          cacheVersion: version,
        }),
      },
    });

    return NextResponse.redirect(new URL("/settings?github_oauth=connected", req.url));
  } catch (error) {
    // Exception text can carry token-exchange detail (§3.0: never leak internal
    // exception details) — keep it server-side.
    console.error("GitHub OAuth callback failed:", error);
    return NextResponse.redirect(
      new URL("/settings?github_oauth=error&reason=exchange_failed", req.url)
    );
  }
}
