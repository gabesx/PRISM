import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { bumpCacheVersion, setSetting } from "@/lib/settings";

export async function POST() {
  const user = await requirePermission("manage_settings");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  await setSetting("github.oauth_access_token", "");
  await setSetting("github.oauth_scope", "");
  await setSetting("github.oauth_connected_account", "");
  await setSetting("github.auth_mode", "pat");
  const version = await bumpCacheVersion();

  await prisma.auditLog.create({
    data: {
      userId: user.id,
      action: "settings.github_oauth_disconnected",
      details: JSON.stringify({ cacheVersion: version }),
    },
  });

  return NextResponse.json({ success: true, message: "GitHub OAuth disconnected.", cache: { version } });
}
